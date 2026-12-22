import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createCylinderCurveOnSurfaceEvaluator } from '../../../src/mesh/sampler/cylinder/curve-on-surface-adaptor.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const modulePath = REFERENCE_DIAGNOSTIC_MODULE
const referencePromise = createRequire(import.meta.url)(modulePath)({
    locateFile: (file) => path.join(path.dirname(modulePath), file),
    print: () => {},
    printErr: () => {}
})

for (const frame of [
    { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: 2.3 },
    { origin: [3.1, -7.3, 11.7], xAxis: [0, 1, 0], yAxis: [0, 0, 1], zAxis: [1, 0, 0], radius: 0.037 },
    { origin: [-4.7, 3.9, -0.81], xAxis: [0.6, 0.8, 0], yAxis: [-0.8, 0.6, 0], zAxis: [0, 0, 1], radius: 13.7 }
]) {
    for (const direction of [
        [1, 0],
        [-1, 2e-17],
        [1, -7e-14],
        [0, 1],
        [-3e-17, -1]
    ]) {
        test(`cylindrical curve-on-surface adaptor matches reference isocurve ${JSON.stringify({ frame, direction })}`, async () => {
            const referenceBuild = await referencePromise
            const surface = { type: 'cylinder', ...frame }
            const pcurve = { type: 'line', origin: [12.31, -0.073, 0], direction: [...direction, 0] }
            const parameters = [-2.7, 0, 0.37, Math.PI, 6.23]
            const reference = referenceBuild.TraceAnalyticSurfaceParameters({
                surface,
                points: [[0, 0, 0]],
                linePcurve: { origin: pcurve.origin.slice(0, 2), direction },
                parameters
            })
            assert.equal(reference.success, true)
            assert.ok(reference.adaptorType === 0 || reference.adaptorType === 1)
            const evaluate = createCylinderCurveOnSurfaceEvaluator(surface, pcurve)
            assert.ok(evaluate)
            assert.deepEqual(parameters.map(evaluate), reference.evaluations)
        })
    }
}

test('non-isoparametric cylindrical lines retain the surface evaluator', () => {
    assert.equal(
        createCylinderCurveOnSurfaceEvaluator({ type: 'cylinder' }, { type: 'line', origin: [0, 0], direction: [0.6, 0.8] }),
        null
    )
})
