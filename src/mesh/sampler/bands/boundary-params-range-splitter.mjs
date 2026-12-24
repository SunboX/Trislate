import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineGridControls } from '../bspline/grids/trimmed-grid-controls.mjs'
import { BsplineRangeScale } from '../bspline/refinement/range-scale.mjs'
import { BsplineSurfaceExtrema } from '../../../brep/surfaces/bspline/extrema/surface-extrema.mjs'
import { Vector3 } from '../../../brep/placement/vector3-utils.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { LongLists } from '../../../runtime/data-utils.mjs'

/** Recovers split parameters from transferred surface boundary loops. */
export class BoundaryRangeSplitter {
    static #PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9
    static #SQUARE_COINCIDENCE_TOLERANCE = 1e-14
    static #MIN_DIRECTION_NORM = 2.2250738585072014e-308

    /**
     * Applies the boundary-parameter range splitter for a line-generated surface of revolution.
     *
     * The mesher keeps the original surface of revolution parameterization when the revolution is not
     * classified as a canonical cone or cylinder. Its range splitter gathers the discretized boundary
     * coordinates, filters both parameter series, applies the analytic parameter filter, and crosses the surviving
     * series. The JS evaluator may safely collapse the same geometry to a cone or cylinder, so this
     * adapter performs range splitting in the original angle/arc-length parameter space and maps
     * accepted nodes back to the analytic JS parameterization.
     *
     * @param {object} surface Collapsed analytic cone or cylinder descriptor.
     * @param {{lengthUnitScale?: number, linearDeflection: number, minimumCurveLength?: number, angularDeflection?: number}} settings Meshing settings.
     * @param {{position: number[], uv: number[]}[]} boundaryLoop Discretized boundary loop.
     * @param {{includeOutside?: boolean}} [options={}] Keep the complete lattice for tolerance-aware mesh classification.
     * @returns {number[][]|null} Interior UVs, or `null` when this splitter does not apply.
     */
    static collectInteriorUvs(surface, settings, boundaryLoop, options = {}) {
        const adapter = BoundaryRangeSplitter.#buildBoundaryParamsRangeSplitterAdapter(surface, settings)
        if (!adapter || boundaryLoop.length < 3) {
            return null
        }

        const boundaryOrderedUvs = BoundaryRangeSplitter.#buildBoundaryRangeUvs(adapter, boundaryLoop)
        const initialUParams = BoundaryRangeSplitter.#buildBoundaryRangeParams(adapter, settings, boundaryOrderedUvs, 0)
        const initialVParams = BoundaryRangeSplitter.#buildBoundaryRangeParams(adapter, settings, boundaryOrderedUvs, 1)
        if (initialUParams.length < 2 || initialVParams.length < 2) {
            return []
        }

        const uParams = initialUParams.slice()
        const vParams = initialVParams.slice()
        const uFilter = BoundaryRangeSplitter.#runLineRevolutionAnalyticalFilter(adapter, 1, vParams, uParams, settings, true)
        const vFilter = BoundaryRangeSplitter.#runLineRevolutionAnalyticalFilter(adapter, 0, uParams, vParams, settings, false)
        const retainedUParams = BoundaryRangeSplitter.#filterRemovedParams(
            uParams,
            uFilter.paramsToRemove,
            uFilter.controlParamsForbiddenToRemove,
            vFilter.fixedParamsForbiddenToRemove
        )
        const retainedVParams = BoundaryRangeSplitter.#filterRemovedParams(
            vParams,
            vFilter.paramsToRemove,
            vFilter.controlParamsForbiddenToRemove,
            uFilter.fixedParamsForbiddenToRemove
        )

        const boundaryUvs = boundaryLoop.map((sample) => sample.uv)
        const referenceU = (LongLists.minimum(boundaryUvs.map((uv) => uv[0])) + LongLists.maximum(boundaryUvs.map((uv) => uv[0]))) / 2
        const interiorUvs = []
        for (const uParam of retainedUParams) {
            for (const vParam of retainedVParams) {
                const uv =
                    adapter.kind === 'surface_of_revolution'
                        ? [uParam, vParam]
                        : BoundaryRangeSplitter.#projectBoundaryRangeUvToSurface(adapter, [uParam, vParam], referenceU)
                if (options.includeOutside || (PlanarGeometry.pointInsidePolygon(uv, boundaryUvs) && !BoundaryRangeSplitter.#pointOnPolygonBoundary(uv, boundaryUvs))) {
                    interiorUvs.push(uv)
                }
            }
        }
        if (globalThis.process?.env?.TRACE_CAD_BOUNDARY_PARAMS === '1') {
            console.error(
                `BOUNDARY_PARAMS|boundary=${JSON.stringify(boundaryOrderedUvs)}|initialU=${JSON.stringify(initialUParams)}|initialV=${JSON.stringify(initialVParams)}|retainedU=${JSON.stringify(retainedUParams)}|retainedV=${JSON.stringify(retainedVParams)}|interior=${JSON.stringify(interiorUvs)}`
            )
        }
        return interiorUvs
    }

    /**
     * Rebuilds a surface-of-revolution loop in the continuous periodic image used by the stored pcurves.
     *
     * Boundary polygons retain the pcurve image selected by the ordered wire. Projecting the
     * same 3D points independently can place one edge on the adjacent `2*pi` image, so unwrap only
     * against the preceding wire point and preserve full or half-period spans without re-centering.
     *
     * @param {object} surface Hosting analytic surface.
     * @param {{position: number[], uv: number[]}[]} boundaryLoop Projected boundary loop.
     * @returns {{position: number[], uv: number[]}[]} Loop in one continuous revolution image.
     */
    static normalizeLoop(surface, boundaryLoop) {
        if (surface?.type !== 'surface_of_revolution') {
            return boundaryLoop.map((sample) => ({
                ...sample,
                position: sample.position.slice(),
                uv: sample.uv.slice()
            }))
        }

        const normalized = []
        let previousU = null
        for (const sample of boundaryLoop) {
            let u = Number(sample?.uv?.[0])
            if (!Number.isFinite(u)) {
                return []
            }
            if (previousU !== null) {
                u = BoundaryRangeSplitter.#normalizePeriodicParameterNear(u, previousU)
            }
            normalized.push({
                ...sample,
                position: sample.position.slice(),
                uv: [u, sample.uv[1]]
            })
            previousU = u
        }
        return normalized
    }

    /**
     * Builds the parameter-space adapter for a boundary-driven revolution splitter.
     *
     * @param {object} surface Analytic surface descriptor.
     * @param {{lengthUnitScale?: number}} settings Meshing settings.
     * @returns {object|null} Direct or collapsed-line revolution adapter.
     * @private
     */
    static #buildBoundaryParamsRangeSplitterAdapter(surface, settings) {
        const workingUnitScale = Math.max(Math.abs(LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)), 1e-12)
        if (surface?.type === 'surface_of_revolution') {
            return {
                kind: 'surface_of_revolution',
                surface,
                workingUnitScale
            }
        }

        return BoundaryRangeSplitter.#buildLineRevolutionAdapter(surface, settings)
    }

    /**
     * Collects one ordered boundary loop in the revolution parameterization.
     *
     * @param {object} adapter Revolution parameter adapter.
     * @param {{position: number[], uv: number[], rangeUv?: number[], rangeUvInWorkingUnits?: boolean}[]} boundaryLoop Boundary loop.
     * @returns {number[][]} Continuous boundary coordinates.
     * @private
     */
    static #buildBoundaryRangeUvs(adapter, boundaryLoop) {
        if (adapter.kind === 'surface_of_revolution') {
            // Boundary parameter subdivision consumes stored pcurve coordinates after
            // Topology repair. A period-spanning degenerate edge must retain both images.
            return boundaryLoop.map((sample) => sample.uv.slice())
        }

        const rawBoundaryUvs = boundaryLoop.map((sample) =>
            Array.isArray(sample.rangeUv)
                ? [sample.rangeUv[0], sample.rangeUv[1] * (sample.rangeUvInWorkingUnits === true ? 1 : adapter.workingUnitScale)]
                : BoundaryRangeSplitter.#projectPointToLineRevolution(adapter, sample.position)
        )
        const projectedFrameOffset = BoundaryRangeSplitter.#resolveLineRevolutionProjectedFrameOffset(boundaryLoop, rawBoundaryUvs)
        return rawBoundaryUvs.map((uv, index) => [
            boundaryLoop[index].rangeUvInWorkingUnits === true
                ? uv[0]
                : BoundaryRangeSplitter.#normalizePeriodicParameterNear(uv[0], boundaryLoop[index].uv[0] + projectedFrameOffset),
            uv[1]
        ])
    }

    /**
     * Maps a retained range node back into the JS surface parameterization.
     *
     * @param {object} adapter Collapsed-line revolution adapter.
     * @param {number[]} surfaceUv Range parameter pair.
     * @param {number} referenceU Reference periodic U image.
     * @returns {number[]} Hosting analytic-surface UV.
     * @private
     */
    static #projectBoundaryRangeUvToSurface(adapter, surfaceUv, referenceU) {
        const position = BoundaryRangeSplitter.#evaluateLineRevolutionPosition(adapter, surfaceUv)
        const projectedUv = AnalyticGeometry.projectToSurface(adapter.surface, position)
        return [BoundaryRangeSplitter.#normalizePeriodicParameterNear(projectedUv[0], referenceU), projectedUv[1]]
    }

    /**
     * Resolves the periodic frame offset between a collapsed analytic surface and its revolution.
     *
     * A line of revolution can cross its axis, changing the signed radial frame by half a turn. The
     * collapsed cone keeps a positive radius, while the stored pcurves retain that signed line frame and a
     * particular periodic image. Aligning a non-seam boundary sample preserves the same image for seam
     * samples instead of collapsing `2*pi` back to zero.
     *
     * @param {{uv: number[], rangeUvInWorkingUnits?: boolean}[]} boundaryLoop Boundary samples in collapsed-surface UV space.
     * @param {number[][]} rawBoundaryUvs Projected revolution parameters.
     * @returns {number} Periodic U-frame offset.
     * @private
     */
    static #resolveLineRevolutionProjectedFrameOffset(boundaryLoop, rawBoundaryUvs) {
        const period = Math.PI * 2
        for (let index = 0; index < rawBoundaryUvs.length; index += 1) {
            if (boundaryLoop[index]?.rangeUvInWorkingUnits === true) {
                continue
            }

            const computedU = BoundaryRangeSplitter.#normalizePositivePeriodicParameter(rawBoundaryUvs[index]?.[0] ?? 0)
            const collapsedU = boundaryLoop[index]?.uv?.[0]
            const seamDistance = Math.min(computedU, period - computedU)
            if (!Number.isFinite(collapsedU) || seamDistance <= 1e-6) {
                continue
            }

            return BoundaryRangeSplitter.#normalizePeriodicParameterNear(computedU - collapsedU, 0)
        }
        return 0
    }

    /**
     * Builds the original parameterization retained alongside a collapsed analytic surface.
     *
     * @param {object} surface Collapsed analytic surface.
     * @param {{lengthUnitScale?: number}} settings Meshing settings.
     * @returns {object|null} Line-revolution adapter.
     * @private
     */
    static #buildLineRevolutionAdapter(surface, settings) {
        const source = surface?.sourceSurfaceOfRevolution
        const direction = source?.basisCurve?.direction
        const directionLength = BoundaryRangeSplitter.#vectorLength(direction)
        const axisLength = BoundaryRangeSplitter.#vectorLength(source?.zAxis)
        if (
            !source ||
            source?.basisCurve?.type !== 'line' ||
            !Array.isArray(source?.basisCurve?.origin) ||
            directionLength <= 1e-12 ||
            axisLength <= 1e-12
        ) {
            return null
        }

        const workingUnitScale = Math.max(Math.abs(LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)), 1e-12)
        return {
            kind: 'line_revolution',
            surface,
            axisOrigin: source.origin.slice(),
            axisDirection: source.zAxis.map((value) => value / axisLength),
            basisOrigin: source.basisCurve.origin.slice(),
            basisDirection: direction.map((value) => value / directionLength),
            workingUnitScale
        }
    }

    /**
     * Projects one boundary point into the angle/arc-length revolution parameterization.
     *
     * @param {object} adapter Line-revolution adapter.
     * @param {number[]} point Source-coordinate point.
     * @returns {number[]} `[u, v]` parameters.
     * @private
     */
    static #projectPointToLineRevolution(adapter, point) {
        const pointRadial = BoundaryRangeSplitter.#radialVectorFromAxis(adapter, point)
        const pointRadialLength = BoundaryRangeSplitter.#vectorLength(pointRadial)
        if (pointRadialLength <= 1e-12) {
            return [0, 0]
        }

        const axialRate = Vector3.dot(adapter.basisDirection, adapter.axisDirection)
        const pointFromBasis = BoundaryRangeSplitter.#subtractVectors(point, adapter.basisOrigin)
        const axialParameter = Math.abs(axialRate) > 1e-12 ? Vector3.dot(pointFromBasis, adapter.axisDirection) / axialRate : 0
        const parameterBasisPoint = adapter.basisOrigin.map((value, axis) => value + adapter.basisDirection[axis] * axialParameter)
        let parameterRadial = BoundaryRangeSplitter.#radialVectorFromAxis(adapter, parameterBasisPoint)
        if (BoundaryRangeSplitter.#vectorLength(parameterRadial) <= 1e-12) {
            parameterRadial = BoundaryRangeSplitter.#radialVectorFromAxis(adapter, adapter.basisOrigin)
        }
        const parameterRadialLength = BoundaryRangeSplitter.#vectorLength(parameterRadial)
        if (parameterRadialLength <= 1e-12) {
            return [0, axialParameter * adapter.workingUnitScale]
        }

        const first = parameterRadial.map((value) => value / parameterRadialLength)
        const second = pointRadial.map((value) => value / pointRadialLength)
        const sine = Vector3.dot(Vector3.cross(first, second), adapter.axisDirection)
        const cosine = Math.max(-1, Math.min(1, Vector3.dot(first, second)))
        let u = Math.atan2(sine, cosine)
        if (u < 0) {
            u += Math.PI * 2
        }

        const unrotatedPoint = BoundaryRangeSplitter.#rotatePointAroundAxis(point, adapter.axisOrigin, adapter.axisDirection, -u)
        const sourceArcLength =
            Math.abs(axialRate) > 1e-12
                ? axialParameter
                : Vector3.dot(BoundaryRangeSplitter.#subtractVectors(unrotatedPoint, adapter.basisOrigin), adapter.basisDirection)
        return [u, sourceArcLength * adapter.workingUnitScale]
    }

    /**
     * Builds one filtered boundary-coordinate parameter series using the NURBS range rules.
     *
     * @param {object} adapter Line-revolution adapter.
     * @param {{linearDeflection: number, minimumCurveLength?: number}} settings Meshing settings.
     * @param {number[][]} boundaryOrderedUvs Boundary coordinates in the surface parameters.
     * @param {0|1} axis Parameter axis.
     * @returns {number[]} Sorted filtered parameters.
     * @private
     */
    static #buildBoundaryRangeParams(adapter, settings, boundaryOrderedUvs, axis) {
        const values = [...new Set(boundaryOrderedUvs.map((uv) => uv[axis]).filter(Number.isFinite))].sort((left, right) => left - right)
        if (values.length < 2) {
            return values
        }

        if (adapter.kind === 'surface_of_revolution') {
            return BoundaryRangeSplitter.#buildDirectRevolutionBoundaryRangeParams(adapter, settings, boundaryOrderedUvs, axis, values)
        }

        const rangeDiff = values[values.length - 1] - values[0]
        const minimumSize =
            Math.max(Number(settings?.minimumCurveLength) || (Number(settings?.linearDeflection) || 0) * 0.1, 1e-9) * adapter.workingUnitScale
        const minimumSize2d = Math.max(minimumSize * 0.01, minimumSize)
        const axisTolerance = Math.max(Number(settings?.linearDeflection) || 0, 1e-9) * adapter.workingUnitScale * (axis === 0 ? 0.01 : 1)
        const filterDistance = Math.max(minimumSize2d, Math.min(0.1 * rangeDiff, Math.max(0.005 * rangeDiff, 2 * axisTolerance)))
        return BsplineGridControls.filterSortedParameters(values, Math.max(minimumSize2d, BoundaryRangeSplitter.#PARAMETRIC_COINCIDENCE_TOLERANCE), filterDistance)
    }

    /**
     * Filters one direct revolution parameter series with grain distances.
     *
     * The mesher derives its two-dimensional grain from surface resolution and the face-wide range scale.
     * Measuring the corresponding iso-curve length provides the same unit conversion without relying
     * on a particular basis-curve type or radius formula.
     *
     * @param {object} adapter Direct revolution adapter.
     * @param {{linearDeflection: number, minimumCurveLength?: number}} settings Meshing settings.
     * @param {number[][]} boundaryOrderedUvs Continuous boundary parameters.
     * @param {0|1} axis Parameter axis.
     * @param {number[]} values Sorted unique parameter values.
     * @returns {number[]} Ordered grain-filtered parameters.
     * @private
     */
    static #buildDirectRevolutionBoundaryRangeParams(adapter, settings, boundaryOrderedUvs, axis, values) {
        const range = BsplineRangeScale.buildSurfaceRangeScale(adapter.surface, boundaryOrderedUvs, settings)
        if (!range) {
            return []
        }
        const axisRange = axis === 0 ? range.rangeU : range.rangeV
        const rangeDiff = axisRange[1] - axisRange[0]
        const linearDeflection = Math.max(Number(settings?.linearDeflection) || 0, 1e-9) * adapter.workingUnitScale
        const minimumSize =
            Math.max(Number(settings?.minimumCurveLength) || (Number(settings?.linearDeflection) || 0) * 0.1, 1e-9) * adapter.workingUnitScale
        const axisResolution = BoundaryRangeSplitter.#revolutionResolutions(adapter.surface, linearDeflection)[axis]
        const minimumSize2d = Math.max(...BoundaryRangeSplitter.#revolutionResolutions(adapter.surface, minimumSize))
        const filterDistance = Math.max(minimumSize2d, Math.min(0.1 * rangeDiff, Math.max(0.005 * rangeDiff, 2 * axisResolution)))
        return BsplineGridControls.filterSortedParameters(
            values,
            Math.max(minimumSize2d, BoundaryRangeSplitter.#PARAMETRIC_COINCIDENCE_TOLERANCE / Math.min(1, axis === 0 ? range.gridStepU : range.gridStepV)),
            filterDistance
        )
    }

    /**
     * Derives the resolution of a surface of revolution from its generating curve.
     * @param {object} surface Support surface descriptor for this operation with `basisCurve`.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @returns {number[]} Value.
     */
    static #revolutionResolutions(surface, tolerance) {
        const curve = surface.basisCurve
        let vResolution = tolerance * 0.01
        if (curve.type === 'line') {
            vResolution = tolerance
        } else if (curve.type === 'circle') {
            vResolution = curve.radius > tolerance / 2 ? 2 * Math.asin(tolerance / (2 * curve.radius)) : Math.PI * 2
        } else if (curve.type === 'ellipse') {
            vResolution = tolerance / curve.majorRadius
        } else if (curve.type === 'bspline_curve') {
            vResolution = BsplineSurfaceExtrema.resolveBsplineCurveResolution(curve, tolerance)
        }
        return [tolerance * 0.01, vResolution]
    }

    /**
     * Runs the analytical parameter filter on one revolution parameter series.
     *
     * @param {object} adapter Line-revolution adapter.
     * @param {0|1} fixedAxis Fixed parameter axis.
     * @param {number[]} fixedParams Fixed-axis parameter series.
     * @param {number[]} controlParams Mutable control-axis parameter series.
     * @param {{linearDeflection: number, minimumCurveLength?: number, angularDeflection?: number}} settings Meshing settings.
     * @param {boolean} skipBoundaryFixedParams Whether to skip first and last fixed parameters.
     * @returns {{paramsToRemove: Set<number>, fixedParamsForbiddenToRemove: Set<number>, controlParamsForbiddenToRemove: Set<number>}} Filter result.
     * @private
     */
    static #runLineRevolutionAnalyticalFilter(adapter, fixedAxis, fixedParams, controlParams, settings, skipBoundaryFixedParams) {
        const maximumDeflection = Math.max(Number(settings?.linearDeflection) || 0, 1e-9) * adapter.workingUnitScale
        const maximumDeflectionSquared = maximumDeflection * maximumDeflection
        const minimumSize =
            Math.max(Number(settings?.minimumCurveLength) || (Number(settings?.linearDeflection) || 0) * 0.1, 1e-9) * adapter.workingUnitScale
        const minimumSizeSquared = minimumSize * minimumSize
        const angleInterior = Math.max((Number(settings?.angularDeflection) || 0.25) * 2, 1e-9)
        const paramsToRemove = new Set()
        const fixedParamsForbiddenToRemove = new Set()
        const controlParamsForbiddenToRemove = new Set()
        const startFixedIndex = skipBoundaryFixedParams ? 1 : 0
        const endFixedIndex = skipBoundaryFixedParams ? Math.max(fixedParams.length - 1, 0) : fixedParams.length

        for (let fixedIndex = startFixedIndex; fixedIndex < endFixedIndex; fixedIndex += 1) {
            const fixedParam = fixedParams[fixedIndex]
            let previousControl = controlParams[0]
            let previousSample = BoundaryRangeSplitter.#evaluateBoundaryRangeIsoSample(adapter, fixedAxis, fixedParam, previousControl)
            let controlIndex = 1

            while (controlIndex < controlParams.length) {
                let currentControl = controlParams[controlIndex]
                let currentSample = BoundaryRangeSplitter.#evaluateBoundaryRangeIsoSample(adapter, fixedAxis, fixedParam, currentControl)
                const midpointSample = BoundaryRangeSplitter.#evaluateBoundaryRangeIsoSample(
                    adapter,
                    fixedAxis,
                    fixedParam,
                    (previousControl + currentControl) / 2
                )
                const currentSquareDeflection = BoundaryRangeSplitter.#squaredPointToLineDistance(
                    midpointSample.position,
                    previousSample.position,
                    currentSample.position
                )
                const currentAngle = BoundaryRangeSplitter.#tangentAngle(previousSample.tangent, currentSample.tangent)

                if (
                    (currentSquareDeflection > maximumDeflectionSquared || currentAngle > angleInterior) &&
                    currentSquareDeflection > minimumSizeSquared
                ) {
                    const midpointControl = (previousControl + currentControl) / 2
                    if (!controlParams.some((candidate) => Math.abs(candidate - midpointControl) <= BoundaryRangeSplitter.#PARAMETRIC_COINCIDENCE_TOLERANCE)) {
                        controlParams.splice(controlIndex, 0, midpointControl)
                        continue
                    }
                } else if (
                    (currentSquareDeflection < maximumDeflectionSquared || currentAngle < angleInterior) &&
                    controlParams.length > 3 &&
                    controlIndex < controlParams.length - 1
                ) {
                    const nextControl = controlParams[controlIndex + 1]
                    const nextSample = BoundaryRangeSplitter.#evaluateBoundaryRangeIsoSample(adapter, fixedAxis, fixedParam, nextControl)
                    const nextMidpointSample = BoundaryRangeSplitter.#evaluateBoundaryRangeIsoSample(
                        adapter,
                        fixedAxis,
                        fixedParam,
                        (previousControl + nextControl) / 2
                    )
                    const nextSquareDeflection = BoundaryRangeSplitter.#squaredPointToLineDistance(
                        nextMidpointSample.position,
                        previousSample.position,
                        nextSample.position
                    )
                    if (nextSquareDeflection < maximumDeflectionSquared) {
                        const nextAngle = BoundaryRangeSplitter.#tangentAngle(previousSample.tangent, nextSample.tangent)
                        if (
                            BoundaryRangeSplitter.#squaredVectorLength(previousSample.tangent) < BoundaryRangeSplitter.#MIN_DIRECTION_NORM ||
                            BoundaryRangeSplitter.#squaredVectorLength(nextSample.tangent) < BoundaryRangeSplitter.#MIN_DIRECTION_NORM ||
                            nextAngle < angleInterior
                        ) {
                            paramsToRemove.add(currentControl)
                            currentControl = nextControl
                            currentSample = nextSample
                            controlIndex += 1
                        } else {
                            fixedParamsForbiddenToRemove.add(fixedParam)
                            controlParamsForbiddenToRemove.add(currentControl)
                        }
                    }
                }

                previousControl = currentControl
                previousSample = currentSample
                controlIndex += 1
            }
        }

        return { paramsToRemove, fixedParamsForbiddenToRemove, controlParamsForbiddenToRemove }
    }

    /**
     * Evaluates one revolution iso sample and its control-axis tangent.
     *
     * @param {object} adapter Line-revolution adapter.
     * @param {0|1} fixedAxis Fixed parameter axis.
     * @param {number} fixedParam Fixed parameter value.
     * @param {number} controlParam Control parameter value.
     * @returns {{position: number[], tangent: number[]}} Position and tangent in working coordinates.
     * @private
     */
    static #evaluateBoundaryRangeIsoSample(adapter, fixedAxis, fixedParam, controlParam) {
        const uv = fixedAxis === 0 ? [fixedParam, controlParam] : [controlParam, fixedParam]
        const computedPosition = BoundaryRangeSplitter.#evaluateBoundaryRangePosition(adapter, uv, true)
        if (adapter.kind === 'surface_of_revolution') {
            return {
                position: computedPosition,
                tangent: BoundaryRangeSplitter.#evaluateDirectRevolutionIsoTangent(adapter, fixedAxis, uv)
            }
        }

        if (fixedAxis === 0) {
            return {
                position: computedPosition,
                tangent: BoundaryRangeSplitter.#rotateVectorAroundAxis(adapter.basisDirection, adapter.axisDirection, uv[0])
            }
        }

        const radial = BoundaryRangeSplitter.#radialVectorFromAxis(
            {
                ...adapter,
                axisOrigin: adapter.axisOrigin.map((value) => value * adapter.workingUnitScale)
            },
            computedPosition
        )
        return {
            position: computedPosition,
            tangent: Vector3.cross(adapter.axisDirection, radial)
        }
    }

    /**
     * Evaluates a direct surface-of-revolution iso tangent in working units.
     *
     * @param {object} adapter Direct revolution adapter.
     * @param {0|1} fixedAxis Fixed parameter axis.
     * @param {number[]} uv Surface parameter pair.
     * @returns {number[]} Raw derivative vector.
     * @private
     */
    static #evaluateDirectRevolutionIsoTangent(adapter, fixedAxis, uv) {
        const surface = adapter.surface
        if (fixedAxis === 0) {
            const basisTangent = CurveGeometry.evaluateTangent(surface.basisCurve, uv[1])
            return BoundaryRangeSplitter.#rotateVectorAroundAxis(basisTangent, surface.zAxis, uv[0]).map((value) => value * adapter.workingUnitScale)
        }

        const sourcePosition = AnalyticGeometry.evaluateSurface(surface, uv).position
        const radial = BoundaryRangeSplitter.#radialVectorFromAxis(
            {
                axisOrigin: surface.origin,
                axisDirection: surface.zAxis
            },
            sourcePosition
        )
        return Vector3.cross(surface.zAxis, radial).map((value) => value * adapter.workingUnitScale)
    }

    /**
     * Evaluates one boundary-range parameter pair in source or working coordinates.
     *
     * @param {object} adapter Revolution adapter.
     * @param {number[]} uv Revolution parameter pair.
     * @param {boolean} computedCoordinates Whether to scale the result into working units.
     * @returns {number[]} Evaluated position.
     * @private
     */
    static #evaluateBoundaryRangePosition(adapter, uv, computedCoordinates) {
        const sourcePosition =
            adapter.kind === 'surface_of_revolution'
                ? AnalyticGeometry.evaluateSurface(adapter.surface, uv).position
                : BoundaryRangeSplitter.#evaluateLineRevolutionPosition(adapter, uv)
        return computedCoordinates ? sourcePosition.map((value) => value * adapter.workingUnitScale) : sourcePosition
    }

    /**
     * Evaluates one revolution parameter pair in source coordinates.
     *
     * @param {object} adapter Line-revolution adapter.
     * @param {number[]} uv Angle/arc-length parameters.
     * @returns {number[]} Source-coordinate position.
     * @private
     */
    static #evaluateLineRevolutionPosition(adapter, uv) {
        const basePoint = adapter.basisOrigin.map((value, axis) => value + adapter.basisDirection[axis] * (uv[1] / adapter.workingUnitScale))
        return BoundaryRangeSplitter.#rotatePointAroundAxis(basePoint, adapter.axisOrigin, adapter.axisDirection, uv[0])
    }

    /**
     * Removes parameters marked removable unless either analytical pass forbids removal.
     *
     * @param {number[]} params Parameter series.
     * @param {Set<number>} paramsToRemove Removable values.
     * @param {...Set<number>} forbiddenSets Values forbidden from removal.
     * @returns {number[]} Retained parameter series.
     * @private
     */
    static #filterRemovedParams(params, paramsToRemove, ...forbiddenSets) {
        return params.filter((param) => !paramsToRemove.has(param) || forbiddenSets.some((forbidden) => forbidden.has(param)))
    }

    /**
     * Reports whether one generated surface node lies on the discretized classifier frontier.
     *
     * @param {number[]} point Query UV.
     * @param {number[][]} polygon Boundary polygon.
     * @returns {boolean} Whether the point is on a boundary segment.
     * @private
     */
    static #pointOnPolygonBoundary(point, polygon) {
        for (let index = 0; index < polygon.length; index += 1) {
            const first = polygon[index]
            const second = polygon[(index + 1) % polygon.length]
            const segment = BoundaryRangeSplitter.#subtractVectors(second, first)
            const pointDelta = BoundaryRangeSplitter.#subtractVectors(point, first)
            const segmentLengthSquared = segment[0] * segment[0] + segment[1] * segment[1]
            if (segmentLengthSquared <= 1e-24) {
                continue
            }
            const cross = Math.abs(segment[0] * pointDelta[1] - segment[1] * pointDelta[0])
            const tolerance = Math.max(Math.sqrt(segmentLengthSquared) * 1e-9, 1e-12)
            if (cross > tolerance) {
                continue
            }
            const projection = pointDelta[0] * segment[0] + pointDelta[1] * segment[1]
            if (projection >= -tolerance && projection <= segmentLengthSquared + tolerance) {
                return true
            }
        }
        return false
    }

    /**
     * Measures squared distance to the infinite supporting line through two points.
     *
     * @param {number[]} point Query point.
     * @param {number[]} first First line point.
     * @param {number[]} second Second line point.
     * @returns {number} Squared line distance.
     * @private
     */
    static #squaredPointToLineDistance(point, first, second) {
        const chord = BoundaryRangeSplitter.#subtractVectors(second, first)
        const lengthSquared = BoundaryRangeSplitter.#squaredVectorLength(chord)
        if (lengthSquared <= BoundaryRangeSplitter.#SQUARE_COINCIDENCE_TOLERANCE) {
            return BoundaryRangeSplitter.#squaredVectorLength(BoundaryRangeSplitter.#subtractVectors(point, first))
        }
        return BoundaryRangeSplitter.#squaredVectorLength(Vector3.cross(BoundaryRangeSplitter.#subtractVectors(point, first), chord)) / lengthSquared
    }

    /**
     * Computes the angle between two tangent vectors.
     *
     * @param {number[]} first First tangent.
     * @param {number[]} second Second tangent.
     * @returns {number} Angle in radians.
     * @private
     */
    static #tangentAngle(first, second) {
        const firstLength = BoundaryRangeSplitter.#vectorLength(first)
        const secondLength = BoundaryRangeSplitter.#vectorLength(second)
        if (firstLength * firstLength <= BoundaryRangeSplitter.#SQUARE_COINCIDENCE_TOLERANCE || secondLength * secondLength <= BoundaryRangeSplitter.#SQUARE_COINCIDENCE_TOLERANCE) {
            return 0
        }
        const cosine = Vector3.dot(first, second) / (firstLength * secondLength)
        return Math.acos(Math.max(-1, Math.min(1, cosine)))
    }

    /**
     * Returns the radial vector from an axis to one point.
     *
     * @param {{axisOrigin: number[], axisDirection: number[]}} adapter Axis descriptor.
     * @param {number[]} point Query point.
     * @returns {number[]} Radial vector.
     * @private
     */
    static #radialVectorFromAxis(adapter, point) {
        const delta = BoundaryRangeSplitter.#subtractVectors(point, adapter.axisOrigin)
        const axialDistance = Vector3.dot(delta, adapter.axisDirection)
        return delta.map((value, axis) => value - adapter.axisDirection[axis] * axialDistance)
    }

    /**
     * Rotates one point around an axis using Rodrigues' formula.
     *
     * @param {number[]} point Point to rotate.
     * @param {number[]} origin Axis origin.
     * @param {number[]} direction Unit axis direction.
     * @param {number} angle Rotation angle.
     * @returns {number[]} Rotated point.
     * @private
     */
    static #rotatePointAroundAxis(point, origin, direction, angle) {
        const delta = BoundaryRangeSplitter.#subtractVectors(point, origin)
        const rotated = BoundaryRangeSplitter.#rotateVectorAroundAxis(delta, direction, angle)
        return rotated.map((value, axis) => value + origin[axis])
    }

    /**
     * Rotates one vector around an axis using Rodrigues' formula.
     *
     * @param {number[]} vector Vector to rotate.
     * @param {number[]} direction Unit axis direction.
     * @param {number} angle Rotation angle.
     * @returns {number[]} Rotated vector.
     * @private
     */
    static #rotateVectorAroundAxis(vector, direction, angle) {
        const cosine = Math.cos(angle)
        const sine = Math.sin(angle)
        const cross = Vector3.cross(direction, vector)
        const projection = Vector3.dot(direction, vector) * (1 - cosine)
        return vector.map((value, axis) => value * cosine + cross[axis] * sine + direction[axis] * projection)
    }

    /**
     * Normalizes a periodic parameter to the image closest to a reference.
     *
     * @param {number} value Periodic parameter.
     * @param {number} reference Reference image.
     * @returns {number} Closest periodic image.
     * @private
     */
    static #normalizePeriodicParameterNear(value, reference) {
        let normalized = value
        while (normalized < reference - Math.PI) {
            normalized += Math.PI * 2
        }
        while (normalized > reference + Math.PI) {
            normalized -= Math.PI * 2
        }
        return normalized
    }

    /**
     * Normalizes a periodic parameter into the positive revolution interval.
     *
     * @param {number} value Periodic parameter.
     * @returns {number} Equivalent value in `[0, 2*pi)`.
     * @private
     */
    static #normalizePositivePeriodicParameter(value) {
        let normalized = value % (Math.PI * 2)
        if (normalized < 0) {
            normalized += Math.PI * 2
        }
        return normalized
    }

    /**
     * Subtracts two 3D vectors.
     *
     * @param {number[]} first Minuend.
     * @param {number[]} second Subtrahend.
     * @returns {number[]} Difference.
     * @private
     */
    static #subtractVectors(first, second) {
        return first.map((value, axis) => value - second[axis])
    }

    /**
     * Computes a vector length.
     *
     * @param {number[]|undefined} vector Vector.
     * @returns {number} Euclidean length.
     * @private
     */
    static #vectorLength(vector) {
        return Array.isArray(vector) ? Math.hypot(...vector) : 0
    }

    /**
     * Computes a squared vector length.
     *
     * @param {number[]} vector Vector.
     * @returns {number} Squared length.
     * @private
     */
    static #squaredVectorLength(vector) {
        return Vector3.dot(vector, vector)
    }
}
