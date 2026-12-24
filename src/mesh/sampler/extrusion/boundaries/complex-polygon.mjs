import { ExtrusionRailGeometry } from './rail-utils.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { vectorAngle } from '../../bspline/segment-sampling.mjs'
import { DEFAULT_ANGULAR_DEFLECTION } from '../../../settings/length-unit-utils.mjs'
import { collectSurfaceParamGridInteriorUvs } from '../../bspline/grids/surface-resolution.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { RuledWireLoops } from '../../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { BsplineRangeScale } from '../../bspline/refinement/range-scale.mjs'
import { StepEdgeParameters } from '../../../../brep/transfer/edge-parameter.mjs'
import { BsplineGridControls } from '../../bspline/grids/trimmed-grid-controls.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'

/** Positions on a linear extrusion. Its profile is the same at every height, so that each profile parameter is evaluated once. */
class ExtrusionPositions {
    #basisCurve
    #vector
    /** @type {Map<number, number[]>} Points of the profile by their parameter. */
    #profile = new Map()

    /**
     * Prepares the positions of one surface, which has to stay unchanged.
     * @param {object} surface Linear-extrusion surface descriptor.
     */
    constructor(surface) {
        this.#basisCurve = surface.basisCurve
        this.#vector = surface.extrusionVector
    }

    /**
     * Evaluates a position.
     * @param {number} u Parameter on the profile.
     * @param {number} v Parameter along the extrusion.
     * @returns {number[]} New position in the units of the surface.
     */
    at(u, v) {
        let point = this.#profile.get(u)
        if (!point) {
            point = CurveGeometry.evaluatePoint(this.#basisCurve, u)
            this.#profile.set(u, point)
        }
        return [point[0] + this.#vector[0] * v, point[1] + this.#vector[1] * v, point[2] + this.#vector[2] * v]
    }
}

/** Resolves the control parameters of an extrusion trim polygon. */
class ExtrusionPolygonControls {
    /**
     * Runs one analytical-filter pass while preserving its cross-axis removal maps.
     *
     * The two filtering passes share two forbidden maps: a failed U-control removal can forbid the fixed V
     * iso from the later V-control pass, and vice versa. Returning both map roles separately lets the
     * caller perform the same subtraction only after both mutable parameter sequences have been tested.
     *
     * @param {ExtrusionPositions} positions Positions on the hosting surface.
     * @param {0|1} fixedAxis Axis kept constant while the control parameters vary.
     * @param {number[]} fixedParams Fixed-axis parameter values.
     * @param {number[]} controlParams Mutable control-axis parameter values.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @param {boolean} skipOuterFixedParams Whether to skip the first and last fixed parameters.
     * @returns {{controlParams: number[], paramsToRemove: Set<string>, fixedParamsForbiddenToRemove: Set<string>, controlParamsForbiddenToRemove: Set<string>}} Mutable controls and removal maps.
     * @internal
     */
    static runAnalyticalIsoControlFilter(positions, fixedAxis, fixedParams, controlParams, settings, skipOuterFixedParams) {
        const filtered = controlParams.sort((left, right) => left - right)
        if (fixedParams.length === 0 || filtered.length <= 3) {
            return {
                controlParams: filtered,
                paramsToRemove: new Set(),
                fixedParamsForbiddenToRemove: new Set(),
                controlParamsForbiddenToRemove: new Set()
            }
        }

        const removable = new Set()
        const fixedForbidden = new Set()
        const controlForbidden = new Set()
        const startIndex = skipOuterFixedParams ? 1 : 0
        const endIndex = skipOuterFixedParams ? fixedParams.length - 1 : fixedParams.length
        for (let fixedIndex = startIndex; fixedIndex < endIndex; fixedIndex += 1) {
            const fixedParam = fixedParams[fixedIndex]
            let controlIndex = 1
            while (controlIndex < filtered.length) {
                const startControl = filtered[controlIndex - 1]
                const endControl = filtered[controlIndex]
                const currentMetrics = ExtrusionPolygonControls.#measureLinearExtrusionIsoSegment(
                    positions,
                    fixedAxis,
                    fixedParam,
                    startControl,
                    endControl,
                    settings
                )
                if (endControl - startControl > 1e-6 && ExtrusionPolygonControls.#isoSegmentNeedsSubdivisionFromMetrics(currentMetrics)) {
                    filtered.splice(controlIndex, 0, (startControl + endControl) / 2)
                    continue
                }

                if (
                    filtered.length > 3 &&
                    controlIndex < filtered.length - 1 &&
                    ExtrusionPolygonControls.#isoSegmentCanEnterRemovalCheck(currentMetrics)
                ) {
                    const nextControl = filtered[controlIndex + 1]
                    const nextMetrics = ExtrusionPolygonControls.#measureLinearExtrusionIsoSegment(
                        positions,
                        fixedAxis,
                        fixedParam,
                        startControl,
                        nextControl,
                        settings
                    )
                    if (ExtrusionPolygonControls.#isoSegmentCanRemoveControl(nextMetrics)) {
                        removable.add(ExtrusionPolygonControls.paramKey(endControl))
                        controlIndex += 2
                        continue
                    }
                    if (ExtrusionPolygonControls.#isoSegmentCanForbidControlRemoval(nextMetrics)) {
                        fixedForbidden.add(ExtrusionPolygonControls.paramKey(fixedParam))
                        controlForbidden.add(ExtrusionPolygonControls.paramKey(endControl))
                        controlIndex += 1
                        continue
                    }
                }

                controlIndex += 1
            }
        }

        return {
            controlParams: filtered,
            paramsToRemove: removable,
            fixedParamsForbiddenToRemove: fixedForbidden,
            controlParamsForbiddenToRemove: controlForbidden
        }
    }

    /**
     * Measures one iso segment using the same values the analytical filter compares.
     *
     * @param {ExtrusionPositions} positions Positions on the hosting surface.
     * @param {0|1} fixedAxis Axis kept constant while the control parameters vary.
     * @param {number} fixedParam Fixed-axis parameter value.
     * @param {number} startControl Segment start on the varying axis.
     * @param {number} endControl Segment end on the varying axis.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {{deflection: number, angle: number, linearDeflection: number, minimumSize: number, angleInterior: number, startTangentLengthSquared: number, endTangentLengthSquared: number}} Segment metrics.
     * @private
     */
    static #measureLinearExtrusionIsoSegment(positions, fixedAxis, fixedParam, startControl, endControl, settings) {
        /**
         * Evaluates a position on the measured iso line.
         * @param {number} control Parameter on the varying axis.
         * @returns {number[]} New position.
         */
        const at = (control) => (fixedAxis === 0 ? positions.at(fixedParam, control) : positions.at(control, fixedParam))
        const startPoint = at(startControl)
        const endPoint = at(endControl)
        const midpoint = at((startControl + endControl) / 2)
        const deflection = ExtrusionRailGeometry.pointDistanceToSegment(midpoint, startPoint, endPoint)
        const linearDeflection = Math.max(Number(settings?.linearDeflection) || 0, 1e-6)
        const minimumSize = Math.max(Number(settings?.minimumCurveLength) || linearDeflection * 0.1, 1e-7)
        const startTangent = ExtrusionPolygonControls.#estimateTangent(at, startControl, startControl, endControl)
        const endTangent = ExtrusionPolygonControls.#estimateTangent(at, endControl, startControl, endControl)
        const angleInterior = Math.max((Number(settings?.angularDeflection) || DEFAULT_ANGULAR_DEFLECTION) * 2, 1e-6)

        return {
            deflection,
            angle: vectorAngle(startTangent, endTangent),
            linearDeflection,
            minimumSize,
            angleInterior,
            startTangentLengthSquared: ExtrusionPolygonControls.#squaredVectorLength(startTangent),
            endTangentLengthSquared: ExtrusionPolygonControls.#squaredVectorLength(endTangent)
        }
    }

    /**
     * Estimates one normalized tangent along an iso line from finite differences inside its segment.
     *
     * @param {(control: number) => number[]} at Positions on the iso line.
     * @param {number} control Parameter of the tangent.
     * @param {number} lowerBound First parameter of the segment.
     * @param {number} upperBound Last parameter of the segment.
     * @returns {number[]} Unit tangent vector.
     * @private
     */
    static #estimateTangent(at, control, lowerBound, upperBound) {
        const step = Math.max((upperBound - lowerBound) * 1e-4, 1e-5)
        const lowerPoint = at(Math.max(lowerBound, control - step))
        const upperPoint = at(Math.min(upperBound, control + step))
        return CircularRailSampling.normalizeVector(Vector3.subtract(upperPoint, lowerPoint))
    }

    /**
     * Reports whether the measured deviations require midpoint insertion.
     *
     * @param {{deflection: number, angle: number, linearDeflection: number, minimumSize: number, angleInterior: number}} metrics Segment metrics.
     * @returns {boolean} `true` when the interval should be split.
     * @private
     */
    static #isoSegmentNeedsSubdivisionFromMetrics(metrics) {
        return (
            (metrics.deflection > metrics.linearDeflection || metrics.angle > metrics.angleInterior) && metrics.deflection > metrics.minimumSize
        )
    }

    /**
     * Reports whether the solver would try the next-parameter removal check from this interval.
     *
     * @param {{deflection: number, angle: number, linearDeflection: number, angleInterior: number}} metrics Segment metrics.
     * @returns {boolean} `true` when the current interval is sparse enough to test the following one.
     * @private
     */
    static #isoSegmentCanEnterRemovalCheck(metrics) {
        return metrics.deflection < metrics.linearDeflection || metrics.angle < metrics.angleInterior
    }

    /**
     * Reports whether one control can be marked removable for the current fixed iso.
     *
     * @param {{deflection: number, angle: number, linearDeflection: number, angleInterior: number, startTangentLengthSquared: number, endTangentLengthSquared: number}} metrics Segment metrics.
     * @returns {boolean} `true` when the evaluator marks the intermediate control removable.
     * @private
     */
    static #isoSegmentCanRemoveControl(metrics) {
        return (
            metrics.deflection < metrics.linearDeflection &&
            (metrics.startTangentLengthSquared < 1e-12 || metrics.endTangentLengthSquared < 1e-12 || metrics.angle < metrics.angleInterior)
        )
    }

    /**
     * Reports whether a removal previously accepted on another iso must be forbidden here.
     *
     * @param {{deflection: number, angle: number, linearDeflection: number, angleInterior: number, startTangentLengthSquared: number, endTangentLengthSquared: number}} metrics Segment metrics.
     * @returns {boolean} `true` when angular deflection keeps the control.
     * @private
     */
    static #isoSegmentCanForbidControlRemoval(metrics) {
        return metrics.deflection < metrics.linearDeflection && !ExtrusionPolygonControls.#isoSegmentCanRemoveControl(metrics)
    }

    /**
     * Builds a stable key for analytical-filter parameter maps.
     *
     * @param {number} value Control parameter.
     * @returns {string} Stable parameter key.
     * @internal
     */
    static paramKey(value) {
        return Number(value).toFixed(12)
    }

    /**
     * Computes the squared length of one vector.
     *
     * @param {number[]} vector Input vector.
     * @returns {number} Squared vector length.
     * @private
     */
    static #squaredVectorLength(vector) {
        return vector.reduce((sum, value) => sum + value * value, 0)
    }
}

/** Prepares the sampled boundary of a complex extrusion polygon. */
export class ExtrusionPolygonBoundary {
    /**
     * Resolves the ordered retained U/V parameter sets for one complex linear-extrusion strip.
     *
     * @param {object} surface Linear-extrusion surface descriptor.
     * @param {object} face Face descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @param {{position: number[], uv: number[]}[]} [boundaryLoop=[]] Optional pre-built boundary loop.
     * @returns {{uParams: number[], vParams: number[]}} Retained parameter sets.
     * @internal
     */
    static resolveParamSets(surface, face, settings, boundaryLoop = []) {
        const loop = boundaryLoop.length > 0 ? boundaryLoop : PlanarGeometry.orientLoopSamples(RuledWireLoops.sampleLoop(face.bounds[0], surface, settings), 1)
        const { uMin, uMax, vMin, vMax } = ExtrusionPolygonBoundary.resolveParamRange(loop, surface)
        if (
            !Number.isFinite(uMin) ||
            !Number.isFinite(uMax) ||
            !Number.isFinite(vMin) ||
            !Number.isFinite(vMax) ||
            uMax - uMin < 1e-9 ||
            vMax - vMin < 1e-9
        ) {
            return {
                uParams: [],
                vParams: []
            }
        }

        const sortedBasisKnots = ExtrusionPolygonBoundary.#getNaturalBasisKnots(surface.basisCurve, [uMin, uMax])
        const intervalCount = ExtrusionPolygonBoundary.#resolveIntervalCount(surface, sortedBasisKnots)
        // Unresolved interval lookup applies the basis pole fallback to U as well as V
        // whenever the adaptor exposes only one CN interval. Its generated list excludes range endpoints.
        const interiorUSeed =
            sortedBasisKnots.length === 2 && intervalCount > 1
                ? Array.from({ length: intervalCount - 1 }, (unusedValue, index) => uMin + (index + 1) * ((uMax - uMin) / intervalCount))
                : sortedBasisKnots.filter((value) => value >= uMin && value <= uMax)
        const lengthUnitConversion = Math.max(Math.abs(Number(settings?.lengthUnitScale) || 1), 1e-12)
        const computedVMin = vMin * lengthUnitConversion
        const vIntervalLength = ((vMax - vMin) * lengthUnitConversion) / intervalCount
        const interiorVSeed =
            intervalCount > 1
                ? Array.from({ length: intervalCount - 1 }, (unusedValue, index) => computedVMin + (index + 1) * vIntervalLength)
                : []
        // Preserve the geometric trim range separately from the interval seed. The exact interval
        // comparison rejects a basis interval endpoint that lies even one ULP below the face range.
        const uParams = ExtrusionPolygonBoundary.#buildRangeParams(surface, 0, [uMin, uMax], interiorUSeed, settings)
        const vParams = ExtrusionPolygonBoundary.#buildRangeParams(
            surface,
            1,
            [computedVMin, vMax * lengthUnitConversion],
            interiorVSeed,
            settings,
            true
        ).map((value) => value / lengthUnitConversion)

        return {
            uParams,
            vParams
        }
    }

    /**
     * Filters one linear-extrusion parameter series with the NURBS range grain.
     *
     * linear extrusion evaluator delegates U resolution to its basis curve and returns the
     * three-dimensional tolerance unchanged for V. NURBS parameter subdivision then uses the larger
     * U/V minimum mesh size resolution as its mandatory grain and the face-deflection resolution of the current
     * axis as its preferred filter window.
     *
     * @param {object} surface Linear-extrusion surface descriptor.
     * @param {0|1} axis Surface parameter axis.
     * @param {number[]} range Trimmed parameter range.
     * @param {number[]} seedParams Interval parameters.
     * @param {{linearDeflection?: number, minimumCurveLength?: number, lengthUnitScale?: number}} settings Meshing settings.
     * @param {boolean} [computedCoordinates=false] Whether axis-one inputs are already in working units.
     * @returns {number[]} Ordered filtered parameter values in the input coordinate system.
     * @private
     */
    static #buildRangeParams(surface, axis, range, seedParams, settings, computedCoordinates = false) {
        const parameterScale = axis === 1 && !computedCoordinates ? Math.max(Math.abs(Number(settings?.lengthUnitScale) || 1), 1e-12) : 1
        const parameterBounds = range.map((value) => value * parameterScale)
        const sorted = [...new Set((seedParams ?? []).filter(Number.isFinite).map((value) => value * parameterScale))]
            .filter((value) => value >= parameterBounds[0] && value <= parameterBounds[1])
            .sort((left, right) => left - right)
        if (sorted.length === 0) {
            return sorted
        }

        const basisMaximumDerivative = StepEdgeParameters.resolveBsplineCurveMaximumDerivativeBound(surface?.basisCurve ?? {})
        if (!(basisMaximumDerivative > 0)) {
            return sorted
        }

        const linearDeflection = Math.max(Number(settings?.linearDeflection) || 0, 1e-12)
        const minimumSize = Math.max(Number(settings?.minimumCurveLength) || linearDeflection * 0.1, 1e-12)
        const lengthUnitConversion = Math.max(Math.abs(Number(settings?.lengthUnitScale) || 1), 1e-12)
        const deflectionResolutions = [linearDeflection / basisMaximumDerivative, linearDeflection * lengthUnitConversion]
        const minimumSizeResolutions = [minimumSize / basisMaximumDerivative, minimumSize * lengthUnitConversion]
        const minimumDistance = Math.max(...minimumSizeResolutions, 1e-9)
        const rangeDifference = parameterBounds[1] - parameterBounds[0]
        const filterDistance = Math.max(
            Math.max(...minimumSizeResolutions),
            Math.min(0.1 * rangeDifference, Math.max(0.005 * rangeDifference, 2 * deflectionResolutions[axis]))
        )
        return BsplineGridControls.filterSortedParameters(sorted, minimumDistance, filterDistance).map((value) => value / parameterScale)
    }

    /**
     * Resolves the ordered trimmed UV range for one sampled linear-extrusion boundary loop.
     *
     * Wire point collection forwards the stored pcurve polygon
     * coordinates to parameter range expansion. Parameter range adjustment then clips an overlapping
     * nonperiodic interval to the geometric domain, or caps an overfull periodic span.
     * The original boundary UVs remain unchanged.
     *
     * @param {{position: number[], uv: number[]}[]} loop Oriented boundary loop.
     * @param {object|null} [surface=null] Surface supplying natural bounds and periodicity.
     * @returns {{uMin: number, uMax: number, vMin: number, vMax: number}} Adjusted sampling range.
     * @internal
     */
    static resolveParamRange(loop, surface = null) {
        const uvs = loop.map((sample) => sample.uv)
        // An absent wire has no point insertion range to adjust or seed.
        if (!uvs.length) {
            return { uMin: Infinity, uMax: -Infinity, vMin: Infinity, vMax: -Infinity }
        }
        const [uMin, uMax] = BsplineRangeScale.resolveSurfaceRange(surface, uvs, 0)
        const [vMin, vMax] = BsplineRangeScale.resolveSurfaceRange(surface, uvs, 1)
        return {
            uMin,
            uMax,
            vMin,
            vMax
        }
    }

    /**
     * Counts the intervals of the generating curve used for extrusion subdivision.
     *
     * @param {object} surface Linear-extrusion surface descriptor.
     * @param {number[]} [basisKnots] Already collected natural CN interval knots.
     * @returns {number} Interval count across both parameter directions.
     * @private
     */
    static #resolveIntervalCount(surface, basisKnots = ExtrusionPolygonBoundary.#getNaturalBasisKnots(surface?.basisCurve)) {
        if (basisKnots.length > 2) {
            return basisKnots.length - 1
        }

        // Extrusion parameter subdivision uses control point count - 1 when a spline has a single CN interval.
        return Math.max((surface?.basisCurve?.controlPoints?.length ?? 2) - 1, 1)
    }

    /**
     * Resolves the accepted interior surface-node seeds after the analytical filter removes dense isolines.
     *
     * @param {object} surface Linear-extrusion surface descriptor.
     * @param {number[][]} boundaryUvs Ordered trim-boundary UV coordinates.
     * @param {number[]} uParams Retained U parameters before analytical filtering.
     * @param {number[]} vParams Retained V parameters before analytical filtering.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {number[][]} Accepted interior surface-node seeds.
     * @internal
     */
    static resolveAcceptedSurfaceNodeUvs(surface, boundaryUvs, uParams, vParams, settings) {
        const mutableUParams = uParams.slice()
        const mutableVParams = vParams.slice()
        const positions = new ExtrusionPositions(surface)
        const uFilter = ExtrusionPolygonControls.runAnalyticalIsoControlFilter(positions, 1, mutableVParams, mutableUParams, settings, true)
        const vFilter = ExtrusionPolygonControls.runAnalyticalIsoControlFilter(
            positions,
            0,
            mutableUParams,
            mutableVParams,
            settings,
            false
        )
        const forbiddenUParams = new Set([...uFilter.controlParamsForbiddenToRemove, ...vFilter.fixedParamsForbiddenToRemove])
        const forbiddenVParams = new Set([...vFilter.controlParamsForbiddenToRemove, ...uFilter.fixedParamsForbiddenToRemove])
        const filteredUParams = mutableUParams.filter(
            (value) => !uFilter.paramsToRemove.has(ExtrusionPolygonControls.paramKey(value)) || forbiddenUParams.has(ExtrusionPolygonControls.paramKey(value))
        )
        const filteredVParams = mutableVParams.filter(
            (value) => !vFilter.paramsToRemove.has(ExtrusionPolygonControls.paramKey(value)) || forbiddenVParams.has(ExtrusionPolygonControls.paramKey(value))
        )
        return collectSurfaceParamGridInteriorUvs(boundaryUvs, filteredUParams, filteredVParams)
    }

    /**
     * Surface evaluator delegates extrusion U intervals to the physical basis.
     * B-spline curve evaluation's padded periodic evaluation knots lie outside its natural range.
     * @param {object} basis Extrusion basis descriptor.
     * @param {number[]} [fallback] Support range for a basis without stored knots.
     * @returns {number[]} Ordered, distinct natural curve knots.
     */
    static #getNaturalBasisKnots(basis, fallback = []) {
        const [first, last] = basis?.domain ?? [-Infinity, Infinity]
        const knots = basis?.knots ?? basis?.knotVector ?? fallback
        return [...new Set(knots.filter((value) => value >= first && value <= last))].sort((left, right) => left - right)
    }
}
