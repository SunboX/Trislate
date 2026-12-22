/**
 * Refines a bracketed root with Brent iteration followed by Newton corrections.
 * @param {(parameter: number) => ({residual: number, derivative: number}|null)} evaluate Scalar value and derivative.
 * @param {number} firstParameter Lower bracket parameter.
 * @param {number} firstResidual Lower bracket value.
 * @param {number} secondParameter Upper bracket parameter.
 * @param {number} secondResidual Upper bracket value.
 * @param {number} tolerance Parameter tolerance.
 * @returns {number} Retained root parameter.
 */
export function solveBracketedFunctionRoot(evaluate, firstParameter, firstResidual, secondParameter, secondResidual, tolerance) {
    let previousParameter = firstParameter
    let parameter = secondParameter
    let bracketParameter = secondParameter
    let previousResidual = firstResidual
    let residual = secondResidual
    let bracketResidual = secondResidual
    let previousStep = 0
    let step = 0
    const halfTolerance = 0.5 * tolerance

    for (let iteration = 0; iteration < 100; iteration += 1) {
        if ((residual > 0 && bracketResidual > 0) || (residual < 0 && bracketResidual < 0)) {
            bracketParameter = previousParameter
            bracketResidual = previousResidual
            previousStep = parameter - previousParameter
            step = previousStep
        }
        if (Math.abs(bracketResidual) < Math.abs(residual)) {
            previousParameter = parameter
            parameter = bracketParameter
            bracketParameter = previousParameter
            previousResidual = residual
            residual = bracketResidual
            bracketResidual = previousResidual
        }

        const currentTolerance = 2e-14 * Math.abs(parameter) + halfTolerance
        const midpoint = 0.5 * (bracketParameter - parameter)
        if (Math.abs(midpoint) < currentTolerance || residual === 0) {
            const preNewtonParameter = parameter
            const newtonTrace = []
            let newtonParameter = parameter
            for (let newtonIteration = 0; newtonIteration < 6; newtonIteration += 1) {
                const state = evaluate(newtonParameter)
                if (!state) {
                    break
                }
                newtonTrace.push({ parameter: newtonParameter, residual: state.residual, derivative: state.derivative })
                let candidateParameter = newtonParameter
                if (Math.abs(state.derivative) > 1e-10) {
                    candidateParameter -= state.residual / state.derivative
                }
                if (candidateParameter < firstParameter || candidateParameter > secondParameter) {
                    break
                }
                const candidateState = evaluate(candidateParameter)
                if (!candidateState || !(Math.abs(candidateState.residual) < Math.abs(residual))) {
                    break
                }
                parameter = candidateParameter
                residual = candidateState.residual
                newtonParameter = candidateParameter
            }
            if (typeof process !== 'undefined' && process?.env?.DEBUG_ISO_CURVE_ROOT === '1') {
                console.log(
                    'CURVE_ROOT_ITERATION',
                    JSON.stringify({
                        firstParameter,
                        firstResidual,
                        secondParameter,
                        secondResidual,
                        tolerance,
                        preNewtonParameter,
                        root: parameter,
                        newtonTrace
                    })
                )
            }
            return parameter
        }

        if (Math.abs(previousStep) >= currentTolerance && Math.abs(previousResidual) > Math.abs(residual)) {
            const ratio = residual / previousResidual
            let numerator
            let denominator
            if (previousParameter === bracketParameter) {
                numerator = 2 * midpoint * ratio
                denominator = 1 - ratio
            } else {
                const previousBracketRatio = previousResidual / bracketResidual
                const currentBracketRatio = residual / bracketResidual
                numerator =
                    ratio *
                    (2 * midpoint * previousBracketRatio * (previousBracketRatio - currentBracketRatio) -
                        (parameter - previousParameter) * (currentBracketRatio - 1))
                denominator = (previousBracketRatio - 1) * (currentBracketRatio - 1) * (ratio - 1)
            }
            if (numerator > 0) {
                denominator = -denominator
            }
            numerator = Math.abs(numerator)
            const firstLimit = 3 * midpoint * denominator - Math.abs(currentTolerance * denominator)
            const secondLimit = Math.abs(previousStep * denominator)
            if (2 * numerator < Math.min(firstLimit, secondLimit)) {
                previousStep = step
                step = numerator / denominator
            } else {
                step = midpoint
                previousStep = step
            }
        } else {
            step = midpoint
            previousStep = step
        }

        previousParameter = parameter
        previousResidual = residual
        parameter += Math.abs(step) > currentTolerance ? step : midpoint >= 0 ? Math.abs(currentTolerance) : -Math.abs(currentTolerance)
        residual = evaluate(parameter)?.residual ?? Infinity
    }

    return parameter
}
