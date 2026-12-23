import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { resolveConicalWirePcurveBoundingUvs } from '../../../src/mesh/sampler/cone/seam-insertion.mjs'
import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceReady = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print: () => {}, printErr: () => {}
})
const publicReady = createRequire(import.meta.url)(REFERENCE_MODULE)()

for (const descriptor of [
    { radius: 4.3, height: 2.8, taper: 0.35, angle: 1.1, splineRailExtension: 0.3 },
    { radius: 6.7, height: 4.2, taper: 0.28, angle: 1.7, rotated: true, scale: 2.3, splineRailExtension: 0.2 }
]) {
    test(`restricted conical spline pcurve hulls retain reference edge intervals ${JSON.stringify(descriptor)}`, async () => {
        const bytes = new TextEncoder().encode(buildLineRevolutionTrimFixture({
            ...descriptor, directCone: true, splineRails: true, lineMeridians: true
        }))
        let job
        const actual = await ReadStepFile(bytes, null, {
            parallelMesh: {
                async runMeshJobs(jobs) {
                    job = jobs[0]
                    return jobs.map((entry) => ({ ...entry, mesh: null }))
                }
            }
        })
        assert.equal(actual.success, true)
        const face = job.faces[0]
        const referenceBuild = await referenceReady
        const expected = referenceBuild.ReadStepFileWithTrace(bytes, null, {
            faceIds: [face.id], outputFaceIds: [1], recordOutputFaces: true, recordOriginalMeshingPass: true
        })
        assert.equal(expected.success, true)
        const publicResult = (await publicReady).ReadStepFile(bytes, null)
        assert.equal(publicResult.success, true)
        assert.deepEqual(expected.trace.outputFaces[0].points.flat(), publicResult.meshes[0].attributes.position.array)
        assert.deepEqual(expected.trace.outputFaces[0].triangles, publicResult.meshes[0].index.array)

        const expectedUvs = []
        for (const edge of face.bounds[0].edges) {
            const reference = expected.trace.edges.find((candidate) => candidate.edgeId === edge.id)
            assert.ok(reference)
            if (AnalyticGeometry.describeCurve(edge.curve).type === 'bspline_curve') {
                assert.ok(reference.curveFirstParameter > 0 && reference.curveLastParameter < 1)
                const hull = referenceBuild.TracePlanarCurveProjection({
                    curve: {
                        degree: reference.pcurveDegree, weights: null,
                        controlPoints: reference.pcurvePoles,
                        knots: reference.pcurveKnots, multiplicities: reference.pcurveMultiplicities,
                        domain: [reference.pcurveFirstParameter, reference.pcurveLastParameter]
                    },
                    point: [0, 0], lower: reference.curveFirstParameter, upper: reference.curveLastParameter,
                    tolerance: 0, traceBounds: true
                })
                assert.equal(hull.success, true)
                const bounds = hull.bounds
                expectedUvs.push(bounds.min, bounds.max)
            } else {
                for (const parameter of [reference.curveFirstParameter, reference.curveLastParameter]) {
                    expectedUvs.push(reference.pcurveLineLocation.map((value, axis) => value + parameter * reference.pcurveLineDirection[axis]))
                }
            }
        }
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        const actualUvs = resolveConicalWirePcurveBoundingUvs(face.bounds[0], surface, job.options.meshingSettings)
        assert.ok(actualUvs)
        for (const axis of [0, 1]) {
            const unitScale = axis === 1 ? Math.cos(surface.semiAngle) : 1
            const expectedRange = [Math.min(...expectedUvs.map((uv) => uv[axis])), Math.max(...expectedUvs.map((uv) => uv[axis]))]
                .map((value) => value * unitScale)
            const actualRange = [Math.min(...actualUvs.map((uv) => uv[axis])), Math.max(...actualUvs.map((uv) => uv[axis]))]
            assert.deepEqual(actualRange, expectedRange)
        }
    })
}
