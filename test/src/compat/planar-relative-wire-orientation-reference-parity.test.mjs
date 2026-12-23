import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()
test('planar wire orientation is repaired by relative classification before selecting the outer wire', async () => {
    const reference = await referencePromise
    const points = [
        [-3, -2, 0],
        [8, -2, 0],
        [8, 9, 0],
        [-3, 9, 0],
        [1, 1, 0],
        [4, 1, 0],
        [4, 5, 0],
        [1, 5, 0]
    ]
    for (const loops of [
        [
            [0, 3, 2, 1],
            [4, 5, 6, 7]
        ],
        [
            [4, 5, 6, 7],
            [0, 3, 2, 1]
        ],
        [
            [0, 1, 2, 3],
            [4, 5, 6, 7]
        ],
        [
            [0, 3, 2, 1],
            [4, 7, 6, 5]
        ]
    ]) {
        const { bytes } = createPlanarWireFixture(points, loops)
        const comparison = compareReferenceResults(await ReadStepFile(bytes, null), reference.ReadStepFile(bytes, null))
        assert.equal(comparison.equal, true, `${JSON.stringify(loops)}: ${JSON.stringify(comparison)}`)
    }
})

test('wire orientation correction publishes each planar root and its nested wires in original reference traversal order', async () => {
    const stock = await referencePromise
    const diagnostic = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
        print() {},
        printErr() {}
    })
    const points = [
        [-4, -4], [7, -4], [7, 6], [-4, 6],
        [-1.5, -2], [1.5, -2], [1.5, 1.8], [-1.5, 1.8],
        [8, -4], [13, -4], [13, 2], [8, 2]
    ].map(([x, y]) => [x, y, 0])
    // One wire is a hole and another has a disjoint material region. Reordering
    // and reversing the stored loops exercises both wire orientation correction and face partitioning.
    for (const loops of [
        [[0, 1, 2, 3], [4, 7, 6, 5], [8, 9, 10, 11]],
        [[8, 11, 10, 9], [4, 7, 6, 5], [0, 3, 2, 1]]
    ]) {
        for (const faceted of [false, true]) {
            const { bytes, faceId } = createPlanarWireFixture(points, loops, { faceted })
            const parameters = { linearUnit: 'inch' }
            const expected = stock.ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            const topology = diagnostic.TraceStepTopology(bytes, { ...parameters, faceIds: [faceId] })
            assert.equal(topology.faces.length, 2)
            let orientedEndpoints
            const mesh = await ReadStepFile(bytes, parameters, {
                parallelMesh: {
                    /** Captures the publication before each independently cloned job starts meshing. */
                    async runMeshJobs(jobs, runJob) {
                        const copies = structuredClone(jobs)
                        const faces = copies.flatMap((job) => job.faces).filter((face) => face.id === faceId)
                        const scale = 1 / 25.4
                        orientedEndpoints = faces.map((face) => face.bounds.map((bound) => bound.edges.map((edge) =>
                            [edge.start, edge.end].map((point) => point.map((value) => value * scale))
                        )))
                        return Promise.all(copies.map(runJob))
                    }
                }
            })
            assert.deepStrictEqual(orientedEndpoints, topology.faces.map((face) =>
                face.wires.map((wire) => wire.edges.map((edge) => edge.vertices))
            ))
            assert.deepStrictEqual(mesh, expected)
        }
    }
})
