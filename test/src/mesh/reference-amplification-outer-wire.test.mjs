import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { hasSmallAmplificationOuterWire } from '../../../src/mesh/sampler/wires/amplification-outer-wire.mjs'
import { buildNarrowPlanarAnnulusFixture } from '../helpers/narrow-planar-annulus-fixture.mjs'
import { buildPeriodicNotchedExtrusionFixture } from '../helpers/periodic-notched-extrusion-fixture.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { getRootFaces } from './surface-sampler-test-helpers.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceReady = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {},
    printErr() {}
})

for (const [label, bytes] of [
    ['separate circular rails', buildSeparateCircularCylinderFixture({})],
    ['singular conical vertex loop', buildSeparateCircularCylinderFixture({ apexPredecessor: true })],
    ['notched extrusion rail', buildPeriodicNotchedExtrusionFixture({})],
    ['oriented closed extrusion rails', buildPeriodicNotchedExtrusionFixture({ closedCompanion: true, axis: [1, 2, 3] })],
    ['contractible planar circles', buildNarrowPlanarAnnulusFixture({ radius: 3.2, gap: 0.035, phase: 0.83 })]
]) {
    test(`shared edge amplification reads the healed outer wire for ${label}`, async () => {
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const { faces, settings } = getRootFaces(linked, SemanticDocumentBuilder.build(linked))
        const reference = (await referenceReady).TraceStepTopology(bytes, { faceIds: faces.map((face) => face.id) })
        assert.equal(reference.success, true)
        const smallOuterWires = new Map()
        for (const face of faces) {
            const computedFace = reference.faces.find((candidate) => candidate.sourceId === face.id)
            const small = computedFace.wires[0].edges.length <= 2
            for (const edge of face.bounds.flatMap((bound) => bound.edges)) {
                const owner = settings.edgeOwnerSamplingInputs.get(edge.id).find((candidate) => candidate.faceId === face.id)
                assert.equal(hasSmallAmplificationOuterWire(owner, smallOuterWires, settings), small)
            }
        }
    })
}
