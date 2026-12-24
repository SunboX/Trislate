import { EdgeSamplingSettings } from '../sampling/edge-settings.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineIsoProjection } from '../../../brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import { PcurveInterpolation } from '../bspline/projected-pcurves/pcurve-interpolation.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { PeriodicCircleSeam, PeriodicReplacementRange } from '../periodic/seam-edge-sampling.mjs'
import { EdgePointAccess } from '../sampling/overrides/edge-point-access.mjs'
import { CircularBoundGeometry } from './working-point.mjs'
import { NumericOrder, LongLists } from '../../../runtime/data-utils.mjs'
import { CompositeWireVertices } from '../../../brep/topology/wires/wire-vertices.mjs'
import { PlanarDelaunay } from '../planar/holed-delaunay.mjs'
import { AnalyticWireReplay } from '../ruled-surfaces/boundaries/analytic-wire-replay.mjs'
import { RuledWireLoops } from '../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { ConeRangeSplitter, sampleConicalTrimFrontier } from '../bands/conical/trim-frontier.mjs'
import { PlanarLoopTriangulation } from '../planar/loops/loop-triangulation.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { PeriodicUv } from '../periodic/wire-domain.mjs'
import { TriangleRefinement } from '../triangulation/triangle-refinement.mjs'
import { sampleCylinderMultiwireFrontier } from '../cylinder/multiwire-frontier.mjs'
import { measurePlanarLineTolerance, PlanarToleranceCache } from '../planar/transferred-tolerances.mjs'
import { PlanarAnalyticPcurve } from '../../../brep/planar/geometry/pcurves.mjs'
import { transferParametricEdge } from '../../../brep/transfer/parametric-edge-transfer.mjs'

/** Derives closed-circle segment budgets from the edge and shape tolerances. */
export class ClosedCircleBudget {
    /**
     * Resolves the angular subdivision step used for closed-circle edge gates.
     *
     * @param {number} radius Circular rail radius.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {number} Angular step in radians.
     * @internal
     */
    static resolveAngularStep(radius, settings) {
        const railSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        const curveSettings = {
            ...railSettings,
            linearDeflection: Math.max((Number(railSettings?.linearDeflection) || 0) * 0.5, 1e-9),
            angularDeflection: Math.max((Number(railSettings?.angularDeflection) || 0) * 0.5, 1e-9)
        }
        return Math.max(CircularRailSampling.resolveArcAngularStep(Math.max(Number(radius) || 0, 1e-9), curveSettings), 1e-9)
    }

    /**
     * Resolves the curve-level count for one closed circular topological edge.
     *
     * @param {number} radius Circular rail radius.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {number} Segment count for the closed ring.
     * @internal
     */
    static resolveSegmentCount(radius, settings) {
        const angularStep = ClosedCircleBudget.resolveAngularStep(radius, settings)
        return Math.max(3, Math.ceil((Math.PI * 2) / angularStep))
    }
}

/** Splits closed-circle parameter ranges using surface and UV midpoint deflection. */
export class ClosedCircleSurfaceSegments {
    /**
     * Resolves midpoint splits contributed by a periodic B-spline-surface pcurve owner.
     *
     * The mesher tessellates the shared 3D circle, then checks pcurve deflection for every
     * non-planar owner. A closed circle that is an isoparametric boundary of a periodic B-spline
     * surface receives a straight full-period pcurve. Evaluating the surface at each pcurve midpoint
     * can exceed the precise edge deflection near B-spline knot spans, so those original circle
     * intervals gain retained midpoint parameters shared by all adjacent faces.
     *
     * @param {object} edge Closed circular edge descriptor.
     * @param {object} circle Analytic circle descriptor.
     * @param {number} radius Circle radius.
     * @param {{linearDeflection?: number, modelPrecision?: number, edgeToleranceById?: Map<number, number>, edgeOwnerSamplingInputs?: Map<number, object[]>}} settings Meshing settings.
     * @returns {{start: number, end: number, segmentCount: number}[]} Retained one-segment parameter intervals, or an empty array.
     * @internal
     */
    static resolveBsplineSurfaceCompanionClosedCircleEdgeParameterSegments(edge, circle, radius, settings) {
        const baseSegmentCount = ClosedCircleBudget.resolveSegmentCount(radius, settings)
        const range = CircularRailSampling.resolveTransferredEdgeRange(edge, circle, settings)
        const seamParameter = Math.min(range.startParameter, range.endParameter)
        const lastParameter = Math.max(range.startParameter, range.endParameter)
        // Every owner reads the same circular arc sampling polygon. Keep its
        // transferred interval and accumulated step instead of reprojecting the
        // seam vertex and rebuilding an index-multiplied parameter lattice.
        const step = (lastParameter - seamParameter) / baseSegmentCount
        const baseParameters = [seamParameter]
        let parameter = seamParameter
        for (let index = 1; index < baseSegmentCount; index += 1) {
            parameter += step
            baseParameters.push(parameter)
        }
        baseParameters.push(lastParameter)

        for (const owner of settings?.edgeOwnerSamplingInputs?.get(edge?.id) ?? []) {
            if (owner?.surface?.type !== 'bspline_surface') {
                continue
            }

            const pcurveEvaluation = ClosedCircleSurfaceSegments.#resolveClosedCircleBsplineSurfaceIsoPcurveEvaluation(edge, circle, owner.surface, seamParameter, settings)
            if (!pcurveEvaluation) {
                continue
            }

            const parameters = ClosedCircleSurfaceSegments.splitCurveParametersBySurfaceUvMidpointDeflection(
                baseParameters,
                pcurveEvaluation.evaluatePcurveUv,
                pcurveEvaluation.evaluateSurfaceUv,
                settings?.linearDeflection,
                settings?.minimumCurveLength
            )
            if (typeof process !== 'undefined' && process?.env?.DEBUG_CLOSED_CIRCLE_OWNER_PCURVE === '1') {
                console.error(
                    'DEBUG_CLOSED_CIRCLE_OWNER_PCURVE',
                    JSON.stringify({
                        edgeId: edge?.id ?? null,
                        edgeSameSense: edge?.sameSense ?? null,
                        linearDeflection: settings?.linearDeflection ?? null,
                        parameters,
                        pcurve: pcurveEvaluation.debugStoredPcurve,
                        owner: {
                            faceId: owner?.faceId ?? null,
                            faceSameSense: owner?.faceSameSense ?? null,
                            boundEdges: (owner?.boundEdges ?? []).map((candidate) => ({
                                id: candidate?.id ?? null,
                                curveType: candidate?.curveType ?? null,
                                sameSense: candidate?.sameSense ?? null
                            })),
                            surface: {
                                uDomain: owner?.surface?.uDomain ?? null,
                                vDomain: owner?.surface?.vDomain ?? null,
                                uPeriodic: owner?.surface?.uPeriodic ?? null,
                                vPeriodic: owner?.surface?.vPeriodic ?? null
                            }
                        }
                    })
                )
            }
            if (parameters.length === baseParameters.length) {
                continue
            }

            return parameters.slice(0, -1).map((start, index) => ({
                start,
                end: parameters[index + 1],
                segmentCount: 1
            }))
        }

        return []
    }

    /**
     * Inserts standard midpoint splits for a curved pcurve on a surface.
     *
     * segment subdivision evaluates the pcurve only at the interval endpoints.
     * Its deflection probe is the surface point at the arithmetic midpoint of those two UVs, not the
     * surface point at the pcurve's middle parameter. Those locations differ for fitted cubic pcurves,
     * especially near periodic surface singularities.
     *
     * @param {number[]} parameters Ordered source-curve parameters.
     * @param {(parameter: number) => number[]} evaluatePcurveUv Evaluates the stored pcurve UV.
     * @param {(uv: number[]) => number[]} evaluateSurfaceUv Evaluates a surface point from UV.
     * @param {number} edgeDeflection Owning topological edge deflection.
     * @param {number} [minimumSegmentLength=0] Minimum curve segment length.
     * @param {number} [sourceParameterCount=parameters.length] Frozen node count whose current sorted prefix supplies source intervals.
     * @returns {number[]} Ordered parameters including retained midpoint splits.
     */
    static splitCurveParametersBySurfaceUvMidpointDeflection(
        parameters,
        evaluatePcurveUv,
        evaluateSurfaceUv,
        edgeDeflection,
        minimumSegmentLength = 0,
        sourceParameterCount = parameters?.length ?? 0
    ) {
        if ((parameters?.length ?? 0) < 2 || typeof evaluatePcurveUv !== 'function' || typeof evaluateSurfaceUv !== 'function') {
            return parameters?.slice?.() ?? []
        }

        const preciseDeflection = Math.max((Number(edgeDeflection) || 0) * 0.5, 1e-9)
        const preciseMinimumSize = Math.max(preciseDeflection, Number(minimumSegmentLength) || 0)
        const squareDeflection = preciseDeflection * preciseDeflection
        const squareMinimumSize = preciseMinimumSize * preciseMinimumSize
        const splitParameters = parameters.slice()
        const originalParameters = parameters.slice(0, Math.max(0, Math.min(parameters.length, sourceParameterCount)))
        for (let index = 0; index < originalParameters.length - 1; index += 1) {
            ClosedCircleSurfaceSegments.#splitSurfaceUvMidpointDeflectionInterval(
                splitParameters,
                originalParameters[index],
                originalParameters[index + 1],
                evaluatePcurveUv,
                evaluateSurfaceUv,
                squareDeflection,
                squareMinimumSize,
                1
            )
        }
        return splitParameters
    }

    /**
     * Reconstructs a straight full-period pcurve for an isoparametric closed circle boundary.
     *
     * @param {object} edge Closed circular edge descriptor.
     * @param {object} circle Analytic circle descriptor.
     * @param {object} surface Periodic B-spline surface descriptor.
     * @param {number} seamParameter Natural circle parameter at the topological seam.
     * @param {{linearDeflection?: number, modelPrecision?: number, edgeToleranceById?: Map<number, number>}} settings Meshing settings.
     * @returns {{evaluatePcurveUv: (parameter: number) => number[], evaluateSurfaceUv: (uv: number[]) => number[]}|null} Stored pcurve and surface evaluators, or `null`.
     * @private
     */
    static #resolveClosedCircleBsplineSurfaceIsoPcurveEvaluation(edge, circle, surface, seamParameter, settings) {
        const periodicAxes = [surface?.uPeriodic === true, surface?.vPeriodic === true]
        if (!periodicAxes.some(Boolean)) {
            return null
        }

        const sampleParameters = Array.from({ length: 5 }, (unusedValue, index) => seamParameter + (FULL_CIRCLE * index) / 4)
        const projectedUvs = sampleParameters.map((parameter) => AnalyticGeometry.projectToSurface(surface, AnalyticGeometry.evaluateCirclePoint(circle, parameter)))

        for (const periodicAxis of [0, 1]) {
            if (!periodicAxes[periodicAxis]) {
                continue
            }

            const constantAxis = 1 - periodicAxis
            const constantDomain = constantAxis === 0 ? surface.uDomain : surface.vDomain
            const periodicDomain = periodicAxis === 0 ? surface.uDomain : surface.vDomain
            const period = Math.abs((periodicDomain?.[1] ?? 0) - (periodicDomain?.[0] ?? 0))
            if (!Number.isFinite(period) || period <= 1e-9) {
                continue
            }

            for (const constantCoordinate of ClosedCircleSurfaceSegments.#resolveClosedCircleBsplineIsoConstantCandidates(projectedUvs, constantAxis, constantDomain)) {
                const interpolationParameters = Array.from({ length: 23 }, (unusedValue, index) => seamParameter + (FULL_CIRCLE * index) / 22)
                const interpolationUvs = interpolationParameters.map(
                    (parameter) =>
                        BsplineIsoProjection.projectPointToIsoLine(surface, AnalyticGeometry.evaluateCirclePoint(circle, parameter), constantAxis, constantCoordinate, {
                            precision: settings?.modelPrecision,
                            extendBounds: false
                        }).uv
                )
                if (interpolationUvs.some((uv) => !ClosedCircleSurfaceSegments.#isFiniteUvPair(uv))) {
                    continue
                }
                const interpolatedPeriodicCoordinates = ClosedCircleSurfaceSegments.#unwrapPeriodicCoordinateSequence(
                    interpolationUvs.map((uv) => uv[periodicAxis]),
                    period
                )
                const coordinateSweep = interpolatedPeriodicCoordinates.at(-1) - interpolatedPeriodicCoordinates[0]
                if (Math.abs(Math.abs(coordinateSweep) - period) > Math.max(period * 1e-4, 1e-8)) {
                    continue
                }
                const periodicStart = coordinateSweep < 0 ? Math.max(...periodicDomain) : Math.min(...periodicDomain)
                const periodicOffset = periodicStart - interpolatedPeriodicCoordinates[0]
                for (let index = 0; index < interpolationUvs.length; index += 1) {
                    interpolationUvs[index][periodicAxis] = interpolatedPeriodicCoordinates[index] + periodicOffset
                }
                const storedPcurve = PcurveInterpolation.buildInterpolatedFromSamples(
                    { domain: [seamParameter, seamParameter + FULL_CIRCLE] },
                    interpolationParameters.map((parameter, index) => ({
                        parameter,
                        uv: interpolationUvs[index]
                    }))
                )
                if (!storedPcurve) {
                    continue
                }

                /**
                 * Evaluates pcurve UV.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} Pcurve UV.
                 */
                const evaluatePcurveUv = (parameter) => ProjectedPcurveEvaluation.evaluateUv(storedPcurve, parameter)
                /**
                 * Evaluates surface UV.
                 * @param {number[]} uv Point in the support surface’s UV parameter space.
                 * @returns {number[]} Surface UV.
                 */
                const evaluateSurfaceUv = (uv) => AnalyticGeometry.evaluateSurface(surface, uv).position
                /**
                 * Evaluates pcurve surface point.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} Pcurve surface point.
                 */
                const evaluatePcurveSurfacePoint = (parameter) => evaluateSurfaceUv(evaluatePcurveUv(parameter))
                if (!ClosedCircleSurfaceSegments.#closedCircleIsoPcurveMatchesEdge(circle, seamParameter, evaluatePcurveSurfacePoint, edge, settings)) {
                    continue
                }

                return {
                    evaluatePcurveUv,
                    evaluateSurfaceUv,
                    debugStoredPcurve: storedPcurve
                }
            }
        }

        return null
    }

    /**
     * Resolves possible constant coordinates for a closed isoparametric B-spline rail.
     *
     * A generic surface projection can miss a highly curved boundary iso or cross its periodic seam.
     * The solver still owns the exact face-boundary pcurve, so both explicit domain frontiers remain valid
     * structural candidates. An interior projected iso is retained when its samples are consistent.
     *
     * @param {number[][]} projectedUvs Coarse full-circle surface projections.
     * @param {number} constantAxis Non-periodic UV coordinate index.
     * @param {number[]} constantDomain Non-periodic surface domain.
     * @returns {number[]} Unique candidate constant coordinates.
     * @private
     */
    static #resolveClosedCircleBsplineIsoConstantCandidates(projectedUvs, constantAxis, constantDomain) {
        const candidates = []
        if (projectedUvs.every((uv) => ClosedCircleSurfaceSegments.#isFiniteUvPair(uv))) {
            const constantValues = projectedUvs.map((uv) => uv[constantAxis])
            const constantDomainSpan = Math.abs((constantDomain?.[1] ?? 1) - (constantDomain?.[0] ?? 0))
            const uvTolerance = Math.max(constantDomainSpan * 1e-7, 1e-9)
            if (LongLists.maximum(constantValues) - LongLists.minimum(constantValues) <= uvTolerance) {
                candidates.push(constantValues.reduce((sum, value) => sum + value, 0) / constantValues.length)
            }
        }

        for (const coordinate of constantDomain ?? []) {
            if (Number.isFinite(coordinate) && !candidates.some((candidate) => Math.abs(candidate - coordinate) <= 1e-10)) {
                candidates.push(coordinate)
            }
        }
        return candidates
    }

    /**
     * Unwraps periodic coordinates into the nearest continuous sequence.
     *
     * @param {number[]} coordinates Wrapped coordinates.
     * @param {number} period Period length.
     * @returns {number[]} Continuous coordinate sequence.
     * @private
     */
    static #unwrapPeriodicCoordinateSequence(coordinates, period) {
        const unwrapped = [coordinates[0]]
        for (let index = 1; index < coordinates.length; index += 1) {
            let coordinate = coordinates[index]
            const previous = unwrapped[index - 1]
            while (coordinate - previous > period / 2) {
                coordinate -= period
            }
            while (coordinate - previous < -period / 2) {
                coordinate += period
            }
            unwrapped.push(coordinate)
        }
        return unwrapped
    }

    /**
     * Validates that the reconstructed pcurve stays on the same closed topological circle.
     *
     * @param {object} circle Analytic circle descriptor.
     * @param {number} seamParameter Circle parameter at the seam.
     * @param {(parameter: number) => number[]} evaluateSurfacePoint Surface-point evaluator.
     * @param {object} edge Closed edge descriptor.
     * @param {{linearDeflection?: number, modelPrecision?: number, edgeToleranceById?: Map<number, number>}} settings Meshing settings.
     * @returns {boolean} `true` when the pcurve is a valid circle-boundary representation.
     * @private
     */
    static #closedCircleIsoPcurveMatchesEdge(circle, seamParameter, evaluateSurfacePoint, edge, settings) {
        const edgeTolerance = Number(settings?.edgeToleranceById?.get?.(edge?.id))
        const tolerance = Math.max(
            Number.isFinite(edgeTolerance) ? edgeTolerance : 0,
            Number(settings?.modelPrecision) || 0,
            (Number(settings?.linearDeflection) || 0) * 0.1,
            1e-7
        )

        for (let index = 0; index <= 8; index += 1) {
            const parameter = seamParameter + (FULL_CIRCLE * index) / 8
            if (CircularRailSampling.pointDistance(evaluateSurfacePoint(parameter), AnalyticGeometry.evaluateCirclePoint(circle, parameter)) > tolerance * 1.1) {
                return false
            }
        }
        return true
    }

    /**
     * Reports whether a value is a finite UV pair.
     *
     * @param {number[]} uv Candidate coordinates.
     * @returns {boolean} `true` for two finite coordinates.
     * @private
     */
    static #isFiniteUvPair(uv) {
        return Array.isArray(uv) && uv.length >= 2 && Number.isFinite(uv[0]) && Number.isFinite(uv[1])
    }

    /**
     * Recursively applies pcurve endpoint-UV chord deflection control to one interval.
     *
     * @param {number[]} parameters Sorted output parameters.
     * @param {number} firstParameter Interval start.
     * @param {number} lastParameter Interval end.
     * @param {(parameter: number) => number[]} evaluatePcurveUv Stored pcurve evaluator.
     * @param {(uv: number[]) => number[]} evaluateSurfaceUv Surface evaluator.
     * @param {number} squareDeflection Squared precise edge deflection.
     * @param {number} squareMinimumSize Squared minimum accepted segment length.
     * @param {number} depth Current recursive depth.
     * @returns {void}
     * @private
     */
    static #splitSurfaceUvMidpointDeflectionInterval(
        parameters,
        firstParameter,
        lastParameter,
        evaluatePcurveUv,
        evaluateSurfaceUv,
        squareDeflection,
        squareMinimumSize,
        depth
    ) {
        if (depth > 10 || Math.abs(lastParameter - firstParameter) < 2e-9) {
            return
        }

        const firstUv = evaluatePcurveUv(firstParameter)
        const lastUv = evaluatePcurveUv(lastParameter)
        const firstPoint = evaluateSurfaceUv(firstUv)
        const lastPoint = evaluateSurfaceUv(lastUv)
        if (ClosedCircleSurfaceSegments.#squaredPointDistance(firstPoint, lastPoint) < squareMinimumSize) {
            return
        }

        const midpointUv = [(firstUv[0] + lastUv[0]) * 0.5, (firstUv[1] + lastUv[1]) * 0.5]
        const midpointPoint = evaluateSurfaceUv(midpointUv)
        if (ClosedCircleSurfaceSegments.#squaredPointDistance(firstPoint, midpointPoint) < squareMinimumSize) {
            return
        }
        if (ClosedCircleSurfaceSegments.#squaredPointDistanceToLine(midpointPoint, firstPoint, lastPoint) < squareDeflection) {
            return
        }

        const midpointParameter = (firstParameter + lastParameter) * 0.5
        ClosedCircleSurfaceSegments.#insertSortedUniqueParameter(parameters, midpointParameter)
        ClosedCircleSurfaceSegments.#splitSurfaceUvMidpointDeflectionInterval(
            parameters,
            firstParameter,
            midpointParameter,
            evaluatePcurveUv,
            evaluateSurfaceUv,
            squareDeflection,
            squareMinimumSize,
            depth + 1
        )
        ClosedCircleSurfaceSegments.#splitSurfaceUvMidpointDeflectionInterval(
            parameters,
            midpointParameter,
            lastParameter,
            evaluatePcurveUv,
            evaluateSurfaceUv,
            squareDeflection,
            squareMinimumSize,
            depth + 1
        )
    }

    /**
     * Inserts a finite parameter into an ascending list once.
     *
     * @param {number[]} parameters Sorted parameter list.
     * @param {number} parameter Candidate parameter.
     * @returns {void}
     * @private
     */
    static #insertSortedUniqueParameter(parameters, parameter) {
        let index = 0
        while (index < parameters.length && parameters[index] < parameter - 1e-12) {
            index += 1
        }
        if (index < parameters.length && Math.abs(parameters[index] - parameter) <= 1e-12) {
            return
        }
        parameters.splice(index, 0, parameter)
    }

    /**
     * Computes squared distance between two three-dimensional points.
     *
     * @param {number[]} first First point.
     * @param {number[]} second Second point.
     * @returns {number} Squared distance.
     * @private
     */
    static #squaredPointDistance(first, second) {
        const dx = first[0] - second[0]
        const dy = first[1] - second[1]
        const dz = first[2] - second[2]
        return dx * dx + dy * dy + dz * dz
    }

    /**
     * Computes squared distance from a point to the infinite line through two endpoints.
     *
     * @param {number[]} point Probe point.
     * @param {number[]} first Line start.
     * @param {number[]} last Line end.
     * @returns {number} Squared line distance.
     * @private
     */
    static #squaredPointDistanceToLine(point, first, last) {
        const chord = [last[0] - first[0], last[1] - first[1], last[2] - first[2]]
        const chordSquaredLength = chord[0] * chord[0] + chord[1] * chord[1] + chord[2] * chord[2]
        if (chordSquaredLength <= 1e-18) {
            return ClosedCircleSurfaceSegments.#squaredPointDistance(point, first)
        }

        const offset = [point[0] - first[0], point[1] - first[1], point[2] - first[2]]
        const projectionScale = (offset[0] * chord[0] + offset[1] * chord[1] + offset[2] * chord[2]) / chordSquaredLength
        const dx = offset[0] - chord[0] * projectionScale
        const dy = offset[1] - chord[1] * projectionScale
        const dz = offset[2] - chord[2] * projectionScale
        return dx * dx + dy * dy + dz * dz
    }
}

const FULL_CIRCLE = Math.PI * 2

/** Resolves closed-circle segmentation and samples edge points in parameter order. */
export class ClosedCircleEdgeSampling {
    /**
     * Resolves the curve-level count for one closed circular topological edge.
     *
     * Closed cylinder rails can carry an extra seam split at their topological vertex. The mesher stores that
     * on the shared edge chain, so any co-owning face should reuse it.
     *
     * @param {object|null} edge Circular edge descriptor.
     * @param {number} radius Circular rail radius.
     * @param {{linearDeflection: number, angularDeflection: number, edgeOwnerSamplingInputs?: Map<number, object[]>}} settings Meshing settings.
     * @returns {number} Segment count for the closed ring.
     * @internal
     */
    static resolveEdgeSegmentCount(edge, radius, settings) {
        const overriddenSegmentCount = settings?.edgeSegmentOverrides?.get(edge?.id) ?? 0
        const splitSegments = ClosedCircleEdgeSampling.resolveEdgeParameterSegments(edge, radius, settings)
        if (splitSegments.length === 0) {
            return Math.max(ClosedCircleBudget.resolveSegmentCount(radius, settings), overriddenSegmentCount)
        }

        return Math.max(
            splitSegments.reduce((sum, segment) => sum + segment.segmentCount, 0),
            overriddenSegmentCount
        )
    }

    /**
     * Samples the retained full-circle edge chain when a shared cylinder rail splits at its seam vertex.
     *
     * @param {object} circle Analytic circle descriptor.
     * @param {object|null} edge Circular edge descriptor.
     * @param {{linearDeflection: number, angularDeflection: number, edgeOwnerSamplingInputs?: Map<number, object[]>}} settings Meshing settings.
     * @param {boolean} [duplicateSeam=false] Whether to include the closing point at `2*pi`.
     * @returns {number[][]} Edge points, or an empty array when the regular sampler should be used.
     * @internal
     */
    static sampleOrderedEdgePoints(circle, edge, settings, duplicateSeam = false) {
        if (circle?.type !== 'circle') {
            return []
        }

        const retainedPoints = EdgePointAccess.resolveEdgePointOverride(edge, settings)
        if ((retainedPoints?.length ?? 0) >= 3) {
            const points = retainedPoints.map((point) => point.slice())
            const closesAtSeam = CircularRailSampling.pointDistance(points[0], points[points.length - 1]) <= 1e-9
            if (!duplicateSeam && closesAtSeam) {
                points.pop()
            } else if (duplicateSeam && !closesAtSeam) {
                points.push(points[0].slice())
            }
            return points
        }

        const parameterSegments = ClosedCircleEdgeSampling.resolveEdgeParameterSegments(edge, circle.radius, settings)
        if (parameterSegments.length === 0) {
            return []
        }

        const points = []
        for (let segmentIndex = 0; segmentIndex < parameterSegments.length; segmentIndex += 1) {
            const segment = parameterSegments[segmentIndex]
            const isLastSegment = segmentIndex === parameterSegments.length - 1
            for (let sampleIndex = 0; sampleIndex <= segment.segmentCount; sampleIndex += 1) {
                if (sampleIndex === 0 && points.length > 0) {
                    continue
                }
                if (!duplicateSeam && isLastSegment && sampleIndex === segment.segmentCount) {
                    continue
                }

                const ratio = sampleIndex / segment.segmentCount
                points.push(AnalyticGeometry.evaluateCirclePoint(circle, CircularBoundGeometry.lerp(segment.start, segment.end, ratio)))
            }
        }

        return points
    }

    /**
     * Resolves circle-parameter subarcs for full-circle edges shared by separate-bound cylinders.
     *
     * The mesher keeps the natural circle seam at parameter zero and inserts the topological seam vertex as
     * an additional split point. Each subarc is then divided by the same tangential-deflection budget.
     * Adjacent cap and cone faces reuse that retained edge chain.
     *
     * @param {object|null} edge Circular edge descriptor.
     * @param {number} radius Circular rail radius.
     * @param {{linearDeflection: number, angularDeflection: number, edgeOwnerSamplingInputs?: Map<number, object[]>}} settings Meshing settings.
     * @returns {{start: number, end: number, segmentCount: number}[]} Parameter subarcs, or an empty array for regular circles.
     * @internal
     */
    static resolveEdgeParameterSegments(edge, radius, settings) {
        const circle = AnalyticGeometry.describeCurve(edge?.curve ?? null)
        if (circle?.type !== 'circle' || edge?.curveType !== 'CIRCLE' || CircularRailSampling.pointDistance(edge.start ?? [], edge.end ?? []) > 1e-9) {
            return []
        }
        const split = PeriodicCircleSeam.resolveMissingSeamCuts(edge, circle, settings)
        if (!split) {
            return ClosedCircleSurfaceSegments.resolveBsplineSurfaceCompanionClosedCircleEdgeParameterSegments(edge, circle, radius, settings)
        }
        const limits = [split.first, ...NumericOrder.ascending(split.cuts), split.last]
        return limits.slice(0, -1).map((start, index) => {
            const end = limits[index + 1]
            const [first, last] = PeriodicReplacementRange.copyRange(split.first, split.last, start, end, split.period)
            return { start, end, segmentCount: CircularRailSampling.resolveCurveLevelCircleSegmentCount(radius, last - first, settings) }
        })
    }
}

/** Samples and triangulates trimmed parametric surfaces. */
export class BoundedSurfaceSampling {
    /**
     * Samples STEP `CURVE_BOUNDED_SURFACE` faces using only their boundary curves.
     *
     * Geometric-set curve-bounded surfaces do not carry B-Rep edge sharing or stored pcurves. For
     * singly-periodic analytic supports, the mesher projects the boundary curves into the support UV domain
     * and runs the constrained classifier without interior surface nodes. This keeps boundary
     * sampling independent of the shared-edge data required for ruled strips.
     *
     * @param {object} face Face descriptor.
     * @param {object|null} surface Analytic surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sampled face geometry.
     */
    static sampleCurveBoundedSurfaceFace(face, surface, settings) {
        if (face?.sourceKind !== 'curve_bounded_surface' || !BoundedSurfaceSampling.#canSampleCurveBoundedSurfaceWithBoundaryLoops(surface)) {
            return PlanarGeometry.createEmptySample()
        }
        CompositeWireVertices.restoreWorkingVertices(face, Number(settings.lengthUnitScale) || 1)

        if (surface.type === 'cylinder') {
            // STEP transfer builds an ordinary topological face for this surface too.
            // Shape traversal's physical polygons, rather than a reconstructed classifier
            // loop, determine node allocation, link identities and triangle history.
            return sampleCylinderMultiwireFrontier(face, surface, settings) ?? PlanarGeometry.createEmptySample()
        }
        if (surface.type === 'cone' && face.bounds.length === 1) {
            const wire = AnalyticWireReplay.buildWireReplay(face.bounds[0], surface, settings, face.sameSense)
            if (!wire) {
                return PlanarGeometry.createEmptySample()
            }
            // Wire orientation correction reverses a bounded outer wire before
            // Mesh repair joins its endpoint arrays. Fixing only final triangle
            // winding preserves the wrong shared UV owner and range-splitter metric.
            const repairedFace = PlanarGeometry.signedArea2D(wire.classifierLoop.map((sample) => sample.uv)) < 0
                ? { ...face, bounds: [{ ...face.bounds[0], sameSense: face.bounds[0].sameSense === false }] }
                : face
            return sampleConicalTrimFrontier(repairedFace, surface, settings)
        }

        const loops = (face.bounds ?? []).map((bound) => BoundedSurfaceSampling.#sampleCurveBoundedLoop(bound, surface, settings))
        if (loops.length === 0 || loops.some((loop) => loop.length < 3)) {
            return PlanarGeometry.createEmptySample()
        }

        const outerIndex = Math.max(
            (face.bounds ?? []).findIndex((bound) => bound?.type === 'outer'),
            0
        )
        const outerLoop = PlanarGeometry.orientLoopSamples(loops[outerIndex], 1)
        const referenceU = BoundedSurfaceSampling.#averageLoopU(outerLoop)
        const innerLoops = loops
            .filter((_, index) => index !== outerIndex)
            .map((loop) => PlanarGeometry.orientLoopSamples(BoundedSurfaceSampling.#alignPeriodicLoopU(surface, loop, referenceU), -1))
        const triangulation = BoundedSurfaceSampling.#triangulateCurveBoundedLoops(outerLoop, innerLoops, surface, settings)
        if (triangulation.positions.length === 0 || triangulation.indices.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        const normals = triangulation.positions.map((position) => AnalyticGeometry.evaluateSurface(surface, AnalyticGeometry.projectToSurface(surface, position)).normal)
        return {
            positions: triangulation.positions,
            normals,
            indices: TriangleRefinement.orientStripTrianglesLocally(triangulation.indices, triangulation.positions, normals)
        }
    }

    /**
     * Triangulates curve-bounded classifier loops with a method chosen for their domain shape.
     *
     * @param {{position: number[], uv: number[]}[]} outerLoop Counter-clockwise outer loop.
     * @param {Array<{position: number[], uv: number[]}[]>} innerLoops Clockwise inner loops.
     * @param {object} surface Analytic support surface.
     * @param {{lengthUnitScale?: number}} settings Meshing settings.
     * @returns {{positions: number[][], indices: number[]}} Triangulated classifier domain.
     * @private
     */
    static #triangulateCurveBoundedLoops(outerLoop, innerLoops, surface, settings) {
        if (innerLoops.length > 0 && surface?.type === 'cone') {
            const geometryScale = ConeRangeSplitter.resolveOpenConicalBandGeometryScale(
                surface,
                settings,
                [...outerLoop, ...innerLoops.flat()].map((sample) => sample.uv)
            )
            return PlanarDelaunay.triangulateWithHoles(outerLoop, innerLoops, { geometryScale, replayBoundaryFrontier: true })
        }

        const scaledOuterLoop = BoundedSurfaceSampling.#scaleCurveBoundedTriangulationLoopUvs(outerLoop, surface, settings)
        const scaledInnerLoops = innerLoops.map((loop) => BoundedSurfaceSampling.#scaleCurveBoundedTriangulationLoopUvs(loop, surface, settings))
        return scaledInnerLoops.length === 0
            ? PlanarDelaunay.triangulateLoop(scaledOuterLoop)
            : PlanarLoopTriangulation.triangulateFaceLoops(scaledOuterLoop, scaledInnerLoops)
    }

    /**
     * Scales classifier UVs into the mesher's length basis while preserving emitted 3D vertices.
     *
     * @param {{position: number[], uv: number[]}[]} loop Curve-bounded support-surface loop.
     * @param {object} surface Analytic support surface.
     * @param {{lengthUnitScale?: number}} settings Meshing settings.
     * @returns {{position: number[], uv: number[]}[]} Loop with scaled triangulation UVs.
     * @private
     */
    static #scaleCurveBoundedTriangulationLoopUvs(loop, surface, settings) {
        const lengthScale = Number(settings?.lengthUnitScale) || 1
        if (Math.abs(lengthScale - 1) < 1e-12 || surface?.type === 'sphere' || surface?.type === 'torus') {
            return loop
        }

        return loop.map((sample) => ({
            position: sample.position,
            uv: BoundedSurfaceSampling.#scaleCurveBoundedTriangulationUv(sample.uv, surface, lengthScale)
        }))
    }

    /**
     * Converts one surface UV into the classifier scale for triangulation.
     *
     * @param {number[]} uv Surface parameters in document units.
     * @param {object} surface Analytic support surface.
     * @param {number} lengthScale Document-unit scale relative to millimeters.
     * @returns {number[]} Scaled triangulation UV.
     * @private
     */
    static #scaleCurveBoundedTriangulationUv(uv, surface, lengthScale) {
        if (surface?.type === 'cylinder' || surface?.type === 'cone') {
            return [uv[0], uv[1] * lengthScale]
        }

        return [uv[0] * lengthScale, uv[1] * lengthScale]
    }

    /**
     * Reports whether a curve-bounded surface can use direct boundary-loop triangulation.
     *
     * @param {object|null} surface Analytic surface descriptor.
     * @returns {boolean} `true` when the surface has a stable planar or singly-periodic UV domain.
     * @private
     */
    static #canSampleCurveBoundedSurfaceWithBoundaryLoops(surface) {
        return surface?.type === 'cylinder' || surface?.type === 'cone'
    }

    /**
     * Samples one face bound and attaches continuous UVs from the owning support surface.
     *
     * @param {object} bound Face bound descriptor.
     * @param {object} surface Analytic surface descriptor.
     * @param {object} settings Meshing settings.
     * @returns {{position: number[], uv: number[]}[]} Boundary loop samples.
     * @private
     */
    static #sampleCurveBoundedLoop(bound, surface, settings) {
        const loop = RuledWireLoops.sampleLoop(bound, surface, settings)
        const uvs = PeriodicUv.unwrapLoopUvs(surface, loop)
        return loop.map((sample, index) => ({
            position: sample.position,
            uv: uvs[index]
        }))
    }

    /**
     * Aligns an inner loop to the same periodic U branch as its outer loop.
     *
     * @param {object} surface Analytic surface descriptor.
     * @param {{position: number[], uv: number[]}[]} loop Boundary loop samples.
     * @param {number} referenceU Outer-loop average U coordinate.
     * @returns {{position: number[], uv: number[]}[]} Aligned loop samples.
     * @private
     */
    static #alignPeriodicLoopU(surface, loop, referenceU) {
        if (surface?.type !== 'cylinder' && surface?.type !== 'cone') {
            return loop
        }

        const period = Math.PI * 2
        const offset = Math.round((referenceU - BoundedSurfaceSampling.#averageLoopU(loop)) / period) * period
        if (Math.abs(offset) < 1e-12) {
            return loop
        }

        return loop.map((sample) => ({
            ...sample,
            uv: [sample.uv[0] + offset, sample.uv[1]]
        }))
    }

    /**
     * Computes the average U coordinate for one loop.
     *
     * @param {{uv: number[]}[]} loop Boundary loop samples.
     * @returns {number} Average U coordinate.
     * @private
     */
    static #averageLoopU(loop) {
        if ((loop?.length ?? 0) === 0) {
            return 0
        }

        return loop.reduce((sum, sample) => sum + sample.uv[0], 0) / loop.length
    }
}

/**
 * Resolves edge tolerance for a straight edge projected onto a planar support.
 *
 * STEP faceted loops can be slightly nonplanar. Edge validation measures the
 * difference between the 3D line and its planar pcurve and retains `maxDistance * 1.00001`.
 * plane projection normalizes the projected 2D direction while retaining the 3D arc-length range;
 * a tilted line therefore also has a tangential endpoint discrepancy. Edge validation checks its 23-point
 * parameter lattice, retaining the floating-point maximum. Shape bounding box expansion keeps this tolerance
 * for POLY_LOOPs.
 *
 * @param {object} edge Straight topological edge.
 * @param {object} surface Planar support descriptor.
 * @param {{workingLengthScale?: number, polylineCurveForward?: boolean}} [options={}] Curve placement and direction.
 * @returns {number} Projection tolerance in source units, or zero for unsupported geometry.
 */
export function resolvePlanarLineEdgeBoundingGap(edge, surface, options = {}) {
    if (edge?.curveType !== 'LINE' || surface?.type !== 'plane') {
        return 0
    }
    const scale = Math.max(Math.abs(Number(options.workingLengthScale) || 1), 1e-12)
    const previous = PlanarToleranceCache.readTransferredTolerance(edge, surface, options, scale, true)
    if (previous !== null) {
        return previous
    }
    const workingSurface = { ...surface, origin: surface.origin.map((component) => component * scale) }
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    if (curve?.type === 'line') {
        // STEP edge transfer retains the supplied 3D line independently of its
        // topological vertices. Only POLY_LOOP transfer constructs a new chord.
        const settings = { ...options, lengthUnitScale: scale }
        const pcurve = PlanarAnalyticPcurve.buildPlanarAnalyticPcurve(curve, surface, settings)
        if (!pcurve) {
            return 0
        }
        const transfer = transferParametricEdge(edge, settings, curve)
        const tolerance = measurePlanarLineTolerance(transfer.curve, workingSurface, pcurve, transfer.range[0], transfer.range[1]) / scale
        if (pcurve.type === 'line' && transfer.range.every(Number.isFinite)) {
            PlanarToleranceCache.retainTransferredTolerance(edge, surface, options, scale, tolerance, true)
        }
        return tolerance
    }
    const curveForward = options.polylineCurveForward ?? edge.curveMatchesEdgeOrientation
    const sourceEndpoints = curveForward === false ? [edge.end, edge.start] : [edge.start, edge.end]
    if (sourceEndpoints.some((point) => !Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite))) {
        return 0
    }
    const endpoints = sourceEndpoints.map((point) => point.map((component) => component * scale))
    const projectedUvs = endpoints.map((point) => projectPlanarPoint(workingSurface, point))
    const delta = endpoints[0].map((component, axis) => endpoints[1][axis] - component)
    const length = Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2])
    const uvDelta = projectedUvs[0].map((component, axis) => projectedUvs[1][axis] - component)
    const projectedLength = Math.sqrt(uvDelta[0] * uvDelta[0] + uvDelta[1] * uvDelta[1])
    if (!(projectedLength > 0)) {
        return 0
    }
    const direction = delta.map((component) => component / length)
    const pcurveDirection = uvDelta.map((component) => component / projectedLength)
    const line = { origin: endpoints[0], direction }
    const pcurve = { origin: projectedUvs[0], direction: pcurveDirection }
    return measurePlanarLineTolerance(line, workingSurface, pcurve, 0, length) / scale
}

/**
 * Projects a point using the plane's working transform and its operation order.
 *
 * Placement assignment rotates the negated plane origin into the translation before transforming
 * the point. Subtracting the origin first changes validation gaps at working-unit precision.
 * @param {object} surface Working planar frame.
 * @param {number[]} point Working point.
 * @returns {number[]} Plane parameters.
 * @private
 */
function projectPlanarPoint(surface, point) {
    return [surface.xAxis, surface.yAxis].map((axis) => {
        const translation = -surface.origin[0] * axis[0] - surface.origin[1] * axis[1] - surface.origin[2] * axis[2]
        return axis[0] * point[0] + axis[1] * point[1] + axis[2] * point[2] + translation
    })
}
