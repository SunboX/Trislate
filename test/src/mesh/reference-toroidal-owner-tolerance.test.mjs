import assert from 'node:assert/strict'
import test from 'node:test'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { MeshingBoundingGap } from '../../../src/mesh/sampler/geometry/bounds/meshing-geometry-bounding-gap.mjs'
import { buildToroidalRectangleFixture } from '../helpers/toroidal-rectangle-fixture.mjs'
import { traceGeneratedMesh } from './generated-trim-geometry.mjs'

for (const [linearUnit, scale] of [
    ['millimeter', 1],
    ['inch', 1 / 25.4]
]) {
    test(`shared toroidal spline combines both owners' pcurve tolerances in ${linearUnit}`, async () => {
        for (const sharedSplineSegments of [2, 7]) {
            const bytes = buildToroidalRectangleFixture({
                sharedSplineSegments,
                lengthPrecision: sharedSplineSegments === 7 ? 0.001 : null
            })
            const { faces, settings, topology } = await traceGeneratedMesh(bytes, { linearUnit })
            const [face, neighbor] = faces
            const edge = face.bounds[0].edges.find((candidate) => neighbor.bounds[0].edges.some((other) => other.id === candidate.id))
            const surface = AnalyticGeometry.describeSurface(face.surface.entity)
            const own = MeshingBoundingGap.resolveCurveOnSurfaceTolerances(edge, surface, { ...settings, owningFace: face })
            const shared = settings.edgeToleranceById.get(edge.id)
            // The neighboring surface may require more clearance than the torus alone.
            assert.ok(own.edgeTolerance > 1e-7)
            assert.ok(shared >= own.edgeTolerance - 1e-14)
            if (sharedSplineSegments === 7) {
                assert.ok(Math.abs(shared - own.edgeTolerance) < 1e-14)
            } else {
                assert.ok(shared > own.edgeTolerance)
            }
            assert.equal(topology.faces.length, 2)
            for (const owner of topology.faces) {
                const expected = owner.wires.flatMap((wire) => wire.edges).find((candidate) => candidate.sourceId === edge.id)
                assert.ok(Math.abs(shared * scale - expected.tolerance) < 1e-14)
            }
        }
    })
}
