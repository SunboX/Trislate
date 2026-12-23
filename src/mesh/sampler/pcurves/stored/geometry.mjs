import { StepBsplineGeometry } from '../../../../brep/surfaces/bspline/curves/step-curves.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepGeometryScope } from '../../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../../brep/transfer/step-meshing-scope.mjs'
import { TransferredEdgeRange } from '../../../../brep/transfer/edge-ranges.mjs'
import { LiftedBsplinePcurve } from '../../../../brep/pcurves/lifted-pcurves.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { StepEdgeParameters } from '../../../../brep/transfer/edge-parameter.mjs'
import { PcurveCache } from '../../bspline/projected-pcurves/cache/pcurve.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { SurfaceDerivatives } from '../../bspline/projected-pcurves/derivative-state.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { findClosestBsplineParameter } from '../../bspline/segment-sampling.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../periodic/wire-domain.mjs'

/** Reads and evaluates retained pcurve geometry in its owning support. */
export class StoredPcurveGeometry {
    static #bsplinePcurveEvaluationDescriptors = new WeakMap()

    /**
     * Describes a STEP 2D pcurve entity.
     *
     * @param {object|null} curveEntity STEP curve entity.
     * @returns {object|null} Pcurve descriptor.
     */
    static describePcurve2d(curveEntity) {
        if (curveEntity?.name === 'POLYLINE') {
            return StepBsplineGeometry.describeStepPolyline(curveEntity, 2)
        }
        if (curveEntity?.name === 'TRIMMED_CURVE') {
            const basisCurve = StoredPcurveGeometry.describePcurve2d(curveEntity.linkedArgs?.[1] ?? null)
            if (!basisCurve) {
                return null
            }

            // 2D trimmed curve construction returns a B-spline basis directly, before inspecting
            // trim parameters or the STEP sense_agreement flag. Its source direction remains authoritative.
            if (basisCurve.type === 'bspline_curve') {
                return basisCurve
            }

            const first = StoredPcurveGeometry.#resolveTrimParameterValue(curveEntity.linkedArgs?.[2], basisCurve.domain?.[0])
            const last = StoredPcurveGeometry.#resolveTrimParameterValue(curveEntity.linkedArgs?.[3], basisCurve.domain?.[1])
            if (!Number.isFinite(first) || !Number.isFinite(last) || Math.abs(first - last) <= 1e-12) {
                return basisCurve
            }

            return {
                ...basisCurve,
                domain: StoredPcurveGeometry.#tokenToBoolean(curveEntity.linkedArgs?.[4]) ? [first, last] : [last, first]
            }
        }

        const bspline = StoredPcurveGeometry.#describeBsplinePcurve2d(curveEntity)
        if (bspline) {
            return bspline
        }

        if (curveEntity?.name === 'LINE') {
            const vector = curveEntity.linkedArgs?.[2]
            const direction = StoredPcurveGeometry.#direction2d(vector?.linkedArgs?.[1], [1, 0])
            const magnitude = Number(vector?.linkedArgs?.[2]) || 1
            return {
                type: 'line',
                origin: StoredPcurveGeometry.#point2d(curveEntity.linkedArgs?.[1]),
                direction: [direction[0] * magnitude, direction[1] * magnitude],
                domain: [0, 1]
            }
        }

        if (curveEntity?.name === 'CIRCLE') {
            return {
                type: 'circle',
                ...StoredPcurveGeometry.#axisPlacement2d(curveEntity.linkedArgs?.[1]),
                radius: Number(curveEntity.linkedArgs?.[2]) || 0,
                domain: [0, Math.PI * 2]
            }
        }

        if (curveEntity?.name === 'ELLIPSE') {
            return {
                type: 'ellipse',
                ...StoredPcurveGeometry.#axisPlacement2d(curveEntity.linkedArgs?.[1]),
                majorRadius: Number(curveEntity.linkedArgs?.[2]) || 0,
                minorRadius: Number(curveEntity.linkedArgs?.[3]) || 0,
                domain: [0, Math.PI * 2]
            }
        }

        return null
    }

    /**
     * Describes a supplied pcurve once per linked STEP record, as topology transfer context keeps one converted
     * 2D curve per record. The description identifies the pcurve in lookups and stays private to them:
     * callers of `describePcurve2d` own and may change their copies.
     * @param {object|null} curveEntity STEP 2D curve record.
     * @returns {object|null} Read-only description, or null for a record the active STEP transfer does not own.
     */
    static retainedDescription(curveEntity) {
        if (!curveEntity || typeof curveEntity !== 'object') {
            return null
        }
        const description = StepGeometryScope.resolveDescriptor('pcurve', curveEntity, StoredPcurveGeometry.describePcurve2d)
        return description && StepMeshingScope.getUnobservedGeometryState(description) ? description : null
    }

    /**
     * Evaluates one described 2D pcurve.
     *
     * @param {object} curve Pcurve descriptor.
     * @param {number} parameter Curve parameter.
     * @returns {number[]} UV coordinate.
     * @internal
     */
    static evaluatePcurve2d(curve, parameter) {
        switch (curve?.type) {
            case 'bspline_curve':
                return StoredPcurveGeometry.#evaluateBsplinePcurve2d(curve, parameter)
            case 'line':
                return [curve.origin[0] + curve.direction[0] * parameter, curve.origin[1] + curve.direction[1] * parameter]
            case 'circle':
                return [
                    curve.origin[0] + (curve.xAxis[0] * Math.cos(parameter) + curve.yAxis[0] * Math.sin(parameter)) * curve.radius,
                    curve.origin[1] + (curve.xAxis[1] * Math.cos(parameter) + curve.yAxis[1] * Math.sin(parameter)) * curve.radius
                ]
            case 'ellipse':
                return [
                    curve.origin[0] +
                        curve.xAxis[0] * Math.cos(parameter) * curve.majorRadius +
                        curve.yAxis[0] * Math.sin(parameter) * curve.minorRadius,
                    curve.origin[1] +
                        curve.xAxis[1] * Math.cos(parameter) * curve.majorRadius +
                        curve.yAxis[1] * Math.sin(parameter) * curve.minorRadius
                ]
            default:
                return [NaN, NaN]
        }
    }

    /**
     * Builds and caches the three-dimensional descriptor used to evaluate a two-dimensional pcurve.
     *
     * @param {object} curve B-spline pcurve descriptor.
     * @returns {object} Shared B-spline evaluation descriptor.
     * @internal
     */
    static resolveBsplinePcurveEvaluationDescriptor(curve) {
        let evaluationCurve = StoredPcurveGeometry.#bsplinePcurveEvaluationDescriptors.get(curve)
        if (!evaluationCurve) {
            evaluationCurve = StoredPcurveGeometry.createBsplinePcurveEvaluationDescriptor(curve)
            StoredPcurveGeometry.#bsplinePcurveEvaluationDescriptors.set(curve, evaluationCurve)
        }
        return evaluationCurve
    }

    /**
     * Creates the independent 2D curve evaluator basis used to project both ends of one edge.
     * @param {object} curve Current raw B-spline pcurve.
     * @returns {object} Evaluation basis in the pcurve's intrinsic knot domain.
     */
    static createBsplinePcurveEvaluationDescriptor(curve) {
        const firstKnot = curve.knotVector?.[curve.degree]
        const lastKnot = curve.knotVector?.[curve.knotVector.length - curve.degree - 1]
        return {
            type: 'bspline_curve',
            degree: curve.degree,
            controlPoints: curve.controlPoints.map((point) => [point[0], point[1], 0]),
            knotVector: curve.knotVector,
            weights: curve.weights,
            // A reversed STEP TRIMMED_CURVE reverses traversal, not the intrinsic B-spline knot domain.
            // Keep evaluation clamping ascending while the caller retains the oriented trim endpoints.
            domain: [Math.min(firstKnot, lastKnot), Math.max(firstKnot, lastKnot)]
        }
    }

    /**
     * Clamps a number to the unit interval.
     *
     * @param {number} value Source value.
     * @returns {number} Clamped value.
     * @internal
     */
    static clampUnit(value) {
        if (!Number.isFinite(value)) {
            return NaN
        }
        return Math.min(Math.max(value, 0), 1)
    }

    /**
     * Reports whether a UV coordinate is finite.
     *
     * @param {number[]} uv Candidate UV.
     * @returns {boolean} Whether both coordinates are finite.
     * @internal
     */
    static isFiniteUv(uv) {
        return Array.isArray(uv) && uv.length >= 2 && Number.isFinite(uv[0]) && Number.isFinite(uv[1])
    }

    /**
     * Reports whether a point-like numeric array has the requested finite coordinate count.
     *
     * @param {number[]} point Candidate point.
     * @param {number} size Required coordinate count.
     * @returns {boolean} Whether all requested coordinates are finite.
     * @internal
     */
    static isFinitePoint(point, size) {
        if (!Array.isArray(point) || point.length < size) {
            return false
        }

        for (let index = 0; index < size; index += 1) {
            if (!Number.isFinite(point[index])) {
                return false
            }
        }
        return true
    }

    /**
     * Describes a STEP B-spline pcurve with arbitrary two-dimensional control points.
     *
     * @param {object|null} curveEntity STEP curve entity.
     * @returns {object|null} B-spline pcurve descriptor.
     * @private
     */
    static #describeBsplinePcurve2d(curveEntity) {
        const bsplinePart = StepBsplineGeometry.getLinkedComplexPart(curveEntity, 'B_SPLINE_CURVE')
        const knotPart = StepBsplineGeometry.getLinkedComplexPart(curveEntity, 'B_SPLINE_CURVE_WITH_KNOTS')
        const rationalPart = StepBsplineGeometry.getLinkedComplexPart(curveEntity, 'RATIONAL_B_SPLINE_CURVE')
        const quasiUniformPart = StepBsplineGeometry.getLinkedComplexPart(curveEntity, 'QUASI_UNIFORM_CURVE')
        const sourcePart =
            bsplinePart ??
            (curveEntity?.name === 'B_SPLINE_CURVE_WITH_KNOTS' || curveEntity?.name === 'QUASI_UNIFORM_CURVE' ? curveEntity : null)
        const sourceKnots = knotPart ?? (curveEntity?.name === 'B_SPLINE_CURVE_WITH_KNOTS' ? curveEntity : null)
        if (!sourcePart) {
            return null
        }

        const degree = Number(bsplinePart ? sourcePart.linkedArgs?.[0] : sourcePart.linkedArgs?.[1]) || 0
        const controlPointValues = bsplinePart ? sourcePart.linkedArgs?.[1] : sourcePart.linkedArgs?.[2]
        if (!Array.isArray(controlPointValues)) {
            return null
        }

        const controlPoints = controlPointValues.map((point) => StoredPcurveGeometry.#point2d(point))
        const knotVector = sourceKnots
            ? StepBsplineGeometry.expandKnotVector(
                  bsplinePart ? sourceKnots.linkedArgs?.[0] : sourceKnots.linkedArgs?.[6],
                  bsplinePart ? sourceKnots.linkedArgs?.[1] : sourceKnots.linkedArgs?.[7]
              )
            : StoredPcurveGeometry.#buildQuasiUniformKnotVector(degree, controlPoints.length, quasiUniformPart ?? sourcePart)
        if (degree <= 0 || controlPoints.length === 0 || knotVector.length === 0) {
            return null
        }

        const weights = Array.isArray(rationalPart?.linkedArgs?.[0]) ? rationalPart.linkedArgs[0].map((value) => Number(value) || 1) : null
        return {
            type: 'bspline_curve',
            degree,
            controlPoints,
            knotVector,
            weights: weights && weights.length === controlPoints.length ? weights : null,
            domain: [knotVector[degree] ?? 0, knotVector[knotVector.length - degree - 1] ?? 0]
        }
    }

    /**
     * Evaluates one 2D B-spline pcurve.
     *
     * @param {object} curve B-spline pcurve descriptor.
     * @param {number} parameter Curve parameter.
     * @returns {number[]} UV coordinate.
     * @private
     */
    static #evaluateBsplinePcurve2d(curve, parameter) {
        const evaluationCurve = StoredPcurveGeometry.resolveBsplinePcurveEvaluationDescriptor(curve)
        const point = BsplineCurve.evaluatePoint(evaluationCurve, parameter)
        return point.slice(0, 2)
    }

    /**
     * Builds the clamped quasi-uniform knot vector implied by STEP `QUASI_UNIFORM_CURVE`.
     *
     * @param {number} degree Spline degree.
     * @param {number} controlPointCount Control point count.
     * @param {object|null} sourceEntity STEP source entity.
     * @returns {number[]} Expanded knot vector.
     * @private
     */
    static #buildQuasiUniformKnotVector(degree, controlPointCount, sourceEntity) {
        if (sourceEntity?.name !== 'QUASI_UNIFORM_CURVE' || degree <= 0 || controlPointCount <= degree) {
            return []
        }

        const spanCount = controlPointCount - degree
        const knotVector = []
        for (let repeatIndex = 0; repeatIndex <= degree; repeatIndex += 1) {
            knotVector.push(0)
        }
        for (let knotValue = 1; knotValue < spanCount; knotValue += 1) {
            knotVector.push(knotValue)
        }
        for (let repeatIndex = 0; repeatIndex <= degree; repeatIndex += 1) {
            knotVector.push(spanCount)
        }
        return knotVector
    }

    /**
     * Reads a STEP 2D cartesian point.
     *
     * @param {object|null} point STEP point entity.
     * @returns {number[]} 2D coordinate.
     * @private
     */
    static #point2d(point) {
        const values = point?.linkedArgs?.[1] ?? [0, 0]
        return [Number(values[0]) || 0, Number(values[1]) || 0]
    }

    /**
     * Reads and normalizes a STEP 2D direction.
     *
     * @param {object|null} direction STEP direction entity.
     * @param {number[]} fallback Fallback direction.
     * @returns {number[]} Unit direction.
     * @private
     */
    static #direction2d(direction, fallback) {
        const values = direction?.linkedArgs?.[1]
        const vector = Array.isArray(values) && values.length >= 2 ? [Number(values[0]) || 0, Number(values[1]) || 0] : fallback.slice()
        const length = Math.hypot(vector[0], vector[1])
        return length > 0 ? [vector[0] / length, vector[1] / length] : fallback.slice()
    }

    /**
     * Resolves a STEP 2D axis placement frame.
     *
     * @param {object|null} placement STEP `AXIS2_PLACEMENT_2D`.
     * @returns {{origin: number[], xAxis: number[], yAxis: number[]}} 2D frame.
     * @private
     */
    static #axisPlacement2d(placement) {
        const origin = StoredPcurveGeometry.#point2d(placement?.linkedArgs?.[1])
        const xAxis = StoredPcurveGeometry.#direction2d(placement?.linkedArgs?.[2], [1, 0])
        return {
            origin,
            xAxis,
            yAxis: [-xAxis[1], xAxis[0]]
        }
    }

    /**
     * Reads a numeric STEP trim parameter.
     *
     * @param {unknown} parameter Trim-select parameter wrapper.
     * @param {number|undefined} fallback Fallback parameter.
     * @returns {number} Numeric parameter.
     * @private
     */
    static #resolveTrimParameterValue(parameter, fallback) {
        const values = Array.isArray(parameter) ? parameter : [parameter]
        for (const value of values) {
            const direct = Number(value)
            if (Number.isFinite(direct)) {
                return direct
            }
            if (value?.linkedArgs?.length > 0) {
                const nested = StoredPcurveGeometry.#resolveTrimParameterValue(value.linkedArgs[0], fallback)
                if (Number.isFinite(nested)) {
                    return nested
                }
            }
        }

        return Number(fallback)
    }

    /**
     * Converts STEP boolean tokens into JavaScript booleans.
     *
     * @param {string|boolean|null} token STEP boolean token.
     * @returns {boolean} Parsed boolean value.
     * @private
     */
    static #tokenToBoolean(token) {
        return token === '.T.' || token === true
    }
}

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
