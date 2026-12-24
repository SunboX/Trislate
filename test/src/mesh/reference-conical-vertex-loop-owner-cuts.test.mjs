import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { linkGeneratedStep } from './generated-trim-geometry.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { PeriodicSeam } from '../../../src/mesh/sampler/periodic/missing-seam.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { getRootFaces } from './surface-sampler-test-helpers.mjs'

test('a transferred cone vertex loop donates its natural seam to a later circular owner', async () => {
    const { linked, semantic } = linkGeneratedStep(buildSeparateCircularCylinderFixture({ apexPredecessor: true }))
    const { faces, settings } = getRootFaces(linked, semantic)
    const cone = faces.find((face) => face.id === 70)
    const cylinder = faces.find((face) => face.id === 12)
    const edge = cylinder.bounds.flatMap((bound) => bound.edges).find((candidate) => candidate.id === 30)
    const options = { ...settings, includeSingleClosedRail: true }
    // Surface singularity detection supplies the cone's natural U interval;
    // the independent reference original-pass trace retains these two circular subintervals.
    assert.equal(PeriodicSeam.resolvePeriodicMissingSeamAnchor(cone, AnalyticGeometry.describeSurface(cone.surface.entity), Math.PI * 2, options), 0)
    const circle = AnalyticGeometry.describeCurve(edge.curve)
    assert.deepEqual(PeriodicSeam.resolveEarlierOwnerCircleCuts(edge, circle, cylinder.id, options), [Math.PI * 2])

    const movedVertex = {
        ...cone,
        bounds: cone.bounds.map((bound) => bound.loopType === 'vertex'
            ? { ...bound, vertex: bound.vertex.map((value) => value + 0.1) }
            : bound)
    }
    assert.ok(Number.isNaN(PeriodicSeam.resolvePeriodicMissingSeamAnchor(
        movedVertex, AnalyticGeometry.describeSurface(cone.surface.entity), Math.PI * 2, options
    )), 'An empty wire away from the geometric cone apex must not donate a periodic seam')
})
