import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
    DenseRankEdgeCandidateQueue,
    IndexedEdgeCandidateQueue
} from '../../../src/mesh/sampler/triangulation/indexed-edge-candidate-queue.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

/**
 * Creates a mutable numeric edge-index facade for isolated indexed-queue tests.
 *
 * @param {{edgeId: number, key: string, rank: number, version: number}[]} records Initial live records.
 * @returns {{recordsById: Map<number, object>, getById: function(number): (object|undefined)}} Mutable index facade.
 */
function createSyntheticEdgeIndex(records) {
    const recordsById = new Map(records.map((record) => [record.edgeId, record]))
    return {
        recordsById,
        getById(edgeId) {
            return recordsById.get(edgeId)
        }
    }
}

test('updates one live node in place instead of retaining stale snapshots', () => {
    const queue = new IndexedEdgeCandidateQueue()
    let record = { edgeId: 7, key: '1,4', rank: 8, version: 1 }
    const edgeIndex = createSyntheticEdgeIndex([record])

    assert.equal(queue.upsert(record), true)
    record = { ...record, rank: 2, version: 2 }
    edgeIndex.recordsById.set(record.edgeId, record)

    assert.equal(queue.upsert(record), false)
    assert.equal(queue.size, 1)
    assert.strictEqual(queue.shift(edgeIndex), record)
    assert.equal(queue.size, 0)
})

test('shifts live records by rank and ascending canonical key', () => {
    const records = [
        { edgeId: 3, key: '2,5', rank: 4, version: 1 },
        { edgeId: 1, key: '1,6', rank: 4, version: 1 },
        { edgeId: 2, key: '0,7', rank: 2, version: 1 }
    ]
    const edgeIndex = createSyntheticEdgeIndex(records)
    const queue = new IndexedEdgeCandidateQueue()
    records.forEach((record) => queue.upsert(record))

    assert.deepEqual(
        records.map(() => queue.shift(edgeIndex).edgeId),
        [2, 1, 3]
    )
})

test('removes retired edge identities without disturbing the remaining heap', () => {
    const records = [
        { edgeId: 1, key: '0,1', rank: 1, version: 1 },
        { edgeId: 2, key: '0,2', rank: 2, version: 1 },
        { edgeId: 3, key: '0,3', rank: 3, version: 1 },
        { edgeId: 4, key: '0,4', rank: 4, version: 1 }
    ]
    const edgeIndex = createSyntheticEdgeIndex(records)
    const queue = new IndexedEdgeCandidateQueue()
    records.forEach((record) => queue.upsert(record))

    assert.equal(queue.remove(2), true)
    assert.equal(queue.remove(2), false)
    edgeIndex.recordsById.delete(2)
    assert.equal(queue.size, 3)
    assert.deepEqual([queue.shift(edgeIndex).edgeId, queue.shift(edgeIndex).edgeId, queue.shift(edgeIndex).edgeId], [1, 3, 4])
})

test('restores heap order after an existing candidate rank moves later', () => {
    const records = [
        { edgeId: 1, key: 'rank-1', rank: 1, version: 1 },
        { edgeId: 2, key: 'rank-2', rank: 2, version: 1 },
        { edgeId: 3, key: 'rank-3', rank: 3, version: 1 },
        { edgeId: 4, key: 'rank-4', rank: 4, version: 1 },
        { edgeId: 5, key: 'rank-5', rank: 5, version: 1 },
        { edgeId: 6, key: 'rank-6', rank: 6, version: 1 },
        { edgeId: 7, key: 'rank-7', rank: 7, version: 1 }
    ]
    const edgeIndex = createSyntheticEdgeIndex(records)
    const queue = new IndexedEdgeCandidateQueue()
    records.forEach((record) => queue.upsert(record))

    const movedRecord = { ...records[0], rank: 8, version: 2 }
    edgeIndex.recordsById.set(movedRecord.edgeId, movedRecord)
    queue.upsert(movedRecord)

    assert.deepEqual(
        records.map(() => queue.shift(edgeIndex).rank),
        [2, 3, 4, 5, 6, 7, 8]
    )
})

test('discards an externally changed or retired record during validation', () => {
    const staleRecord = { edgeId: 1, key: 'candidate', rank: 1, version: 1 }
    const liveRecord = { edgeId: 2, key: 'fallback', rank: 2, version: 1 }
    const edgeIndex = createSyntheticEdgeIndex([staleRecord, liveRecord])
    const queue = new IndexedEdgeCandidateQueue()
    queue.upsert(staleRecord)
    queue.upsert(liveRecord)

    edgeIndex.recordsById.set(staleRecord.edgeId, { ...staleRecord, version: 2 })
    assert.strictEqual(queue.shift(edgeIndex), liveRecord)
    assert.equal(queue.shift(edgeIndex), undefined)

    queue.upsert(staleRecord)
    queue.upsert(liveRecord)
    edgeIndex.recordsById.set(staleRecord.edgeId, { ...staleRecord, rank: 3 })
    assert.strictEqual(queue.shift(edgeIndex), liveRecord)
    assert.equal(queue.shift(edgeIndex), undefined)

    queue.upsert(liveRecord)
    edgeIndex.recordsById.delete(liveRecord.edgeId)
    assert.equal(queue.shift(edgeIndex), undefined)
})

test('can enqueue the same edge again after shifting it', () => {
    const record = { edgeId: 9, key: '3,9', rank: 5, version: 4 }
    const edgeIndex = createSyntheticEdgeIndex([record])
    const queue = new IndexedEdgeCandidateQueue()

    assert.equal(queue.upsert(record), true)
    assert.strictEqual(queue.shift(edgeIndex), record)
    assert.equal(queue.upsert(record), true)
    assert.strictEqual(queue.shift(edgeIndex), record)
})

test('dense rank queue shifts unique edge-slot ranks without heap nodes', () => {
    const records = [
        { edgeId: 3, key: '2,5', rank: 4, version: 1 },
        { edgeId: 1, key: '1,6', rank: 7, version: 1 },
        { edgeId: 2, key: '0,7', rank: 2, version: 1 }
    ]
    const edgeIndex = createSyntheticEdgeIndex(records)
    const queue = new DenseRankEdgeCandidateQueue()
    records.forEach((record) => queue.upsert(record))

    assert.equal(queue.size, 3)
    assert.deepEqual(
        records.map(() => queue.shift(edgeIndex).edgeId),
        [2, 3, 1]
    )
    assert.equal(queue.size, 0)
})

test('dense rank queue updates, removes, validates, and reenqueues edge identities', () => {
    const firstRecord = { edgeId: 1, key: 'first', rank: 1, version: 1 }
    const secondRecord = { edgeId: 2, key: 'second', rank: 3, version: 1 }
    const edgeIndex = createSyntheticEdgeIndex([firstRecord, secondRecord])
    const queue = new DenseRankEdgeCandidateQueue()

    assert.equal(queue.upsert(firstRecord), true)
    assert.equal(queue.upsert(secondRecord), true)
    const movedRecord = { ...firstRecord, rank: 5, version: 2 }
    edgeIndex.recordsById.set(movedRecord.edgeId, movedRecord)
    assert.equal(queue.upsert(movedRecord), false)
    assert.strictEqual(queue.shift(edgeIndex), secondRecord)
    assert.equal(queue.remove(movedRecord.edgeId), true)
    assert.equal(queue.remove(movedRecord.edgeId), false)
    assert.equal(queue.size, 0)

    assert.equal(queue.upsert(movedRecord), true)
    edgeIndex.recordsById.set(movedRecord.edgeId, { ...movedRecord, version: 3 })
    assert.equal(queue.shift(edgeIndex), undefined)
    assert.equal(queue.upsert(edgeIndex.recordsById.get(movedRecord.edgeId)), true)
    assert.strictEqual(queue.shift(edgeIndex), edgeIndex.recordsById.get(movedRecord.edgeId))
})

test('dense rank queue evicts a stale identity displaced from one unique live slot rank', () => {
    const liveRecord = { edgeId: 2, key: 'second', rank: 2, version: 1 }
    const edgeIndex = createSyntheticEdgeIndex([liveRecord])
    const queue = new DenseRankEdgeCandidateQueue()
    queue.upsert({ edgeId: 1, key: 'first', rank: 2, version: 1 })
    queue.upsert(liveRecord)

    assert.equal(queue.size, 1)
    assert.strictEqual(queue.shift(edgeIndex), liveRecord)
})

test('dense rank queue preserves ascending order across large sparse rank gaps', () => {
    const firstRecord = { edgeId: 1, key: 'first', rank: 1, version: 1 }
    const middleRecord = { edgeId: 2, key: 'middle', rank: 1_000_003, version: 1 }
    const lastRecord = { edgeId: 3, key: 'last', rank: 4_000_031, version: 1 }
    const edgeIndex = createSyntheticEdgeIndex([firstRecord, middleRecord, lastRecord])
    const queue = new DenseRankEdgeCandidateQueue()
    queue.upsert(firstRecord)
    queue.upsert(middleRecord)
    queue.upsert(lastRecord)

    const movedRecord = { ...firstRecord, rank: 2_000_017, version: 2 }
    edgeIndex.recordsById.set(movedRecord.edgeId, movedRecord)
    queue.upsert(movedRecord)
    edgeIndex.recordsById.delete(middleRecord.edgeId)
    queue.remove(middleRecord.edgeId)

    assert.strictEqual(queue.shift(edgeIndex), movedRecord)
    assert.strictEqual(queue.shift(edgeIndex), lastRecord)
    assert.equal(queue.shift(edgeIndex), undefined)
})

test('dense rank queue indexes occupied rank words instead of scanning empty slots', async () => {
    const source = await readFile(path.join(repoRoot, 'src/mesh/sampler/triangulation/indexed-edge-candidate-queue.mjs'), 'utf8')

    assert.match(source, /#occupiedWords/)
    assert.match(source, /#occupiedWordSummaries/)
    assert.match(source, /#findNextOccupiedRank\s*\(/)
    assert.doesNotMatch(source, /while\s*\(this\.#edgeIdsByRank\[rank\]\s*===\s*undefined\)/)
})
