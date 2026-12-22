import { buildPeriodicBsplineInnerWiresFixture } from '../helpers/periodic-bspline-inner-wires-fixture.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { capturePublicBsplineReplays } from './reference-pure-spline-replay-test-helpers.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const diagnosticPath = REFERENCE_DIAGNOSTIC_MODULE

test('deflection control uses registered XYZ independently of normalized node UV', async () => {
    const bytes = buildPeriodicBsplineInnerWiresFixture()
    const params = { linearDeflectionType: 'absolute_value', linearDeflection: 0.025, angularDeflection: 0.6 }
    const referenceBuild = await createRequire(import.meta.url)(diagnosticPath)({ print() {}, printErr() {} })
    const expected = referenceBuild.ReadStepFileWithTrace(bytes, params, {
        faceIds: [22],
        traceOnly: true,
        traceFullShape: true,
        recordOriginalMeshingPass: true,
        recordControlIterationTriangulations: false,
        recordControlIterationReplay: false,
        recordControlNodeDecisions: true,
        recordSurfaceNodeReplay: false,
        recordFrontierNodeReplay: false
    })
    assert.equal(expected.success, true)
    const { replays } = await capturePublicBsplineReplays(bytes, [22], params)
    const replay = replays.get(22)
    const actual = replay.triangulation.controlNodeDecisions
    const reference = expected.trace.faces.find((face) => face.faceId === 22).controlNodeDecisions
    assert.equal(actual.length, reference.length)
    const nodes = new Map(replay.triangulation.positions.map((uv, index) => [uv.join(','), index]))
    let checked = 0
    for (const [index, decision] of actual.entries()) {
        for (const [corner, uv] of (decision.supportUvs ?? []).entries()) {
            if (!decision.supportPoints?.[corner] || !reference[index].supportPoints?.[corner]) {
                continue
            }
            const node = nodes.get(uv.join(','))
            if (node === undefined || node < replay.boundaryLoop.length) {
                continue
            }
            const evaluationUv = replay.triangulation.nodeEvaluationUvs[node]
            if (evaluationUv.every((value, axis) => value === uv[axis])) {
                continue
            }
            assert.deepEqual(uv, reference[index].supportUvs[corner], 'Corresponding control support')
            assert.deepEqual(decision.supportPoints[corner], reference[index].supportPoints[corner], 'Original registered XYZ')
            checked += 1
        }
    }
    assert.ok(checked > 0, 'Exercise nodes whose stored UV differs from their registration UV')
})
