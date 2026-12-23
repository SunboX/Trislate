import { CurveExtremaRoots, resolveLineSampleExtremum } from '../../curves/curve-projection.mjs'
import { BsplineKnotInsertion } from '../../curves/bspline-knots.mjs'
import { BsplineSurfacePolynomial } from '../../surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepEdgeParameters } from '../../transfer/edge-parameter.mjs'
import { collectLinearPlanarExtrema } from '../../topology/spindle-periodic-domain.mjs'

const FUNCTION_TOLERANCE = 1e-10

/**
 * Searches for sign changes and exact sampled zeros within one extremum interval.
 *
 * @param {(parameter: number) => {value: number, derivative: number}} evaluateState Scalar extremum function.
 * @param {number} firstParameter Search start.
 * @param {number} lastParameter Search end.
 * @param {number} sampleCount Requested sample count.
 * @param {number} parameterTolerance curve-resolution tolerance.
 * @param {(parameter: number) => number} [evaluateValue] Value path, independent of Values.
 * @param {number} [functionTolerance=1e-10] function tolerance, independent of the null-interval tolerance.
 * @returns {number[]} Root parameters.
 */
export function findCurveExtremaRoots(
    evaluateState,
    firstParameter,
    lastParameter,
    sampleCount,
    parameterTolerance,
    evaluateValue = (parameter) => evaluateState(parameter).value,
    functionTolerance = FUNCTION_TOLERANCE
) {
    const lower = Math.min(firstParameter, lastParameter)
    const upper = Math.max(firstParameter, lastParameter)
    const count = Math.max(sampleCount * 2, 20)
    const duplicateTolerance = 1e-10 * (Math.abs(lower) + Math.abs(upper))
    const tolerance = Math.max(parameterTolerance, duplicateTolerance)
    const step = (upper - lower) / count
    const values = []
    let parameter = lower
    for (let sampleIndex = 0; sampleIndex <= count; sampleIndex += 1, parameter += step) {
        if (parameter > upper) {
            parameter = upper
        }
        values.push(evaluateValue(parameter))
    }

    const roots = []
    parameter = lower
    for (let sampleIndex = 0; sampleIndex < count; sampleIndex += 1, parameter += step) {
        const nextParameter = Math.min(parameter + step, upper)
        if ((values[sampleIndex] < 0 && values[sampleIndex + 1] > 0) || (values[sampleIndex] >= 0 && values[sampleIndex + 1] < 0)) {
            const root = CurveExtremaRoots.solveBracketedCurveRoot(
                evaluateState,
                parameter,
                values[sampleIndex],
                nextParameter,
                values[sampleIndex + 1],
                tolerance,
                evaluateValue
            )
            CurveExtremaRoots.appendDistinctRoot(roots, root, duplicateTolerance)
        }
    }

    // Sampling accumulates dx, but its exact-zero pass reconstructs X as X0 + i * dx.
    // Those two representable parameters may differ; retaining the reconstructed value is part
    // of STEP transfer. Preserve the two right-hand probes, including their arithmetic.
    for (let sampleIndex = 0; sampleIndex <= count; sampleIndex += 1) {
        if (values[sampleIndex] !== 0) {
            continue
        }
        const sampledParameter = Math.min(lower + sampleIndex * step, upper)
        let firstProbe = step * 0.5
        let lastProbe = sampledParameter + firstProbe
        firstProbe += sampledParameter
        firstProbe = Math.max(lower, Math.min(upper, firstProbe))
        lastProbe = Math.max(lower, Math.min(upper, lastProbe))
        const firstValue = evaluateValue(firstProbe)
        const lastValue = evaluateValue(lastProbe)
        if (firstValue * lastValue < 0) {
            CurveExtremaRoots.appendDistinctRoot(
                roots,
                CurveExtremaRoots.solveBracketedCurveRoot(evaluateState, firstProbe, firstValue, lastProbe, lastValue, tolerance, evaluateValue),
                duplicateTolerance
            )
        } else if (firstValue !== 0 || lastValue !== 0) {
            CurveExtremaRoots.appendDistinctRoot(roots, sampledParameter, duplicateTolerance)
        }
    }

    if (Math.abs(values[0]) <= functionTolerance) {
        CurveExtremaRoots.appendDistinctRoot(roots, lower, duplicateTolerance)
    }
    if (Math.abs(values[values.length - 1]) <= functionTolerance) {
        CurveExtremaRoots.appendDistinctRoot(roots, upper, duplicateTolerance)
    }
    let center = lower + step
    for (let index = 1; index < count; index += 1, center += step) {
        if (center > upper) {
            center = upper
        }
        const before = values[index - 1],
            current = values[index],
            after = values[index + 1]
        const minimum = current > 0 && before > current && after > current
        const maximum = current < 0 && before < current && after < current
        if (!minimum && !maximum) {
            continue
        }
        const previous = Math.max(lower, center - step)
        let state = evaluateState(previous)
        let ratio = state.value / state.derivative
        let rediscretize = Math.abs(state.derivative) > 1e-10 && ratio < 5 * step && ratio > -5 * step
        if (!rediscretize) {
            state = evaluateState(maximum ? previous : Math.min(upper, center + step))
            ratio = state.value / state.derivative
            rediscretize = Math.abs(state.derivative) > 1e-10 && ratio < 5 * step && ratio > -5 * step
        }
        if (rediscretize) {
            /**
             * Computes evaluate for extrema roots.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {{ residual: number, derivative: number }} Value.
             */
            const evaluate = (parameter) => {
                const state = evaluateState(parameter)
                return { residual: state.value, derivative: state.derivative }
            }
            const found = resolveLineSampleExtremum(
                evaluate,
                evaluateValue,
                lower,
                upper,
                center,
                step,
                before,
                after,
                tolerance,
                duplicateTolerance,
                parameterTolerance,
                functionTolerance,
                (_evaluate, a, fa, b, fb, tol) => CurveExtremaRoots.solveBracketedCurveRoot(evaluateState, a, fa, b, fb, tol, evaluateValue)
            )
            for (const root of found) {
                CurveExtremaRoots.appendDistinctRoot(roots, root, duplicateTolerance)
            }
        }
    }
    return roots
}

/**
 * Creates a planar curve evaluator that reuses its polynomial within a valid knot span.
 * @param {object} curve Polynomial B-spline pcurve.
 * @param {number[]} bounds Adaptor parameter bounds.
 * @returns {{value: Function, derivatives: Function}} Stateful point and derivative evaluator.
 */
export function createPlanarBsplineAdaptor(curve, bounds) {
    let span = null
    const knots = curve.knotVector, degree = curve.degree, first = degree, last = knots.length - degree - 2
    /**
     * Checks whether the current parameter still belongs to the cached span.
     * @param {number} parameter Curve parameter.
     * @returns {number} Retained or newly located flat-knot span.
     */
    function resolve(parameter) {
        if (span !== null) {
            const delta = parameter - knots[span], length = knots[span + 1] - knots[span]
            if (!((delta < 0 && span !== first) || (delta >= length && span !== last))) {
                if (span === last || Math.abs(delta - length) > BsplineKnotInsertion.knotComparisonEpsilon(Math.min(Math.abs(knots[last + 1]), Math.abs(parameter)))) {
                    return span
                }
            }
        }
        span = BsplineSurfacePolynomial.locateCacheSpan(knots, degree, parameter)
        return span
    }
    return {
        /**
         * Evaluates a point, reusing the cached polynomial while its span remains valid.
         * @param {number} parameter Curve parameter.
         * @returns {number[]} Evaluated point.
         */
        value(parameter) {
            if (bounds.includes(parameter)) {
                return BsplineCurve.evaluateAdaptorPoint(curve, parameter, bounds)
            }
            return BsplineCurve.evaluateCachedSpanPoint(curve, parameter, bounds, resolve(parameter))
        },
        /**
         * Evaluates derivatives using the same state as point evaluation.
         * @param {number} parameter Curve parameter.
         * @param {number} order Highest derivative order.
         * @returns {number[][]} Point and derivatives.
         */
        derivatives(parameter, order) {
            if (bounds.includes(parameter)) {
                return BsplineCurve.evaluateDerivatives(curve, parameter, order, { clampParameter: false, adaptorBounds: bounds })
            }
            return BsplineCurve.evaluateDerivatives(curve, parameter, order, {
                clampParameter: false,
                adaptorBounds: bounds,
                computedSpan: resolve(parameter)
            })
        }
    }
}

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

/**
 * Locates a compact knot span with endpoint rounding and last-span selection.
 * @param {number[]} knots Knots used by the operation.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @returns {number} Value.
 */
function knotSpan(knots, parameter) {
    let index = 0
    while (index + 1 < knots.length && knots[index + 1] <= parameter) {
        index += 1
    }
    const epsilon = BsplineKnotInsertion.knotComparisonEpsilon(Math.min(Math.abs(knots.at(-1)), Math.abs(parameter)))
    if (index + 1 < knots.length && Math.abs(parameter - knots[index + 1]) <= epsilon) {
        index += 1
    }
    return Math.min(index, knots.length - 2)
}

/**
 * Rotates the periodic origin and unfolds its endpoint knot wings.
 * @param {{ degree: unknown, knots: unknown[], mults: number[], poles: unknown, weights: unknown }} curve Curve descriptor with the parameterization used by this operation.
 * @param {number} origin Origin used by the operation.
 * @param {boolean} [normalizeRational=true] Whether to normalize rational.
 * @returns {{ degree: unknown, knots: unknown[], mults: unknown[], poles: unknown[], weights: unknown[]|null, periodic: boolean }} Value, or null when unavailable.
 */
function unperiodizeAt(curve, origin, normalizeRational = true) {
    const { degree, knots, mults, poles, weights } = curve
    const period = knots.at(-1) - knots[0]
    const rotatedKnots = [...knots.slice(origin), ...knots.slice(1, origin + 1).map((value) => value + period)]
    const rotatedMults = [...mults.slice(origin), ...mults.slice(1, origin + 1)]
    const poleOffset = mults.slice(1, origin + 1).reduce((sum, value) => sum + value, 0)
    const rotatedPoles = [...poles.slice(poleOffset), ...poles.slice(0, poleOffset)]
    const rotatedWeights = weights ? [...weights.slice(poleOffset), ...weights.slice(0, poleOffset)] : null
    const firstKnots = []
    const firstMults = []
    let sum = rotatedMults[0]
    for (let index = rotatedKnots.length - 2; sum < degree + 1; index -= 1) {
        firstKnots.unshift(rotatedKnots[index] - period)
        firstMults.unshift(rotatedMults[index])
        sum += rotatedMults[index]
    }
    firstMults[0] -= sum - degree - 1
    const lastKnots = []
    const lastMults = []
    sum = rotatedMults.at(-1)
    for (let index = 1; sum < degree + 1; index += 1) {
        lastKnots.push(rotatedKnots[index] + period)
        lastMults.push(rotatedMults[index])
        sum += rotatedMults[index]
    }
    lastMults[lastMults.length - 1] -= sum - degree - 1
    const newKnots = [...firstKnots, ...rotatedKnots, ...lastKnots]
    const newMults = [...firstMults, ...rotatedMults, ...lastMults]
    const count = newMults.reduce((sum, value) => sum + value, 0) - degree - 1
    // Conversion to a nonperiodic spline also evaluates the rational coordinates as polynomials.
    const newPoles = Array.from({ length: count }, (_, index) => {
        const pole = rotatedPoles[index % rotatedPoles.length]
        const weight = rotatedWeights?.[index % rotatedWeights.length]
        return weight === undefined || !normalizeRational ? pole : pole.map((value) => (value * weight) / weight)
    })
    const newWeights = rotatedWeights ? Array.from({ length: count }, (_, index) => rotatedWeights[index % rotatedWeights.length]) : null
    return { degree, knots: newKnots, mults: newMults, poles: newPoles, weights: newWeights, periodic: false }
}

/**
 * Trims by target-multiplicity insertion and a contiguous control-pole slice.
 * @param {{ degree: unknown, periodic: boolean, knots: unknown[], mults: number[], poles: unknown, weights: unknown, domain: unknown[] }} curve Curve descriptor with the parameterization used by this operation.
 * @param {number} first First scalar in the calculation.
 * @param {number} last Last scalar in the calculation.
 * @returns {unknown} Value produced by the current operation.
 */
function segmentPoles(curve, first, last) {
    const magnitude = Math.max(Math.abs(first), Math.abs(last), Math.abs(curve.domain[0]), Math.abs(curve.domain[1]))
    const epsilon = Math.max(1e-9, BsplineKnotInsertion.knotComparisonEpsilon(magnitude))
    let inserted = BsplineKnotInsertion.insertTrimKnots(curve, [first, last], epsilon)
    if (inserted.periodic) {
        let origin = knotSpan(inserted.knots, first)
        if (Math.abs(inserted.knots[origin + 1] - first) <= epsilon) {
            origin += 1
        }
        inserted = unperiodizeAt(inserted, origin)
    }
    let lower = knotSpan(inserted.knots, first)
    let upper = knotSpan(inserted.knots, last)
    if (Math.abs(inserted.knots[lower + 1] - first) <= epsilon) {
        lower += 1
    }
    if (Math.abs(inserted.knots[upper + 1] - last) <= epsilon || upper === lower) {
        upper += 1
    }
    const start = inserted.mults.slice(0, lower + 1).reduce((sum, value) => sum + value, 0) - curve.degree - 1
    const end = inserted.mults.slice(0, upper + 1).reduce((sum, value) => sum + value, 0) - curve.degree - 1
    return inserted.poles.slice(start, Math.min(end + 1, inserted.poles.length))
}

/**
 * Bounds a 2D B-spline by its control hull, accounting for
 * clamping, trim tolerance, rational knot insertion and periodic origin rotation.
 *
 * @param {object} curve Generic B-spline descriptor with expanded knots.
 * @param {number} first Requested first parameter.
 * @param {number} last Requested last parameter.
 * @param {number} [tolerance=1e-7] Bounding-box enlargement.
 * @returns {{min: number[], max: number[]}|null} Bounds or null for invalid input.
 */
export function resolvePlanarBsplineBounds(curve, first, last, tolerance = 1e-7) {
    // Three direct tests replace `[first, last, tolerance].every(Number.isFinite)` without its array.
    if (
        curve?.type !== 'bspline_curve' ||
        !Number.isInteger(curve.degree) ||
        curve.degree < 1 ||
        curve.degree > 25 ||
        !(Number.isFinite(first) && Number.isFinite(last) && Number.isFinite(tolerance)) ||
        last < first ||
        !Array.isArray(curve.knotVector) ||
        !Array.isArray(curve.controlPoints) ||
        curve.controlPoints.length < 2
    ) {
        return null
    }
    const periodic = curve.periodic === true
    // The full-interval control hull needs only the knot summary; the trimmed and point
    // paths below expand the compact knots and multiplicities when they need them.
    const summary = summarizeKnots(curve.knotVector, curve.degree, periodic)
    if (summary === null) {
        return null
    }
    const count = summary.total - (periodic ? summary.firstMultiplicity : curve.degree + 1)
    if (
        summary.distinct < 2 ||
        count !== curve.controlPoints.length ||
        (periodic && summary.firstMultiplicity !== summary.lastMultiplicity) ||
        summary.excessMultiplicity ||
        summary.coincidentKnots ||
        hasInvalidPlanarPole(curve.controlPoints) ||
        (curve.weights && (curve.weights.length !== count || hasInvalidWeight(curve.weights)))
    ) {
        return null
    }
    // A 2D B-spline drops its weight array when neighboring weights do
    // not differ by more than the smallest positive normal double. Its polynomial trim then avoids
    // homogeneous multiplication/division altogether.
    const weights = curve.weights?.some(
        (weight, index) => index > 0 && Math.abs(weight - curve.weights[index - 1]) > 2.2250738585072014e-308
    )
        ? curve.weights
        : null
    let poles = null
    if (first === last) {
        poles = curve.controlPoints.map((point) => point.slice(0, 2))
        let evaluated = { ...curve, weights }
        let parameter = first
        if (periodic) {
            const { knots, mults } = expandKnots(curve.knotVector)
            // Point evaluation uses periodic knot wings without a geometric curve conversion:
            // retain the original poles and weights while unfolding those wings.
            const unfolded = unperiodizeAt({ degree: curve.degree, knots, mults, poles, weights }, 0, false)
            evaluated = {
                ...curve,
                periodic: false,
                weights: unfolded.weights,
                controlPoints: unfolded.poles.map((point) => [...point, 0]),
                knotVector: unfolded.knots.flatMap((value, index) => Array(unfolded.mults[index]).fill(value))
            }
            const period = knots.at(-1) - knots[0]
            if (parameter < knots[0] || parameter > knots.at(-1)) {
                parameter = Math.max(knots[0], parameter + period * Math.ceil((knots[0] - parameter) / period))
            }
        }
        poles = [BsplineCurve.evaluateParametricPosition(evaluated, parameter, { clampParameter: false }).slice(0, 2)]
    } else {
        const domain = periodic ? [summary.firstKnot, summary.lastKnot] : [curve.knotVector[curve.degree], curve.knotVector[count]]
        let lower = Math.max(first, domain[0])
        let upper = Math.min(last, domain[1])
        if (upper < lower) {
            ;[lower, upper] = domain
        }
        if (Math.abs(domain[0] - lower) > 1e-9 || Math.abs(domain[1] - upper) > 1e-9) {
            const { knots, mults } = expandKnots(curve.knotVector)
            const planarPoles = curve.controlPoints.map((point) => point.slice(0, 2))
            poles = segmentPoles({ degree: curve.degree, periodic, knots, mults, poles: planarPoles, weights, domain }, lower, upper)
        } else {
            const hull = boundDenseControlHull(curve.controlPoints, tolerance)
            if (hull !== undefined) {
                return hull
            }
            poles = curve.controlPoints.map((point) => point.slice(0, 2))
        }
    }
    if (poles.length === 0 || poles.some((point) => !point.every(Number.isFinite))) {
        return null
    }
    const min = [Infinity, Infinity]
    const max = [-Infinity, -Infinity]
    for (const point of poles) {
        for (let axis = 0; axis < 2; axis += 1) {
            min[axis] = Math.min(min[axis], point[axis])
            max[axis] = Math.max(max[axis], point[axis])
        }
    }
    const gap = Math.abs(tolerance)
    return { min: min.map((value) => value - gap), max: max.map((value) => value + gap) }
}

/**
 * Validates an expanded knot vector in one pass, in the order and with the arithmetic of the former
 * compact `knots`/`mults` arrays: the scan stops at the first non-finite or decreasing value, a run of
 * equal values forms one multiplicity, and each new distinct knot is tested against
 * `BsplineKnotInsertion.knotComparisonEpsilon` of its predecessor. The summary answers every check those
 * arrays answered without allocating them.
 * @param {unknown[]} knotVector Expanded knot vector of the B-spline, iterated as `for...of` does.
 * @param {number} degree Validated curve degree, an integer from 1 to 25.
 * @param {boolean} periodic Whether the first and last multiplicities are bounded by the degree as well.
 * @returns {{distinct: number, total: number, firstKnot: number, lastKnot: number, firstMultiplicity: number, lastMultiplicity: number, excessMultiplicity: boolean, coincidentKnots: boolean}|null}
 *     Knot summary, or null when a value is not finite or decreases.
 */
function summarizeKnots(knotVector, degree, periodic) {
    let distinct = 0
    let total = 0
    let firstKnot
    let lastKnot
    let firstMultiplicity = 0
    let multiplicity = 0
    let excessMultiplicity = false
    let coincidentKnots = false
    for (const value of knotVector) {
        // `lastKnot` is undefined before the first value, so both comparisons are false, as
        // they were against `knots.at(-1)` of the empty compact array.
        if (!Number.isFinite(value) || value < lastKnot) {
            return null
        }
        total += 1
        if (value === lastKnot) {
            multiplicity += 1
            continue
        }
        if (distinct > 0) {
            // The finished run is not the last one; only the first run of an open curve may exceed the degree.
            if (multiplicity > degree + (!periodic && distinct === 1 ? 1 : 0)) {
                excessMultiplicity = true
            }
            if (value - lastKnot <= BsplineKnotInsertion.knotComparisonEpsilon(lastKnot)) {
                coincidentKnots = true
            }
        } else {
            firstKnot = value
        }
        if (distinct === 1) {
            firstMultiplicity = multiplicity
        }
        distinct += 1
        lastKnot = value
        multiplicity = 1
    }
    if (distinct === 1) {
        firstMultiplicity = multiplicity
    }
    // The last run of an open curve, which may also be its first, allows one extra multiplicity.
    if (distinct > 0 && multiplicity > degree + (!periodic ? 1 : 0)) {
        excessMultiplicity = true
    }
    return {
        distinct,
        total,
        firstKnot,
        lastKnot,
        firstMultiplicity,
        lastMultiplicity: multiplicity,
        excessMultiplicity,
        coincidentKnots
    }
}

/**
 * Compacts an expanded knot vector that `summarizeKnots` accepted into distinct knots and multiplicities.
 * @param {number[]} knotVector Finite non-decreasing expanded knot vector.
 * @returns {{knots: number[], mults: number[]}} Distinct knots in increasing order and their multiplicities.
 */
function expandKnots(knotVector) {
    const knots = []
    const mults = []
    for (const value of knotVector) {
        if (value === knots.at(-1)) {
            mults[mults.length - 1] += 1
        } else {
            knots.push(value)
            mults.push(1)
        }
    }
    return { knots, mults }
}

/**
 * Applies `controlPoints.some((point) => point.length < 2 || !hasFinitePresentPlanarOrdinates(point))`
 * without a callback: the length is read once and holes are skipped.
 * @param {ArrayLike<ArrayLike<number>>} controlPoints Control poles of the curve.
 * @returns {boolean} Whether a present pole has fewer than two slots or a non-finite present planar ordinate.
 */
function hasInvalidPlanarPole(controlPoints) {
    const length = controlPoints.length
    for (let index = 0; index < length; index += 1) {
        if (!(index in controlPoints)) {
            continue
        }
        const point = controlPoints[index]
        if (point.length < 2 || !hasFinitePresentPlanarOrdinates(point)) {
            return true
        }
    }
    return false
}

/**
 * Applies `weights.some((weight) => !Number.isFinite(weight) || weight <= 2.2250738585072014e-308)`
 * without a callback: the length is read once and holes are skipped.
 * @param {ArrayLike<unknown>} weights Rational weights of the curve.
 * @returns {boolean} Whether a present weight is not finite or not above smallest positive normal double.
 */
function hasInvalidWeight(weights) {
    const length = weights.length
    for (let index = 0; index < length; index += 1) {
        if (!(index in weights)) {
            continue
        }
        const weight = weights[index]
        if (!Number.isFinite(weight) || weight <= 2.2250738585072014e-308) {
            return true
        }
    }
    return false
}

/**
 * Checks the first two pole ordinates as `point.slice(0, 2).every(Number.isFinite)` does:
 * a missing ordinate is skipped, while every present ordinate must be finite.
 * @param {ArrayLike<number>} point Control pole with at least two slots.
 * @returns {boolean} Whether all present planar ordinates are finite.
 */
function hasFinitePresentPlanarOrdinates(point) {
    return (!(0 in point) || Number.isFinite(point[0])) && (!(1 in point) || Number.isFinite(point[1]))
}

/**
 * Bounds an untrimmed control hull directly from the stored poles. The result equals the
 * bound of their two-dimensional copies, including the min/max order and the final enlargement.
 * @param {ArrayLike<number>[]} controlPoints Validated poles with finite present planar ordinates.
 * @param {number} tolerance Bounding-box enlargement.
 * @returns {{min: number[], max: number[]}|null|undefined} Bounds, null for an empty hull, or undefined
 *     when a pole lacks a planar ordinate and the general copy path must decide.
 */
function boundDenseControlHull(controlPoints, tolerance) {
    if (controlPoints.length === 0) {
        return null
    }
    let minU = Infinity
    let minV = Infinity
    let maxU = -Infinity
    let maxV = -Infinity
    for (let index = 0; index < controlPoints.length; index += 1) {
        if (!(index in controlPoints)) {
            return undefined
        }
        const point = controlPoints[index]
        if (!(0 in point) || !(1 in point)) {
            return undefined
        }
        const u = point[0]
        const v = point[1]
        minU = Math.min(minU, u)
        maxU = Math.max(maxU, u)
        minV = Math.min(minV, v)
        maxV = Math.max(maxV, v)
    }
    const gap = Math.abs(tolerance)
    return { min: [minU - gap, minV - gap], max: [maxU + gap, maxV + gap] }
}
