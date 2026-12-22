import assert from 'node:assert/strict'
import test from 'node:test'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { BsplineSurfaceProjection } from '../../../src/brep/surfaces/bspline/projection/surface-projection.mjs'
import { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import { DenseExtrusionStrips } from '../../../src/mesh/sampler/extrusion/dense-strips.mjs'
import { ExtrusionPolygonBoundary } from '../../../src/mesh/sampler/extrusion/boundaries/complex-polygon/complex-polygon-boundary.mjs'
import { SphericalTriangles } from '../../../src/mesh/sampler/sphere/patches/triangles.mjs'
import { buildMixedSphericalTrimBoundary, sampleMixedSphericalTrim } from '../../../src/mesh/sampler/sphere/patches/mixed-trim.mjs'
import { buildCircularSphericalTrimFixture } from '../helpers/circular-spherical-trim-fixture.mjs'
import { buildMixedSphericalTrimStep } from '../helpers/mixed-spherical-trim-fixture.mjs'
import { buildBsplineExtrusionWireFixture } from '../helpers/bspline-extrusion-wire-fixture.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { buildNearClosedSplineSupportFixture } from '../helpers/near-closed-spline-support-fixture.mjs'
import { resolvePlate } from '../helpers/planar-plate-fixtures.mjs'
import { generatedIds, meshingReaders } from './reference-meshing-trace-parity.helpers.mjs'
import { getRootFaces } from './surface-sampler-test-helpers.mjs'

const { diagnostic } = await meshingReaders()

/**
 * Records the original edge and node parameters for a generated free shape.
 * @param {Uint8Array} bytes STEP file with one generated face.
 * @returns {{face:object, surface:object, settings:object, original:object, edges:object[]}} Matched sampler inputs and diagnostic data.
 */
function captureFace(bytes) {
    const { linked, semantic } = resolvePlate(bytes)
    const { faces, settings } = getRootFaces(linked, semantic)
    assert.equal(faces.length, 1)
    const [face] = faces
    const surface = AnalyticGeometry.describeSurface(face.surface.entity)
    const result = diagnostic.ReadStepFileWithTrace(bytes, null, {
        faceIds: [face.id],
        edgeIds: generatedIds(bytes, 'EDGE_CURVE'),
        traceFullShape: true,
        recordOriginalMeshingPass: true,
        traceOnly: true,
        recordControlIterationReplay: false,
        recordControlNodeDecisions: false,
        recordFrontierNodeReplay: false,
        recordSurfaceNodeReplay: false
    })
    assert.equal(result.success, true)
    assert.equal(result.trace.faces.length, 1)
    return { face, surface, settings, original: result.trace.faces[0], edges: result.trace.edges }
}

/**
 * Normalizes independently numbered triangle sets. Absolute node order and normals
 * are checked separately in the public render matrix.
 * @param {number[][]} points UV or XYZ coordinates.
 * @param {number[]} indices Flattened triangles.
 * @returns {string[]} Sorted connectivity expressed in point coordinates.
 */
function triangles(points, indices) {
    const keys = points.map((point) => point.map((v) => Math.round(v * 1e10)).join(','))
    return Array.from({ length: indices.length / 3 }, (_, index) =>
        indices
            .slice(index * 3, index * 3 + 3)
            .map((slot) => keys[slot])
            .sort()
            .join('|')
    ).sort()
}

for (const [family, bytes] of [
    ['oblique mixed wire', buildMixedSphericalTrimStep()],
    ['reversed circle edge', buildMixedSphericalTrimStep(true)],
    ['circular sector', buildCircularSphericalTrimFixture()],
    ['rotated sector', buildCircularSphericalTrimFixture({ permutation: [1, 2, 0], radius: 2.1 })]
]) {
    test(`spherical classifier and surface candidates for ${family}`, () => {
        const { face, surface, settings, original } = captureFace(bytes)
        const loop = buildMixedSphericalTrimBoundary(face, surface, settings)
        const ring = loop.map(({ uv }) => uv)
        assert.deepEqual(ring, original.classifierWires.at(-1))
        const accepted = SphericalTriangles.resolveSurfaceNodeSourceUvs(ring, surface, settings)
        assert.ok(accepted.length > 0)
        assert.deepEqual(accepted, original.acceptedSurfaceNodes)
        const sample = sampleMixedSphericalTrim(face, surface, settings)
        assert.deepEqual(triangles(sample.positions, sample.indices), triangles(original.points, original.triangles))
    })
}

for (const [degree, rational] of [
    [2, false],
    [3, false],
    [3, true]
]) {
    test(`dense extrusion strip retains its UV grid for degree ${degree}, rational ${rational}`, () => {
        const { face, surface, settings, original } = captureFace(buildBsplineExtrusionWireFixture({ degree, rational }).bytes)
        const loop = DenseExtrusionStrips.buildLinearExtrusionBoundaryLoop(face, surface, settings)
        assert.ok(loop.length > 4)
        const { uParams, vParams } = ExtrusionPolygonBoundary.resolveParamSets(surface, face, settings, loop)
        assert.deepEqual(uParams, original.surfaceUParams)
        assert.deepEqual(vParams, original.surfaceVParams)
        const accepted = ExtrusionPolygonBoundary.resolveAcceptedSurfaceNodeUvs(
            surface,
            loop.map(({ uv }) => uv),
            uParams,
            vParams,
            settings
        )
        assert.deepEqual(accepted, original.acceptedSurfaceNodes)
        const { triangulation } = DenseExtrusionStrips.buildLinearExtrusionStripTriangulation(face, surface, settings)
        assert.deepEqual(triangles(triangulation.positions, triangulation.indices), triangles(original.uvNodes, original.triangles))
    })
}

for (const [family, bytes] of [
    ['inner-wire continuation', buildMultiwireBsplineFixture()],
    ['reversed meridians', buildMultiwireBsplineFixture({ reverseCurves: true, rotate: true })],
    ['near-closed support', buildNearClosedSplineSupportFixture()]
]) {
    test(`seeded surface Newton residual and endpoint continuation for ${family}`, () => {
        const { face, surface, edges } = captureFace(bytes)
        const descriptor = { ...surface }
        if (!descriptor.weights) {
            delete descriptor.weights
        }
        let converged = 0
        for (const edge of face.bounds.flatMap((bound) => bound.edges)) {
            const original = edges.find((candidate) => candidate.edgeId === edge.id)
            assert.ok(original)
            assert.equal(original.finalParameters.length, original.finalUvs.length)
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            for (let index = 1; index < original.finalParameters.length; index++) {
                const point = CurveGeometry.evaluatePoint(curve, original.finalParameters[index])
                const seedUv = original.finalUvs[index - 1]
                const precision = 1e-7
                const expected = diagnostic.TraceBSplineSurfaceNewton({ surface: descriptor, point, seedUv, precision })
                assert.equal(expected.success, true)
                let observed
                const actual = BsplineSurfaceProjection.refineCurveParameterToSurfaceFromSeedWithNewton(surface, point, seedUv, {
                    precision,
                    onNewtonTrace: (trace) => {
                        observed = trace
                    }
                })
                assert.equal(observed.result, expected.status)
                assert.equal(actual !== null, expected.status !== 0)
                if (actual) {
                    converged++
                    assert.ok(Math.hypot(...actual.uv.map((value, axis) => value - expected.solutionUv[axis])) < 1e-12)
                }
            }
        }
        assert.ok(converged > 2)
    })
}
