import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { compareReferenceMesh } from '../../../tools/lib/reference-parity.mjs'
import { compareSplineShell } from './generated-spline-comparison.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceFactory = require(REFERENCE_MODULE)

test('multiwire B-spline trims preserve reference hole orientation, retained nodes and control replay', async () => {
    for (const options of [
        { holes: [[0.27, 0.21, 0.63, 0.77]], vInteriorKnot: 0.21 },
        {
            height: 4,
            reverseCurves: true,
            reversed: true,
            holes: [
                [0.13, 0.2, 0.29, 0.7],
                [0.46, 0.24, 0.59, 0.71],
                [0.72, 0.4, 0.85, 0.61]
            ]
        }
    ]) {
        const bytes = buildMultiwireBsplineFixture(options)
        for (const parameters of [
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.13727723189436236 },
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.08, angularDeflection: 0.7 }
        ]) {
            await compareSplineShell(bytes, parameters, 1)
        }
    }
})

test('curved B-spline domains retain two reference hole frontiers under placement and orientation changes', async () => {
    const reference = await referenceFactory()
    for (const [index, options] of [{}, { reversed: true, rotate: true }, { height: 0, holes: [[0.21, 0.24, 0.74, 0.67]] }].entries()) {
        const bytes = buildMultiwireBsplineFixture(options)
        const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 0.05, angularDeflection: 0.4 }
        const expected = reference.ReadStepFile(bytes, parameters)
        const actual = await ReadStepFile(
            bytes,
            parameters,
            index === 1
                ? {
                      parallelMesh: {
                          /**
                           * Runs copied jobs serially, retaining the supplied face order.
                           * @param {import('../../../src/mesh/jobs/types.mjs').MeshJob[]} jobs Transferred faces.
                           * @param {import('../../../src/mesh/jobs/types.mjs').RunMeshJob} runJob Mesh sampler.
                           * @returns {Promise<object[]>} One result per job.
                           */
                          async runMeshJobs(jobs, runJob) {
                              const meshes = []
                              for (const job of jobs) {
                                  meshes.push(await runJob(structuredClone(job)))
                              }
                              return meshes
                          }
                      }
                  }
                : undefined
        )
        assert.equal(expected.success, true)
        assert.equal(actual.success, true)
        assert.equal(actual.meshes.length, expected.meshes.length)
        const parity = compareReferenceMesh(actual.meshes[0], expected.meshes[0])
        assert.equal(parity.equal, true, JSON.stringify({ options, parity }))
    }
})
