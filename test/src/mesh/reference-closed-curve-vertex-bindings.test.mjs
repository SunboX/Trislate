import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { retainDisplacedLineTransfers } from '../../../src/brep/curves/displaced-line-transfer.mjs'

test('correcting a displaced shared line retains each vertex working coordinates', () => {
    const retained = WorkingPoint.retain([2, 2, 3], [2.0000000000000004, 2, 3], 1)
    const curve = {
        name: 'LINE',
        linkedArgs: [
            '',
            { name: 'CARTESIAN_POINT', linkedArgs: ['', [0, 0, 3]] },
            { name: 'VECTOR', linkedArgs: ['', { name: 'DIRECTION', linkedArgs: ['', [1, 0, 0]] }, 1] }
        ]
    }
    const edge = { id: 2, startVertexId: 2, endVertexId: 3, start: retained, end: [3, 2, 3], curve, curveMatchesEdgeOrientation: true }
    const faces = [{ bounds: [{ edges: [edge] }] }]

    retainDisplacedLineTransfers(faces, { lengthUnitScale: 1, modelPrecision: 1e-7 })

    assert.ok(edge.curve.displacedLineTransfer)
    assert.deepStrictEqual(WorkingPoint.read(edge.start, 1), [2.0000000000000004, 2, 3])
})
