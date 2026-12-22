import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE

test('reference surface Newton diagnostics construct arbitrary rational and polynomial B-splines', async () => {
    const importer = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    const surface = {
        uDegree: 1,
        vDegree: 1,
        uKnots: [0, 1],
        vKnots: [0, 1],
        uMultiplicities: [2, 2],
        vMultiplicities: [2, 2],
        controlPoints: [[[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 0]]]
    }
    const polynomial = importer.TraceBSplineSurfaceNewton({ surface, point: [0.25, 0.75, 0.125], seedUv: [0.5, 0.5], precision: 1e-7 })
    assert.equal(polynomial.success, true)
    assert.equal(polynomial.status, 1)
    assert.deepEqual(polynomial.solutionUv, [0.25, 0.75])
    assert.equal(polynomial.squaredDistance, 0.015625)

    const rational = importer.TraceBSplineSurfaceNewton({
        surface: { ...surface, weights: [[1, 2], [3, 4]] },
        point: [0.7, 0.6, 0.125],
        seedUv: [0.4, 0.6],
        precision: 1e-7
    })
    assert.equal(rational.success, true)
    assert.equal(rational.status, 1)
    assert.ok(Math.abs(rational.solutionUv[0] - 0.5) < 1e-14)
    assert.ok(Math.abs(rational.solutionUv[1] - 0.5) < 1e-14)
    assert.ok(Math.abs(rational.distance - 0.125) < 1e-14)
    assert.equal(importer.TraceBSplineSurfaceNewton({ surface, point: [NaN, 0, 0], seedUv: [0, 0], precision: 1e-7 }).success, false)
})

test('reference surface Newton iteration logs are explicitly scoped to the diagnostic request', async () => {
    const logs = []
    const importer = await require(referenceModulePath)({ print: (line) => logs.push(line), printErr: () => {} })
    const input = {
        surface: {
            uDegree: 1,
            vDegree: 1,
            uKnots: [0, 1],
            vKnots: [0, 1],
            uMultiplicities: [2, 2],
            vMultiplicities: [2, 2],
            controlPoints: [[[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 0]]]
        },
        point: [0.25, 0.75, 0.125],
        seedUv: [0.5, 0.5],
        precision: 1e-7
    }
    const traced = importer.TraceBSplineSurfaceNewton({ ...input, traceSteps: true })
    assert.equal(traced.success, true)
    assert.ok(logs.some((line) => line.startsWith('PROJECTION_NEWTON|step|')))
    logs.length = 0
    const ordinary = importer.TraceBSplineSurfaceNewton(input)
    assert.deepEqual(ordinary, traced)
    assert.deepEqual(logs, [])
})
