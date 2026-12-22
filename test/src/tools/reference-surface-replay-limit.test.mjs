import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    path.resolve(REFERENCE_DIAGNOSTIC_MODULE)
)({ print() {}, printErr() {} })

/** Creates a code-owned natural torus with enough range nodes to bound replay diagnostics. */
function fixture() {
    return buildStepFaceSubsetFixture(
        `ISO-10303-21;HEADER;ENDSEC;DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));#2=DIRECTION('',(0.,0.,1.));#3=DIRECTION('',(1.,0.,0.));
#4=AXIS2_PLACEMENT_3D('',#1,#2,#3);#5=TOROIDAL_SURFACE('',#4,3.7,0.41);
#6=CARTESIAN_POINT('',(4.11,0.,0.));#7=VERTEX_POINT('',#6);#8=VERTEX_LOOP('',#7);
#9=FACE_BOUND('',#8,.T.);#10=ADVANCED_FACE('',(#9),#5,.T.);ENDSEC;END-ISO-10303-21;`,
        10
    )
}

test('reference replay snapshot limit preserves the full mesh and the captured prefix', async () => {
    const reference = await referencePromise
    const bytes = fixture()
    const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 0.05, angularDeflection: 0.5 }
    const options = {
        recordOriginalMeshingPass: true,
        recordOutputFaces: true,
        outputFaceIds: [1],
        faceIds: [10],
        recordTriangulationStorage: true,
        traceOnly: true,
        recordSurfaceNodeReplay: true,
        recordFrontierNodeReplay: false,
        recordControlIterationTriangulations: false,
        recordControlNodeDecisions: false
    }
    const full = reference.ReadStepFileWithTrace(bytes, parameters, options)
    const limited = reference.ReadStepFileWithTrace(bytes, parameters, { ...options, surfaceNodeReplayLimit: 2 })
    assert.equal(full.success, true)
    assert.equal(limited.success, true)
    const completeReplay = full.trace.faces[0].surfaceNodeReplay
    assert.ok(completeReplay.length > 2)
    assert.deepEqual(limited.trace.faces[0].surfaceNodeReplay, completeReplay.slice(0, 2))
    for (const key of ['points', 'uvNodes', 'triangles', 'localPoints', 'localNormals', 'exportedNormals']) {
        assert.deepEqual(limited.trace.outputFaces[0][key], full.trace.outputFaces[0][key], key)
    }
})

test('disabled reference insertion snapshots preserve the complete stored mesh', async () => {
    const reference = await referencePromise
    const bytes = fixture()
    const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 0.05, angularDeflection: 0.5 }
    const options = { recordOriginalMeshingPass: true, recordOutputFaces: true, outputFaceIds: [1], faceIds: [10], traceOnly: true }
    const detailed = reference.ReadStepFileWithTrace(bytes, parameters, options)
    const quiet = reference.ReadStepFileWithTrace(bytes, parameters, {
        ...options,
        recordSurfaceNodeReplay: false,
        recordFrontierNodeReplay: false,
        recordControlIterationReplay: false,
        recordControlIterationTriangulations: false,
        recordControlNodeDecisions: false
    })
    assert.equal(detailed.success, true)
    assert.equal(quiet.success, true)
    assert.ok(detailed.trace.faces[0].surfaceNodeReplay.length > 0)
    for (const key of ['surfaceNodeReplay', 'frontierNodeReplay', 'controlNodeDecisions', 'controlIterationTriangulations']) {
        assert.deepEqual(quiet.trace.faces[0][key], [], key)
    }
    assert.deepEqual(quiet.trace.outputFaces, detailed.trace.outputFaces)
})
