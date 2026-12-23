import { WorkingSurfaceBounds } from '../../../src/mesh/bounds/working.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'
import { buildRepeatedStepInstanceFixture } from '../helpers/repeated-step-instance-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('a revolved spline uses the reference meridian grid for its relative deflection', async () => {
    const require = createRequire(import.meta.url)
    const silent = { print() {}, printErr() {} }
    const referenceBuild = await require(REFERENCE_DIAGNOSTIC_MODULE)({ ...silent })
    const stock = await require(path.resolve(REFERENCE_MODULE))({ ...silent })
    for (const [geometry, units] of [
        [{ meridianRadialOffset: 0.4 }, ['millimeter', 'inch']],
        [{ meridianRadialOffset: -0.28, taper: 0.21, radius: 2.2, scale: 1.2, rotated: true }, ['centimeter', 'foot']]
    ]) {
        const input = buildLineRevolutionTrimFixture({ splineBasis: true, ...geometry })
        // STEP permits signed zero in the direction ratios of the revolution frame.
        const bytes = new TextEncoder().encode(input.replaceAll("DIRECTION('',(0,0,1))", "DIRECTION('',(-0.,0.,1.))"))
        for (const linearUnit of units) {
            const params = { linearUnit }
            const reference = stock.ReadStepFile(bytes, params)
            const traced = referenceBuild.ReadStepFileWithTrace(bytes, params, { traceOnly: true, recordOriginalMeshingPass: true })
            assert.equal(reference.success, true)
            const expected = traced.trace.meshingSettings
            const working = []
            const output = await ReadStepFile(bytes, params, {
                parallelMesh: {
                    /** Records the bounding box in working units before curve sampling receives its deflection. */
                    async runMeshJobs(jobs, run) {
                        for (const { faces, options } of jobs) {
                            const settings = options.meshingSettings
                            const box = WorkingSurfaceBounds.resolveBounds(faces, settings.lengthUnitScale, undefined, settings)
                            working.push({ box, deflection: settings.workingLinearDeflection })
                        }
                        return Promise.all(structuredClone(jobs).map(run))
                    }
                }
            })
            assert.equal(working.length, 1)
            const [{ box, deflection }] = working
            assert.deepStrictEqual(box.min.map((value) => value - expected.boundingBoxGap), expected.boundingBoxMin)
            assert.deepStrictEqual(box.max.map((value) => value + expected.boundingBoxGap), expected.boundingBoxMax)
            assert.equal(deflection, expected.linearDeflection)
            assert.deepStrictEqual(output, reference)
        }
    }
})

test('revolution rows retain reference bounds across shared oblique placements', async () => {
    const source = buildLineRevolutionTrimFixture({ splineBasis: true, meridianRadialOffset: 0.4 })
    const bytes = buildRepeatedStepInstanceFixture(
        new TextEncoder().encode(source.replace('ENDSEC;END-ISO-10303-21;', 'ENDSEC;\nEND-ISO-10303-21;')),
        [
            { origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] },
            { origin: [-2.31, 4.17, 8.9], zAxis: [0.3, 0.4, 0.5], xAxis: [0.8, -0.6, 0] }
        ]
    )
    const require = createRequire(import.meta.url)
    const referenceBuild = await require(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })
    const stock = await require(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    const parameters = { linearUnit: 'inch' }
    const expected = referenceBuild.ReadStepFileWithTrace(bytes, parameters, { traceOnly: true, recordOriginalMeshingPass: true })
    assert.equal(expected.success, true)
    const budgets = []
    const actual = await ReadStepFile(bytes, parameters, {
        parallelMesh: {
            /** Captures the transferred budget of every job for the shared representation. */
            async runMeshJobs(jobs, run) {
                budgets.push(...jobs.map(({ options }) => options.meshingSettings.workingLinearDeflection))
                return Promise.all(structuredClone(jobs).map(run))
            }
        }
    })
    const reference = stock.ReadStepFile(bytes, parameters)
    assert.equal(reference.meshes.length, 2)
    assert.ok(budgets.length > 0)
    for (const budget of budgets) assert.equal(budget, expected.trace.meshingSettings.linearDeflection)
    assert.deepEqual(actual, reference)
})
