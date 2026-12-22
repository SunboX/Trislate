import { CurveExtremaRoots } from '../../curves/curve-extrema-roots.mjs'
import { resolveLineSampleExtremum } from '../../curves/line-root-extrema.mjs'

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
