import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('topology diagnostics expose each stored B-spline pcurve independently of shared-edge meshing', async () => {
    const referenceBuild = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    const poles = [
        [0, 0, 0],
        [0.3, -0.4, 0],
        [0.7, -0.4, 0],
        [1, 0, 0]
    ]
    const fixture = createPlanarWireFixture(
        [
            [0, 0, 0],
            [1, 0, 0],
            [1, 1, 0],
            [0, 1, 0]
        ],
        [[0, 1, 2, 3]],
        { edgeCurves: [{ type: 'bspline', poles }] }
    )
    for (const [linearUnit, scale] of [
        ['millimeter', 1],
        ['inch', 1 / 25.4],
        ['foot', 1 / 304.8]
    ]) {
        const reference = referenceBuild.TraceStepTopology(fixture.bytes, { linearUnit, faceIds: [fixture.faceId] })
        assert.equal(reference.success, true)
        const edge = reference.faces[0].wires[0].edges.find((entry) => entry.pcurveBspline)
        assert.ok(edge, linearUnit)
        assert.equal(edge.pcurveBspline.degree, 3)
        assert.equal(edge.pcurveBspline.periodic, false)
        assert.deepEqual(edge.pcurveBspline.knots, [0, 1])
        assert.deepEqual(edge.pcurveBspline.multiplicities, [4, 4])
        assert.deepEqual(edge.pcurveBspline.weights, [1, 1, 1, 1])
        assert.deepEqual(
            edge.pcurveBspline.controlPoints,
            poles.map((point) => point.slice(0, 2).map((value) => value * scale))
        )
    }
})
