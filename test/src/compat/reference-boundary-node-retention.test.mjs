import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { assertReferenceRenderedFace, extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { buildOpenCylinderFixture } from '../helpers/open-cylinder-frontier.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_MODULE)

/**
 * Returns retained vertex slots which no public triangle references.
 * @param {{index:{array:number[]}, attributes:{position:{array:number[]}, normal:{array:number[]}}}} mesh Public mesh including retained nodes.
 * @returns {{position:number[],normal:number[]}[]} Isolated nodes in their original order.
 */
function unusedMeshNodes(mesh) {
    const referenced = new Set(mesh.index.array)
    const nodes = []
    for (let index = 0; index < mesh.attributes.position.array.length / 3; index += 1) {
        if (!referenced.has(index)) {
            nodes.push({
                position: mesh.attributes.position.array.slice(index * 3, index * 3 + 3),
                normal: mesh.attributes.normal.array.slice(index * 3, index * 3 + 3)
            })
        }
    }
    return nodes
}

// The damaged pcurve case checks recovery diagnostics directly in the public result.
const referencePromise = referenceFactory({ print: () => {}, printErr: () => {} })

for (const [options, isolatedCount] of [
    [{ radius: 3.25 }, 13],
    [{ radius: 6.25, height: 9.5, angle: 2.1, phase: 0.6, damagedContext: true }, 24],
    [{ radius: 4.7, height: 7.3, angle: 2.55, phase: 0.83 }, 29],
    [{ radius: 1.55, height: 5.8, angle: 4.4, phase: 2.1 }, 43]
]) {
    test(`structured-cloned mesh jobs retain ${isolatedCount} isolated frontier positions and fallback normals`, async () => {
        const bytes = buildOpenCylinderFixture(options)
        const reference = (await referencePromise).ReadStepFile(bytes, null)
        let clonedJobs = 0
        const actual = await ReadStepFile(bytes, null, {
            parallelMesh: {
                /**
                 * Sends the job and its complete stored triangulation through structured cloning.
                 * @param {import('../../../src/mesh/jobs/types.mjs').MeshJob[]} jobs Jobs to serialize.
                 * @param {import('../../../src/mesh/jobs/types.mjs').RunMeshJob} run Executes each serialized job.
                 * @returns {Promise<object[]>} Serialized mesh results in transfer order.
                 */
                async runMeshJobs(jobs, run) {
                    clonedJobs += jobs.length
                    return Promise.all(jobs.map(async (job) => structuredClone(await run(structuredClone(job)))))
                }
            }
        })
        assert.ok(clonedJobs > 0)
        assert.equal(reference.success, true)
        assert.equal(actual.success, true)
        if (options.damagedContext) {
            assert.deepEqual(
                actual.diagnostics.map(({ stage }) => stage),
                ['parse', 'link']
            )
        }
        assert.equal(reference.meshes.length, 1)
        assert.equal(actual.meshes.length, 1)
        const expected = unusedMeshNodes(reference.meshes[0])
        assert.ok(expected.length > 0, 'The reference wire must exercise isolated-node retention')
        assert.equal(expected.length, isolatedCount)
        for (const {
            position: [x, y, z],
            normal
        } of expected) {
            assert.ok(Math.abs(Math.hypot(x, y) - options.radius) < 1e-12)
            assert.equal(z, 0)
            assert.deepEqual(normal, [0, 0, 1])
        }
        assert.deepEqual(unusedMeshNodes(actual.meshes[0]), expected)
        assertReferenceRenderedFace(extractPublicFace(actual.meshes[0], 0), extractPublicFace(reference.meshes[0], 0), {
            strictRender: true
        })
    })
}
