import assert from 'node:assert/strict'
import test from 'node:test'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { PeriodicSeam } from '../../../src/mesh/sampler/periodic/missing-seam.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { traceGeneratedMesh } from './generated-trim-geometry.mjs'

const rails = [
    ['offset circles', { firstAngle: 0.6, secondAngle: 2.6 }],
    ['periodic spline', { secondRailSpline: true }],
    ['rotated near-seam circle', { firstAngle: -4e-8, rotated: true, faceSameSense: true }],
    ['near-seam circle', { firstAngle: 3e-8, secondAngle: 0.7 }]
]

for (const [label, options] of rails) {
    for (const linearUnit of ['millimeter', 'inch', 'foot']) {
        test(`missing cylinder seam uses the transferred frame for ${label} in ${linearUnit}`, async () => {
            const bytes = buildSeparateCircularCylinderFixture(options)
            const { faces, settings, topology } = await traceGeneratedMesh(bytes, { linearUnit })
            const [face] = faces
            const surface = AnalyticGeometry.describeSurface(face.surface.entity)
            const edges = face.bounds.flatMap((wire) => wire.edges)
            const banks = edges.filter((edge) => edge.sourceEdgeId === 0)
            assert.equal(banks.length, 2)
            assert.equal(banks[0].id, banks[1].id)
            const missing = PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, surface, 2 * Math.PI, {
                ...settings,
                includeSingleClosedRail: true
            })
            assert.equal(Number.isFinite(missing), false)
            const { rangeU, rangeV } = face.composedCylinderSurfaceBounds
            assert.deepEqual([...rangeU, ...rangeV], topology.faces[0].surfaceBounds)
            assert.ok(Math.abs(rangeU[1] - rangeU[0] - 2 * Math.PI) < 1e-12)

            if (Math.abs(options.firstAngle) < 1e-6) {
                // A tiny signed angle still distinguishes the sides of the periodic cut.
                const circle = edges.find((edge) => edge.curveType === 'CIRCLE')
                const angle = AnalyticGeometry.pointAngleOnCircle(AnalyticGeometry.describeCurve(circle.curve), circle.end)
                assert.ok(Math.abs(angle - options.firstAngle) < 1e-15)
            }
        })
    }
}
