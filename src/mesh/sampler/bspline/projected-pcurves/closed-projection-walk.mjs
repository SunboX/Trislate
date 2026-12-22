import { AnalyticPcurveProjection } from '../../pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { resolveBsplineSurfaceClosure } from '../../../../brep/surfaces/bspline/domain/surface-closure.mjs'

/**
 * Unwraps a projected sample sequence on a closed surface in working units.
 * Geometric closure is independent of the STEP periodic/closed flags. The solver
 * checks midpoint projections before interpreting a large UV jump as a seam.
 * @param {object} surface Working support and natural parameter bounds.
 * @param {object[]} input Source-ordered raw projected samples.
 * @param {object} options Precision, cache state, optional closed axes and projection callbacks.
 * @returns {object[]} Stored interpolation samples, including midpoint insertions.
 */
export function normalizeClosedProjectionWalk(surface, input, options = {}) {
    const samples = input.map((sample) => ({ ...sample, uv: sample.uv.slice() }))
    if (!samples.length) {
        return samples
    }
    const precision = Number(options.modelPrecision) > 0 ? Number(options.modelPrecision) : 1e-7
    const closed = options.closedAxes ?? [0, 1].map((axis) => resolveBsplineSurfaceClosure(surface, axis, precision).closed)
    const cached = options.firstEndpointFromCache === true
    for (let axis = 0; axis < 2; axis += 1) {
        if (!closed[axis]) {
            continue
        }
        const [lower, upper] = axis === 0 ? surface.uDomain : surface.vDomain
        const period = upper - lower
        if (!(period > 0)) {
            continue
        }
        let first = samples[0].uv[axis]
        if (!cached) {
            while (first < lower) {
                first += period
            }
            while (first > upper) {
                first -= period
            }
            samples[0].uv[axis] = first
        }
        const periodic = axis === 0 ? surface.uPeriodic : surface.vPeriodic
        const saved = options.cachedFirstUv?.[axis]
        if (periodic && cached && Number.isFinite(saved)) {
            let minimum = lower
            let maximum = upper
            while (minimum > saved) {
                minimum -= period;
                maximum -= period
            }
            while (maximum < saved) {
                minimum += period;
                maximum += period
            }
            first = AnalyticPcurveProjection.computedInPeriod(first, minimum, maximum)
            samples[0].uv[axis] = first
        }
        const state = { adjust: false }
        let previous = first
        let minimum = first
        let maximum = first
        for (let index = 1; index < samples.length; index += 1) {
            let current = samples[index].uv[axis]
            if (Math.abs(current - previous) > period / 2) {
                const result = resolveSeamJump(samples, index, axis, period, previous, state, options)
                index = result.index
                current = result.coordinate
            }
            previous = current
            if (minimum > current) {
                minimum = current
            } else if (maximum < current) {
                maximum = current
            }
        }
        if (!cached) {
            const midpoint = 0.5 * (minimum + maximum)
            const shift = midpoint > upper ? -period : midpoint < lower ? period : 0
            if (shift !== 0) {
                for (const sample of samples) {
                    sample.uv[axis] += shift
                }
            }
        }
    }
    if (closed[1]) {
        adjustClosedVSeam(samples, surface.vDomain)
    }
    return samples
}

/**
 * Inserts a projected midpoint or shifts the current UV across a seam.
 * @param {{parameter:number, uv:number[]}[]} samples Projected sequence to update in place.
 * @param {number} index Zero-based index in the current sequence.
 * @param {number} axis Axis used by the operation.
 * @param {number} period Period in the current parameter space.
 * @param {number} previous Previous scalar in the calculation.
 * @param {{ adjust: boolean }} state Working state shared by this operation.
 * @param {object} options Optional overrides for this operation with `evaluatePoint`, `projectPoint`.
 * @returns {{ index:number, coordinate:number }} Updated sequence position and unwrapped coordinate.
 */
function resolveSeamJump(samples, index, axis, period, previous, state, options) {
    const current = samples[index].uv[axis]
    const corrected = AnalyticPcurveProjection.computedInPeriod(current, previous - period / 2, previous + period / 2)
    const tolerance = 1e-7 * period // Scale the linear tolerance by the parameter period.
    if (!state.adjust) {
        const previousParameter = samples[index - 1].parameter
        const currentParameter = samples[index].parameter
        let parameter = (previousParameter + currentParameter) / 2
        let point = options.evaluatePoint(parameter)
        let uv = options.projectPoint(point)
        const projected = AnalyticPcurveProjection.computedInPeriod(uv[axis], previous - period / 2, previous + period / 2)
        const first = Math.min(previous, corrected)
        const last = Math.max(previous, corrected)
        if (last - first <= tolerance || first <= projected && projected <= last) {
            state.adjust = true
        } else {
            let success = true
            let firstParameter = previousParameter
            let lastParameter = currentParameter
            while (Math.abs(uv[axis] - previous) >= period / 2 - tolerance || Math.abs(current - uv[axis]) >= period / 2 - tolerance) {
                if (parameter - firstParameter <= 1e-9 || lastParameter - parameter <= 1e-9) {
                    success = false
                    break
                }
                if (Math.abs(uv[axis] - previous) >= period / 2 - tolerance) {
                    lastParameter = (firstParameter + lastParameter) / 2
                } else {
                    firstParameter = (firstParameter + lastParameter) / 2
                }
                parameter = (firstParameter + lastParameter) / 2
                point = options.evaluatePoint(parameter)
                uv = options.projectPoint(point)
            }
            if (success) {
                samples.splice(index, 0, { parameter, point, uv })
                index += 1
            } else {
                state.adjust = true
            }
        }
    }
    if (state.adjust) {
        samples[index].uv[axis] = corrected
    }
    return { index, coordinate: state.adjust ? corrected : current }
}

/**
 * Applies the V-closed seam adjustment after both periodic coordinate walks.
 * @param {object[]} samples Samples used by the operation.
 * @param {[number, number]} domain V-domain bounds used to translate between equivalent seam coordinates.
 * @returns {void} Updates the selected V values in the sample chain in place.
 */
function adjustClosedVSeam(samples, [lower, upper]) {
    for (let index = 1; index < samples.length; index += 1) {
        const previous = samples[index - 1].uv
        const current = samples[index].uv
        if (Math.abs(current[1] - previous[1]) <= (upper - lower) / 2) {
            continue
        }
        const choices = [[previous, lower], [previous, upper], [current, lower], [current, upper]]
        let selected = choices[0]
        let distance = Math.abs(selected[0][1] - selected[1])
        for (const choice of choices.slice(1)) {
            const candidate = Math.abs(choice[0][1] - choice[1])
            if (candidate < distance) {
                selected = choice;
                distance = candidate
            }
        }
        selected[0][1] = selected[1]
    }
}
