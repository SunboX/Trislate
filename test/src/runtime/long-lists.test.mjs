import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { Worker } from 'node:worker_threads'
import { LongLists } from '../../../src/runtime/data-utils.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'

const importer = new URL('../helpers/step-import-worker.mjs', import.meta.url)

/**
 * Imports a file in a worker whose stack holds only about 18,000 arguments of one call. The default stack of a page or of Node.js
 * holds more than 100,000, but it overflows in the same way when a list is long enough.
 * @param {Uint8Array} bytes STEP file.
 * @param {object|null} parameters Import settings.
 * @returns {Promise<object>} Import result.
 */
async function importOnSmallStack(bytes, parameters) {
    const worker = new Worker(importer, { workerData: { bytes, parameters }, resourceLimits: { stackSizeMb: 0.33 } })
    try {
        const [result] = await once(worker, 'message')
        return result
    } finally {
        await worker.terminate()
    }
}

test('lists of any length are appended and searched without a call that takes all values', () => {
    const count = 400_000
    const values = Array.from({ length: count }, (_, index) => ((index * 7919) % count) - 1000)
    assert.throws(() => Math.min(...values), RangeError)
    const target = [1, 2]
    assert.equal(LongLists.append(target, values), undefined)
    assert.equal(target.length, count + 2)
    assert.deepEqual([...target.slice(0, 4), target.at(-1)], [1, 2, values[0], values[1], values.at(-1)])
    assert.equal(LongLists.minimum(values), -1000)
    assert.equal(LongLists.maximum(values), count - 1001)
})

test('the smallest and the largest value equal those of a call with all values', () => {
    for (const values of [[], [3], [3, -1, 7], [0, -0], [-0, 0], [1, NaN, 2], [NaN], [Infinity, 5], [-Infinity, Infinity]]) {
        assert.ok(Object.is(LongLists.minimum(values), Math.min(...values)), `Minimum of ${values}`)
        assert.ok(Object.is(LongLists.maximum(values), Math.max(...values)), `Maximum of ${values}`)
    }
    // Any iterable will do.
    assert.equal(LongLists.minimum(new Set([4, 2, 9])), 2)
    assert.equal(LongLists.maximum(new Map([[1, 8]]).values()), 8)
    assert.equal(LongLists.maximum(new Float64Array([1, 6, 5])), 6)
    const letters = ['a']
    LongLists.append(letters, new Set('bc'))
    assert.deepEqual(letters, ['a', 'b', 'c'])
})

test('a shell with twenty thousand faces needs no deeper stack than a small one', async () => {
    const [columns, rows] = [200, 100]
    const file = new GeneratedStepFaces()
    const along = Array.from({ length: (rows + 1) * columns }, (_, index) => {
        const [column, row] = [index % columns, Math.floor(index / columns)]
        return file.line([column, row, 0], [column + 1, row, 0])
    })
    const across = Array.from({ length: rows * (columns + 1) }, (_, index) => {
        const [column, row] = [index % (columns + 1), Math.floor(index / (columns + 1))]
        return file.line([column, row, 0], [column, row + 1, 0])
    })
    const plane = file.plane()
    for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
            const [left, bottom] = [row * (columns + 1) + column, row * columns + column]
            const back = GeneratedStepFaces.reverse([across[left], along[bottom + columns]])
            file.face(plane, [[along[bottom], across[left + 1], ...back]])
        }
    }
    const result = await importOnSmallStack(file.bytes(), null)
    assert.equal(result.success, true)
    assert.equal(result.meshes.length, 1)
    assert.equal(result.meshes[0].brep_faces.length, columns * rows)
    assert.equal(MeshMeasures.ofResult(result).area, columns * rows)
})

test('a finely divided spline face needs no deeper stack than a coarse one', async () => {
    const file = new GeneratedStepFaces()
    /**
     * Evaluates the control point net.
     * @param {number} u Column.
     * @param {number} v Row.
     * @returns {number[]} XYZ position.
     */
    const pole = (u, v) => [2 * u, 2 * v, 0.7 * Math.sin(1.7 * u + 0.4) * Math.cos(1.3 * v)]
    const size = 7
    const net = Array.from({ length: size }, (_, u) => Array.from({ length: size }, (_, v) => pole(u, v)))
    const rows = net.map((row) => `(${row.map((point) => file.point(point)).join(',')})`).join(',')
    const knots = '(4,1,1,1,4),(4,1,1,1,4),(0.,1.,2.,3.,4.),(0.,1.,2.,3.,4.)'
    const surface = file.add(`B_SPLINE_SURFACE_WITH_KNOTS('',3,3,(${rows}),.UNSPECIFIED.,.F.,.F.,.F.,${knots},.UNSPECIFIED.)`)
    const sides = [net.map((row) => row[0]), net.at(-1), net.map((row) => row.at(-1)).toReversed(), net[0].toReversed()]
    file.face(surface, [sides.map((poles) => file.edge(file.cubic(poles), poles[0], poles.at(-1)))])
    const bytes = file.bytes()
    const [fine, coarse] = await Promise.all(
        [0.0001, 0.01].map((linearDeflection) =>
            importOnSmallStack(bytes, { linearDeflectionType: 'absolute_value', linearDeflection, angularDeflection: 0.5 })
        )
    )
    assert.ok(fine.success && coarse.success)
    assert.ok(fine.meshes[0].attributes.position.array.length / 3 > 20_000, String(fine.meshes[0].attributes.position.array.length / 3))
    const [fineArea, coarseArea] = [fine, coarse].map((result) => MeshMeasures.ofResult(result).area)
    assert.ok(Math.abs(fineArea - coarseArea) < 0.002 * fineArea, `${fineArea} against ${coarseArea}`)
})
