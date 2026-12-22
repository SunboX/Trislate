/**
 * Evaluates one curve-cache polynomial and its local-parameter derivatives.
 *
 * @param {number} parameter Local span parameter.
 * @param {number} degree Polynomial degree.
 * @param {number} dimension Coefficient dimension.
 * @param {number[]} coefficients Low-to-high polynomial coefficients.
 * @param {number} derivativeOrder Highest derivative order.
 * @returns {number[][]} Derivative values from order 0 upward.
 * @private
 */
export function evaluateBsplineCurveCachePolynomialDerivatives(parameter, degree, dimension, coefficients, derivativeOrder) {
    const maxDerivativeOrder = Math.max(0, Math.min(Number(derivativeOrder) || 0, 3, degree))

    // Specialize the polynomial point and first two derivatives for three coordinates.
    // Keep the same ordered Horner reductions in local scalars; homogeneous
    // conversion and higher derivatives retain the generic dimension loop.
    if (dimension === 3 && maxDerivativeOrder <= 2) {
        if (maxDerivativeOrder === 0) {
            return evaluateXyzPoint(parameter, degree, coefficients)
        }
        if (maxDerivativeOrder === 1) {
            return evaluateXyzFirst(parameter, degree, coefficients)
        }
        return evaluateXyzSecond(parameter, degree, coefficients)
    }

    const value = coefficients.slice(degree * dimension, (degree + 1) * dimension)
    // Allocate only the requested derivative
    // storage. Every returned vector is already owned by this evaluation.
    const firstDerivative = maxDerivativeOrder >= 1 ? new Array(dimension).fill(0) : null
    const secondDerivative = maxDerivativeOrder >= 2 ? new Array(dimension).fill(0) : null
    const thirdDerivative = maxDerivativeOrder >= 3 ? new Array(dimension).fill(0) : null

    for (let degreeIndex = 0; degreeIndex < degree; degreeIndex += 1) {
        const coefficientOffset = (degree - 1 - degreeIndex) * dimension
        for (let axis = 0; axis < dimension; axis += 1) {
            const currentValue = value[axis]
            if (maxDerivativeOrder >= 3) {
                thirdDerivative[axis] = thirdDerivative[axis] * parameter + secondDerivative[axis] * 3
            }
            if (maxDerivativeOrder >= 2) {
                const currentFirstDerivative = firstDerivative[axis]
                secondDerivative[axis] = secondDerivative[axis] * parameter + currentFirstDerivative * 2
                firstDerivative[axis] = currentFirstDerivative * parameter + currentValue
            } else if (maxDerivativeOrder >= 1) {
                firstDerivative[axis] = firstDerivative[axis] * parameter + currentValue
            }
            value[axis] = currentValue * parameter + coefficients[coefficientOffset + axis]
        }
    }

    const results = [value]
    if (maxDerivativeOrder >= 1) {
        results.push(firstDerivative)
    }
    if (maxDerivativeOrder >= 2) {
        results.push(secondDerivative)
    }
    if (maxDerivativeOrder >= 3) {
        results.push(thirdDerivative)
    }
    return results
}

/**
 * Writes the generic-dimension branch of {@link evaluateBsplineCurveCachePolynomialDerivatives}
 * into caller-owned packed storage instead of one owned vector per order.
 *
 * Components are independent in the polynomial evaluation Horner recurrence, so each axis runs the same ordered
 * multiply-add chain in scalars. Order `k` of axis `a` lands at `out[k * dimension + a]`.
 *
 * @param {number} parameter Local span parameter.
 * @param {number} degree Polynomial degree.
 * @param {number} dimension Coefficient dimension.
 * @param {number[]} coefficients Low-to-high polynomial coefficients.
 * @param {number} maxDerivativeOrder Highest derivative order, already clamped to `[0, min(3, degree)]`.
 * @param {number[]} out Storage for `(maxDerivativeOrder + 1) * dimension` values; must not alias `coefficients`.
 * @returns {number[]} `out`, overwritten from index zero.
 * @internal
 */
export function evaluateBsplineCurveCachePolynomialDerivativesInto(parameter, degree, dimension, coefficients, maxDerivativeOrder, out) {
    const leadingOffset = degree * dimension
    for (let axis = 0; axis < dimension; axis += 1) {
        let value = coefficients[leadingOffset + axis]
        let firstDerivative = 0
        let secondDerivative = 0
        let thirdDerivative = 0
        for (let degreeIndex = 0; degreeIndex < degree; degreeIndex += 1) {
            const currentValue = value
            if (maxDerivativeOrder >= 3) {
                thirdDerivative = thirdDerivative * parameter + secondDerivative * 3
            }
            if (maxDerivativeOrder >= 2) {
                const currentFirstDerivative = firstDerivative
                secondDerivative = secondDerivative * parameter + currentFirstDerivative * 2
                firstDerivative = currentFirstDerivative * parameter + currentValue
            } else if (maxDerivativeOrder >= 1) {
                firstDerivative = firstDerivative * parameter + currentValue
            }
            value = currentValue * parameter + coefficients[(degree - 1 - degreeIndex) * dimension + axis]
        }
        out[axis] = value
        if (maxDerivativeOrder >= 1) {
            out[dimension + axis] = firstDerivative
        }
        if (maxDerivativeOrder >= 2) {
            out[2 * dimension + axis] = secondDerivative
        }
        if (maxDerivativeOrder >= 3) {
            out[3 * dimension + axis] = thirdDerivative
        }
    }
    return out
}

/**
 * Evaluates XYZ with Horner's rule.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @param {number} degree Degree used by the operation.
 * @param {number[]} coefficients Coefficients used by the operation.
 * @returns {unknown[][]} XYZ point.
 */
function evaluateXyzPoint(parameter, degree, coefficients) {
    let offset = degree * 3
    let x = coefficients[offset + 0]
    let y = coefficients[offset + 1]
    let z = coefficients[offset + 2]
    for (offset -= 3; offset >= 0; offset -= 3) {
        x = x * parameter + coefficients[offset + 0]
        y = y * parameter + coefficients[offset + 1]
        z = z * parameter + coefficients[offset + 2]
    }
    return [[x, y, z]]
}

/**
 * Evaluates XYZ and its first derivative with Horner's rule.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @param {number} degree Degree used by the operation.
 * @param {number[]} coefficients Coefficients used by the operation.
 * @returns {unknown[][]} XYZ first.
 */
function evaluateXyzFirst(parameter, degree, coefficients) {
    let offset = degree * 3
    let x = coefficients[offset + 0]
    let y = coefficients[offset + 1]
    let z = coefficients[offset + 2]
    let d1x = 0
    let d1y = 0
    let d1z = 0
    for (offset -= 3; offset >= 0; offset -= 3) {
        d1x = d1x * parameter + x
        d1y = d1y * parameter + y
        d1z = d1z * parameter + z
        x = x * parameter + coefficients[offset + 0]
        y = y * parameter + coefficients[offset + 1]
        z = z * parameter + coefficients[offset + 2]
    }
    return [
        [x, y, z],
        [d1x, d1y, d1z]
    ]
}

/**
 * Evaluates XYZ and its first two derivatives with Horner's rule.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @param {number} degree Degree used by the operation.
 * @param {number[]} coefficients Coefficients used by the operation.
 * @returns {unknown[][]} XYZ second.
 */
function evaluateXyzSecond(parameter, degree, coefficients) {
    let offset = degree * 3
    let x = coefficients[offset + 0]
    let y = coefficients[offset + 1]
    let z = coefficients[offset + 2]
    let d1x = 0
    let d1y = 0
    let d1z = 0
    let d2x = 0
    let d2y = 0
    let d2z = 0
    for (offset -= 3; offset >= 0; offset -= 3) {
        d2x = d2x * parameter + d1x * 2
        d2y = d2y * parameter + d1y * 2
        d2z = d2z * parameter + d1z * 2
        d1x = d1x * parameter + x
        d1y = d1y * parameter + y
        d1z = d1z * parameter + z
        x = x * parameter + coefficients[offset + 0]
        y = y * parameter + coefficients[offset + 1]
        z = z * parameter + coefficients[offset + 2]
    }
    return [
        [x, y, z],
        [d1x, d1y, d1z],
        [d2x, d2y, d2z]
    ]
}
