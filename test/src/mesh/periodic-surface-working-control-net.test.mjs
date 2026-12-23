import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildNearClosedSplineSupportFixture } from '../helpers/near-closed-spline-support-fixture.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('working-unit periodic conversion preserves reference control nets for both spline directions', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({
        print() {},
        printErr() {}
    })
    for (const gap of [0, 1e-5, 1e-3]) {
        for (const transpose of [false, true]) {
            const bytes = buildNearClosedSplineSupportFixture({ gap, transpose })
            const document = parseStep(new TextDecoder().decode(bytes))
            const faceIds = [...document.entities.values()].filter((entity) => entity.name === 'ADVANCED_FACE').map((entity) => entity.id)
            for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                const expected = reference.TraceStepTopology(bytes, { linearUnit, faceIds, traceSurfaceGeometry: true })
                assert.equal(expected.success, true)
                let actual
                let scale
                await ReadStepFile(
                    bytes,
                    { linearUnit },
                    {
                        parallelMesh: {
                            /** Captures reference-transferred geometry before meshing changes its node density. */
                            async runMeshJobs(jobs) {
                                actual = AnalyticGeometry.describeSurface(jobs[0].faces[0].surface.entity)
                                scale = jobs[0].options.meshingSettings.lengthUnitScale
                                return jobs.map((job) => ({ ...job, mesh: null }))
                            }
                        }
                    }
                )
                const surface = expected.faces[0].localBsplineSurface
                const context = JSON.stringify({ gap, transpose, linearUnit })
                for (const axis of ['u', 'v']) {
                    for (const field of ['Degree', 'Knots', 'Multiplicities', 'Periodic']) {
                        assert.deepEqual(actual[`${axis}${field}`], surface[`${axis}${field}`], context)
                    }
                }
                assert.deepEqual(
                    actual.controlPoints.map((row) => row.map((point) => point.map((value) => value * scale))),
                    surface.controlPoints,
                    context
                )
            }
        }
    }
})
