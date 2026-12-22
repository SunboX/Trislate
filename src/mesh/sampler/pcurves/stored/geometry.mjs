import { StepBsplineGeometry } from '../../../../brep/surfaces/bspline/curves/step-bspline-descriptors.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepGeometryScope } from '../../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../../brep/transfer/private-step-meshing-scope.mjs'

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
