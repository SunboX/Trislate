import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { PlanarWireOrder } from '../../../src/brep/planar/wires/wire-transfer.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceFactory = require(REFERENCE_DIAGNOSTIC_MODULE)

for (const order of [[0, 2, 1, 3], [2, 0, 3, 1], [3, 1, 0, 2]]) {
    test(`planar wire endpoint ordering matches reference for permutation ${order}`, async () => {
        const fixture = createPlanarWireFixture([[0, 0, 0], [5, 0, 0], [4, 3, 0], [-1, 2, 0]], [[0, 1, 2, 3]])
        const source = new TextDecoder().decode(fixture.bytes).replace(/EDGE_LOOP\('',\(([^)]+)\)\)/,
            (_match, references) => `EDGE_LOOP('',(${order.map((index) => references.split(',')[index]).join(',')}))`)
        const reference = await referenceFactory({ print: () => {}, printErr: () => {} })
        const expected = reference.TraceStepTopology(new TextEncoder().encode(source), {
            faceIds: [fixture.faceId],
            shapeFixParameters: { 'FixShape.FixOrientationMode': 0 }
        })
        assert.equal(expected.success, true)
        const document = StepEntityLinker.link(parseStep(source))
        const representation = [...document.entities.values()].find((entity) => entity.name === 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION')
        const face = PlanarTopology.build(document, representation).faces[0]
        const actual = PlanarWireOrder.reorderPlanarWire(face.bounds[0].edges)
        assert.deepEqual(actual.map((edge) => [edge.id, !edge.curveMatchesEdgeOrientation]),
            expected.faces[0].wires[0].edges.map((edge) => [edge.sourceId, edge.reversed]))
    })
}
