import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineCurveProjection } from '../../../../brep/surfaces/bspline/projection/curve-projection.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'
import { evaluateAnalyticCurveDerivatives, projectAnalyticCurvePoint } from './analytic-curve.mjs'

/** Projects and samples correspondences for same-parameter fitting. */
export class ParameterCorrespondence {
    static #SAMPLE_COUNT = 22
    static #PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

    /**
     * Applies pcurve parameter alignment's initial distribution and parameter agreement check.
     * The lifted curve callback must evaluate its actual adaptor point evaluation, including its
     * retained pcurve and physical range. Missing global-extrema fallback returns
     * null rather than accepting an unverified parameter correspondence.
     * @param {object} curve3d B-spline adaptor descriptor with its physical domain.
     * @param {number[]} domain2d Physical pcurve adaptor range.
     * @param {(parameter: number) => number[]} evaluateOnSurface Lifted-curve point evaluation.
     * @param {number} tolerance Working geometric tolerance.
     * @param {{c1Intervals?: number[]}} [options={}] C1 intervals when the pcurve has C0 knots.
     * @returns {object|null} Correspondences and same-parameter check, or an unsupported global projection.
     */
    static collectCorrespondences(curve3d, domain2d, evaluateOnSurface, tolerance, options = {}) {
        if (!['bspline_curve', 'circle', 'ellipse'].includes(curve3d?.type) || !curve3d.domain || domain2d.length !== 2 || !(tolerance > 0)) {
            return null
        }
        const domain3d = curve3d.domain
        const source = ParameterCorrespondence.#initialDistribution(domain3d, domain2d, options.c1Intervals)
        if (!source) {
            return null
        }
        const first = { parameter3d: domain3d[0], parameter2d: domain2d[0] }
        const last = { parameter3d: domain3d[1], parameter2d: domain2d[1] }
        let maximumSquaredDeviation = Math.max(
            ...[first, last].map((sample) =>
                ParameterCorrespondence.#squaredDistance(evaluateOnSurface(sample.parameter2d), ParameterCorrespondence.evaluateAdaptorCurvePoint(curve3d, sample.parameter3d))
            )
        )
        let sharedParameter = true
        let previousParameter = domain3d[0]
        let initialParameter = 0
        let previousProjectionSucceeded = false
        const result = [first]
        for (const sample of source.slice(1, -1)) {
            const point = evaluateOnSurface(sample.parameter2d)
            const distance = ParameterCorrespondence.#squaredDistance(point, ParameterCorrespondence.evaluateAdaptorCurvePoint(curve3d, sample.parameter3d))
            if (distance <= tolerance * tolerance && sample.parameter3d > result.at(-1).parameter3d + ParameterCorrespondence.#PARAMETRIC_COINCIDENCE_TOLERANCE) {
                maximumSquaredDeviation = Math.max(maximumSquaredDeviation, distance)
                initialParameter = previousParameter = sample.parameter3d
                result.push({ ...sample })
                continue
            }
            if (!previousProjectionSucceeded) {
                initialParameter = sample.parameter3d
            }
            previousProjectionSucceeded = false
            sharedParameter = false
            const local =
                curve3d.type === 'bspline_curve'
                    ? BsplineCurveProjection.solveGeometricCurveLocalRoot(curve3d, point, initialParameter, domain3d, tolerance, domain3d)
                    : projectAnalyticCurvePoint(curve3d, point, initialParameter, domain3d)
            const projected = local?.parameter ?? ParameterCorrespondence.projectOrderedPoint(curve3d, point, initialParameter, tolerance)
            if (
                projected === null ||
                projected <= previousParameter + ParameterCorrespondence.#PARAMETRIC_COINCIDENCE_TOLERANCE ||
                projected >= domain3d[1] - ParameterCorrespondence.#PARAMETRIC_COINCIDENCE_TOLERANCE
            ) {
                // Next invokes point-to-curve distance extrema over the complete range. Its
                // result cannot be substituted by a sampled or nearest-UV guess.
                return null
            }
            previousProjectionSucceeded = true
            initialParameter = previousParameter = projected
            result.push({ parameter3d: projected, parameter2d: sample.parameter2d })
        }
        result.push(last)
        return { sharedParameter, samples: result, maximumSquaredDeviation }
    }

    /**
     * Uses 3D curve evaluator's local position evaluation endpoints and polynomial-cache interior point evaluation.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number[]|undefined} Adaptor curve point, or undefined when unavailable.
     */
    static evaluateAdaptorCurvePoint(curve, parameter) {
        return curve.type === 'bspline_curve' ? BsplineCurve.evaluateAdaptorPoint(curve, parameter) : evaluateAnalyticCurveDerivatives(curve, parameter)?.[0]
    }

    /**
     * Computes pcurve parameter alignment's endpoint speed ratios.
     * @param {object} curve 3D B-spline adaptor.
     * @param {(parameter:number)=>number[]} evaluateOnSurfaceDerivative Lifted adaptor first derivative, including endpoint surface trimming.
     * @returns {number[]|null} First/last parameter-map tangents, or a degenerate lifted derivative.
     */
    static computeTangents(curve, evaluateOnSurfaceDerivative) {
        const tangents = []
        for (const parameter of curve.domain) {
            const derivative = curve.type === 'bspline_curve' ? BsplineCurve.evaluateDerivatives(curve, parameter, 1, { clampParameter: false, adaptorBounds: curve.domain })[1] : evaluateAnalyticCurveDerivatives(curve, parameter)?.[1]
            const lifted = evaluateOnSurfaceDerivative(parameter)
            if (!lifted || !derivative) {
                return null
            }
            const magnitude = Math.sqrt(Vector3.dot(lifted, lifted))
            if (!(magnitude > 1e-12)) {
                return null // A vanishing lifted tangent cannot define a parameter ratio.
            }
            tangents.push(Math.sqrt(Vector3.dot(derivative, derivative)) / magnitude)
        }
        return tangents
    }

    /**
     * Applies pcurve parameter alignment's bounded 30-iteration projection fallback.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {number} seed Seed used by the operation.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @returns {number|null} Value produced by the current same parameter point.
     */
    static projectOrderedPoint(curve, point, seed, tolerance) {
        let parameter = seed
        for (let iteration = 0; iteration <= 30; iteration += 1) {
            const [position, first, second] =
                curve.type === 'bspline_curve'
                    ? BsplineCurve.evaluateDerivatives(curve, parameter, 2, {
                          clampParameter: false,
                          adaptorBounds: curve.domain
                      })
                    : evaluateAnalyticCurveDerivatives(curve, parameter)
            const vector = point.map((value, i) => value - position[i])
            const value = Vector3.dot(vector, first)
            if (Math.abs(value) < tolerance * Math.sqrt(Vector3.dot(first, first))) {
                return parameter
            }
            const derivative = Vector3.dot(vector, second) - Vector3.dot(first, first)
            if (Math.abs(derivative) > 1e-12) {
                parameter -= value / derivative
            }
            parameter = Math.min(Math.max(parameter, curve.domain[0]), curve.domain[1])
        }
        return null
    }

    /**
     * Builds the uniform distribution, then merges C1 intervals when required.
     * @param {number[]} domain3d Domain3d used by the operation.
     * @param {number[]} domain2d Domain2d used by the operation.
     * @param {number[]|undefined} c1Intervals C1 intervals used by the operation.
     * @returns {({ parameter3d: unknown, parameter2d: unknown }|undefined)[]|null} Value, or null when unavailable.
     */
    static #initialDistribution(domain3d, domain2d, c1Intervals) {
        const step3d = (domain3d[1] - domain3d[0]) / ParameterCorrespondence.#SAMPLE_COUNT
        const step2d = (domain2d[1] - domain2d[0]) / ParameterCorrespondence.#SAMPLE_COUNT
        let parameter3d = domain3d[0],
            parameter2d = domain2d[0]
        const samples = []
        for (let i = 0; i < ParameterCorrespondence.#SAMPLE_COUNT; i += 1) {
            samples.push({ parameter3d, parameter2d })
            parameter3d += step3d
            parameter2d += step2d
        }
        samples.push({ parameter3d: domain3d[1], parameter2d: domain2d[1] })
        if (!c1Intervals) {
            return samples
        }
        let interval = 0
        let lastInterval = c1Intervals.length - 1
        while (interval < c1Intervals.length && c1Intervals[interval] <= domain3d[0] + ParameterCorrespondence.#PARAMETRIC_COINCIDENCE_TOLERANCE) {
            interval += 1
        }
        while (lastInterval >= 0 && c1Intervals[lastInterval] >= domain3d[1] - ParameterCorrespondence.#PARAMETRIC_COINCIDENCE_TOLERANCE) {
            lastInterval -= 1
        }
        let uniform = 1
        const parameters = [domain3d[0]]
        while (interval <= lastInterval || (uniform < ParameterCorrespondence.#SAMPLE_COUNT && interval < c1Intervals.length)) {
            if (c1Intervals[interval] < samples[uniform].parameter2d) {
                parameters.push(c1Intervals[interval])
                if (samples[uniform].parameter2d - c1Intervals[interval] <= ParameterCorrespondence.#PARAMETRIC_COINCIDENCE_TOLERANCE) {
                    uniform = Math.min(uniform + 1, ParameterCorrespondence.#SAMPLE_COUNT)
                }
                interval += 1
            } else {
                if (c1Intervals[interval] - samples[uniform].parameter2d > ParameterCorrespondence.#PARAMETRIC_COINCIDENCE_TOLERANCE) {
                    parameters.push(samples[uniform].parameter2d)
                }
                uniform += 1
            }
        }
        // Pcurve parameter alignment's fixed intermediate arrays contain 1000 slots;
        // its C0 distribution reserves the last one for the final endpoint.
        if (parameters.length > 999) {
            return null
        }
        return [samples[0], ...parameters.slice(1).map((parameter) => ({ parameter3d: parameter, parameter2d: parameter })), samples.at(-1)]
    }

    /**
     * Evaluates squared 3D distance.
     * @param {number[]} a First sequence in the calculation.
     * @param {number[]|undefined} b Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squaredDistance(a, b) {
        const delta = a.map((value, i) => value - b[i])
        return Vector3.dot(delta, delta)
    }
}

 // Parameter correspondence sample count, shared with checkshape.
