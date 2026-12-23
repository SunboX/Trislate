import { TransferredEdgeRange } from '../../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { LiftedBsplinePcurve } from '../../../../brep/pcurves/lifted-bspline-pcurve.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepEdgeParameters } from '../../../../brep/transfer/edge-parameter.mjs'
import { StoredPcurveGeometry } from './geometry.mjs'
import { PcurveCache } from '../../bspline/projected-pcurves/cache/pcurve.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { SurfaceDerivatives } from '../../bspline/projected-pcurves/derivative-state.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { findClosestBsplineParameter } from '../../bspline/segment-sampling.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../periodic/analytic-edge-domain.mjs'

/** Resolves curve and pcurve domains using edge sense and same-range rules. */
export class StoredPcurveParameters {
    static #UV_COINCIDENCE_TOLERANCE = 1e-9
    static #POINT_COINCIDENCE_TOLERANCE = 1e-7

    /**
     * Chooses the pcurve parameter direction that agrees with the oriented edge endpoints.
     *
     * @param {object} edge Edge descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {object} pcurve 2D pcurve descriptor.
     * @param {object} settings Meshing settings.
     * @returns {number[]|null} Two pcurve parameters in oriented edge order.
     * @internal
     */
    static resolvePcurveDomainInEdgeOrder(edge, surface, pcurve, settings) {
        const domain = pcurve.domain
        if (!Array.isArray(domain) || domain.length < 2 || !Number.isFinite(domain[0]) || !Number.isFinite(domain[1])) {
            return null
        }

        const startUv = StoredPcurveGeometry.evaluatePcurve2d(pcurve, domain[0])
        const endUv = StoredPcurveGeometry.evaluatePcurve2d(pcurve, domain[1])
        if (!StoredPcurveGeometry.isFiniteUv(startUv) || !StoredPcurveGeometry.isFiniteUv(endUv)) {
            return null
        }

        const startPoint = AnalyticGeometry.evaluateSurface(surface, startUv).position
        const endPoint = AnalyticGeometry.evaluateSurface(surface, endUv).position
        const forwardScore = CircularRailSampling.pointDistance(startPoint, edge.start) + CircularRailSampling.pointDistance(endPoint, edge.end)
        const reverseScore = CircularRailSampling.pointDistance(startPoint, edge.end) + CircularRailSampling.pointDistance(endPoint, edge.start)
        const bestScore = Math.min(forwardScore, reverseScore)
        // Edge projection projects 3D curve endpoints onto the lifted pcurve before
        // Pcurve validation applies read precision. A source-endpoint distance gate here
        // would reject trim ranges that successfully projects and retains.
        if (!Number.isFinite(bestScore)) {
            return null
        }

        // Both ends of a closed edge are one point, so the distances are equal. Its pcurve shares the parameters of the 3D curve.
        const isReversed = forwardScore === reverseScore ? edge.curveMatchesEdgeOrientation === false : forwardScore > reverseScore
        return isReversed ? [domain[1], domain[0]] : domain.slice()
    }

    /**
     * Resolves the 3D curve parameter domain in oriented edge order.
     *
     * @param {object} edge Edge descriptor.
     * @param {object} curve 3D curve descriptor.
     * @param {object} settings Active length and parameter context.
     * @returns {number[]|null} Start and end curve parameters.
     * @internal
     */
    static resolveEdgeCurveDomainInEdgeOrder(edge, curve, settings) {
        const retainedRange = TransferredEdgeRange.resolveEdgeParameterRange(edge)
        if (retainedRange) {
            return retainedRange
        }
        if (curve?.type === 'circle' || curve?.type === 'ellipse') {
            const domain = resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
            return domain && (edge.curveMatchesEdgeOrientation === false ? domain.slice().reverse() : domain)
        }
        const startParameter =
            curve?.type === 'bspline_curve'
                ? (StepEdgeParameters.projectStepBsplineEdgeParameter(curve, edge?.start ?? [], settings) ??
                  findClosestBsplineParameter(curve, edge?.start ?? []))
                : CurveGeometry.findClosestParameter(curve, edge?.start ?? [])
        const endParameter =
            curve?.type === 'bspline_curve'
                ? (StepEdgeParameters.projectStepBsplineEdgeParameter(curve, edge?.end ?? [], settings) ??
                  findClosestBsplineParameter(curve, edge?.end ?? []))
                : CurveGeometry.findClosestParameter(curve, edge?.end ?? [])
        if (!Number.isFinite(startParameter) || !Number.isFinite(endParameter) || Math.abs(endParameter - startParameter) <= 1e-12) {
            return null
        }

        return [startParameter, endParameter]
    }

    /**
     * Applies the pcurve range correction performed before same-parameter validation.
     *
     * edge projection projects the two 3D edge endpoints onto the raw curve-on-surface.
     * curve range alignment then segments that pcurve interval and reparameterizes it to the 3D edge
     * range. The retained representation must use that same segmentation before adaptor evaluation.
     *
     * @param {object} edge Source edge occurrence. Its mutable identity does not establish the projection.
     * @param {object} surface Owner surface descriptor.
     * @param {object} pcurve Described raw pcurve.
     * @param {object} curve Described 3D edge curve.
     * @param {number[]} rawPcurveDomain Raw pcurve parameters in oriented edge order.
     * @param {number[]} curveDomain 3D curve parameters in oriented edge order.
     * @param {object} [settings={}] Working length context.
     * @param {object|null} [check=null] Optional private pcurve validation trial receiving the transferred limits.
     * @param {object|null} [record=null] STEP record whose unmodified description is pcurve. It only shortens the lookup.
     * @returns {number[]} Same-range pcurve domain in oriented edge order.
     * @internal
     */
    static resolveMatchingDomainPcurveDomain(edge, surface, pcurve, curve, rawPcurveDomain, curveDomain, settings = {}, check = null, record = null) {
        if (pcurve?.type !== 'bspline_curve') {
            return rawPcurveDomain
        }
        const scale = surface.type === 'bspline_surface' ? Number(settings.lengthUnitScale) || 1 : 1
        const precision = (Number(settings.modelPrecision) || 1e-7 / scale) * scale
        return PcurveCache.resolveStoredPcurveRange(
            curve, surface, StoredPcurveGeometry.retainedDescription(record) ?? pcurve, rawPcurveDomain, curveDomain, scale, precision,
            () => StoredPcurveParameters.#projectMatchingDomainPcurveDomain(surface, pcurve, curve, rawPcurveDomain, curveDomain, scale, precision),
            check
        )
    }

    /**
     * Projects both 3D curve endpoints onto the lifted 2D curve in working units.
     * @param {object} surface Support surface descriptor for this operation with `controlPoints`.
     * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates.
     * @param {unknown[]} curve Curve descriptor with the parameterization used by this operation.
     * @param {number[]} rawPcurveDomain Raw pcurve domain used by the operation.
     * @param {number[]} curveDomain Curve domain used by the operation.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @param {number} precision Threshold in the current coordinate space.
     * @returns {number[]} Value produced by the current same range pcurve domain.
     */
    static #projectMatchingDomainPcurveDomain(surface, pcurve, curve, rawPcurveDomain, curveDomain, scale, precision) {
        const workingSurface =
            scale === 1
                ? surface
                : {
                      ...surface,
                      controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * scale)))
                  }
        // Pcurve projection setup evaluates the transferred 3D curve against
        // the transferred surface. Analytic supports carry length in their origin
        // and radii even though their angular parameters remain dimensionless.
        const workingCurve =
            scale === 1
                ? curve
                : {
                      ...curve,
                      ...(curve.controlPoints
                          ? { controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
                          : {}),
                      ...(curve.origin ? { origin: curve.origin.map((value) => value * scale) } : {}),
                      ...(curve.direction ? { direction: curve.direction.map((value) => value * scale) } : {}),
                      ...Object.fromEntries(
                          ['radius', 'majorRadius', 'minorRadius', 'focalLength']
                              .filter((key) => Number.isFinite(curve[key]))
                              .map((key) => [key, curve[key] * scale])
                      )
                  }
        let evaluationCurve
        let projectEndpoint
        const projectedDomain = withBsplineSurfaceEvaluationContext(workingSurface, () =>
            [0, 1].map((index) => {
                const targetPoint =
                    workingCurve.type === 'bspline_curve'
                        ? BsplineCurve.evaluateParametricPosition(workingCurve, curveDomain[index])
                        : CurveGeometry.evaluatePoint(workingCurve, curveDomain[index])
                if (!StoredPcurveGeometry.isFinitePoint(targetPoint, 3) || !Number.isFinite(rawPcurveDomain[index])) {
                    return NaN
                }
                if (evaluationCurve === undefined) {
                    evaluationCurve = StoredPcurveGeometry.createBsplinePcurveEvaluationDescriptor(pcurve)
                    projectEndpoint = LiftedBsplinePcurve.createPcurveProjector(evaluationCurve, workingSurface, precision)
                }
                return StoredPcurveParameters.#projectPointToStoredPcurveParameter(
                    workingSurface,
                    evaluationCurve,
                    targetPoint,
                    rawPcurveDomain[index],
                    projectEndpoint,
                    pcurve
                )
            })
        )
        // The two ends of a closed edge are one point. When the pcurve starts and ends on opposite sides of a seam, both
        // projections find the same end of the lifted curve. The edge then runs along the whole pcurve.
        const isCollapsed = Math.abs(projectedDomain[1] - projectedDomain[0]) <= StoredPcurveParameters.#UV_COINCIDENCE_TOLERANCE
        if (isCollapsed || projectedDomain.some((parameter) => !Number.isFinite(parameter))) {
            return rawPcurveDomain
        }

        const needsMatchingDomain = projectedDomain.some(
            (parameter, index) => Math.abs(parameter - rawPcurveDomain[index]) > StoredPcurveParameters.#UV_COINCIDENCE_TOLERANCE
        )
        return needsMatchingDomain ? projectedDomain : rawPcurveDomain.slice()
    }

    /**
     * Projects one 3D endpoint onto a B-spline pcurve lifted through its owner surface.
     *
     * Point-to-curve distance extrema solves the stationary point of squared distance. The same projected
     * Newton equation converges from the corresponding pcurve endpoint while retaining the solver’s
     * endpoint-coincidenceTolerance shortcut and bounded parameter domain.
     *
     * @param {object} surface Owner surface descriptor.
     * @param {object} pcurve Independent B-spline evaluation basis.
     * @param {number[]} targetPoint 3D edge endpoint.
     * @param {number} seedParameter Matching raw pcurve endpoint parameter.
     * @param {(function(number[]): {parameter: number}|null)|null} projectEndpoint Lifted-curve extrema search shared by both
     *     endpoints of this edge, or null for other geometry.
     * @param {object} sourcePcurve Source pcurve retaining its original trim domain.
     * @returns {number} Closest ordered pcurve parameter.
     * @private
     */
    static #projectPointToStoredPcurveParameter(surface, pcurve, targetPoint, seedParameter, projectEndpoint, sourcePcurve) {
        const extremum = projectEndpoint?.(targetPoint)
        if (extremum) {
            return extremum.parameter
        }

        const minimumParameter = Math.min(sourcePcurve.domain[0], sourcePcurve.domain[1])
        const maximumParameter = Math.max(sourcePcurve.domain[0], sourcePcurve.domain[1])
        const seedState = StoredPcurveParameters.#evaluateStoredPcurveProjectionState(surface, pcurve, seedParameter)
        if (!seedState || CircularRailSampling.pointDistance(seedState.point, targetPoint) <= StoredPcurveParameters.#POINT_COINCIDENCE_TOLERANCE) {
            return seedParameter
        }

        let parameter = seedParameter
        const seedDistance = CircularRailSampling.pointDistance(seedState.point, targetPoint)
        let resolvedDistance = seedDistance
        for (let iteration = 0; iteration < 12; iteration += 1) {
            const state = StoredPcurveParameters.#evaluateStoredPcurveProjectionState(surface, pcurve, parameter)
            if (!state) {
                break
            }

            const residual = StoredPcurveParameters.#subtractPoint(state.point, targetPoint)
            const gradient = StoredPcurveParameters.#dotPoint(residual, state.firstDerivative)
            const hessian = StoredPcurveParameters.#dotPoint(state.firstDerivative, state.firstDerivative) + StoredPcurveParameters.#dotPoint(residual, state.secondDerivative)
            if (!Number.isFinite(gradient) || !Number.isFinite(hessian) || Math.abs(hessian) <= 1e-18) {
                break
            }

            const candidate = Math.max(minimumParameter, Math.min(maximumParameter, parameter - gradient / hessian))
            const candidateState = StoredPcurveParameters.#evaluateStoredPcurveProjectionState(surface, pcurve, candidate)
            if (!candidateState) {
                break
            }
            resolvedDistance = CircularRailSampling.pointDistance(candidateState.point, targetPoint)
            if (Math.abs(candidate - parameter) <= 1e-14 * Math.max(1, Math.abs(parameter))) {
                parameter = candidate
                break
            }
            parameter = candidate
        }

        return resolvedDistance <= seedDistance + StoredPcurveParameters.#POINT_COINCIDENCE_TOLERANCE ? parameter : seedParameter
    }

    /**
     * Evaluates the lifted pcurve point and its first two parameter derivatives.
     *
     * @param {object} surface Owner surface descriptor.
     * @param {object} pcurve Described B-spline pcurve.
     * @param {number} parameter Pcurve parameter.
     * @returns {{point: number[], firstDerivative: number[], secondDerivative: number[]}|null} Projection state.
     * @private
     */
    static #evaluateStoredPcurveProjectionState(surface, pcurve, parameter) {
        const [uvPoint, uvFirst, uvSecond] = BsplineCurve.evaluateDerivatives(pcurve, parameter, 2)
        const surfaceState = SurfaceDerivatives.evaluateSurface(surface, uvPoint.slice(0, 2), 2)
        if (
            !StoredPcurveGeometry.isFinitePoint(surfaceState?.point, 3) ||
            !StoredPcurveGeometry.isFinitePoint(uvFirst, 2) ||
            !StoredPcurveGeometry.isFinitePoint(uvSecond, 2) ||
            !StoredPcurveGeometry.isFinitePoint(surfaceState?.firstU, 3) ||
            !StoredPcurveGeometry.isFinitePoint(surfaceState?.firstV, 3)
        ) {
            return null
        }

        const firstDerivative = StoredPcurveParameters.#addPoints(StoredPcurveParameters.#scalePoint(surfaceState.firstU, uvFirst[0]), StoredPcurveParameters.#scalePoint(surfaceState.firstV, uvFirst[1]))
        const secondDerivative = StoredPcurveParameters.#addPoints(
            StoredPcurveParameters.#scalePoint(surfaceState.secondU, uvFirst[0] ** 2),
            StoredPcurveParameters.#scalePoint(surfaceState.secondUV, 2 * uvFirst[0] * uvFirst[1]),
            StoredPcurveParameters.#scalePoint(surfaceState.secondV, uvFirst[1] ** 2),
            StoredPcurveParameters.#scalePoint(surfaceState.firstU, uvSecond[0]),
            StoredPcurveParameters.#scalePoint(surfaceState.firstV, uvSecond[1])
        )
        return {
            point: surfaceState.point,
            firstDerivative,
            secondDerivative
        }
    }

    /**
     * Adds same-sized numeric point vectors.
     *
     * @param {...number[]} points Point vectors.
     * @returns {number[]} Sum vector.
     * @private
     */
    static #addPoints(...points) {
        return points[0].map((unusedValue, index) => points.reduce((sum, point) => sum + point[index], 0))
    }

    /**
     * Subtracts one point vector from another.
     *
     * @param {number[]} first Left operand.
     * @param {number[]} second Right operand.
     * @returns {number[]} Difference vector.
     * @private
     */
    static #subtractPoint(first, second) {
        return first.map((value, index) => value - second[index])
    }

    /**
     * Scales one point vector.
     *
     * @param {number[]} point Point vector.
     * @param {number} scale Scale factor.
     * @returns {number[]} Scaled vector.
     * @private
     */
    static #scalePoint(point, scale) {
        return point.map((value) => value * scale)
    }

    /**
     * Computes a point-vector dot product.
     *
     * @param {number[]} first Left operand.
     * @param {number[]} second Right operand.
     * @returns {number} Dot product.
     * @private
     */
    static #dotPoint(first, second) {
        return first.reduce((sum, value, index) => sum + value * second[index], 0)
    }
}
