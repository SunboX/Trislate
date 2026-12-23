import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceFactory = require(REFERENCE_DIAGNOSTIC_MODULE)

for (const reverse of [false, true]) {
    for (const boundSameSense of [true, false]) {
        test(`planar wire branches become the same independent loops as reference (reverse=${reverse}, boundSameSense=${boundSameSense})`, async () => {
            const points = [
                [0, 0, 0],
                [3, 0, 0],
                [0, 2, 0],
                [-4, 0, 0],
                [0, -3, 0]
            ]
            const loop = [0, 1, 2, 0, 3, 4]
            const { bytes, faceId } = createPlanarWireFixture(points, [reverse ? loop.toReversed() : loop], { boundSameSense })
            const reference = await referenceFactory({ print: () => {}, printErr: () => {} })
            const expected = reference.TraceStepTopology(bytes, { faceIds: [faceId] })
            assert.equal(expected.success, true)
            const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
            const representation = [...document.entities.values()].find((entity) => entity.name === 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION')
            const source = PlanarTopology.build(document, representation)
            assert.equal(expected.faces.length, 2)
            assert.equal(source.faces.length, expected.faces.length)
            const referenceEdgeSets = expected.faces.map((face) => face.wires.flatMap((wire) => wire.topologyEdgeIds).sort((a, b) => a - b))
            const sourceEdgeSets = source.faces.map((face) =>
                face.bounds.flatMap((bound) => bound.edges.map((edge) => edge.id)).sort((a, b) => a - b)
            )
            assert.deepEqual(sourceEdgeSets, referenceEdgeSets)
            const comparison = compareReferenceResults(await ReadStepFile(bytes, null), reference.ReadStepFile(bytes, null))
            assert.equal(comparison.equal, true, JSON.stringify(comparison))
        })
    }
}
