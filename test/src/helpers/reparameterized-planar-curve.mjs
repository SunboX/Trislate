/**
 * Builds a planar quadratic with an independent quadratic change of parameter.
 * Composition in the power basis and conversion to Bernstein poles produces
 * both representations from the same geometry without reference output data.
 * @param {number} middle Quadratic parameter-map middle pole, between zero and one.
 * @param {number[][]} poles Reference quadratic UV poles.
 * @param {number[]} domain Physical parameter interval.
 * @returns {{curve: object, pcurve: object}} Two independent spline descriptors.
 */
export function buildReparameterizedPlanarCurve(middle, poles, domain = [0, 1]) {
    const a = 2 * middle
    const b = 1 - a
    const power = Array.from({ length: 5 }, () => [0, 0, 0])
    for (let axis = 0; axis < 2; axis += 1) {
        const constant = poles[0][axis]
        const linear = 2 * (poles[1][axis] - constant)
        const quadratic = constant - 2 * poles[1][axis] + poles[2][axis]
        power[0][axis] = constant
        power[1][axis] = linear * a
        power[2][axis] = linear * b + quadratic * a * a
        power[3][axis] = quadratic * 2 * a * b
        power[4][axis] = quadratic * b * b
    }
    const composedPoles = power.map((unused, i) => {
        return [0, 1, 2].map((axis) => {
            let value = 0
            for (let k = 0; k <= i; k += 1) value += power[k][axis] * binomial(i, k) / binomial(4, k)
            return value
        })
    })
    /** Creates a clamped polynomial descriptor in the physical domain. */
    const descriptor = (controlPoints, degree) => ({
        type: 'bspline_curve', degree, domain: domain.slice(), weights: null, controlPoints,
        knotVector: [...Array(degree + 1).fill(domain[0]), ...Array(degree + 1).fill(domain[1])]
    })
    return {
        curve: descriptor(poles.map((point) => [point[0], point[1], 0]), 2),
        pcurve: descriptor(composedPoles, 4)
    }
}

/** Computes the small exact integer binomial coefficients used for polynomial conversion. */
function binomial(n, k) {
    let value = 1
    for (let i = 1; i <= k; i += 1) value = value * (n - i + 1) / i
    return value
}
