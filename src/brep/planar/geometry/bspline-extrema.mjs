import { StepEdgeParameters } from '../../transfer/edge-parameter.mjs'
import { collectLinearPlanarExtrema } from '../../topology/linear-planar-bspline-extrema.mjs'
import { createPlanarBsplineAdaptor } from './bspline-adaptor.mjs'
import { findCurveExtremaRoots } from './extrema-roots.mjs'

/**
 * Applies 2D point-to-curve distance extrema for a regular nonperiodic polynomial B-spline.
 * Singular tangents require a fallback to the caller. The omitted
 * Taylor/three-point singular branch must never be replaced by an invented normal.
 * @param {object} curve Stored polynomial pcurve.
 * @param {number[]} point UV query.
 * @param {number[]} bounds Adaptor interval.
 * @returns {number[][]|null} Ordered parameter, point and squared-distance extrema, or unsupported branch.
 */
export function tracePlanarBsplineExtrema(curve, point, bounds) {
    if (curve.degree < 1 || curve.weights || curve.periodic) {
        return null
    }
    const adaptor = createPlanarBsplineAdaptor(curve, bounds)
    const maximum = StepEdgeParameters.resolveBsplineCurveMaximumDerivativeBound(curve)
    if (!(maximum > 0 && Number.isFinite(maximum))) {
        return null
    }
    const tolU = 1e-7 * (1 / maximum),
        n = curve.degree + 1
    const all = [...new Set(curve.knotVector)],
        knots = [bounds[0], ...all.filter((k) => k > bounds[0] && k < bounds[1]), bounds[1]]
    const samples = [],
        extrema = []
    let unsupported = false
    /**
     * Evaluates the stationary distance function and its derivative.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {{ value: number, derivative: number }} Value.
     */
    function state(parameter) {
        const [firstPoint, firstDerivative] = adaptor.derivatives(parameter, 1)
        const [p, d1, d2] = adaptor.derivatives(parameter, 2),
            x = p[0] - point[0],
            y = p[1] - point[1]
        const norm = Math.sqrt(d1[0] * d1[0] + d1[1] * d1[1])
        if (!(norm > derivativeTolerance)) {
            unsupported = true
            return { value: 0, derivative: 0 }
        }
        const firstNorm = Math.sqrt(firstDerivative[0] * firstDerivative[0] + firstDerivative[1] * firstDerivative[1])
        const value = ((firstPoint[0] - point[0]) * firstDerivative[0] + (firstPoint[1] - point[1]) * firstDerivative[1]) / firstNorm
        return { value, derivative: norm + (x * d2[0] + y * d2[1]) / norm - (value * (d1[0] * d2[0] + d1[1] * d2[1])) / (norm * norm) }
    }
    /**
     * Computing the orthogonality residual requires only the first derivative.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number} Value.
     */
    function value(parameter) {
        const [p, d1] = adaptor.derivatives(parameter, 1),
            x = p[0] - point[0],
            y = p[1] - point[1]
        const norm = Math.sqrt(d1[0] * d1[0] + d1[1] * d1[1])
        if (!(norm > derivativeTolerance)) {
            unsupported = true
            return 0
        }
        return (x * d1[0] + y * d1[1]) / norm
    }
    /**
     * Evaluates the point and squared distance in coordinate order.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {{ parameter: unknown, point: unknown, squared: number }} Value.
     */
    function sample(parameter) {
        const p = adaptor.value(parameter),
            x = p[0] - point[0],
            y = p[1] - point[1]
        return { parameter, point: p, squared: x * x + y * y }
    }
    /**
     * Runs extrema search on one selected sample interval.
     * @param {unknown} first First operand in the calculation.
     * @param {unknown} last Last operand in the calculation.
     * @returns {void}
     */
    function search(first, last) {
        const roots = findCurveExtremaRoots(state, first, last, n, tolU, value)
        for (const parameter of roots) {
            if (curve.degree === 1 && (parameter < bounds[0] - tolU || parameter > bounds[1] + tolU)) {
                continue
            }
            if (extrema.some((entry) => Math.abs(entry[0] - parameter) <= tolU)) {
                continue
            }
            const p = adaptor.derivatives(parameter, 2)[0],
                x = p[0] - point[0],
                y = p[1] - point[1]
            extrema.push([parameter, p[0], p[1], x * x + y * y])
        }
    }
    // Global curve distance search evaluates both domain ends before the knot lattice.
    const firstPoint = sample(bounds[0]),
        lastPoint = sample(bounds[1])
    for (let i = 0; curve.degree > 1 && i < knots.length - 1; i++) {
        const step = (knots[i + 1] - knots[i]) / n
        for (let j = 0; j < n; j++) {
            samples.push(sample(knots[i] + step * j))
        }
    }
    if (curve.degree > 1) {
        samples.push(sample(bounds[1]))
    }
    // Measure eleven tangent lengths after sampling the
    // point lattice and before searching for roots in each interval.
    let maximumNorm = -1e100
    const toleranceStep = (bounds[1] - bounds[0]) / 10
    for (let index = 0; index <= 10; index += 1) {
        const parameter = Math.min(bounds[1], bounds[0] + index * toleranceStep)
        const d1 = adaptor.derivatives(parameter, 1)[1]
        const norm = Math.sqrt(d1[0] * d1[0] + d1[1] * d1[1])
        if (Math.abs(d1[0]) >= 1e100 || Math.abs(d1[1]) >= 1e100) {
            continue
        }
        if (norm > maximumNorm) {
            maximumNorm = norm
        }
    }
    const derivativeTolerance = Math.max(maximumNorm * 1e-12, 1e-20)
    if (curve.degree === 1) {
        collectLinearPlanarExtrema(curve, point, bounds, sample, search, extrema, tolU)
    } else {
        for (let i = 1; i < samples.length - 1; i++) {
            const s = samples[i],
                before = samples[i - 1],
                after = samples[i + 1]
            if (s.squared <= 1e-7 * 1e-7) {
                extrema.push([s.parameter, s.point[0], s.point[1], s.squared])
            }
            if ((s.squared >= before.squared && s.squared >= after.squared) || (s.squared <= before.squared && s.squared <= after.squared)) {
                search(before.parameter, after.parameter)
            }
        }
        /**
         * Selects the endpoint interval using the point and tangent from first-order evaluation.
         * @param {object} a First operand with `parameter`.
         * @param {object} b Second operand with `parameter`.
         * @param {number} distance Distance used by the operation.
         * @param {boolean} first First flag in the calculation.
         * @returns {void}
         */
        function searchEnd(a, b, distance, first) {
            if (!(distance > 1e-7 * 1e-7)) {
                return
            }
            const [pa, da] = adaptor.derivatives(a.parameter, 1),
                [pb, db] = adaptor.derivatives(b.parameter, 1)
            const ax = pa[0] - point[0],
                ay = pa[1] - point[1],
                bx = pb[0] - point[0],
                by = pb[1] - point[1]
            const va = ax * da[0] + ay * da[1],
                vb = bx * db[0] + by * db[1]
            if (va * vb <= 0 || ax * bx + ay * by <= 0 || 2 * Math.abs(first ? va : vb) < 1e-7) {
                search(a.parameter, b.parameter)
            }
        }
        searchEnd(samples[0], samples[1], firstPoint.squared, true)
        searchEnd(samples.at(-2), samples.at(-1), lastPoint.squared, false)
    }
    // Global curve distance search postprocesses endpoint matches after its interior search.
    let hasFirst = false,
        hasLast = false
    if (firstPoint.squared < 1e-7 * 1e-7 || lastPoint.squared < 1e-7 * 1e-7) {
        for (const entry of extrema) {
            if (Math.abs(entry[0] - bounds[0]) < tolU) {
                hasFirst = true
            } else if (Math.abs(bounds[1] - entry[0]) < tolU) {
                hasLast = true
            }
        }
        if (!hasFirst && firstPoint.squared < 1e-7 * 1e-7) {
            extrema.unshift([bounds[0], firstPoint.point[0], firstPoint.point[1], firstPoint.squared])
        }
        if (!hasLast && lastPoint.squared < 1e-7 * 1e-7) {
            extrema.push([bounds[1], lastPoint.point[0], lastPoint.point[1], lastPoint.squared])
        }
    }
    return unsupported ? null : extrema
}
