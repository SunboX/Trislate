import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildRepeatedStepInstanceFixture } from '../helpers/repeated-step-instance-fixture.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const diagnostic = require(resolve(REFERENCE_DIAGNOSTIC_MODULE))({ print() {}, printErr() {} })
const shipping = require(resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
const placements = [
    { origin: [-7, 2.125, -0.5], zAxis: [0, 1, 0], xAxis: [1, 0, 0] },
    { origin: [3, 4, -2], zAxis: [0, 0, 1], xAxis: [0, 1, 0] },
    { origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }
]
const supports = [
    ['cylinder and cone', buildSeparateCircularCylinderFixture({ coneContinuation: true })],
    ['cylinder and sphere', buildSeparateCircularCylinderFixture({ sphericalCap: { axis: [0, 0, 1] } })],
    ['torus', buildSplitMeridianTorusFixture()]
]

for (const [name, geometry] of supports) {
    for (const linearUnit of ['millimeter', 'inch', 'foot']) {
        test(`placed ${name} restrictions preserve reference bounds and output in ${linearUnit}`, async () => {
            const bytes = buildRepeatedStepInstanceFixture(geometry, placements)
            const params = { linearUnit }
            const original = (await shipping).ReadStepFile(bytes, params)
            assert.equal(original.success, true)
            const traced = (await diagnostic).ReadStepFileWithTrace(bytes, params, { traceOnly: true, recordOriginalMeshingPass: true })
            assert.equal(traced.success, true)
            assert.deepStrictEqual(await ReadStepFile(bytes, params), original)
            const budgets = []
            const actual = await ReadStepFile(bytes, params, {
                parallelMesh: {
                    /** Records the effective placed free-shape budget before preparing each occurrence. */
                    async runMeshJobs(jobs, runJob) {
                        for (const job of jobs) budgets.push(job.options.meshingSettings.workingLinearDeflection)
                        return Promise.all(jobs.map(runJob))
                    }
                }
            })
            assert.ok(budgets.length >= placements.length)
            for (const budget of budgets) assert.equal(budget, traced.trace.meshingSettings.linearDeflection)
            assert.deepStrictEqual(actual, original)
        })
    }
}
