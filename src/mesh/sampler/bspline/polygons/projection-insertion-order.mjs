/**
 * Resolves the ordered insertion order for one Delaunay point batch.
 *
 * The solver sorts the initial face nodes by projection onto `(1, 1)` before it starts the Watson walk,
 * while later free-vertex batches keep the caller-provided order. Exposing the same switch lets the
 * higher-level parity paths replay the boundary mesh without forcing every caller onto the
 * same insertion strategy.
 *
 * @param {number[][]} points UV points for one insertion batch.
 * @param {number} offset Index offset into the final positions array.
 * @param {'source'|'sum'|number[]} [strategy='source'] Requested insertion order or explicit point indexes.
 * @returns {number[]} Position indices in insertion order.
 * @private
 */
export function resolveDelaunayInsertionOrder(points, offset, strategy = 'source') {
    if (Array.isArray(strategy)) {
        const uniqueIndexes = new Set()
        const explicitOrder = []
        for (const pointIndex of strategy) {
            if (!Number.isInteger(pointIndex) || pointIndex < 0 || pointIndex >= points.length || uniqueIndexes.has(pointIndex)) {
                continue
            }
            uniqueIndexes.add(pointIndex)
            explicitOrder.push(offset + pointIndex)
        }
        for (let pointIndex = 0; pointIndex < points.length; pointIndex += 1) {
            if (!uniqueIndexes.has(pointIndex)) {
                explicitOrder.push(offset + pointIndex)
            }
        }
        return explicitOrder
    }

    const insertionEntries = points.map((uv, index) => ({
        index: offset + index,
        sortKey: uv[0] + uv[1]
    }))
    if (strategy === 'sum') {
        return sortHeapEntriesByProjection(insertionEntries).map((entry) => entry.index)
    }
    return insertionEntries.map((entry) => entry.index)
}

/**
 * Sorts insertion entries by constructing a max heap and draining it in projection order.
 *
 * The solver builds a max heap using only the point projection comparator, then drains it into ascending
 * order. Equal keys are intentionally left to the heap mechanics instead of receiving a JS-stable
 * index tiebreaker.
 *
 * @param {{index: number, sortKey: number}[]} entries Insertion entries.
 * @returns {{index: number, sortKey: number}[]} Heap-sorted entries.
 * @private
 */
function sortHeapEntriesByProjection(entries) {
    const heap = entries.slice()
    if (heap.length < 2) {
        return heap
    }

    for (let start = Math.floor((heap.length - 2) / 2); start >= 0; start -= 1) {
        siftDownProjectionHeap(heap, start, heap.length)
    }
    for (let end = heap.length - 1; end > 0; end -= 1) {
        const entry = heap[0]
        heap[0] = heap[end]
        heap[end] = entry
        siftDownProjectionHeap(heap, 0, end)
    }

    return heap
}

/**
 * Restores the max-heap invariant for insertion projection entries.
 *
 * @param {{sortKey: number}[]} heap Heap entries.
 * @param {number} start Start index to sift down.
 * @param {number} length Exclusive heap length.
 * @returns {void}
 * @private
 */
function siftDownProjectionHeap(heap, start, length) {
    let root = start
    for (;;) {
        const firstChild = root * 2 + 1
        if (firstChild >= length) {
            return
        }

        let swapIndex = firstChild
        const secondChild = firstChild + 1
        if (secondChild < length && heap[firstChild].sortKey < heap[secondChild].sortKey) {
            swapIndex = secondChild
        }
        // libc++ __sift_down stops only when the largest child is strictly smaller.
        // Equal keys still move down the heap, deciding Watson insertion order.
        if (heap[swapIndex].sortKey < heap[root].sortKey) {
            return
        }

        const entry = heap[root]
        heap[root] = heap[swapIndex]
        heap[swapIndex] = entry
        root = swapIndex
    }
}
