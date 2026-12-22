/** Finds distinct bracketed roots of the curve extrema equation. */
export class CurveExtremaRoots {
    static #FUNCTION_TOLERANCE = 1e-10

    /**
     * Finds roots by bracketing sign changes, inspecting exact sample zeros and testing the interval endpoints.
     *
     * @param {(parameter: number) => {value: number, derivative: number}} evaluateState Stationarity residual and derivative.
     * @param {number} firstParameter Search start.
     * @param {number} lastParameter Search end.
     * @param {number} sampleCount Requested sample count, doubled with a minimum of 20 subdivisions.
     * @param {number} parameterTolerance Parameter resolution for root refinement.
     * @param {(parameter: number) => number} [evaluateValue] Scalar residual evaluator. Defaults to the value from evaluateState.
     * @param {number[]|null} [sampledValues=null] Optional residuals at every subdivision boundary in increasing order.
     * @returns {number[]} Root parameters.
     */
    static findRoots(
        evaluateState,
        firstParameter,
        lastParameter,
        sampleCount,
        parameterTolerance,
        evaluateValue = (parameter) => evaluateState(parameter).value,
        sampledValues = null
    ) {
        const lower = Math.min(firstParameter, lastParameter)
        const upper = Math.max(firstParameter, lastParameter)
        const count = Math.max(sampleCount * 2, 20)
        const duplicateTolerance = 1e-10 * (Math.abs(lower) + Math.abs(upper))
        const tolerance = Math.max(parameterTolerance, duplicateTolerance)
        const step = (upper - lower) / count
        const values = sampledValues ?? []
        if (!sampledValues) {
            CurveExtremaRoots.visitRootSamples(lower, upper, count, (sample) => values.push(evaluateValue(sample)))
        }

        const roots = []
        let parameter = lower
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

        // Repeated step addition and multiplication by the sample index can round differently.
        // Reconstruct the parameter by multiplication for an exact zero, then check the half-step
        // to its right. Both probes stay inside the search interval.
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

        if (Math.abs(values[0]) <= CurveExtremaRoots.#FUNCTION_TOLERANCE) {
            CurveExtremaRoots.appendDistinctRoot(roots, lower, duplicateTolerance)
        }
        if (Math.abs(values[values.length - 1]) <= CurveExtremaRoots.#FUNCTION_TOLERANCE) {
            CurveExtremaRoots.appendDistinctRoot(roots, upper, duplicateTolerance)
        }
        return roots
    }

    /**
     * Tests whether {@link CurveExtremaRoots.findRoots} can return a root for a sampled lattice. Its three passes
     * react to a sign change between neighbors, to an exact zero and to an end value within the function tolerance.
     * @param {number[]} values Function values on the complete parameter grid.
     * @returns {boolean} False only when `findRoots` returns an empty list without evaluating the function.
     */
    static mayContainRoot(values) {
        const last = values.length - 1
        if (
            Math.abs(values[0]) <= CurveExtremaRoots.#FUNCTION_TOLERANCE ||
            Math.abs(values[last]) <= CurveExtremaRoots.#FUNCTION_TOLERANCE
        ) {
            return true
        }
        let previous = values[0]
        for (let index = 1; index <= last; index += 1) {
            const value = values[index]
            if (value === 0 || (previous < 0 && value > 0) || (previous > 0 && value < 0)) {
                return true
            }
            previous = value
        }
        return false
    }

    /**
     * Visits samples in increasing parameter order, accumulating the step after each evaluation.
     * Shared pcurve adaptors can evaluate multiple targets on this identical lattice.
     * @param {number} lower First parameter.
     * @param {number} upper Last parameter.
     * @param {number} count Number of subdivisions.
     * @param {function(number): void} visit Evaluates a sample.
     * @returns {void}
     */
    static visitRootSamples(lower, upper, count, visit) {
        const step = (upper - lower) / count
        let parameter = lower
        for (let index = 0; index <= count; index += 1, parameter += step) {
            if (parameter > upper) {
                parameter = upper
            }
            visit(parameter)
        }
    }

    /**
     * Refines a sign-changing bracket with Brent's method, then accepts Newton steps that reduce the residual.
     *
     * @param {(parameter: number) => {value: number, derivative: number}} evaluateState Stationarity residual and derivative.
     * @param {number} firstParameter Bracket start.
     * @param {number} firstValue Function value at the start.
     * @param {number} lastParameter Bracket end.
     * @param {number} lastValue Function value at the end.
     * @param {number} tolerance Parameter tolerance.
     * @param {(parameter: number) => number} evaluateValue Scalar residual for bracket updates.
     * @returns {number} Root parameter.
     */
    static solveBracketedCurveRoot(evaluateState, firstParameter, firstValue, lastParameter, lastValue, tolerance, evaluateValue) {
        let a = firstParameter
        let b = lastParameter
        let c = lastParameter
        let d = 0
        let e = 0
        let valueA = firstValue
        let valueB = lastValue
        let valueC = lastValue
        const halfTolerance = tolerance * 0.5

        for (let iteration = 1; iteration <= 100; iteration += 1) {
            if ((valueB > 0 && valueC > 0) || (valueB < 0 && valueC < 0)) {
                c = a
                valueC = valueA
                e = b - a
                d = e
            }
            if (Math.abs(valueC) < Math.abs(valueB)) {
                a = b
                b = c
                c = a
                valueA = valueB
                valueB = valueC
                valueC = valueA
            }

            const activeTolerance = 2e-14 * Math.abs(b) + halfTolerance
            const midpoint = 0.5 * (c - b)
            if (Math.abs(midpoint) < activeTolerance || valueB === 0) {
                return CurveExtremaRoots.#polishCurveRoot(evaluateState, firstParameter, lastParameter, b, valueB, evaluateValue)
            }

            if (Math.abs(e) >= activeTolerance && Math.abs(valueA) > Math.abs(valueB)) {
                const ratio = valueB / valueA
                let numerator
                let denominator
                if (a === c) {
                    numerator = midpoint * ratio
                    numerator += numerator
                    denominator = 1 - ratio
                } else {
                    denominator = valueA / valueC
                    const secondRatio = valueB / valueC
                    numerator = ratio * ((midpoint + midpoint) * denominator * (denominator - secondRatio) - (b - a) * (secondRatio - 1))
                    denominator = (denominator - 1) * (secondRatio - 1) * (ratio - 1)
                }
                if (numerator > 0) {
                    denominator = -denominator
                }
                numerator = Math.abs(numerator)
                const firstLimit = 3 * midpoint * denominator - Math.abs(activeTolerance * denominator)
                const secondLimit = Math.abs(e * denominator)
                if (numerator + numerator < (firstLimit < secondLimit ? firstLimit : secondLimit)) {
                    e = d
                    d = numerator / denominator
                } else {
                    d = midpoint
                    e = d
                }
            } else {
                d = midpoint
                e = d
            }

            a = b
            valueA = valueB
            b += Math.abs(d) > activeTolerance ? d : midpoint >= 0 ? Math.abs(activeTolerance) : -Math.abs(activeTolerance)
            valueB = evaluateValue(b)
        }
        return b
    }

    /**
     * Appends a finite root if no stored root lies within the duplicate tolerance.
     *
     * @param {number[]} roots Existing roots, extended in place.
     * @param {number} root Candidate root.
     * @param {number} tolerance Duplicate tolerance.
     * @returns {void}
     */
    static appendDistinctRoot(roots, root, tolerance) {
        if (Number.isFinite(root) && !roots.some((candidate) => Math.abs(candidate - root) <= tolerance)) {
            roots.push(root)
        }
    }

    /**
     * Applies bounded Newton steps to the Brent estimate while the absolute residual strictly decreases.
     *
     * @param {(parameter: number) => {value: number, derivative: number}} evaluateState Stationarity residual and derivative.
     * @param {number} lower Bracket lower bound.
     * @param {number} upper Bracket upper bound.
     * @param {number} initialParameter Brent result.
     * @param {number} initialValue Function value at the Brent result.
     * @param {(parameter: number) => number} evaluateValue Scalar residual for testing each trial parameter.
     * @returns {number} Best accepted root.
     */
    static #polishCurveRoot(evaluateState, lower, upper, initialParameter, initialValue, evaluateValue) {
        let root = initialParameter
        let rootValue = initialValue
        let parameter = initialParameter
        let iterationsLeft = 5
        let accepted
        do {
            accepted = false
            const state = evaluateState(parameter)
            if (state.derivative > 1e-10 || state.derivative < -1e-10) {
                parameter -= state.value / state.derivative
            }
            if (parameter <= upper && parameter >= lower) {
                const value = evaluateValue(parameter)
                if (Math.abs(value) < Math.abs(rootValue)) {
                    root = parameter
                    rootValue = value
                    accepted = true
                }
            }
        } while (accepted && --iterationsLeft >= 0)
        return root
    }
}
