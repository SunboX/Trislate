import { buildPeriodicBsplineCircleBandFixture } from '../helpers/periodic-bspline-circle-band-fixture.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { OccurrenceMeshJobs } from '../../../src/mesh/jobs/node-jobs.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildFiniteExtrusionFixture } from '../helpers/finite-extrusion-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Creates a standalone cubic with a controllable logical closure and endpoint gap. */
function makeCurveFixture(closed, delta) {
    return new TextDecoder()
        .decode(buildFiniteExtrusionFixture(false))
        .replace(
            "GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION('',(#10),#40)",
            "GEOMETRICALLY_BOUNDED_WIREFRAME_SHAPE_REPRESENTATION('',(#10),#40)"
        )
        .replace("#10=GEOMETRIC_SET('',(#11));", "#10=GEOMETRIC_SET('',(#13));")
        .replace('.UNSPECIFIED.,.F.,.F.,(4,4)', `.UNSPECIFIED.,${closed},.F.,(4,4)`)
        .replace("#103=CARTESIAN_POINT('',(1.,0.,0.));", `#103=CARTESIAN_POINT('',(${delta},0.,0.));`)
}

test('closed B-spline transfer follows reference logical flags and working-unit closure', async () => {
    const referenceBuild = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    for (const closed of ['.T.', '.U.', '.F.']) {
        for (const delta of [0, 1e-5, 0.0001]) {
            const source = makeCurveFixture(closed, delta)
            const document = StepEntityLinker.link(parseStep(source))
            for (const [linearUnit, scale] of [['millimeter', 1], ['meter', 0.001]]) {
                const result = referenceBuild.TraceStepTopology(new TextEncoder().encode(source), {
                    linearUnit,
                    traceStandaloneBounds: true,
                    disableShapeProcessing: true
                })
                assert.equal(result.success, true)
                const reference = result.standaloneBounds.find((item) => item.sourceId === 13)?.bspline
                assert.ok(reference)
                const actual = StepGeometryScope.withScope(() => AnalyticGeometry.describeCurve(document.entities.get(13)), scale)
                assert.equal(actual.periodic === true, reference.periodic, JSON.stringify({ closed, delta, linearUnit }))
                assert.equal(actual.controlPoints.length, reference.controlPoints.length)
                assert.deepEqual(actual.controlPoints.map((point) => point.map((value) => value * scale)), reference.controlPoints)
            }
        }
    }
})

test('two-dimensional pcurve closure stays in parameter units', () => {
    const source = makeCurveFixture('.U.', 1e-5)
        .replace("#100=CARTESIAN_POINT('',(0.,0.,0.));", "#100=CARTESIAN_POINT('',(0.,0.));")
        .replace("#101=CARTESIAN_POINT('',(0.25,0.3,0.));", "#101=CARTESIAN_POINT('',(0.25,0.3));")
        .replace("#102=CARTESIAN_POINT('',(0.75,-0.2,0.));", "#102=CARTESIAN_POINT('',(0.75,-0.2));")
        .replace("#103=CARTESIAN_POINT('',(0.00001,0.,0.));", "#103=CARTESIAN_POINT('',(0.00001,0.));")
    const document = StepEntityLinker.link(parseStep(source))
    const curve = StepGeometryScope.withScope(() => AnalyticGeometry.describeCurve(document.entities.get(13)), 0.001)
    assert.notEqual(curve.periodic, true)
    assert.equal(curve.controlPoints.length, 4)
})

test('closed-curve transfer uses the same working units in mesh jobs', { timeout: 240000 }, async () => {
    const referenceBuild = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    const bytes = buildPeriodicBsplineCircleBandFixture({ splineRails: true, planarCaps: true })
    const parameters = { linearUnit: 'meter' }
    const actual = await ReadStepFile(bytes, parameters, {
        parallelMesh: { async runMeshJobs(jobs) { return jobs.map(OccurrenceMeshJobs.buildResult) } }
    })
    const expected = referenceBuild.ReadStepFile(bytes, parameters)
    const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
    assert.equal(comparison.equal, true, 'The complete mesh-job result must match referenceBuild')
})
