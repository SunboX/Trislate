import { BsplineBasis } from '../../../src/brep/surfaces/bspline/evaluation/basis-evaluation.mjs'
import { PcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/pcurve-interpolation.mjs'
import { BsplinePcurveWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-walk.mjs'
import { GeometryMath } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import { ProjectedPcurveEvaluation, ProjectedPcurveFit } from '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'


const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

test('projected pcurve interpolation restores increasing curve order for a descending edge walk', () => {
    const pcurve = PcurveInterpolation.buildInterpolatedFromSamples(
        { domain: [3, 0] },
        [3, 2, 1, 0].map((parameter) => ({
            parameter,
            uv: [parameter, parameter * parameter]
        }))
    )

    assert.ok(pcurve)
    assert.deepEqual(pcurve.domain, [0, 3])
    for (let knotIndex = 1; knotIndex < pcurve.knotVector.length; knotIndex += 1) {
        assert.ok(pcurve.knotVector[knotIndex] >= pcurve.knotVector[knotIndex - 1])
    }
    assert.deepEqual(ProjectedPcurveEvaluation.evaluateUv(pcurve, 0), [0, 0])
    assert.deepEqual(ProjectedPcurveEvaluation.evaluateUv(pcurve, 3), [3, 9])
    const midpointUv = ProjectedPcurveEvaluation.evaluateUv(pcurve, 1.5)
    assert.ok(Math.abs(midpointUv[0] - 1.5) < 1e-12)
    assert.ok(Math.abs(midpointUv[1] - 2.25) < 1e-12)
})

test('projected pcurve evaluation follows the reference adaptor polynomial cache', () => {
    const pcurve = {
        type: 'bspline_curve',
        degree: 3,
        controlPoints: [
            [0.5, 97.2, 0],
            [0.6, 98.1, 0],
            [0.7, 99.2, 0],
            [0.8, 98.8, 0],
            [0.9, 97.5, 0],
            [1, 97, 0]
        ],
        knotVector: [0, 0, 0, 0, 1 / 3, 2 / 3, 1, 1, 1, 1],
        domain: [0, 1]
    }

    assert.deepEqual(ProjectedPcurveEvaluation.evaluateUv(pcurve, 0.001), [0.500898651125, 97.20809055022501])
})

test('reference boundary-iso reconstruction retains the first iso when closed seam candidates tie', async () => {
    const curve = {
        type: 'bspline_curve',
        degree: 2,
        controlPoints: [[0, 0, 0], [0, 1, 0.5], [0, 0, 1]],
        knots: [0, 1],
        multiplicities: [3, 3],
        knotVector: [0, 0, 0, 1, 1, 1],
        domain: [0, 1]
    }
    const surface = {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 2,
        controlPoints: [
            curve.controlPoints,
            curve.controlPoints.map(([x, y, z]) => [x + 1, y, z]),
            curve.controlPoints
        ],
        uKnots: [0, 1],
        vKnots: [0, 1],
        uMultiplicities: [3, 3],
        vMultiplicities: [3, 3],
        uKnotVector: [0, 0, 0, 1, 1, 1],
        vKnotVector: [0, 0, 0, 1, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
        uPeriodic: false,
        vPeriodic: false
    }
    const parameters = [0, 0.25, 1]
    const projectedSamples = parameters.map((parameter) => ({ parameter, uv: [1, parameter] }))
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    const expected = reference.TraceBSplineSurfaceNewton({
        surface, curve, parameters, point: curve.controlPoints[0], seedUv: [1, 0], precision: 1e-7
    })
    assert.equal(expected.success, true)
    // Isoparametric curve test uses a strict distance improvement while
    // visiting lower U bound before upper U bound; the earlier closest-surface branch is irrelevant.
    assert.deepEqual(expected.uvs, parameters.map((parameter) => [0, parameter]))
    const isoSamples = BsplinePcurveWalk.resolveBoundaryIsoProjectedSamples(curve, surface, projectedSamples)
    assert.deepEqual(isoSamples?.map((sample) => sample.uv), expected.uvs)
})

/**
 * Creates one clamped uniform knot vector.
 *
 * @param {number} controlPointCount Number of curve control points.
 * @param {number} degree Curve degree.
 * @returns {number[]} Expanded clamped knot vector.
 */
function createClampedUniformKnots(controlPointCount, degree) {
    const interiorKnotCount = controlPointCount - degree - 1
    const knots = new Array(degree + 1).fill(0)
    for (let knotIndex = 1; knotIndex <= interiorKnotCount; knotIndex += 1) {
        knots.push(knotIndex / (interiorKnotCount + 1))
    }
    knots.push(...new Array(degree + 1).fill(1))
    return knots
}

/**
 * Applies the pre-optimization dense normal-equation accumulation.
 *
 * @param {number[][]} normalMatrix Normal-equation matrix updated in place.
 * @param {number[]} rightHandSideU U right-hand side updated in place.
 * @param {number[]} rightHandSideV V right-hand side updated in place.
 * @param {number} controlPointCount Target control-point count.
 * @param {number} degree B-spline degree.
 * @param {number[]} knotVector Expanded knot vector.
 * @param {number} parameter Sample parameter.
 * @param {number[]} uv Projected sample coordinates.
 * @param {number} weight Sample weight.
 * @returns {void}
 */
function accumulateDenseReference(
    normalMatrix,
    rightHandSideU,
    rightHandSideV,
    controlPointCount,
    degree,
    knotVector,
    parameter,
    uv,
    weight
) {
    const span = GeometryMath.findBsplineSpan(knotVector, controlPointCount - 1, degree, parameter)
    const basis = BsplineBasis.evaluateBasisFunctions(knotVector, span, parameter, degree)
    const row = new Array(controlPointCount).fill(0)
    for (let localIndex = 0; localIndex <= degree; localIndex += 1) {
        row[span - degree + localIndex] = basis[localIndex]
    }

    for (let rowIndex = 0; rowIndex < controlPointCount; rowIndex += 1) {
        rightHandSideU[rowIndex] += weight * row[rowIndex] * uv[0]
        rightHandSideV[rowIndex] += weight * row[rowIndex] * uv[1]
        for (let columnIndex = 0; columnIndex < controlPointCount; columnIndex += 1) {
            normalMatrix[rowIndex][columnIndex] += weight * row[rowIndex] * row[columnIndex]
        }
    }
}

/**
 * Applies the pre-optimization dense derivative-constraint accumulation.
 *
 * @param {number[][]} normalMatrix Normal-equation matrix updated in place.
 * @param {number[]} rightHandSideU U right-hand side updated in place.
 * @param {number[]} rightHandSideV V right-hand side updated in place.
 * @param {number} controlPointCount Target control-point count.
 * @param {number} degree B-spline degree.
 * @param {number[]} knotVector Expanded knot vector.
 * @param {number} parameter Constraint parameter.
 * @param {number[]} derivative Target projected derivative.
 * @param {number} weight Constraint weight.
 * @returns {void}
 */
function accumulateDenseDerivativeReference(
    normalMatrix,
    rightHandSideU,
    rightHandSideV,
    controlPointCount,
    degree,
    knotVector,
    parameter,
    derivative,
    weight
) {
    const span = GeometryMath.findBsplineSpan(knotVector, controlPointCount - 1, degree, parameter)
    const basisDerivatives = BsplineBasis.evaluateBasisFunctionDerivatives(knotVector, span, parameter, degree, 1)
    const row = new Array(controlPointCount).fill(0)
    for (let localIndex = 0; localIndex <= degree; localIndex += 1) {
        row[span - degree + localIndex] = basisDerivatives[1]?.[localIndex] ?? 0
    }

    for (let rowIndex = 0; rowIndex < controlPointCount; rowIndex += 1) {
        rightHandSideU[rowIndex] += weight * row[rowIndex] * (derivative?.[0] ?? 0)
        rightHandSideV[rowIndex] += weight * row[rowIndex] * (derivative?.[1] ?? 0)
        for (let columnIndex = 0; columnIndex < controlPointCount; columnIndex += 1) {
            normalMatrix[rowIndex][columnIndex] += weight * row[rowIndex] * row[columnIndex]
        }
    }
}

/**
 * Requires exact scalar identity across two normal-equation states.
 *
 * @param {{matrix: number[][], rightU: number[], rightV: number[]}} actual Actual sparse state.
 * @param {{matrix: number[][], rightU: number[], rightV: number[]}} expected Dense reference state.
 * @returns {void}
 */
function assertExactNormalEquation(actual, expected) {
    for (let rowIndex = 0; rowIndex < expected.matrix.length; rowIndex += 1) {
        assert.equal(Object.is(actual.rightU[rowIndex], expected.rightU[rowIndex]), true, `U row ${rowIndex}`)
        assert.equal(Object.is(actual.rightV[rowIndex], expected.rightV[rowIndex]), true, `V row ${rowIndex}`)
        for (let columnIndex = 0; columnIndex < expected.matrix.length; columnIndex += 1) {
            assert.equal(
                Object.is(actual.matrix[rowIndex][columnIndex], expected.matrix[rowIndex][columnIndex]),
                true,
                `matrix ${rowIndex},${columnIndex}`
            )
        }
    }
}

/**
 * Applies the pre-optimization augmented-matrix elimination.
 *
 * @param {number[][]} matrix Coefficient matrix.
 * @param {number[]} rightHandSide Right-hand side vector.
 * @returns {number[]} Solved vector.
 */
function solveReferenceLinearSystemOnce(matrix, rightHandSide) {
    const dimension = matrix.length
    const augmented = matrix.map((row, rowIndex) => row.concat([rightHandSide[rowIndex]]))
    for (let pivotColumn = 0; pivotColumn < dimension; pivotColumn += 1) {
        let pivotRow = pivotColumn
        for (let rowIndex = pivotColumn + 1; rowIndex < dimension; rowIndex += 1) {
            if (Math.abs(augmented[rowIndex][pivotColumn]) > Math.abs(augmented[pivotRow][pivotColumn])) {
                pivotRow = rowIndex
            }
        }
        if (Math.abs(augmented[pivotRow][pivotColumn]) < 1e-12) {
            continue
        }
        if (pivotRow !== pivotColumn) {
            const swapped = augmented[pivotColumn]
            augmented[pivotColumn] = augmented[pivotRow]
            augmented[pivotRow] = swapped
        }
        const pivot = augmented[pivotColumn][pivotColumn]
        for (let columnIndex = pivotColumn; columnIndex <= dimension; columnIndex += 1) {
            augmented[pivotColumn][columnIndex] /= pivot
        }
        for (let rowIndex = 0; rowIndex < dimension; rowIndex += 1) {
            if (rowIndex === pivotColumn) {
                continue
            }
            const factor = augmented[rowIndex][pivotColumn]
            if (Math.abs(factor) < 1e-12) {
                continue
            }
            for (let columnIndex = pivotColumn; columnIndex <= dimension; columnIndex += 1) {
                augmented[rowIndex][columnIndex] -= factor * augmented[pivotColumn][columnIndex]
            }
        }
    }
    return augmented.map((row) => row[dimension])
}

/**
 * Applies the complete pre-optimization solve and refinement contract.
 *
 * @param {number[][]} matrix Coefficient matrix.
 * @param {number[]} rightHandSide Right-hand side vector.
 * @returns {number[]} Refined solved vector.
 */
function solveReferenceLinearSystem(matrix, rightHandSide) {
    const coefficientMatrix = matrix.map((row) => row.slice())
    let solution = solveReferenceLinearSystemOnce(
        coefficientMatrix.map((row) => row.slice()),
        rightHandSide.slice()
    )
    if (solution.some((value) => !Number.isFinite(value))) {
        return solution
    }
    for (let iteration = 0; iteration < 2; iteration += 1) {
        const residual = coefficientMatrix.map((row, rowIndex) => {
            let value = rightHandSide[rowIndex]
            for (let columnIndex = 0; columnIndex < row.length; columnIndex += 1) {
                value -= row[columnIndex] * solution[columnIndex]
            }
            return value
        })
        const maximumResidual = Math.max(...residual.map((value) => Math.abs(value)), 0)
        if (!Number.isFinite(maximumResidual) || maximumResidual <= 1e-12) {
            break
        }
        const correction = solveReferenceLinearSystemOnce(
            coefficientMatrix.map((row) => row.slice()),
            residual
        )
        if (correction.some((value) => !Number.isFinite(value))) {
            break
        }
        solution = solution.map((value, index) => value + correction[index])
    }
    return solution
}

test('active-support normal equations preserve dense accumulation exactly', () => {
    for (const [controlPointCount, degree] of [
        [12, 1],
        [32, 3],
        [64, 5]
    ]) {
        const knotVector = createClampedUniformKnots(controlPointCount, degree)
        const expected = {
            matrix: Array.from({ length: controlPointCount }, () => new Array(controlPointCount).fill(0)),
            rightU: new Array(controlPointCount).fill(0),
            rightV: new Array(controlPointCount).fill(0)
        }
        const actual = {
            matrix: Array.from({ length: controlPointCount }, () => new Array(controlPointCount).fill(0)),
            rightU: new Array(controlPointCount).fill(0),
            rightV: new Array(controlPointCount).fill(0)
        }
        const samples = [
            [0, [2, -3], 1e6],
            [0.001, [-0.125, 0.375], 1],
            [0.25, [1.75, -2.5], 0.125],
            [0.5, [-4.25, 8.5], 1],
            [0.999, [0.0625, -0.03125], 1],
            [1, [7, 11], 1e6]
        ]

        for (const [parameter, uv, weight] of samples) {
            accumulateDenseReference(
                expected.matrix,
                expected.rightU,
                expected.rightV,
                controlPointCount,
                degree,
                knotVector,
                parameter,
                uv,
                weight
            )
            ProjectedPcurveFit.accumulateNormalEquation(
                actual.matrix,
                actual.rightU,
                actual.rightV,
                controlPointCount,
                degree,
                knotVector,
                parameter,
                uv,
                weight
            )
        }
        for (const [parameter, derivative, weight] of [
            [0, [0.75, -1.25], 1e4],
            [1, [-0.375, 2.5], 1e4]
        ]) {
            accumulateDenseDerivativeReference(
                expected.matrix,
                expected.rightU,
                expected.rightV,
                controlPointCount,
                degree,
                knotVector,
                parameter,
                derivative,
                weight
            )
            ProjectedPcurveFit.accumulateDerivativeNormalEquation(
                actual.matrix,
                actual.rightU,
                actual.rightV,
                controlPointCount,
                degree,
                knotVector,
                parameter,
                derivative,
                weight
            )
        }
        assertExactNormalEquation(actual, expected)
    }
})

test('derivative normal-equation accumulation traverses only active basis support', async () => {
    const source = await readFile(
        path.join(
            repoRoot,
            'src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
        ),
        'utf8'
    )
    const start = source.indexOf('static accumulateDerivativeNormalEquation')
    const end = source.indexOf('/**\n     * Builds one B-spline basis row', start)
    assert.ok(start >= 0 && end > start, 'Expected the named normal-equation method and its following boundary')
    const functionSource = source.slice(start, end)

    assert.match(functionSource, /const span = GeometryMath\.findBsplineSpan\(/)
    assert.match(functionSource, /const basisDerivatives = BsplineBasis\.evaluateBasisFunctionDerivatives\(/)
    assert.match(functionSource, /for \(let localRowIndex = 0; localRowIndex <= degree;/)
    assert.match(functionSource, /for \(let localColumnIndex = 0; localColumnIndex <= degree;/)
    assert.doesNotMatch(functionSource, /buildDerivativeBasisRow|rowIndex < controlPointCount/)
})

test('normal-equation accumulation traverses only active basis support', async () => {
    const source = await readFile(
        path.join(
            repoRoot,
            'src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
        ),
        'utf8'
    )
    const start = source.indexOf('static accumulateNormalEquation')
    const end = source.indexOf('/**\n     * Accumulates one weighted derivative constraint', start)
    assert.ok(start >= 0 && end > start, 'Expected the named normal-equation method and its following boundary')
    const functionSource = source.slice(start, end)

    assert.match(functionSource, /const span = GeometryMath\.findBsplineSpan\(/)
    assert.match(functionSource, /const basis = BsplineBasis\.evaluateBasisFunctions\(/)
    assert.match(functionSource, /for \(let localRowIndex = 0; localRowIndex <= degree;/)
    assert.match(functionSource, /for \(let localColumnIndex = 0; localColumnIndex <= degree;/)
    assert.doesNotMatch(functionSource, /buildBasisRow|rowIndex < controlPointCount/)
})

test('shared-matrix U and V solves preserve two independent refined solves exactly', () => {
    for (const dimension of [4, 17, 48]) {
        const matrix = Array.from({ length: dimension }, (_, rowIndex) =>
            Array.from({ length: dimension }, (_, columnIndex) => {
                const distance = Math.abs(rowIndex - columnIndex)
                if (distance === 0) {
                    return 4 + rowIndex * 0.03125
                }
                return distance <= 3 ? (((rowIndex + columnIndex) % 5) - 2) * 0.015625 : 0
            })
        )
        const rightHandSides = [
            Array.from({ length: dimension }, (_, index) => Math.sin(index * 0.25) * 3.5 - index * 0.01),
            Array.from({ length: dimension }, (_, index) => Math.cos(index * 0.125) * -2.25 + index * 0.02)
        ]
        const originalMatrix = matrix.map((row) => row.slice())
        const originalRightHandSides = rightHandSides.map((row) => row.slice())
        const expected = rightHandSides.map((rightHandSide) => solveReferenceLinearSystem(matrix, rightHandSide))
        const actual = ProjectedPcurveFit.solveLinearSystems(matrix, rightHandSides)

        assert.deepEqual(matrix, originalMatrix)
        assert.deepEqual(rightHandSides, originalRightHandSides)
        for (let systemIndex = 0; systemIndex < expected.length; systemIndex += 1) {
            for (let rowIndex = 0; rowIndex < dimension; rowIndex += 1) {
                assert.equal(Object.is(actual[systemIndex][rowIndex], expected[systemIndex][rowIndex]), true)
            }
        }
    }
})
