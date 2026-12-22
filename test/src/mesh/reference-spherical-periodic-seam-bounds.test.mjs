import assert from 'node:assert/strict'
import test from 'node:test'
import { SphericalFaceBounds } from '../../../src/mesh/sampler/geometry/bounds/spherical-face-bounds.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { buildClosedSphericalCircleFixture } from '../helpers/closed-spherical-circle-fixture.mjs'
import { buildCircularSphericalTrimFixture } from '../helpers/circular-spherical-trim-fixture.mjs'
import { buildSharedSphereCylinderFixture } from '../helpers/shared-sphere-cylinder-fixture.mjs'
import { traceGeneratedMesh } from './generated-trim-geometry.mjs'

const caps = [
    ['one circular edge', buildClosedSphericalCircleFixture({ singleEdge: true })],
    ['two reversed arcs', buildClosedSphericalCircleFixture({ latitude: -0.63, sameSense: false, permutation: [1, 2, 0] })]
]
const sectors = [
    ['three rational arcs', buildCircularSphericalTrimFixture({ splineArcs: true })],
    ['four circular arcs', buildCircularSphericalTrimFixture({ splitArc: true })],
    ['three adjacent cylinders', buildSharedSphereCylinderFixture({ radius: 3.2 })],
    ['split shared arc', buildSharedSphereCylinderFixture({ splitArc: true, placement: { permutation: [2, 0, 1] } })]
]

for (const [label, bytes] of [...caps, ...sectors]) {
    for (const [linearUnit, workingLengthScale] of [
        ['millimeter', 1],
        ['inch', 1 / 25.4],
        ['foot', 1 / 304.8]
    ]) {
        test(`spherical pcurve bounds and triangulation with ${label} in ${linearUnit}`, async () => {
            const { faces, trace } = await traceGeneratedMesh(bytes, { linearUnit })
            const face = faces.find((item) => AnalyticGeometry.describeSurface(item.surface.entity).type === 'sphere')
            const surface = AnalyticGeometry.describeSurface(face.surface.entity)
            const range = SphericalFaceBounds.resolveFacePcurveRange(face, surface, { workingLengthScale })
            const expected = trace.faces.find((item) => item.faceId === face.id)
            assert.ok(range)
            assert.ok(expected)
            const actual = [range.uMin, range.vMin, range.uMax, range.vMax]
            const limits = [...expected.boundingBoxSurfaceRangeMin, ...expected.boundingBoxSurfaceRangeMax]
            for (const [index, value] of actual.entries()) {
                assert.ok(Math.abs(value - limits[index]) < 2e-12, `parameter ${index}: ${value} vs ${limits[index]}`)
            }
            if (caps.some(([, input]) => input === bytes)) {
                // A closed latitude has no explicit meridian. The repaired domain must include one pole and one complete turn.
                assert.ok(Math.abs(range.uMax - range.uMin - 2 * Math.PI) < 2e-12)
                assert.ok(Math.abs(Math.max(Math.abs(range.vMin), Math.abs(range.vMax)) - Math.PI / 2) < 2e-12)
            }
        })
    }
}
