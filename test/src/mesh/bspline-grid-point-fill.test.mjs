import assert from 'node:assert/strict'
import test from 'node:test'
import { CachedSurfaceEvaluation } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { BsplineSurfacePolynomial } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import {
    BsplineSurfaceEvaluationContext,
    withBsplineSurfaceEvaluationContext
} from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import {
    evaluateBsplineSurfaceGrid,
    fillBsplineSurfaceGrid
} from '../../../src/brep/surfaces/bspline/evaluation/surface-grid-evaluation.mjs'

const SENTINEL = 12345.678
const DEGREES = [
    [1, 1],
    [1, 3],
    [3, 1],
    [2, 3],
    [3, 2],
    [3, 3]
]
const WEIGHT_MODES = ['none', 'varied', 'uniform']
const DENSE = [0, 0.05, 0.2, 0.2, 0.39999, 0.4, 0.41, 0.6, 0.7, 1]
const PARAMETER_PAIRS = [
    [DENSE, DENSE],
    [[0.3], [0.3]],
    [[0.3], DENSE],
    [DENSE, [0.7]],
    [[], DENSE],
    [DENSE, []],
    [
        [-0.25, -0, 0, 0.5, 1, 1.25],
        [1.5, 0.61, 0.61, -0.5]
    ],
    [[0.1, 0.15, NaN, NaN, 0.9, 0.95], DENSE],
    [DENSE, [0.1, 0.15, NaN, NaN, 0.9, 0.95]],
    [[0.3], [NaN, NaN, 0.2, 0.25]]
]

/**
 * Builds a code-owned control net with one interior knot per axis.
 * @param {number} uDegree U degree.
 * @param {number} vDegree V degree.
 * @param {'none'|'varied'|'uniform'} weightMode Absent, genuinely rational or constant weights.
 * @param {number} shift Offset that makes separate surfaces numerically distinct.
 * @returns {object} B-spline surface descriptor.
 */
function createSurface(uDegree, vDegree, weightMode, shift = 0) {
    const uKnots = [0, 0.4, 1]
    const vKnots = [0, 0.6, 1]
    const surface = {
        type: 'bspline_surface',
        uDegree,
        vDegree,
        uKnotVector: uKnots.flatMap((knot, index) => Array(index === 1 ? 1 : uDegree + 1).fill(knot)),
        vKnotVector: vKnots.flatMap((knot, index) => Array(index === 1 ? 1 : vDegree + 1).fill(knot)),
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints: Array.from({ length: uDegree + 2 }, (_, i) =>
            Array.from({ length: vDegree + 2 }, (_, j) => [
                11 + 0.13 * i + shift,
                7 + 0.21 * j - shift,
                3 + 0.1 * ((i * j) % 7) + 0.37 * shift
            ])
        )
    }
    if (weightMode !== 'none') {
        surface.weights = surface.controlPoints.map((row, i) =>
            row.map((unused, j) => (weightMode === 'uniform' ? 1.3 : 1 + 0.15 * ((i + j) % 3)))
        )
    }
    return surface
}

/**
 * Compares a packed fill with the nested reference grid, bit for bit, including untouched storage.
 * @param {object} surface B-spline surface descriptor.
 * @param {number[]} uParameters Ordered U grid parameters.
 * @param {number[]} vParameters Ordered V grid parameters.
 * @param {number} stride Scalars per node slot.
 * @param {number} offset Index of X inside a slot.
 * @param {string} label Failure context.
 * @returns {void}
 */
function assertFillMatchesGrid(surface, uParameters, vParameters, stride, offset, label) {
    const expected = evaluateBsplineSurfaceGrid(surface, uParameters, vParameters)
    const vCount = vParameters.length
    const out = new Float64Array(uParameters.length * vCount * stride + offset + 1).fill(SENTINEL)
    const missing = fillBsplineSurfaceGrid(surface, uParameters, vParameters, out, stride, offset)
    const reference = new Float64Array(out.length).fill(SENTINEL)
    const expectedMissing = []
    for (let i = 0; i < uParameters.length; i += 1) {
        for (let j = 0; j < vCount; j += 1) {
            const node = i * vCount + j
            const point = expected[i][j]
            if (point === null) {
                expectedMissing.push(node)
            } else {
                reference.set(point.slice(0, 3), node * stride + offset)
            }
        }
    }
    for (let index = 0; index < out.length; index += 1) {
        assert.ok(Object.is(out[index], reference[index]), `${label} scalar ${index}: ${out[index]} !== ${reference[index]}`)
    }
    assert.deepEqual(missing, expectedMissing.length > 0 ? expectedMissing : null, label)
}

/**
 * Builds the axis state the grid evaluator derives for one non-periodic parameter.
 * @param {number[]} knots Flat knot vector.
 * @param {number} degree Axis degree.
 * @param {number} parameter Grid parameter.
 * @returns {{parameter: number, span: number, cacheSpan: number, local: number, runSize: number, spanPolynomial: object|null, polynomialParameter: number, coefficients: number[]|null}} Axis state.
 */
function axisState(knots, degree, parameter) {
    const span = BsplineSurfacePolynomial.locateCacheSpan(knots, degree, parameter, parameter)
    const halfLength = 0.5 * (knots[span + 1] - knots[span])
    const local = (parameter - (knots[span] + halfLength)) / halfLength
    return { parameter, span, cacheSpan: span, local, runSize: 1, spanPolynomial: null, polynomialParameter: 0, coefficients: null }
}

test('packed grid fill equals the nested reference grid for varied degrees, weights and parameters', () => {
    for (const [uDegree, vDegree] of DEGREES) {
        for (const weightMode of WEIGHT_MODES) {
            const surface = createSurface(uDegree, vDegree, weightMode)
            for (const [pairIndex, [uParameters, vParameters]] of PARAMETER_PAIRS.entries()) {
                for (const [stride, offset] of [
                    [3, 0],
                    [5, 2]
                ]) {
                    const label = `${uDegree}/${vDegree} ${weightMode} pair ${pairIndex} stride ${stride}`
                    assertFillMatchesGrid(surface, uParameters, vParameters, stride, offset, label)
                    // A shared active context carries retained first-axis rows from one grid into the next.
                    withBsplineSurfaceEvaluationContext(surface, () => {
                        assertFillMatchesGrid(surface, uParameters, vParameters, stride, offset, `${label} in context`)
                        assertFillMatchesGrid(surface, vParameters, uParameters, stride, offset, `${label} in context, swapped`)
                    })
                }
            }
        }
    }
})

test('state-based grid node evaluation equals the scalar packed variant while scratch storage is reused', () => {
    const parameters = [-0.25, 0, 0.05, 0.2, 0.2, 0.4, 0.41, 0.7, 1, 1.25]
    for (const [uDegree, vDegree] of DEGREES) {
        for (const weightMode of WEIGHT_MODES) {
            for (const useContext of [true, false]) {
                for (const useColumn of [true, false]) {
                    const surface = createSurface(uDegree, vDegree, weightMode)
                    const other = createSurface(vDegree, uDegree, weightMode === 'none' ? 'varied' : 'none', 2.5)
                    const referenceOptions = useContext ? { evaluationContext: new BsplineSurfaceEvaluationContext() } : {}
                    const surfaceContext = useContext ? new BsplineSurfaceEvaluationContext().resolveSurface(surface) : null
                    const uStates = parameters.map((value) => axisState(surface.uKnotVector, uDegree, value))
                    const vStates = parameters.map((value) => axisState(surface.vKnotVector, vDegree, value))
                    const referenceColumns = parameters.map((value) => axisState(surface.vKnotVector, vDegree, value))
                    const actual = new Float64Array(3).fill(SENTINEL)
                    for (const u of uStates) {
                        for (const [vIndex, v] of vStates.entries()) {
                            const expected = CachedSurfaceEvaluation.evaluateCachedPointAtSpans(
                                surface,
                                u.parameter,
                                v.parameter,
                                u.cacheSpan,
                                v.cacheSpan,
                                referenceOptions,
                                u.local,
                                v.local,
                                useColumn ? referenceColumns[vIndex] : null
                            )
                            // Another support overwrites every shared scratch buffer between the two variants.
                            const foreign = CachedSurfaceEvaluation.evaluateCachedPoint(other, [0.37, 0.81])
                            assert.equal(
                                CachedSurfaceEvaluation.evaluateCachedGridPointInto(
                                    surface,
                                    surfaceContext,
                                    u,
                                    v,
                                    useColumn ? v : null,
                                    actual,
                                    0
                                ),
                                true
                            )
                            assert.equal(expected.length, 3)
                            assert.deepEqual(CachedSurfaceEvaluation.evaluateCachedPoint(other, [0.37, 0.81]), foreign)
                            for (let axis = 0; axis < 3; axis += 1) {
                                assert.ok(
                                    Object.is(actual[axis], expected[axis]),
                                    `${uDegree}/${vDegree} ${weightMode} context ${useContext} column ${useColumn} at ${u.parameter},${v.parameter} axis ${axis}`
                                )
                            }
                        }
                    }
                }
            }
        }
    }
})

test('scalar cached point entry keeps its parameters across interleaved surfaces', () => {
    const uvs = [
        [0.37, 0.81],
        [0, 0],
        [-0, 1],
        [1, 0.6],
        [0.4, 0.2],
        [0.39999999999999997, 0.6000000000000001],
        [0.37, 0.81],
        [NaN, 0.5],
        [0.5, NaN]
    ]
    for (const [uDegree, vDegree] of DEGREES) {
        for (const weightMode of WEIGHT_MODES) {
            const first = createSurface(uDegree, vDegree, weightMode)
            const second = createSurface(vDegree, uDegree, weightMode, -1.75)
            for (const surface of [first, second]) {
                for (const [index, uv] of uvs.entries()) {
                    // The order-zero derivative state is a separate implementation of the same point evaluation arithmetic.
                    const expected = CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, uv, 0)?.point ?? null
                    const otherUv = uvs[(index + 3) % 7]
                    const otherBefore = CachedSurfaceEvaluation.evaluateCachedPoint(surface === first ? second : first, otherUv)
                    const actual = CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv)
                    const label = `${uDegree}/${vDegree} ${weightMode} uv ${uv}`
                    if (expected === null) {
                        assert.equal(actual, null, label)
                        continue
                    }
                    assert.equal(actual.length, 3, label)
                    for (let axis = 0; axis < 3; axis += 1) {
                        assert.ok(Object.is(actual[axis], expected[axis]), `${label} axis ${axis}: ${actual[axis]} !== ${expected[axis]}`)
                    }
                    const uSpan = BsplineSurfacePolynomial.locateCacheSpan(surface.uKnotVector, surface.uDegree, uv[0])
                    const vSpan = BsplineSurfacePolynomial.locateCacheSpan(surface.vKnotVector, surface.vDegree, uv[1])
                    assert.deepEqual(CachedSurfaceEvaluation.evaluateCachedPointAtSpans(surface, uv[0], uv[1], uSpan, vSpan), actual, label)
                    assert.deepEqual(
                        CachedSurfaceEvaluation.evaluateCachedPoint(surface === first ? second : first, otherUv),
                        otherBefore,
                        label
                    )
                }
            }
        }
    }
})
