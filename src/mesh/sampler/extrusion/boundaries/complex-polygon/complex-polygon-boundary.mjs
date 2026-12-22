import { RuledWireLoops } from '../../../ruled-surfaces/boundaries/wire-loop-sampling.mjs'
import { BsplineRangeScale } from '../../../bspline/refinement/range-scale.mjs'
import { StepEdgeParameters } from '../../../../../brep/transfer/edge-parameter.mjs'
import { BsplineGridControls } from '../../../bspline/grids/trimmed-grid-controls.mjs'
import { ExtrusionPolygonControls } from './complex-polygon-control-params.mjs'
import { PlanarGeometry } from '../../../planar/geometry-utils.mjs'
import { collectSurfaceParamGridInteriorUvs } from '../../../bspline/grids/index.mjs'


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
        const uFilter = ExtrusionPolygonControls.runAnalyticalIsoControlFilter(surface, 1, mutableVParams, mutableUParams, settings, true)
        const vFilter = ExtrusionPolygonControls.runAnalyticalIsoControlFilter(surface, 0, mutableUParams, mutableVParams, settings, false)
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
