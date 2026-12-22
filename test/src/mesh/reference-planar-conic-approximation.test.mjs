import { PlanarAnalyticPcurve } from '../../../src/brep/planar/geometry/analytic-pcurve.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('collapsed planar conic projection retains reference degree-eight fit across radii and intervals', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({
        print() {},
        printErr() {}
    })
    const plane = { type: 'plane', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
    for (const [radius, sweep] of [
        [7, 0.0001],
        [13, 0.00002],
        [4, 0.0002]
    ]) {
        const end = [0, -radius * Math.sin(sweep), radius * Math.cos(sweep) - radius]
        const { bytes, faceId } = createPlanarWireFixture([[0, 0, 0], end, [2, end[1], 0], [2, 0, 0]], [[0, 1, 2, 3]], {
            edgeCurves: [{ type: 'circle', center: [0, 0, -radius], radius, xAxis: [0, 0, 1], zAxis: [1, 0, 0] }]
        })
        const trace = reference.TraceStepTopology(bytes, { faceIds: [faceId] })
        assert.equal(trace.success, true)
        const edge = trace.faces[0].wires.flatMap((wire) => wire.edges).find((edge) => edge.circle)
        assert.ok(edge?.pcurveBspline)
        assert.equal(edge.pcurveBspline.degree, 8)
        const actual = PlanarAnalyticPcurve.buildPlanarAnalyticPcurve(
            { type: 'circle', ...edge.circle },
            plane,
            {},
            {
                adaptorBounds: [edge.firstParameter, edge.lastParameter]
            }
        )
        assert.ok(actual)
        assert.deepEqual(
            actual.controlPoints.map((point) => point.slice(0, 2)),
            edge.pcurveBspline.controlPoints
        )
        for (const sample of edge.pcurveSamples) assert.deepEqual(actual.evaluateUv(sample.parameter), sample.uv)
    }
})
