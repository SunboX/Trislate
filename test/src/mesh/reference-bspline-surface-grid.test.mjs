import { BsplineSurfacePolynomial } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'
import { resolveOrderedWorkingBsplineSurface } from '../../../src/brep/surfaces/bspline/adaptors/working-surface.mjs'
import { BsplineKnotInsertion } from '../../../src/brep/curves/bspline-knot-insertion.mjs'
import { PeriodicBsplineTransfer } from '../../../src/brep/surfaces/bspline/domain/surface-periodic-transfer.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { evaluateBsplineSurfaceGrid } from '../../../src/brep/surfaces/bspline/evaluation/surface-grid-evaluation.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({
    print() {},
    printErr() {}
})

/** Builds a code-owned net with independent degrees and configurable weights. */
function createSurface(uDegree, vDegree, weightMode, scale) {
    const uKnots = [0, 0.4, 1]
    const vKnots = [0, 0.6, 1]
    const uMultiplicities = [uDegree + 1, 1, uDegree + 1]
    const vMultiplicities = [vDegree + 1, 1, vDegree + 1]
    const surface = {
        type: 'bspline_surface',
        uDegree,
        vDegree,
        uKnots,
        vKnots,
        uMultiplicities,
        vMultiplicities,
        uKnotVector: uKnots.flatMap((knot, index) => Array(uMultiplicities[index]).fill(knot)),
        vKnotVector: vKnots.flatMap((knot, index) => Array(vMultiplicities[index]).fill(knot)),
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints: Array.from({ length: uDegree + 2 }, (_, i) =>
            Array.from({ length: vDegree + 2 }, (_, j) =>
                [11 + 0.13 * i, 7 + 0.21 * j, 3 + 0.1 * ((i * j) % 7)].map((value) => value * scale)
            )
        )
    }
    if (weightMode !== 'none')
        surface.weights = surface.controlPoints.map((row, i) =>
            row.map((unused, j) => (weightMode === 'uniform' ? 1.3 : 1 + 0.15 * ((i + j) % 3)))
        )
    return surface
}

for (const [uDegree, vDegree] of [
    [1, 3],
    [3, 1],
    [2, 3],
    [3, 2],
    [3, 3]
]) {
    for (const weightMode of ['none', 'varied', 'uniform']) {
        test(`reference surface grid preserves direct and cached blocks for ${uDegree}/${vDegree} degrees and ${weightMode} weights`, async () => {
            const reference = await referencePromise
            for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
                const surface = createSurface(uDegree, vDegree, weightMode, scale)
                for (const parameters of [
                    [0.2, 0.8],
                    [0.2, 0.5, 0.7, 0.9],
                    [-0.01, 0, 0.05, 0.2, 0.4, 0.5, 0.7, 0.9, 1, 1.01]
                ]) {
                    const expected = reference.TraceBSplineSurfaceNewton({
                        surface,
                        point: [0, 0, 0],
                        seedUv: [0, 0],
                        precision: 1e-7,
                        gridU: parameters,
                        gridV: parameters
                    })
                    assert.equal(expected.success, true)
                    assert.deepEqual(evaluateBsplineSurfaceGrid(surface, parameters, parameters), expected.grid)
                }
            }
        })
    }
}

test('reference surface grid normalizes periodic axes before span grouping', async () => {
    const reference = await referencePromise
    const surface = {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 2,
        uPeriodic: true,
        uKnots: [0, 1, 2, 3],
        uMultiplicities: [1, 1, 1, 1],
        uKnotVector: [-2, -1, 0, 1, 2, 3, 4, 5],
        uDomain: [0, 3],
        vKnots: [-2, 3],
        vMultiplicities: [3, 3],
        vKnotVector: [-2, -2, -2, 3, 3, 3],
        vDomain: [-2, 3],
        controlPoints: [
            [
                [0, 0, 0],
                [0, 1, 0],
                [0, 2, 0]
            ],
            [
                [2, 0, 1],
                [2, 1, 1],
                [2, 2, 1]
            ],
            [
                [3, 0, 0],
                [6, 1, 0],
                [1.5, 2, 0]
            ]
        ]
    }
    const gridU = [-0.01, 0, 0.2, 0.8, 1.1, 2.3, 3, 3.2]
    const gridV = [-2.01, -2, 0.5, 3, 3.01]
    const expected = reference.TraceBSplineSurfaceNewton({ surface, point: [0, 0, 0], seedUv: [0, 0], precision: 1e-7, gridU, gridV })
    assert.equal(expected.success, true)
    assert.deepEqual(evaluateBsplineSurfaceGrid(surface, gridU, gridV), expected.grid)
})

test('grid span selection and cache coordinates match reference over repeated periods on either tensor axis', async () => {
    const reference = await referencePromise
    for (const axis of ['u', 'v']) {
        for (const weights of ['none', 'varied']) {
            const surface = createSurface(2, 3, weights, 1)
            const count = axis === 'u' ? surface.controlPoints.length : surface.controlPoints[0].length
            const knots = Array.from({ length: count + 1 }, (_, index) => 0.03 + 0.91 * (index / count) ** 1.13)
            const multiplicities = knots.map(() => 1)
            surface[axis + 'Periodic'] = true
            surface[axis + 'Knots'] = knots
            surface[axis + 'Multiplicities'] = multiplicities
            surface[axis + 'Domain'] = [knots[0], knots.at(-1)]
            surface[axis + 'KnotVector'] = PeriodicBsplineTransfer.buildPeriodicBsplineKnotVector(knots, multiplicities, surface[axis + 'Degree'])
            const period = knots.at(-1) - knots[0]
            const walk = [-3, 0, 2].flatMap((lap) =>
                knots.flatMap((knot) => {
                    const parameter = knot + lap * period
                    return [parameter - BsplineKnotInsertion.knotComparisonEpsilon(parameter), parameter]
                })
            )
            for (const other of [
                [0.1, 0.83],
                [0.1, 0.13, 0.83, 0.9]
            ]) {
                const gridU = axis === 'u' ? walk : other
                const gridV = axis === 'v' ? walk : other
                const expected = reference.TraceBSplineSurfaceNewton({
                    surface,
                    point: [0, 0, 0],
                    seedUv: [0, 0],
                    precision: 1e-7,
                    gridU,
                    gridV
                })
                assert.equal(expected.success, true)
                assert.deepEqual(evaluateBsplineSurfaceGrid(surface, gridU, gridV), expected.grid)
            }
        }
    }
})

test('a standalone sampling grid retains its span polynomial for the grid lifetime and sees edits before the next grid', () => {
    const surface = createSurface(2, 3, 'none', 1)
    const pole = surface.controlPoints[1][1]
    let x = pole[0]
    let reads = 0
    Object.defineProperty(pole, '0', {
        get() {
            reads += 1
            return x
        }
    })
    const small = [0.11, 0.23]
    const dense = Array.from({ length: 12 }, (_, i) => 0.11 + 0.012 * i)
    const first = evaluateBsplineSurfaceGrid(surface, small, small)
    const smallReads = reads
    reads = 0
    const larger = evaluateBsplineSurfaceGrid(surface, dense, dense)
    assert.ok(smallReads > 0)
    assert.equal(reads, smallReads)
    assert.deepEqual(larger[0][0], first[0][0])
    x += 3
    assert.notDeepEqual(evaluateBsplineSurfaceGrid(surface, small, small)[0][0], first[0][0])
})

test('column polynomials follow reference mixed-span grids across reordered parameters and separate mutable supports', async () => {
    const reference = await referencePromise
    for (const [uDegree, vDegree] of [[2, 3], [3, 3], [4, 2]]) {
        for (const weights of ['none', 'varied']) {
            const surface = createSurface(uDegree, vDegree, weights, 1 / 25.4)
            const gridU = [-0, 0.2, 0.4, 0.4 + Number.EPSILON, 0.57, 0.81, 0.3, 0, 1]
            const gridV = [0.82, 0.3, 0.7, 0.6, 0.6 - Number.EPSILON, 0.08, 0.82, -0, 0, 1]
            for (let pass = 0; pass < 2; pass++) {
                const expected = reference.TraceBSplineSurfaceNewton({ surface, point: [0, 0, 0], seedUv: [0, 0], precision: 1e-7, gridU, gridV })
                assert.equal(expected.success, true)
                const actual = evaluateBsplineSurfaceGrid(surface, gridU, gridV)
                assert.deepStrictEqual(actual, expected.grid)
                actual[0][0][0] += 1
                assert.deepStrictEqual(actual[0][6], expected.grid[0][6])
                surface.controlPoints[0][0][0] = -0
                surface.controlPoints[1][2][2] += 0.0078125
                gridU.reverse()
            }
        }
    }
})

test('independent reference surface adaptors reuse private span coefficients until the working net is exposed', async (t) => {
    const reference = await referencePromise
    const bohm = t.mock.method(BsplineSurfacePolynomial, 'applyCacheBohm')
    const gridU = [0.13, 0.27, 0.43, 0.97]
    const gridV = [0.09, 0.87, 0.89]
    StepMeshingScope.withPrivateStepMeshingInputs(() => StepGeometryScope.withScope(() => {
        const source = StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () =>
            createSurface(2, 3, 'varied', 1)
        )
        const scaled = resolveOrderedWorkingBsplineSurface(source, 25.4)
        for (const surface of [source, scaled]) {
            const expected = reference.TraceBSplineSurfaceNewton({ surface, point: [0, 0, 0], seedUv: [0, 0], precision: 1e-7, gridU, gridV })
            assert.equal(expected.success, true)
            const previous = bohm.mock.callCount()
            assert.deepEqual(evaluateBsplineSurfaceGrid(surface, gridU, gridV), expected.grid)
            const builds = bohm.mock.callCount()
            assert.ok(builds > previous)
            assert.deepEqual(evaluateBsplineSurfaceGrid(surface, gridU, gridV), expected.grid)
            assert.equal(bohm.mock.callCount(), builds)
        }

        // A diagnostic observer can edit a scaled pole independently of the source net.
        StepMeshingScope.exposeGeometry()
        scaled.controlPoints[0][0][2] += 7
        const expected = reference.TraceBSplineSurfaceNewton({ surface: scaled, point: [0, 0, 0], seedUv: [0, 0], precision: 1e-7, gridU, gridV })
        const previous = bohm.mock.callCount()
        assert.equal(expected.success, true)
        assert.deepEqual(evaluateBsplineSurfaceGrid(scaled, gridU, gridV), expected.grid)
        assert.ok(bohm.mock.callCount() > previous)
    }))
})
