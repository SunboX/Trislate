import { buildConicTrimmedBsplineFixture } from '../helpers/conic-trimmed-bspline-fixture.mjs'
import { linkGeneratedStep, traceGeneratedMesh } from './generated-trim-geometry.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { AnalyticPcurveProjection } from '../../../src/mesh/sampler/pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { getRootFaces } from './surface-sampler-test-helpers.mjs'
import { resolveFaceRepairSettings } from '../../../src/mesh/sampler/wires/face-topology-repair-precision.mjs'
import { sampleLineCurveOnSurfaceEdgePoints } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/curve-on-surface-edge-sampling.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/**
 * Inserts a double interior knot in the quadratic direction of z = 4c v², with y = 2v.
 * The two Bézier spans meet at v = 1/2. Their endpoint tangents agree, but a general
 * degree-two spline with this knot multiplicity guarantees only positional continuity.
 * @param {number} curvature Quadratic coefficient in physical y coordinates.
 * @returns {Uint8Array} B-spline face with two parabolas and two straight trims.
 */
function buildCompositePatch(curvature) {
    const bytes = buildConicTrimmedBsplineFixture({ splineRails: false, curvature })
    const points = []
    const rows = []
    for (let u = 0; u <= 3; u++) {
        const ids = []
        for (const [v, factor] of [0, 0, 1, 2, 4].entries()) {
            const id = 200 + points.length
            points.push(`#${id}=CARTESIAN_POINT('',(${4 * u / 3},${v / 2},${curvature * factor}));`)
            ids.push(`#${id}`)
        }
        rows.push(`(${ids})`)
    }
    const source = new TextDecoder().decode(bytes)
        .replace(/#72=B_SPLINE_SURFACE_WITH_KNOTS[^;]+;/,
            `#72=B_SPLINE_SURFACE_WITH_KNOTS('',3,2,(${rows}),.UNSPECIFIED.,.F.,.F.,.F.,(4,4),(3,2,3),(0.,1.),(0.,0.5,1.),.UNSPECIFIED.);`)
        .replace('DATA;', 'DATA;\n' + points.join('\n'))
    return new TextEncoder().encode(source)
}

// The original import pass supplies the retained curve before a diagnostic remesh can
// alter its shared owner or endpoint cache. Check every retained pole and both ends of its domain.
test('analytic trims retain line fitting endpoints and reference bounded projections at C0 knots', async () => {
    const fixture = buildCompositePatch(0.5)
    const referenceBuild = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print: () => {}, printErr: () => {} })
    const expected = referenceBuild.ReadStepFileWithTrace(fixture, null, {
        faceIds: [80],
        edgeIds: [52, 50],
        recordOriginalMeshingPass: true,
        recordShapeHealing: true
    })
    assert.equal(expected.success, true)
    const reference = expected.trace.edges.find((edge) => edge.edgeId === 52 && edge.faceId === 80)
    assert.ok(reference)
    const { linked, semantic } = linkGeneratedStep(fixture)
    const { faces, settings } = getRootFaces(linked, semantic)
    const face = faces.find((candidate) => candidate.id === 80)
    const edge = face.bounds[0].edges.find((candidate) => candidate.id === 52)
    const samples = AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(
        edge,
        AnalyticGeometry.describeSurface(face.surface.entity),
        resolveFaceRepairSettings(face, settings),
        [edge.start, edge.end]
    )
    assert.equal(samples.length, 2)
    const actual = samples[0].pcurve
    assert.equal(actual.degree, reference.pcurveDegree)
    assert.deepEqual(actual.domain, [reference.pcurveFirstParameter, reference.pcurveLastParameter])
    assert.deepEqual(actual.controlPoints.map((point) => point.slice(0, 2)), reference.pcurvePoles)

    const lineFace = faces.find((candidate) => candidate.id === 80)
    const lineEdge = lineFace.bounds[0].edges.find((candidate) => candidate.id === 50)
    const lineReference = expected.trace.edges.find((edge) => edge.edgeId === 50 && edge.faceId === 80)
    const points = sampleLineCurveOnSurfaceEdgePoints(
        lineEdge,
        AnalyticGeometry.describeCurve(lineEdge.curve),
        AnalyticGeometry.describeSurface(lineFace.surface.entity),
        resolveFaceRepairSettings(lineFace, settings)
    )
    const expectedPoints = lineEdge.curveMatchesEdgeOrientation === false
        ? lineReference.finalPoints.toReversed() : lineReference.finalPoints
    assert.equal(points.length, expectedPoints.length)
    points.forEach((point, index) => assert.ok(Math.hypot(...point.map((value, axis) => value - expectedPoints[index][axis])) < 1e-9))
})

for (const curvature of [0.25, 0.5, 1]) {
    test(`double-knot support retains the parabola across both spans at curvature ${curvature}`, async () => {
        const { faces: [face], topology } = await traceGeneratedMesh(buildCompositePatch(curvature))
        const support = AnalyticGeometry.describeSurface(face.surface.entity)
        assert.deepEqual(support.vKnotVector, [0, 0, 0, 0.5, 0.5, 1, 1, 1])
        for (const edge of face.bounds[0].edges) {
            const expected = topology.faces[0].wires[0].edges.find((candidate) => candidate.sourceId === edge.id)
            assert.equal(expected.pcurveBspline.degree, 1)
            assert.equal(expected.pcurveBspline.controlPoints.length, 2)
        }
    })
}
