import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('planar STEP transfer binds confused vertices and retains the reference nondegenerate wire', async () => {
    const require = createRequire(import.meta.url)
    const referenceBuild = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print() {},
        printErr() {}
    })
    const baseline = await require(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const gap of [1e-8, 1e-6, 1e-5, 1e-4]) {
        for (const lineParameterOffset of [0, 0.17]) {
            const points = [
                [0, 0, 0],
                [2, 0, 0],
                [2, 1 - gap, 0],
                [2 - gap, 1, 0],
                [0, 1, 0]
            ]
            const fixture = createPlanarWireFixture(points, [[0, 1, 2, 3, 4]], { lineParameterOffset })
            for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                const parameters = { linearUnit }
                const reference = referenceBuild.TraceStepTopology(fixture.bytes, { ...parameters, faceIds: [fixture.faceId] })
                assert.equal(reference.success, true)
                const retainedEdgeCounts = []
                const actual = await ReadStepFile(fixture.bytes, parameters, {
                    parallelMesh: {
                        async runMeshJobs(jobs, run) {
                            retainedEdgeCounts.push(
                                ...jobs.flatMap((job) =>
                                    job.faces.map((face) => face.bounds.reduce((count, bound) => count + bound.edges.length, 0))
                                )
                            )
                            return Promise.all(jobs.map(run))
                        }
                    }
                })
                const referenceEdgeCounts = reference.faces.map((face) => face.wires.reduce((count, wire) => count + wire.edges.length, 0))
                const context = JSON.stringify({ gap, lineParameterOffset, parameters })
                assert.deepEqual(retainedEdgeCounts, referenceEdgeCounts, context)
                const comparison = compareReferenceResults(actual, baseline.ReadStepFile(fixture.bytes, parameters))
                assert.equal(comparison.equal, true, JSON.stringify({ context, comparison }))
            }
        }
    }
})

test('confused spline endpoints retain a noncollapsed supporting loop and reference face splitting', async () => {
    const referenceBuild = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const gap of [1e-8, 1e-5]) {
        const fixture = createPlanarWireFixture(
            [
                [0, 0, 0],
                [gap, 0, 0],
                [2, 1, 0],
                [0, 1, 0]
            ],
            [[0, 1, 2, 3]],
            {
                edgeCurves: [
                    {
                        type: 'bspline',
                        poles: [
                            [0, 0, 0],
                            [0.4, -0.8, 0],
                            [0.8, -0.8, 0],
                            [gap, 0, 0]
                        ]
                    }
                ]
            }
        )
        for (const linearUnit of ['millimeter', 'inch', 'foot']) {
            const parameters = { linearUnit }
            const actual = await ReadStepFile(fixture.bytes, parameters)
            const expected = referenceBuild.ReadStepFile(fixture.bytes, parameters)
            const comparison = compareReferenceResults(actual, expected)
            assert.equal(comparison.equal, true, JSON.stringify({ gap, parameters, comparison }))
        }
    }
})
