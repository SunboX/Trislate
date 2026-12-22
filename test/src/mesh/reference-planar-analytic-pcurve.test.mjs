import { PlanarAnalyticPcurve } from '../../../src/brep/planar/geometry/analytic-pcurve.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)

test('bounded inclined planar lines retain the reference linear B-spline coefficients and cached evaluations', async () => {
    const referenceBuild = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print: () => {}, printErr: () => {}
    })
    for (const height of [0.006, 0.013]) {
        const { bytes, faceId } = createPlanarWireFixture(
            [[0, 0, 0], [3, 0, height], [3, 2, 0], [0, 2, 0]], [[0, 1, 2, 3]], { lineParameterOffset: 4.2 }
        )
        const expected = referenceBuild.TraceStepTopology(bytes, { faceIds: [faceId] })
        assert.equal(expected.success, true)
        const edges = expected.faces[0].wires.flatMap((wire) => wire.edges).filter((edge) => edge.pcurveBspline)
        assert.ok(edges.length > 0, 'Reference must use its parameter-preserving projection branch')
        for (const edge of edges) {
            const actual = PlanarAnalyticPcurve.buildPlanarAnalyticPcurve(
                { type: 'line', origin: edge.curveLineLocation, direction: edge.curveLineDirection },
                { type: 'plane', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] },
                { lengthUnitScale: 1 },
                { adaptorBounds: [edge.firstParameter, edge.lastParameter] }
            )
            assert.ok(actual)
            assert.equal(actual.type, 'bspline_curve')
            assert.equal(actual.degree, edge.pcurveBspline.degree)
            assert.deepEqual(actual.controlPoints.map((point) => point.slice(0, 2)), edge.pcurveBspline.controlPoints)
            assert.deepEqual(actual.domain, edge.pcurveBspline.knots)
            for (const sample of edge.pcurveSamples) assert.deepEqual(actual.evaluateUv(sample.parameter), sample.uv)
        }
    }
})
