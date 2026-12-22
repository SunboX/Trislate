import { PcurveBandMatrix } from '../../bspline/projected-pcurves/interpolation-band-matrix.mjs'

/**
 * Builds parameter correspondence interpolation's scalar change-of-variable cubic.
 * The correspondence stations supply the interior knots and value constraints;
 * duplicate endpoint parameters carry the independently computed tangent ratios.
 * @param {{parameter3d: number, parameter2d: number}[]} samples Increasing correspondence stations, including both endpoints.
 * @param {number[]} tangents First and last derivative of the parameter map.
 * @returns {object|null} Scalar B-spline descriptor, or a singular interpolation system.
 */
export function interpolateSharedParameterMap(samples, tangents) {
    if (samples.length < 2 || tangents.length !== 2) {
        return null
    }
    const first = samples[0]
    const last = samples.at(-1)
    const poleCount = samples.length + 2
    const parameters = [first.parameter3d, ...samples.map((sample) => sample.parameter3d), last.parameter3d]
    const contactOrders = Array(poleCount).fill(0)
    contactOrders[1] = contactOrders[poleCount - 2] = 1
    const knots = [
        ...Array(4).fill(first.parameter3d),
        ...samples.slice(1, -1).map((sample) => sample.parameter3d),
        ...Array(4).fill(last.parameter3d)
    ]
    const values = [
        first.parameter2d,
        tangents[0],
        ...samples.slice(1, -1).map((sample) => sample.parameter2d),
        tangents[1],
        last.parameter2d
    ]
    const matrix = PcurveBandMatrix.buildInterpolationBandMatrix(poleCount, 3, knots, parameters, contactOrders, 3, 3)
    if (!matrix.length || !PcurveBandMatrix.factorBandMatrix(matrix, 3, 3)) {
        return null
    }
    const poles = PcurveBandMatrix.solveBandSystem(matrix, 3, 3, values)
    return {
        type: 'bspline_curve',
        degree: 3,
        controlPoints: poles.map((value) => [value, 0, 0]),
        knotVector: knots,
        weights: null,
        domain: [first.parameter3d, last.parameter3d]
    }
}

/**
 * Evaluates the scalar map with B-spline evaluation's basis-dot arithmetic.
 * This overload differs from geometry evaluation's polynomial cache and from the
 * local-pole De Boor evaluator, including when only point evaluation is requested.
 * @param {object} map Cubic scalar map descriptor.
 * @param {number} parameter 3D-curve parameter.
 * @param {number} [derivativeOrder=0] Highest derivative, zero or one.
 * @returns {number[]|null} Value and requested derivative, or a singular basis.
 */
export function evaluateSharedParameterMap(map, parameter, derivativeOrder = 0) {
    const basis = PcurveBandMatrix.evaluateBsplineBasis(
        derivativeOrder,
        map.degree + 1,
        map.knotVector,
        parameter,
        map.controlPoints.length
    )
    if (!basis) {
        return null
    }
    return basis.rows.map((row) => {
        let value = 0
        for (let i = 0; i <= map.degree; i += 1) {
            value += map.controlPoints[basis.firstNonZeroIndex + i][0] * row[i]
        }
        return value
    })
}
