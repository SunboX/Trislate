import assert from 'node:assert/strict'
import test from 'node:test'
import { TorusFacePcurveContext } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/face-pcurve-context.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { buildToroidalRectangleFixture } from '../helpers/toroidal-rectangle-fixture.mjs'
import { traceGeneratedMesh } from './generated-trim-geometry.mjs'

for (const [sharedSplineSegments, lengthPrecision, degree] of [
    [2, null, 3],
    [7, 0.001, 1]
]) {
    for (const linearUnit of ['inch', 'millimeter']) {
        test(`retained toroidal pcurve of degree ${degree} and neighboring circles in ${linearUnit}`, async () => {
            const bytes = buildToroidalRectangleFixture({ sharedSplineSegments, lengthPrecision })
            const { faces, settings, trace } = await traceGeneratedMesh(bytes, { linearUnit })
            const [face] = faces
            const context = TorusFacePcurveContext.buildFacePcurveContext(
                face,
                AnalyticGeometry.describeSurface(face.surface.entity),
                settings
            )
            assert.equal(context.entries.length, 4)
            assert.equal(context.entries[0].pcurve.degree, degree)
            const referenceEdges = trace.edges
            for (const entry of context.entries) {
                const expected = referenceEdges.find((edge) => edge.edgeId === entry.edge.id)
                assert.ok(expected)
                if (entry.pcurve.controlPoints) {
                    assert.equal(entry.pcurve.degree, expected.pcurveDegree)
                    assert.deepEqual(
                        entry.pcurve.controlPoints.map((point) => point.slice(0, 2)),
                        expected.pcurvePoles
                    )
                } else {
                    assert.deepEqual(entry.pcurve.origin, expected.pcurveLineLocation)
                    assert.deepEqual(entry.pcurve.direction, expected.pcurveLineDirection)
                }
            }
        })
    }
}
