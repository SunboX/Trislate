import { TorusSeamCurve } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/periodic-pcurve-wire.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { resolveFullPeriodToroidalBandWithInnerLoopConfig } from '../../../src/mesh/sampler/torus/trimmed-faces/periodic-inner-wire.mjs'
import { buildPeriodicNotchedTorusFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePath = REFERENCE_DIAGNOSTIC_MODULE
const referencePromise = createRequire(import.meta.url)(referencePath)({ print() {}, printErr() {} })

for (const trim of [
    { lower: -0.4, upper: 0.5 },
    { lower: -0.7, upper: 0.3 }
]) {
    for (const linearUnit of ['millimeter', 'inch', 'foot']) {
        test(`copied torus seam retains the reference interval and C1 poles in ${linearUnit} ${JSON.stringify(trim)}`, async () => {
            const bytes = buildPeriodicNotchedTorusFixture(trim)
            const parameters = { linearUnit }
            let job
            const actual = await ReadStepFile(bytes, parameters, {
                parallelMesh: {
                    /** Observes the public job without changing its owner scope or meshing inputs. */
                    async runMeshJobs(jobs, run) {
                        job = jobs[0]
                        return Promise.all(jobs.map(run))
                    }
                }
            })
            assert.equal(actual.success, true)
            const face = job.faces[0]
            const surface = AnalyticGeometry.describeSurface(face.surface.entity)
            const settings = job.options.meshingSettings
            const config = resolveFullPeriodToroidalBandWithInnerLoopConfig(face, surface, settings)
            assert.ok(config)
            const reference = (await referencePromise).TraceStepTopology(bytes, { ...parameters, faceIds: [face.id] })
            assert.equal(reference.success, true)
            const seam = reference.faces[0].wires.flatMap((wire) => wire.edges).find((edge) => edge.sourceId === 0 && edge.localBspline)
            assert.ok(seam, 'referenceBuild missing-seam repair must create a 3D curve')
            assert.deepEqual(config.seamRange, [seam.firstParameter, seam.lastParameter])
            const curve = TorusSeamCurve.buildMissingSeamCurve(surface, config.seamCurveU, ...config.seamRange, false, settings)
            assert.equal(curve.degree, seam.localBspline.degree)
            assert.equal(curve.workingUnitCurve.controlPoints.length, seam.localBspline.controlPoints.length)
            curve.workingUnitCurve.controlPoints.forEach((point, index) => {
                assert.ok(Math.hypot(...point.map((value, axis) => value - seam.localBspline.controlPoints[index][axis])) < 1e-12)
            })
        })
    }
}
