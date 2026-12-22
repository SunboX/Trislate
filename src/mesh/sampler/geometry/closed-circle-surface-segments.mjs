import { ClosedCircleBudget } from './closed-circle-meshing-budget.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineIsoProjection } from '../../../brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import { PcurveInterpolation } from '../bspline/projected-pcurves/pcurve-interpolation.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'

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
            if (Math.max(...constantValues) - Math.min(...constantValues) <= uvTolerance) {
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
