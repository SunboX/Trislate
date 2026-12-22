import { ConeEndpointPcurve } from '../../../src/mesh/sampler/cone/generated-endpoint-pcurve.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({ print: () => {}, printErr: () => {} })

for (const descriptor of [
    { radius: 4.3, height: 2.8, taper: 0.35, angle: 1.1 },
    { radius: 6.7, height: 4.2, taper: 0.28, angle: 1.7, rotated: true, scale: 2.3 }
]) {
    test(`analytic cone pcurves preserve reference retained source parameters under ${JSON.stringify(descriptor)}`, async () => {
        const bytes = new TextEncoder().encode(buildLineRevolutionTrimFixture({ ...descriptor, directCone: true, lineMeridians: true }))
        const referenceBuild = await referencePromise
        const expected = referenceBuild.ReadStepFileWithTrace(bytes, null, {
            outputFaceIds: [1], recordOutputFaces: true, traceOnly: true, traceFullShape: true
        })
        assert.equal(expected.success, true)
        let job = null
        const result = await ReadStepFile(bytes, null, {
            parallelMesh: {
                async runMeshJobs(jobs) {
                    job = jobs[0]
                    return jobs.map((entry) => ({ ...entry, mesh: null }))
                }
            }
        })
        let checked = 0
        const face = job.faces[0]
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        for (const edge of face.bounds[0].edges) {
            const reference = expected.trace.edges.find((entry) => entry.edgeId === edge.id)
            assert.ok(reference, 'Reference diagnostic retains the source edge')
            const domain = [reference.curveFirstParameter, reference.curveLastParameter]
            const actual = ConeEndpointPcurve.buildOrderedPcurve(AnalyticGeometry.describeCurve(edge.curve), surface, job.options.meshingSettings, domain)
            assert.ok(actual, 'Analytic source curves must use the referenceBuild accepted endpoint chord')
            assert.equal(actual.workingUnitPcurve.type, reference.pcurveType)
            for (const parameter of domain) {
                const surfaceUv = reference.pcurveType === 'line'
                    ? reference.pcurveLineLocation.map((value, axis) => value + parameter * reference.pcurveLineDirection[axis])
                    : CurveGeometry.evaluatePoint({ type: 'bspline_curve', degree: reference.pcurveDegree,
                        controlPoints: reference.pcurvePoles.map((point) => [...point, 0]),
                        knotVector: reference.pcurveKnots.flatMap((value, index) => Array(reference.pcurveMultiplicities[index]).fill(value)),
                        weights: null, domain }, parameter)
                const actualUv = CurveGeometry.evaluatePoint(actual.workingUnitPcurve, parameter)
                assert.ok(Math.hypot(actualUv[0] - surfaceUv[0], actualUv[1] - surfaceUv[1]) < 1e-12)
            }
            checked += 1
        }
        assert.equal(result.success, true)
        assert.equal(checked, 4)
    })
}
