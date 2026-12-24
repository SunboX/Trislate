import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { MeshingProgress } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { buildBoxAssembly } from '../../helpers/box-assembly.mjs'

/** @typedef {import('../../../src/api/types.mjs').ImportProgress} ImportProgress */

/**
 * Reads a generated model of the gallery.
 * @param {string} name File name.
 * @returns {Promise<Uint8Array>} STEP file with a single shell.
 */
function readScene(name) {
    return readFile(new URL(`../../testfiles/step-scenes/${name}`, import.meta.url))
}

/**
 * Imports a file and records its progress.
 * @param {import('node:test').TestContext} t Test that owns the replaced clock.
 * @param {Uint8Array} bytes STEP file.
 * @param {object} [settings] Conditions of the import.
 * @param {number} [settings.step=1000] Milliseconds that pass between two readings of the clock. The default is longer than any
 * interval between two reports, so that every step of the work is reported.
 * @param {object} [settings.options] Further options of the import.
 * @returns {Promise<{result: object, events: ImportProgress[]}>} Result and progress in the order of the reports.
 */
async function record(t, bytes, { step = 1000, options } = {}) {
    const events = []
    let clock = 0
    const now = t.mock.method(Date, 'now', () => (clock += step))
    try {
        const result = await ReadStepFile(bytes, null, { ...options, onProgress: (event) => events.push(event) })
        return { result, events }
    } finally {
        now.mock.restore()
    }
}

/**
 * Creates several occurrences of one box.
 * @param {number} count Number of occurrences.
 * @returns {Uint8Array} STEP assembly.
 */
function buildRow(count) {
    return buildBoxAssembly({
        groups: [{ name: 'Pin', count: 1, positions: Array.from({ length: count }, (_, index) => [3 * index, 0, 0]) }]
    })
}

for (const name of ['flange.step', 'spline-canopy.step', 'slotted-plate.step']) {
    test(`the progress of ${name} grows in every step of a single shell`, async (t) => {
        const bytes = await readScene(name)
        const { result, events } = await record(t, bytes)
        assert.equal(result.success, true)
        assert.deepEqual(result, await ReadStepFile(bytes))
        assert.equal(events[0].progress, 0)
        assert.equal(events.at(-1).progress, 1)
        for (const [index, { progress }] of events.entries()) {
            assert.ok(index === 0 || progress >= events[index - 1].progress, `report ${index} fell to ${progress}`)
        }
        const faces = events.findLast(({ totalFaces }) => totalFaces > 0).totalFaces
        for (const message of ['Transferring faces', 'Measuring shapes', 'Preparing mesh settings']) {
            const steps = new Set(events.filter((event) => event.message === message).map(({ progress }) => progress))
            assert.ok(steps.size > faces, `${message}: ${steps.size} steps for ${faces} faces`)
        }
        const meshed = events.filter(({ message }) => message.startsWith('Meshed'))
        assert.deepEqual(
            meshed.map(({ completedFaces, totalFaces }) => [completedFaces, totalFaces]),
            Array.from({ length: faces }, (_, index) => [index + 1, faces])
        )
        assert.equal(new Set(meshed.map(({ progress }) => progress)).size, faces)
    })
}

test('further occurrences of a part count as faces, but take no share of the progress', async (t) => {
    const { events } = await record(t, buildRow(5))
    const meshed = events.filter(({ message }) => message.startsWith('Meshed'))
    assert.ok(meshed.length >= 30, `${meshed.length} faces of five boxes`)
    assert.deepEqual([meshed.at(-1).completedFaces, meshed.at(-1).totalFaces], [meshed.length, meshed.length])
    const steps = meshed.map(({ progress }) => progress)
    assert.equal(new Set(steps.slice(0, 6)).size, 6)
    assert.deepEqual(new Set(steps.slice(5)), new Set([steps.at(-1)]))
    assert.equal(steps.at(-1), events.find(({ message }) => message === 'Finished mesh lookup').progress)
})

test('parallel jobs mesh every occurrence, so each of them takes its share of the progress', async (t) => {
    const { result, events } = await record(t, buildRow(5), {
        options: { parallelMesh: { runMeshJobs: (jobs, runJob) => Promise.all(jobs.map((job) => runJob(job))) } }
    })
    assert.equal(result.success, true)
    const meshed = events.filter(({ message }) => message.startsWith('Meshed')).map(({ progress }) => progress)
    assert.ok(meshed.length >= 30, `${meshed.length} faces of five boxes`)
    const share = (meshed.at(-1) - meshed[0]) / (meshed.length - 1)
    for (const [index, progress] of meshed.entries()) {
        assert.ok(Math.abs(progress - meshed[0] - index * share) < 1e-9, `face ${index + 1}`)
    }
})

test('reports keep an interval, so that the callback does not slow down the import', async (t) => {
    const bytes = await readScene('gear-array.step')
    const count = async (step) => (await record(t, bytes, { step })).events.length
    // The stages and the steps of the mesh stage are always reported.
    const stages = await count(0)
    assert.ok(stages < 25, `${stages} reports without any time`)
    const [slow, fast] = [await count(50), await count(5)]
    assert.ok(fast > stages && slow > 5 * fast, `${slow} reports for 50 ms per face, ${fast} for 5 ms per face, ${stages} without any time`)
})

test('a nested construction neither moves nor ends the progress of the outer one', () => {
    const counted = []
    const result = MeshingProgress.observe(
        (units) => counted.push(units),
        () => {
            MeshingProgress.advance(0.5)
            MeshingProgress.observe(null, () => MeshingProgress.advance(7))
            assert.throws(() =>
                MeshingProgress.observe(null, () => {
                    throw new Error('failed import')
                })
            )
            MeshingProgress.advance()
            return 'ready'
        }
    )
    MeshingProgress.advance(9)
    assert.equal(result, 'ready')
    assert.deepEqual(counted, [0.5, 1])
})
