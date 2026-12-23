import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { transferPlanarFaceWires } from '../../../src/brep/planar/wires/wire-transfer.mjs'
import { pcurveWireArea } from '../../../src/brep/topology/wires/wire-vertices.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

test('single planar wire orientation consumes bounded pcurves without copying vertices or healing tolerances', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    const coordinates = [[3, 0, 0], [0, 3, 0], [-1.125, 0.25, 0], [0.5, -1, 0]]
    for (const sense of [true, false]) {
        for (const faceted of [true, false]) {
            const { bytes } = createPlanarWireFixture(coordinates, [[0, 1, 2, 3]], {
                faceted,
                faceSameSense: sense,
                boundSameSense: !sense,
                reverseLineCurves: true,
                edgeCurves: [{ type: 'circle', center: [0, 0, 0], radius: 3 }]
            })
            const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
            const document = SemanticDocumentBuilder.build(linked)
            const face = PlanarTopology.build(linked, document.roots[0].representation, { fixPlanarIntersections: false }).faces[0]
            const transferVertices = new Map()
            const [area] = transferPlanarFaceWires(face, { transferVertices }, true)
            assert.equal(transferVertices.size, 0)
            const [full] = transferPlanarFaceWires(face, { transferVertices })
            assert(transferVertices.size > 0)
            assert.equal(pcurveWireArea(area), pcurveWireArea(full))
            for (const [index, curve] of full.entries()) {
                const near = (curve.range[0] + curve.range[1]) / 2
                assert.deepEqual(area[index].range, curve.range)
                assert.equal(area[index].reversed, curve.reversed)
                for (const t of [curve.range[0], near, curve.range[1]]) assert.deepStrictEqual(area[index].value2d(t), curve.value2d(t))
            }
            const parameters = { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.0023, angularDeflection: 0.61 }
            const expected = reference.ReadStepFile(bytes, parameters)
            assert(expected.meshes[0]?.index.array.length > 0)
            assert.deepStrictEqual(await ReadStepFile(bytes, parameters), expected)
        }
    }
})
