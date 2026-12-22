import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('reference topology surface control nets are opt-in and preserve public import output', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({
        print() {},
        printErr() {}
    })
    for (const rotate of [false, true]) {
        const bytes = buildMultiwireBsplineFixture({ rotate, holes: [] })
        const document = parseStep(new TextDecoder().decode(bytes))
        const faceIds = [...document.entities.values()].filter((entity) => entity.name === 'ADVANCED_FACE').map((entity) => entity.id)
        const ordinary = reference.ReadStepFile(bytes, null)
        const baseline = reference.TraceStepTopology(bytes, { faceIds })
        assert.ok(baseline.faces.every((face) => !Object.hasOwn(face, 'localBsplineSurface')))
        const traced = reference.TraceStepTopology(bytes, { faceIds, traceSurfaceGeometry: true })
        assert.equal(traced.success, true)
        const surface = traced.faces[0].localBsplineSurface
        assert.equal(surface.uDegree, 2)
        assert.equal(surface.vDegree, 2)
        assert.deepEqual(surface.uKnots, [0, 1])
        assert.deepEqual(surface.vKnots, [0, 1])
        assert.deepEqual(surface.uMultiplicities, [3, 3])
        assert.deepEqual(surface.vMultiplicities, [3, 3])
        assert.equal(surface.controlPoints.length, 3)
        assert.ok(
            surface.controlPoints.every(
                (row) => row.length === 3 && row.every((point) => point.length === 3 && point.every(Number.isFinite))
            )
        )
        assert.equal(Object.hasOwn(surface, 'weights'), false)
        assert.deepEqual(reference.ReadStepFile(bytes, null), ordinary)
        assert.deepEqual(reference.TraceStepTopology(bytes, { faceIds }), baseline)
    }
})
