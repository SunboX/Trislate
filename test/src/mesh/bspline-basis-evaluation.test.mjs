import { BsplineBasis } from '../../../src/brep/surfaces/bspline/evaluation/basis-evaluation.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'


const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

/**
 * Evaluates basis values through the generic pre-specialization algorithm.
 *
 * @param {number[]} knotVector Expanded knot vector.
 * @param {number} span Active knot span.
 * @param {number} parameter Evaluation parameter.
 * @param {number} degree B-spline degree.
 * @returns {number[]} Exact reference basis values.
 */
function evaluateReferenceBasisFunctions(knotVector, span, parameter, degree) {
    const basis = new Array(degree + 1).fill(0)
    const left = new Array(degree + 1).fill(0)
    const right = new Array(degree + 1).fill(0)
    basis[0] = 1

    for (let level = 1; level <= degree; level += 1) {
        left[level] = parameter - knotVector[span + 1 - level]
        right[level] = knotVector[span + level] - parameter
        let saved = 0
        for (let basisIndex = 0; basisIndex < level; basisIndex += 1) {
            const denominator = right[basisIndex + 1] + left[level - basisIndex]
            const value = denominator === 0 ? 0 : basis[basisIndex] / denominator
            basis[basisIndex] = saved + right[basisIndex + 1] * value
            saved = left[level - basisIndex] * value
        }
        basis[level] = saved
    }

    return basis
}

/**
 * Evaluates basis derivatives through the generic pre-specialization algorithm.
 *
 * @param {number[]} knotVector Expanded knot vector.
 * @param {number} span Active knot span.
 * @param {number} parameter Evaluation parameter.
 * @param {number} degree B-spline degree.
 * @param {number} derivativeOrder Highest derivative order.
 * @returns {number[][]} Exact reference derivative rows.
 */
function evaluateReferenceBasisFunctionDerivatives(knotVector, span, parameter, degree, derivativeOrder) {
    const maxOrder = Math.max(0, Math.min(derivativeOrder, degree))
    const ndu = Array.from({ length: degree + 1 }, () => new Array(degree + 1).fill(0))
    const left = new Array(degree + 1).fill(0)
    const right = new Array(degree + 1).fill(0)
    ndu[0][0] = 1

    for (let level = 1; level <= degree; level += 1) {
        left[level] = parameter - knotVector[span + 1 - level]
        right[level] = knotVector[span + level] - parameter
        let saved = 0
        for (let basisIndex = 0; basisIndex < level; basisIndex += 1) {
            ndu[level][basisIndex] = right[basisIndex + 1] + left[level - basisIndex]
            const value = ndu[level][basisIndex] === 0 ? 0 : ndu[basisIndex][level - 1] / ndu[level][basisIndex]
            ndu[basisIndex][level] = saved + right[basisIndex + 1] * value
            saved = left[level - basisIndex] * value
        }
        ndu[level][level] = saved
    }

    const derivatives = Array.from({ length: maxOrder + 1 }, () => new Array(degree + 1).fill(0))
    for (let basisIndex = 0; basisIndex <= degree; basisIndex += 1) {
        derivatives[0][basisIndex] = ndu[basisIndex][degree]
    }

    const work = Array.from({ length: 2 }, () => new Array(degree + 1).fill(0))
    for (let basisIndex = 0; basisIndex <= degree; basisIndex += 1) {
        let currentRow = 0
        let nextRow = 1
        work[0][0] = 1
        for (let order = 1; order <= maxOrder; order += 1) {
            let derivative = 0
            const rowIndex = basisIndex - order
            const degreeIndex = degree - order
            if (basisIndex >= order) {
                work[nextRow][0] = work[currentRow][0] / ndu[degreeIndex + 1][rowIndex]
                derivative = work[nextRow][0] * ndu[rowIndex][degreeIndex]
            }

            const startIndex = rowIndex >= -1 ? 1 : -rowIndex
            const endIndex = basisIndex - 1 <= degreeIndex ? order - 1 : degree - basisIndex
            for (let index = startIndex; index <= endIndex; index += 1) {
                work[nextRow][index] = (work[currentRow][index] - work[currentRow][index - 1]) / ndu[degreeIndex + 1][rowIndex + index]
                derivative += work[nextRow][index] * ndu[rowIndex + index][degreeIndex]
            }

            if (basisIndex <= degreeIndex) {
                work[nextRow][order] = -work[currentRow][order - 1] / ndu[degreeIndex + 1][basisIndex]
                derivative += work[nextRow][order] * ndu[basisIndex][degreeIndex]
            }

            derivatives[order][basisIndex] = derivative
            const previousRow = currentRow
            currentRow = nextRow
            nextRow = previousRow
        }
    }

    let factor = degree
    for (let order = 1; order <= maxOrder; order += 1) {
        for (let basisIndex = 0; basisIndex <= degree; basisIndex += 1) {
            derivatives[order][basisIndex] *= factor
        }
        factor *= degree - order
    }

    return derivatives
}

/**
 * Creates a deterministic unit-interval random number source.
 *
 * @returns {function(): number} Deterministic random function.
 */
function createDeterministicRandom() {
    let state = 0x6d2b79f5
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 0x100000000
    }
}

/**
 * Requires two nested numeric array structures to preserve every scalar identity.
 *
 * @param {number[]|number[][]} actual Actual values.
 * @param {number[]|number[][]} expected Reference values.
 * @param {string} label Diagnostic case label.
 * @returns {void}
 */
function assertExactNestedValues(actual, expected, label) {
    assert.equal(actual.length, expected.length, `${label}: row length`)
    for (let index = 0; index < expected.length; index += 1) {
        if (Array.isArray(expected[index])) {
            assertExactNestedValues(actual[index], expected[index], `${label}[${index}]`)
        } else {
            assert.equal(Object.is(actual[index], expected[index]), true, `${label}[${index}]: ${actual[index]} !== ${expected[index]}`)
        }
    }
}

test('low-degree basis fast paths preserve the generic scalar arithmetic exactly', () => {
    const random = createDeterministicRandom()
    let verifiedCaseCount = 0
    for (const degree of [1, 2, 3]) {
        for (let caseIndex = 0; caseIndex < 2_000; caseIndex += 1) {
            const internalKnots = [random(), random(), random(), random()].sort((left, right) => left - right)
            if (caseIndex % 5 === 0) {
                internalKnots[2] = internalKnots[1]
            }
            const knotVector = [...new Array(degree + 1).fill(0), ...internalKnots, ...new Array(degree + 1).fill(1)]
            const candidateSpans = Array.from(
                { length: knotVector.length - 2 * degree - 1 },
                (_, spanOffset) => degree + spanOffset
            ).filter((span) => knotVector[span + 1] > knotVector[span])
            const span = candidateSpans[caseIndex % candidateSpans.length]
            const lower = knotVector[span]
            const upper = knotVector[span + 1]
            const parameter = caseIndex % 7 === 0 ? lower : caseIndex % 11 === 0 ? upper : lower + (upper - lower) * random()

            const actualBasis = BsplineBasis.evaluateBasisFunctions(knotVector, span, parameter, degree)
            const expectedBasis = evaluateReferenceBasisFunctions(knotVector, span, parameter, degree)
            assertExactNestedValues(actualBasis, expectedBasis, `basis case ${degree}/${caseIndex}`)
            for (let derivativeOrder = 0; derivativeOrder <= degree; derivativeOrder += 1) {
                const actualDerivatives = BsplineBasis.evaluateBasisFunctionDerivatives(knotVector, span, parameter, degree, derivativeOrder)
                const expectedDerivatives = evaluateReferenceBasisFunctionDerivatives(knotVector, span, parameter, degree, derivativeOrder)
                assertExactNestedValues(actualDerivatives, expectedDerivatives, `derivative case ${degree}/${caseIndex}/${derivativeOrder}`)
            }
            verifiedCaseCount += 1
        }
    }

    assert.equal(verifiedCaseCount, 6_000)
})

test('cubic basis fast paths preserve scaled, periodic-window, repeated-knot, and signed-zero inputs', () => {
    const cases = [
        {
            knotVector: [-3, -2, -1, -0, 1, 2, 3, 4],
            label: 'signed-zero window',
            parameter: -0,
            span: 3
        },
        {
            knotVector: [-160, -80, -30, 10, 50, 95, 170, 260],
            label: 'scaled irregular window',
            parameter: 25,
            span: 3
        },
        {
            knotVector: [-6, -4, -2, 0, 2, 4, 6, 8],
            label: 'periodic interior window',
            parameter: 3.7,
            span: 4
        },
        {
            knotVector: [-8, -5, -2, 1, 1, 1, 4, 7, 10],
            label: 'repeated-knot window',
            parameter: 1,
            span: 5
        }
    ]

    for (const basisCase of cases) {
        const actualBasis = BsplineBasis.evaluateBasisFunctions(basisCase.knotVector, basisCase.span, basisCase.parameter, 3)
        const expectedBasis = evaluateReferenceBasisFunctions(basisCase.knotVector, basisCase.span, basisCase.parameter, 3)
        assertExactNestedValues(actualBasis, expectedBasis, `${basisCase.label} basis`)
        for (let derivativeOrder = 0; derivativeOrder <= 3; derivativeOrder += 1) {
            const actualDerivatives = BsplineBasis.evaluateBasisFunctionDerivatives(
                basisCase.knotVector,
                basisCase.span,
                basisCase.parameter,
                3,
                derivativeOrder
            )
            const expectedDerivatives = evaluateReferenceBasisFunctionDerivatives(
                basisCase.knotVector,
                basisCase.span,
                basisCase.parameter,
                3,
                derivativeOrder
            )
            assertExactNestedValues(actualDerivatives, expectedDerivatives, `${basisCase.label} derivative ${derivativeOrder}`)
        }
    }
})

test('surface evaluation delegates to focused exact low-degree basis kernels', async () => {
    const surfaceSource = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs'),
        'utf8'
    )
    const cacheSource = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/surface-evaluation-basis-cache.mjs'),
        'utf8'
    )
    const basisSource = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/basis-evaluation.mjs'),
        'utf8'
    ).catch(() => '')

    assert.match(surfaceSource, /from '\.\/surface-evaluation-basis-cache\.mjs'/)
    assert.match(cacheSource, /from '\.\/basis-evaluation\.mjs'/)
    assert.match(basisSource, /evaluateLinearBsplineBasisFunctions/)
    assert.match(basisSource, /evaluateQuadraticBsplineBasisFunctions/)
    assert.match(basisSource, /evaluateCubicBsplineBasisFunctions/)
    assert.match(basisSource, /evaluateLinearBsplineBasisFunctionDerivatives/)
    assert.match(basisSource, /evaluateQuadraticBsplineBasisFunctionDerivatives/)
    assert.match(basisSource, /evaluateCubicBsplineBasisFunctionDerivatives/)
})

test('reused high-degree basis workspaces preserve exact arithmetic and owned results', () => {
    const internalKnots = [0.08, 0.17, 0.17, 0.31, 0.46, 0.63, 0.79, 0.91]

    for (let degree = 4; degree <= 11; degree += 1) {
        const knotVector = [...new Array(degree + 1).fill(0), ...internalKnots, ...new Array(degree + 1).fill(1)]
        const candidateSpans = Array.from({ length: knotVector.length - 2 * degree - 1 }, (_, spanOffset) => degree + spanOffset).filter(
            (span) => knotVector[span + 1] > knotVector[span]
        )
        const workspace = BsplineBasis.createBasisEvaluationWorkspace(degree)
        let previousBasis = null
        let previousDerivatives = null

        for (let caseIndex = 0; caseIndex < 96; caseIndex += 1) {
            const span = candidateSpans[(caseIndex * 5 + degree) % candidateSpans.length]
            const lower = knotVector[span]
            const upper = knotVector[span + 1]
            const ratio = ((caseIndex * 37) % 101) / 100
            const parameter = caseIndex % 13 === 0 ? lower : caseIndex % 17 === 0 ? upper : lower + (upper - lower) * ratio
            const derivativeOrder = caseIndex % Math.min(degree + 1, 4)
            const actualBasis = BsplineBasis.evaluateBasisFunctionsWithWorkspace(knotVector, span, parameter, degree, workspace)
            const actualDerivatives = BsplineBasis.evaluateBasisFunctionDerivativesWithWorkspace(
                knotVector,
                span,
                parameter,
                degree,
                derivativeOrder,
                workspace
            )

            assertExactNestedValues(
                actualBasis,
                evaluateReferenceBasisFunctions(knotVector, span, parameter, degree),
                `workspace basis ${degree}/${caseIndex}`
            )
            assertExactNestedValues(
                actualDerivatives,
                evaluateReferenceBasisFunctionDerivatives(knotVector, span, parameter, degree, derivativeOrder),
                `workspace derivative ${degree}/${caseIndex}/${derivativeOrder}`
            )
            if (previousBasis) {
                assert.notStrictEqual(actualBasis, previousBasis)
                assert.notStrictEqual(actualDerivatives, previousDerivatives)
                for (const row of actualDerivatives) {
                    assert.equal(previousDerivatives.includes(row), false)
                }
            }
            previousBasis = actualBasis
            previousDerivatives = actualDerivatives
        }
    }
})

test('high-degree evaluators fall back exactly when a workspace degree does not match', () => {
    const degree = 6
    const knotVector = [...new Array(degree + 1).fill(0), 0.25, 0.5, 0.75, ...new Array(degree + 1).fill(1)]
    const span = degree + 1
    const parameter = 0.375
    const mismatchedWorkspace = BsplineBasis.createBasisEvaluationWorkspace(4)

    assertExactNestedValues(
        BsplineBasis.evaluateBasisFunctionsWithWorkspace(knotVector, span, parameter, degree, mismatchedWorkspace),
        evaluateReferenceBasisFunctions(knotVector, span, parameter, degree),
        'mismatched basis workspace'
    )
    assertExactNestedValues(
        BsplineBasis.evaluateBasisFunctionDerivativesWithWorkspace(knotVector, span, parameter, degree, 2, mismatchedWorkspace),
        evaluateReferenceBasisFunctionDerivatives(knotVector, span, parameter, degree, 2),
        'mismatched derivative workspace'
    )
})
