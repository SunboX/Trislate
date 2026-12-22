import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'


test('cached B-spline curve spans preserve exact rational and non-rational derivatives', () => {
    for (const degree of [1, 2, 3, 5]) {
        for (const rational of [false, true]) {
            const curve = createCurve(degree, rational)
            const equalCurve = cloneCurve(curve)
            for (const parameter of [0, 0.125, 0.37, 0.72, 1]) {
                const expectedPoint = BsplineCurve.evaluatePoint(equalCurve, parameter)
                const expectedDerivatives = BsplineCurve.evaluateDerivatives(equalCurve, parameter, 2)

                assert.deepEqual(BsplineCurve.evaluatePoint(curve, parameter), expectedPoint)
                assert.deepEqual(BsplineCurve.evaluateDerivatives(curve, parameter, 2), expectedDerivatives)
                assert.deepEqual(BsplineCurve.evaluateDerivatives(curve, parameter, 2), expectedDerivatives)
            }
        }
    }
})

test('rational degree-one curves retain nonzero second derivatives in local and cached spans', () => {
    const curve = {
        type: 'bspline_curve',
        degree: 1,
        knotVector: [0, 0, 1, 1],
        domain: [0, 1],
        controlPoints: [[0, 0, 0], [1, 0, 0]],
        weights: [1, 2]
    }
    // Local polynomial differentiation retains the requested derivative order for
    // rational curves. For x(u) = 2u/(1+u), x''(u) = -4/(1+u)^3 even though the curve has degree one.
    for (const [parameter, expectedSecond] of [[0, -4], [0.5, -32 / 27], [1, -0.5]]) {
        const cached = BsplineCurve.evaluateDerivatives(curve, parameter, 2)
        const local = BsplineCurve.evaluateLocalDerivatives(curve, parameter, 2)
        assert.deepEqual(cached, local)
        assert.deepEqual(cached[2], [expectedSecond, 0, 0])
    }
    assert.deepEqual(BsplineCurve.evaluateDerivatives(curve, 0, 2), [[0, 0, 0], [2, 0, 0], [-4, 0, 0]])
    assert.deepEqual(BsplineCurve.evaluateDerivatives(curve, 1, 2), [[1, 0, 0], [0.5, 0, 0], [-0.5, 0, 0]])
})

test('cached B-spline curve spans reset when guarded descriptor arrays are replaced', () => {
    const curve = createCurve(3, true)
    BsplineCurve.evaluateDerivatives(curve, 0.37, 2)

    curve.controlPoints = curve.controlPoints.map((point, index) => [point[0] + index * 0.125, point[1] - index * 0.0625, point[2]])
    assert.deepEqual(BsplineCurve.evaluateDerivatives(curve, 0.37, 2), BsplineCurve.evaluateDerivatives(cloneCurve(curve), 0.37, 2))

    curve.knotVector = createOpenKnotVector(curve.controlPoints.length, curve.degree, [0.2, 0.6, 0.85])
    assert.deepEqual(BsplineCurve.evaluateDerivatives(curve, 0.72, 2), BsplineCurve.evaluateDerivatives(cloneCurve(curve), 0.72, 2))

    curve.weights = curve.weights.map((weight, index) => weight + index * 0.05)
    assert.deepEqual(BsplineCurve.evaluateDerivatives(curve, 0.72, 2), BsplineCurve.evaluateDerivatives(cloneCurve(curve), 0.72, 2))
})

test('periodic B-spline curves wrap active poles across the final principal span', () => {
    const periodicCurve = {
        type: 'bspline_curve',
        degree: 2,
        controlPoints: [
            [0, 0, 0],
            [1, 2, 0.5],
            [2, 0, 1],
            [1, -2, 1.5],
            [-0.5, -1, 0.75]
        ],
        knotVector: [-1, 0, 0, 1, 2, 3, 4, 4, 5],
        weights: [1, 0.8, 1.25, 0.9, 1.1],
        periodic: true,
        domain: [0, 4]
    }
    const explicitlyWrappedCurve = {
        ...periodicCurve,
        controlPoints: [...periodicCurve.controlPoints, periodicCurve.controlPoints[0]],
        weights: [...periodicCurve.weights, periodicCurve.weights[0]],
        periodic: false
    }

    for (const parameter of [0.25, 2.5, 3.25, 3.875]) {
        assert.deepEqual(BsplineCurve.evaluatePoint(periodicCurve, parameter), BsplineCurve.evaluatePoint(explicitlyWrappedCurve, parameter))
        assert.deepEqual(
            BsplineCurve.evaluateDerivatives(periodicCurve, parameter, 2),
            BsplineCurve.evaluateDerivatives(explicitlyWrappedCurve, parameter, 2)
        )
    }
})

test('expanded curve-adaptor boundaries use local B-spline derivatives', () => {
    const curve = createCurve(3, false)
    const expandedUpperBound = curve.domain[1] + 1e-7
    const expected = BsplineCurve.evaluateLocalDerivatives(curve, expandedUpperBound, 2, { clampParameter: false })
    const actual = BsplineCurve.evaluateDerivatives(curve, expandedUpperBound, 2, {
        clampParameter: false,
        adaptorBounds: [curve.domain[0] - 1e-7, expandedUpperBound]
    })

    assert.deepEqual(actual, expected)
    assert.notDeepEqual(actual, BsplineCurve.evaluateDerivatives(curve, expandedUpperBound, 2, { clampParameter: false }))
})

/**
 * Creates one deterministic multi-span B-spline curve descriptor.
 *
 * @param {number} degree Curve degree.
 * @param {boolean} rational Whether to attach non-uniform weights.
 * @returns {object} B-spline curve descriptor.
 * @private
 */
function createCurve(degree, rational) {
    const controlPointCount = degree + 4
    const controlPoints = Array.from({ length: controlPointCount }, (unusedValue, index) => [
        index * 0.75,
        Math.sin(index * 0.5) + index * 0.125,
        Math.cos(index * 0.25) * 0.5
    ])
    return {
        type: 'bspline_curve',
        degree,
        controlPoints,
        knotVector: createOpenKnotVector(controlPointCount, degree, [0.25, 0.5, 0.75]),
        weights: rational ? controlPoints.map((unusedPoint, index) => 0.75 + (index % 4) * 0.2) : null,
        domain: [0, 1]
    }
}

/**
 * Creates an open expanded knot vector with three interior spans.
 *
 * @param {number} controlPointCount Control-point count.
 * @param {number} degree Curve degree.
 * @param {number[]} interiorKnots Strictly increasing interior knots.
 * @returns {number[]} Expanded knot vector.
 * @private
 */
function createOpenKnotVector(controlPointCount, degree, interiorKnots) {
    const interiorCount = controlPointCount - degree - 1
    return [...Array(degree + 1).fill(0), ...interiorKnots.slice(0, interiorCount), ...Array(degree + 1).fill(1)]
}

/**
 * Clones one curve descriptor and every guarded source array.
 *
 * @param {object} curve B-spline curve descriptor.
 * @returns {object} Structurally equal curve with separate array identities.
 * @private
 */
function cloneCurve(curve) {
    return {
        ...curve,
        controlPoints: curve.controlPoints.map((point) => point.slice()),
        knotVector: curve.knotVector.slice(),
        weights: curve.weights?.slice() ?? null,
        domain: curve.domain.slice()
    }
}
