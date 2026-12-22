/**
 * Converts homogeneous cached curve derivatives into Cartesian derivatives.
 *
 * @param {number[][]} weightedDerivatives Homogeneous derivatives from the cache polynomial.
 * @param {number} maxDerivativeOrder Highest derivative order present.
 * @returns {number[][]} Cartesian derivatives.
 * @private
 */
export function resolveRationalBsplineCurveCacheDerivatives(weightedDerivatives, maxDerivativeOrder) {
    const inverse = 1 / weightedDerivatives[0][3]
    const point = weightedDerivatives[0].slice(0, 3)
    for (let component = 0; component < 3; component += 1) {
        point[component] *= inverse
    }
    const derivatives = [point]

    if (maxDerivativeOrder >= 1) {
        const firstWeightDerivative = weightedDerivatives[1][3]
        const firstDerivative = weightedDerivatives[1].slice(0, 3)
        for (let component = 0; component < 3; component += 1) {
            firstDerivative[component] -= firstWeightDerivative * point[component]
            firstDerivative[component] *= inverse
        }
        derivatives.push(firstDerivative)
    }

    if (maxDerivativeOrder >= 2) {
        const firstDerivative = derivatives[1]
        const firstWeightDerivative = weightedDerivatives[1][3]
        // B-spline curve evaluation and polynomial evaluation retain the requested rational derivative order even beyond the
        // polynomial degree: a linear denominator can give a degree-one curve nonzero second derivative.
        const secondHomogeneousDerivative = weightedDerivatives[2] ?? [0, 0, 0, 0]
        const secondWeightDerivative = secondHomogeneousDerivative[3]
        const secondDerivative = secondHomogeneousDerivative.slice(0, 3)
        for (let component = 0; component < 3; component += 1) {
            secondDerivative[component] -= 2 * firstWeightDerivative * firstDerivative[component]
            secondDerivative[component] -= secondWeightDerivative * point[component]
            secondDerivative[component] *= inverse
        }
        derivatives.push(secondDerivative)
    }

    if (maxDerivativeOrder >= 3) {
        const firstWeightDerivative = weightedDerivatives[1][3]
        const secondWeightDerivative = weightedDerivatives[2]?.[3] ?? 0
        const thirdHomogeneousDerivative = weightedDerivatives[3] ?? [0, 0, 0, 0]
        const thirdDerivative = thirdHomogeneousDerivative.slice(0, 3)
        // Rational polynomial differentiation subtracts increasing denominator orders before
        // multiplying by the reciprocal zeroth weight, including lower-degree curves.
        for (let component = 0; component < 3; component += 1) {
            thirdDerivative[component] -= 3 * firstWeightDerivative * derivatives[2][component]
            thirdDerivative[component] -= 3 * secondWeightDerivative * derivatives[1][component]
            thirdDerivative[component] -= thirdHomogeneousDerivative[3] * point[component]
            thirdDerivative[component] *= inverse
        }
        derivatives.push(thirdDerivative)
    }

    return derivatives
}

/**
 * Applies {@link resolveRationalBsplineCurveCacheDerivatives} to packed homogeneous rows.
 *
 * Rational polynomial differentiation reads the numerator and weight derivatives in place; only the
 * Cartesian vectors it produces are owned results. Every component follows the same
 * subtraction order and final multiplication by the reciprocal zeroth weight, and orders
 * above `presentOrder` read as zero rows exactly like the tuple version's padding.
 *
 * @param {ArrayLike<number>} rows Homogeneous derivatives; order `k` occupies `rows[offset + 4k]` through `rows[offset + 4k + 3]`.
 * @param {number} offset First scalar of the zeroth-order row.
 * @param {number} presentOrder Highest homogeneous order stored in `rows`.
 * @param {number} maxDerivativeOrder Highest Cartesian order to return.
 * @returns {number[][]} Newly owned Cartesian derivatives from order zero through `maxDerivativeOrder`.
 * @internal
 */
export function resolveRationalBsplineCurveCacheDerivativeRows(rows, offset, presentOrder, maxDerivativeOrder) {
    if (maxDerivativeOrder >= 1 && presentOrder < 1) {
        // The tuple conversion requires a first homogeneous row; keep its exact behavior.
        const weightedDerivatives = [Array.from({ length: 4 }, (unusedValue, axis) => rows[offset + axis])]
        return resolveRationalBsplineCurveCacheDerivatives(weightedDerivatives, maxDerivativeOrder)
    }
    const inverse = 1 / rows[offset + 3]
    const pointX = rows[offset] * inverse
    const pointY = rows[offset + 1] * inverse
    const pointZ = rows[offset + 2] * inverse
    const derivatives = [[pointX, pointY, pointZ]]
    if (maxDerivativeOrder < 1) {
        return derivatives
    }

    const firstWeightDerivative = rows[offset + 7]
    const firstX = (rows[offset + 4] - firstWeightDerivative * pointX) * inverse
    const firstY = (rows[offset + 5] - firstWeightDerivative * pointY) * inverse
    const firstZ = (rows[offset + 6] - firstWeightDerivative * pointZ) * inverse
    derivatives.push([firstX, firstY, firstZ])
    if (maxDerivativeOrder < 2) {
        return derivatives
    }

    // A linear denominator still gives a degree-one curve nonzero second derivative; absent rows are zero.
    const secondOffset = presentOrder >= 2 ? offset + 8 : -1
    const secondWeightDerivative = secondOffset >= 0 ? rows[secondOffset + 3] : 0
    const doubledFirstWeightDerivative = 2 * firstWeightDerivative
    const secondX = ((secondOffset >= 0 ? rows[secondOffset] : 0) - doubledFirstWeightDerivative * firstX - secondWeightDerivative * pointX) * inverse
    const secondY = ((secondOffset >= 0 ? rows[secondOffset + 1] : 0) - doubledFirstWeightDerivative * firstY - secondWeightDerivative * pointY) * inverse
    const secondZ = ((secondOffset >= 0 ? rows[secondOffset + 2] : 0) - doubledFirstWeightDerivative * firstZ - secondWeightDerivative * pointZ) * inverse
    derivatives.push([secondX, secondY, secondZ])
    if (maxDerivativeOrder < 3) {
        return derivatives
    }

    // Rational polynomial differentiation subtracts increasing denominator orders before the reciprocal weight.
    const thirdOffset = presentOrder >= 3 ? offset + 12 : -1
    const thirdWeightDerivative = thirdOffset >= 0 ? rows[thirdOffset + 3] : 0
    const tripledFirstWeightDerivative = 3 * firstWeightDerivative
    const tripledSecondWeightDerivative = 3 * secondWeightDerivative
    derivatives.push([
        ((thirdOffset >= 0 ? rows[thirdOffset] : 0) -
            tripledFirstWeightDerivative * secondX -
            tripledSecondWeightDerivative * firstX -
            thirdWeightDerivative * pointX) *
            inverse,
        ((thirdOffset >= 0 ? rows[thirdOffset + 1] : 0) -
            tripledFirstWeightDerivative * secondY -
            tripledSecondWeightDerivative * firstY -
            thirdWeightDerivative * pointY) *
            inverse,
        ((thirdOffset >= 0 ? rows[thirdOffset + 2] : 0) -
            tripledFirstWeightDerivative * secondZ -
            tripledSecondWeightDerivative * firstZ -
            thirdWeightDerivative * pointZ) *
            inverse
    ])
    return derivatives
}

/**
 * Writes the first {@link resolveRationalBsplineCurveCacheDerivativeRows} orders into packed storage.
 *
 * Every component follows exactly the same subtraction order and final multiplication by the
 * reciprocal zeroth weight as the owning conversion; only the destination differs. Order `k` of
 * axis `a` lands at `out[3k + a]`. Orders from `maxDerivativeOrder + 1` through two are left untouched.
 *
 * @param {ArrayLike<number>} rows Homogeneous derivatives; order `k` occupies `rows[offset + 4k]` through `rows[offset + 4k + 3]`.
 * @param {number} offset First scalar of the zeroth-order row.
 * @param {number} presentOrder Highest homogeneous order stored in `rows`, at least one when a derivative is requested.
 * @param {number} maxDerivativeOrder Highest Cartesian order to write, one or two.
 * @param {Float64Array|number[]} out Destination for `3 * (maxDerivativeOrder + 1)` values; must not alias `rows`.
 * @returns {boolean} Whether the orders were written; false leaves the request to the owning conversion.
 * @internal
 */
export function writeRationalBsplineCurveCacheDerivativeRows(rows, offset, presentOrder, maxDerivativeOrder, out) {
    if (maxDerivativeOrder < 1 || maxDerivativeOrder > 2 || presentOrder < 1) {
        return false
    }
    const inverse = 1 / rows[offset + 3]
    const pointX = rows[offset] * inverse
    const pointY = rows[offset + 1] * inverse
    const pointZ = rows[offset + 2] * inverse
    out[0] = pointX
    out[1] = pointY
    out[2] = pointZ

    const firstWeightDerivative = rows[offset + 7]
    const firstX = (rows[offset + 4] - firstWeightDerivative * pointX) * inverse
    const firstY = (rows[offset + 5] - firstWeightDerivative * pointY) * inverse
    const firstZ = (rows[offset + 6] - firstWeightDerivative * pointZ) * inverse
    out[3] = firstX
    out[4] = firstY
    out[5] = firstZ
    if (maxDerivativeOrder < 2) {
        return true
    }

    // A linear denominator still gives a degree-one curve nonzero second derivative; absent rows are zero.
    const secondOffset = presentOrder >= 2 ? offset + 8 : -1
    const secondWeightDerivative = secondOffset >= 0 ? rows[secondOffset + 3] : 0
    const doubledFirstWeightDerivative = 2 * firstWeightDerivative
    out[6] =
        ((secondOffset >= 0 ? rows[secondOffset] : 0) - doubledFirstWeightDerivative * firstX - secondWeightDerivative * pointX) * inverse
    out[7] =
        ((secondOffset >= 0 ? rows[secondOffset + 1] : 0) - doubledFirstWeightDerivative * firstY - secondWeightDerivative * pointY) *
        inverse
    out[8] =
        ((secondOffset >= 0 ? rows[secondOffset + 2] : 0) - doubledFirstWeightDerivative * firstZ - secondWeightDerivative * pointZ) *
        inverse
    return true
}
