import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { transferPlanarFaceWires } from '../../../src/brep/planar/wires/wire-transfer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'

test('transferred planar lines expose values and derivatives for the reference intersection solver', () => {
    const { bytes } = createPlanarWireFixture([[0, 0, 0], [3, 0, 0], [3, 2, 0], [0, 2, 0]], [[0, 1, 2, 3]])
    const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(document)
    const face = PlanarTopology.build(document, semantic.roots[0].representation).faces[0]
    const wire = transferPlanarFaceWires(face, { lengthUnitScale: 1 })[0]
    for (const edge of wire) {
        assert.equal(edge.curve.type, 'line')
        const parameter = (edge.range[0] + edge.range[1]) / 2
        const state = edge.curve.derivatives(parameter)
        assert.deepStrictEqual(state.point, edge.value2d(parameter))
        assert.deepStrictEqual(state.d1, edge.pcurve.direction)
        assert.deepStrictEqual(state.d2, [0, 0])
    }
})
