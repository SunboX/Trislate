/** @import { CircleCellSubgridState, CircleSubgridLevel } from './types.mjs' */

/** Indexes cell membership by numeric circumcircle test page, retaining increasing registration order. */
class CircleCellPages {
    /** @type {Map<number[], import('./types.mjs').CircleCellMembership>} */
    #cells = new Map()
    /** @type {Array<import('./types.mjs').CirclePageBounds|undefined>} */
    #summaries = []
    #blocks

    /**
     * Creates a private view of the coefficient pages owned by one circle selector.
     * @param {Float64Array[]} blocks circumcircle test coefficient blocks of 64 elements, each with U, V, radius and squared radius.
     */
    constructor(blocks) {
        this.#blocks = blocks
    }

    /**
     * Reports whether a cell list is indexed by these pages.
     * @param {number[]} ids Physical cell list.
     * @returns {boolean} Whether the list has page membership from an earlier inspection.
     */
    has(ids) {
        return this.#cells.has(ids)
    }

    /**
     * Invalidates a single page after a circle is bound or deleted.
     * @param {number} id Changed circumcircle test element ID.
     * @returns {void}
     */
    invalidate(id) {
        this.#summaries[id >>> 6] = undefined
    }

    /**
     * Resolves the active bits and conservative circle bounds for one coefficient page.
     * @param {number} page Element ID divided by 64 and truncated.
     * @returns {import('./types.mjs').CirclePageBounds} Two active masks, the center box and the largest squared radius of live circles.
     */
    #summary(page) {
        let summary = this.#summaries[page]
        if (summary) {
            return summary
        }
        let low = 0
        let high = 0
        let uMin = Infinity
        let vMin = Infinity
        let uMax = -Infinity
        let vMax = -Infinity
        let maxR2 = 0
        const values = this.#blocks[page]
        if (values) {
            for (let i = 0; i < 64; i++) {
                const offset = i * 4
                const r = values[offset + 2]
                if (r <= 0) {
                    continue
                }
                if (i < 32) {
                    low |= 1 << i
                } else {
                    high |= 1 << (i - 32)
                }
                uMin = Math.min(uMin, values[offset])
                uMax = Math.max(uMax, values[offset])
                vMin = Math.min(vMin, values[offset + 1])
                vMax = Math.max(vMax, values[offset + 1])
                maxR2 = Math.max(maxR2, values[offset + 3])
            }
        }
        summary = { low, high, uMin, vMin, uMax, vMax, maxR2 }
        this.#summaries[page] = summary
        return summary
    }

    /**
     * Inspects an exclusively owned, increasing-ID cell in newest-first traversal order.
     * Circumcircle test purges a deleted binding on its next visit to this cell. Each visit intersects
     * the two membership masks with the active circle slots, including pages that pass no geometry test.
     * @param {number[]} ids Physical oldest-first registrations of this cell; additions append to this list.
     * @param {number} u Query U in generated meshing coordinates.
     * @param {number} v Query V in generated meshing coordinates.
     * @param {number} tolerance Squared selection tolerance.
     * @returns {number[]|null} Shot circle IDs, newest first, or null if a diagnostic binder registered an ID out of order.
     */
    select(ids, u, v, tolerance) {
        let cell = this.#cells.get(ids)
        if (!cell) {
            cell = { size: 0, pages: [], purged: 0 }
            this.#cells.set(ids, cell)
        }
        const pages = cell.pages
        let tail = pages.at(-1)
        for (let i = cell.size; i < ids.length; i++) {
            const id = ids[i]
            // A reentrant binder can register another circle while copying the diagnostic node triplet.
            // Only increasing physical registrations have the same order as a descending mask traversal.
            if (i > 0 && id <= ids[i - 1]) {
                cell.size = i
                return null
            }
            const number = id >>> 6
            if (tail?.number !== number) {
                tail = { number, low: 0, high: 0 }
                pages.push(tail)
            }
            if ((id & 63) < 32) {
                tail.low |= 1 << (id & 31)
            } else {
                tail.high |= 1 << (id & 31)
            }
        }
        cell.size = ids.length
        const selected = []
        for (let i = pages.length - 1; i >= 0; i--) {
            const page = pages[i]
            if ((page.low | page.high) === 0) {
                continue
            }
            const bounds = this.#summary(page.number)
            let removedLow = page.low & ~bounds.low
            let removedHigh = page.high & ~bounds.high
            if ((removedLow | removedHigh) !== 0) {
                page.high &= bounds.high
                page.low &= bounds.low
                while (removedLow !== 0) {
                    cell.purged++
                    removedLow &= removedLow - 1
                }
                while (removedHigh !== 0) {
                    cell.purged++
                    removedHigh &= removedHigh - 1
                }
            }
            const dx = Math.max(0, bounds.uMin - u, u - bounds.uMax)
            const dy = Math.max(0, bounds.vMin - v, v - bounds.vMax)
            // Squared distance to a box containing every center is a lower bound. Subtracting the
            // greatest stored radius squared therefore rejects only pages with no acceptable circle.
            if (dx * dx + dy * dy - bounds.maxR2 > tolerance) {
                continue
            }
            const values = this.#blocks[page.number]
            for (let half = 1; half >= 0; half--) {
                let bits = half ? page.high : page.low
                while (bits !== 0) {
                    const bit = 31 - Math.clz32(bits)
                    bits ^= 1 << bit
                    const slot = half * 32 + bit
                    const offset = slot * 4
                    const du = u - values[offset]
                    const dv = v - values[offset + 1]
                    if (du * du + dv * dv - values[offset + 3] <= tolerance) {
                        selected.push(page.number * 64 + slot)
                    }
                }
            }
        }
        // Keep the memory consumed by purged registrations bounded over long insertion sequences.
        if (cell.purged * 2 >= cell.size) {
            CircleCellPages.#materialize(ids, cell)
            this.#cells.delete(ids)
        }
        return selected
    }

    /**
     * Materializes the cell lists after all previous purges, preserving any unqueried appended tail.
     * @returns {void}
     */
    flush() {
        for (const [ids, cell] of this.#cells) {
            CircleCellPages.#materialize(ids, cell)
        }
        this.#cells.clear()
    }

    /**
     * Applies the last inspection before reusing a list or exposing it to callers.
     * @param {number[]} ids Physical oldest-first registrations.
     * @param {import('./types.mjs').CircleCellMembership} cell Cell membership up to its last inspection.
     * @returns {void}
     */
    static #materialize(ids, cell) {
        if (cell.purged === 0) {
            return
        }
        let count = 0
        for (const page of cell.pages) {
            for (let half = 0; half < 2; half++) {
                let bits = half ? page.high : page.low
                while (bits !== 0) {
                    const bit = 31 - Math.clz32(bits & -bits)
                    ids[count++] = page.number * 64 + half * 32 + bit
                    bits &= bits - 1
                }
            }
        }
        ids.copyWithin(count, cell.size)
        ids.length -= cell.purged
    }
}

// Registrations whose circle sizes choose the sub-grid resolution of a cell. A longer list is read at regular distances.
const SIZE_SAMPLE = 128
// Upper bound of the finest sub-grid's rows and of its columns.
const MAX_DIVISIONS = 64
// Fewest finest sub-cells worth a sub-grid. A cell of larger circles keeps the coefficient-page index.
const MIN_SUBCELLS = 8
// Each coarser level divides the rows and columns of the previous one by this factor, down to a single sub-cell.
const LEVEL_FACTOR = 4
// A circle is registered in the finest level where its selection box touches at most this many sub-cells.
const MAX_REGISTRATIONS = 16
// Shortest physical list kept indexed. The selector routes shorter lists through its sequential inspection,
// which edits the list in place, so a compacted list below this length drops its index.
const MIN_INDEXED_LENGTH = 4 * 64

/**
 * Answers circumcircle lookup for dense, exclusively owned cell lists.
 *
 * Visit the point's cell in reverse registration order. Purge deleted circles
 * identified by their negative radius and select each live circle satisfying
 * `(dx * dx + dy * dy) - r * r <= tolerance`. While element IDs are bound once, in increasing order, the cell list is
 * ascending, so its newest-first order is descending ID order. A cell whose circles are small relative to the cell is
 * answered through private sub-grids; a cell of large circles goes to the coefficient-page index, CircleCellPages.
 * The sub-grids return the same circles in the same order:
 * - Each cell has a hierarchy of sub-grids, from a resolution fitted to its circles down to one sub-cell. A live circle
 *   is registered in every sub-cell its conservative selection box touches on the finest level where that box touches
 *   few sub-cells, so a circle the predicate can select at a point is always found in the sub-cell of that point on
 *   its level. The predicate itself is evaluated with the operations on the stored coefficients.
 * - Sub-lists are filled in list order, so a backward scan yields descending IDs; selections from several levels are
 *   sorted into one descending sequence.
 * - The purges are not applied to the physical list at each inspection. Every deletion receives a sequence number and
 *   every inspection records the latest one. A registration is purged exactly when its circle was deleted before the
 *   cell's last inspection, so materializing the list removes the entries whose deletion number does not exceed the
 * recorded one. This reproduces a full inspection because a deleted ID is never rebound
 *   while the index is in use.
 */
export class CircleCellSubgrid {
    /** @type {Map<number[], CircleCellSubgridState>} */
    #cells = new Map()
    /** @type {CircleCellPages} */
    #pages
    /** @type {Float64Array[]} */
    #blocks
    #cellSizeU
    #cellSizeV
    // Deletion sequence numbers in blocks of 64 element IDs. Zero marks a circle not deleted while this index existed.
    /** @type {Int32Array[]} */
    #deaths = []
    #sequence = 0

    /**
     * Creates a private index over the coefficient pages owned by one circle selector.
     * @param {Float64Array[]} blocks circumcircle test coefficient blocks of 64 elements, each with U, V, radius and squared radius.
     * @param {number} cellSizeU Cell size along U.
     * @param {number} cellSizeV Cell size along V.
     */
    constructor(blocks, cellSizeU, cellSizeV) {
        this.#blocks = blocks
        this.#pages = new CircleCellPages(blocks)
        this.#cellSizeU = cellSizeU
        this.#cellSizeV = cellSizeV
    }

    /**
     * Invalidates the coefficient page of a newly bound circle.
     * A sub-grid receives the circle through the cell lists it is appended to.
     * @param {number} id Newly bound element ID.
     * @returns {void}
     */
    invalidate(id) {
        this.#pages.invalidate(id)
    }

    /**
     * Records the deletion of a bound circle for the purge history of every cell.
     * @param {number} id Positive element ID whose circle radius has just become negative.
     * @returns {void}
     */
    retire(id) {
        this.#pages.invalidate(id)
        const block = this.#deaths[id >>> 6] ?? (this.#deaths[id >>> 6] = new Int32Array(64))
        this.#sequence += 1
        block[id & 63] = this.#sequence
    }

    /**
     * Inspects an exclusively owned, increasing-ID cell in newest-first traversal order.
     * @param {number[]} ids Physical oldest-first registrations of this cell; additions append to this list.
     * @param {number} cellU Cell index of the query along U.
     * @param {number} cellV Cell index of the query along V.
     * @param {number} u Query U in generated meshing coordinates.
     * @param {number} v Query V in generated meshing coordinates.
     * @param {number} tolerance Squared selection tolerance.
     * @returns {number[]|null} Shot circle IDs, newest first, or null if a diagnostic binder registered an ID out of order or the
     * tolerance changed. The caller then materializes every list and inspects them sequentially.
     */
    select(ids, cellU, cellV, u, v, tolerance) {
        let cell = this.#cells.get(ids)
        if (cell === undefined) {
            cell = this.#pages.has(ids) ? null : this.#create(ids, cellU, cellV, tolerance)
            if (cell === null) {
                return this.#pages.select(ids, u, v, tolerance)
            }
            this.#cells.set(ids, cell)
        } else if (cell.tolerance !== tolerance) {
            return null
        }
        for (let i = cell.size; i < ids.length; i++) {
            const id = ids[i]
            // A reentrant binder can register another circle while copying the diagnostic node triplet.
            // Only increasing physical registrations have the same order as a descending ID traversal.
            if (i > 0 && id <= ids[i - 1]) {
                cell.size = i
                return null
            }
            this.#register(cell, id)
        }
        cell.size = ids.length
        cell.visit = this.#sequence
        const selected = this.#inspect(cell, u, v)
        // Keep the memory consumed by purged registrations bounded over long insertion sequences.
        if (ids.length >= 2 * cell.baseline) {
            this.#compact(ids, cell)
        }
        return selected
    }

    /**
     * Materializes the cell lists after all previous purges, preserving any unqueried appended tail.
     * @returns {void}
     */
    flush() {
        for (const [ids, cell] of this.#cells) {
            this.#materialize(ids, cell)
        }
        this.#cells.clear()
        this.#pages.flush()
    }

    /**
     * Creates the empty sub-grid of one cell, or declines a cell of large circles.
     * Grid cell truncates the quotient toward zero, so cell zero spans two cell widths around the origin.
     * Any frame gives the same selection; one close to the cell only spreads its circles over more sub-cells.
     * @param {number[]} ids Physical list of the cell, whose latest registrations set the resolution.
     * @param {number} cellU Cell index along U.
     * @param {number} cellV Cell index along V.
     * @param {number} tolerance Squared selection tolerance used for every registration of this cell.
     * @returns {CircleCellSubgridState|null} Index without registrations or inspections, or null when the cell has too few
     * small circles for a sub-grid.
     */
    #create(ids, cellU, cellV, tolerance) {
        const cell = {
            size: 0,
            visit: -1,
            baseline: ids.length,
            tolerance,
            originU: (cellU > 0 ? cellU : cellU - 1) * this.#cellSizeU,
            originV: (cellV > 0 ? cellV : cellV - 1) * this.#cellSizeV,
            widthU: (cellU === 0 ? 2 : 1) * this.#cellSizeU,
            widthV: (cellV === 0 ? 2 : 1) * this.#cellSizeV,
            /** @type {CircleSubgridLevel[]} */
            levels: []
        }
        return this.#resize(cell, ids, ids.length) ? cell : null
    }

    /**
     * Empties the sub-grids, the finest at a resolution fitted to the median selection reach of the live registrations.
     * The median circle box then spans about one finest sub-cell along each axis. The sample covers the whole list, because
     * neighboring entries come from the same part of the mesh, and their size says little about the other circles.
     * @param {CircleCellSubgridState} cell Cell index whose levels are replaced.
     * @param {number[]} ids Physical list of the cell.
     * @param {number} end Exclusive end of the registrations to sample.
     * @returns {boolean} Whether the resolution has at least MIN_SUBCELLS sub-cells; otherwise the cell is left unchanged.
     */
    #resize(cell, ids, end) {
        const reaches = []
        const stride = Math.max(1, Math.floor(end / SIZE_SAMPLE))
        for (let i = end - 1; i >= 0; i -= stride) {
            const id = ids[i]
            const values = this.#blocks[id >>> 6]
            const offset = (id & 63) * 4
            if (values !== undefined && values[offset + 2] > 0) {
                reaches.push(CircleCellSubgrid.#reach(values[offset + 3], cell.tolerance))
            }
        }
        if (reaches.length === 0) {
            return false
        }
        reaches.sort((left, right) => left - right)
        const diameter = 2 * reaches[reaches.length >> 1]
        const columns = CircleCellSubgrid.#divisions(cell.widthU / diameter)
        const rows = CircleCellSubgrid.#divisions(cell.widthV / diameter)
        if (columns * rows < MIN_SUBCELLS) {
            return false
        }
        const levels = []
        for (let levelColumns = columns, levelRows = rows; ;) {
            levels.push({
                columns: levelColumns,
                rows: levelRows,
                scaleU: levelColumns / cell.widthU,
                scaleV: levelRows / cell.widthV,
                lists: new Array(levelColumns * levelRows)
            })
            if (levelColumns === 1 && levelRows === 1) {
                break
            }
            levelColumns = Math.ceil(levelColumns / LEVEL_FACTOR)
            levelRows = Math.ceil(levelRows / LEVEL_FACTOR)
        }
        cell.levels = levels
        return true
    }

    /**
     * Converts a cell width in circle diameters to a number of sub-grid divisions.
     * @param {number} ratio Cell width divided by the median selection diameter; NaN for degenerate input.
     * @returns {number} Integer in [1, MAX_DIVISIONS].
     */
    static #divisions(ratio) {
        return ratio >= 1 ? Math.min(MAX_DIVISIONS, Math.floor(ratio)) : 1
    }

    /**
     * Bounds the center distance along one axis at which the predicate can select a circle.
     *
     * The predicate `fl(fl(dx * dx) + fl(dy * dy)) - r2 <= tolerance` implies `|dx| <= sqrt(r2 + 2 |tolerance|) (1 + 2^-52)`,
     * and `dx = fl(u - centerU)` adds another relative rounding of at most 2^-53. The result covers both with a relative
     * margin of 1e-9 and an absolute margin below every normal number.
     * @param {number} radiusSquared Stored squared radius of a live circle.
     * @param {number} tolerance Squared selection tolerance.
     * @returns {number} Conservative reach; NaN only for NaN input.
     */
    static #reach(radiusSquared, tolerance) {
        return Math.sqrt(radiusSquared + 2 * Math.abs(tolerance)) * (1 + 1e-9) + 1e-300
    }

    /**
     * Maps a coordinate to a sub-grid row or column.
     * The map is non-decreasing in the coordinate: the subtraction and the multiplication by a positive scale are
     * monotone in IEEE arithmetic, and so are truncation of a value in [0, divisions) and the clamping of all others.
     * @param {number} coordinate Coordinate in generated meshing space.
     * @param {number} origin Lower edge of the cell frame.
     * @param {number} scale Divisions per unit length.
     * @param {number} divisions Number of rows or columns.
     * @returns {number} Index in [0, divisions); NaN maps to zero.
     */
    static #division(coordinate, origin, scale, divisions) {
        const position = (coordinate - origin) * scale
        if (position >= 0) {
            return position < divisions ? position | 0 : divisions - 1
        }
        return 0
    }

    /**
     * Registers one live circle in every sub-cell its conservative selection box touches on the finest level where that
     * box touches at most MAX_REGISTRATIONS sub-cells, or on the single-cell level.
     *
     * The box edges lie `#reach` from the center, widened by 1e-12 of `reach + |center|`, which exceeds the rounding of the
     * two edge subtractions. A circle whose radius is not positive is deleted and a circle with a NaN coefficient or an
     * infinite center is never selected: neither is registered.
     * @param {CircleCellSubgridState} cell Cell index receiving the registration.
     * @param {number} id Element ID of a circle registered in this cell, larger than every ID registered before it.
     * @returns {void}
     */
    #register(cell, id) {
        const values = this.#blocks[id >>> 6]
        const offset = (id & 63) * 4
        if (values === undefined || !(values[offset + 2] > 0)) {
            return
        }
        const centerU = values[offset]
        const centerV = values[offset + 1]
        const reach = CircleCellSubgrid.#reach(values[offset + 3], cell.tolerance)
        const marginU = reach + (reach + Math.abs(centerU)) * 1e-12
        const marginV = reach + (reach + Math.abs(centerV)) * 1e-12
        const lowU = centerU - marginU
        const highU = centerU + marginU
        const lowV = centerV - marginV
        const highV = centerV + marginV
        if (Number.isNaN(lowU) || Number.isNaN(highU) || Number.isNaN(lowV) || Number.isNaN(highV)) {
            return
        }
        const levels = cell.levels
        for (let levelIndex = 0; levelIndex < levels.length; levelIndex++) {
            const level = levels[levelIndex]
            const columns = level.columns
            const firstColumn = CircleCellSubgrid.#division(lowU, cell.originU, level.scaleU, columns)
            const lastColumn = CircleCellSubgrid.#division(highU, cell.originU, level.scaleU, columns)
            const firstRow = CircleCellSubgrid.#division(lowV, cell.originV, level.scaleV, level.rows)
            const lastRow = CircleCellSubgrid.#division(highV, cell.originV, level.scaleV, level.rows)
            if ((lastColumn - firstColumn + 1) * (lastRow - firstRow + 1) > MAX_REGISTRATIONS && levelIndex < levels.length - 1) {
                continue
            }
            const lists = level.lists
            for (let row = firstRow; row <= lastRow; row++) {
                for (let column = firstColumn; column <= lastColumn; column++) {
                    const index = row * columns + column
                    const list = lists[index]
                    if (list === undefined) {
                        lists[index] = [id]
                    } else {
                        list.push(id)
                    }
                }
            }
            return
        }
    }

    /**
     * Selects the live circles of the query's sub-cell on every level in descending ID order.
     * Deleted circles found on the way are dropped from those private lists.
     * @param {CircleCellSubgridState} cell Cell index with every registration processed.
     * @param {number} u Query U in generated meshing coordinates.
     * @param {number} v Query V in generated meshing coordinates.
     * @returns {number[]} Shot circle IDs in descending order.
     */
    #inspect(cell, u, v) {
        const blocks = this.#blocks
        const tolerance = cell.tolerance
        const levels = cell.levels
        const selected = []
        let selectingLevels = 0
        for (let levelIndex = 0; levelIndex < levels.length; levelIndex++) {
            const level = levels[levelIndex]
            const list =
                level.lists[
                    CircleCellSubgrid.#division(v, cell.originV, level.scaleV, level.rows) * level.columns +
                        CircleCellSubgrid.#division(u, cell.originU, level.scaleU, level.columns)
                ]
            if (list === undefined) {
                continue
            }
            const first = selected.length
            let deleted = 0
            for (let i = list.length - 1; i >= 0; i--) {
                const id = list[i]
                const values = blocks[id >>> 6]
                const offset = (id & 63) * 4
                // Registered circles had a positive radius; circumcircle removal stores -1.
                if (values[offset + 2] <= 0) {
                    deleted++
                    continue
                }
                const du = u - values[offset]
                const dv = v - values[offset + 1]
                if (du * du + dv * dv - values[offset + 3] <= tolerance) {
                    selected.push(id)
                }
            }
            if (selected.length > first) {
                selectingLevels++
            }
            if (deleted > 0) {
                this.#dropDeleted(list)
            }
        }
        // A circle is registered on one level only, so the descending runs hold distinct IDs.
        if (selectingLevels > 1) {
            selected.sort(CircleCellSubgrid.#descending)
        }
        return selected
    }

    /**
     * Orders element IDs from newest to oldest.
     * @param {number} left First element ID.
     * @param {number} right Second element ID.
     * @returns {number} Positive when `left` is older than `right`.
     */
    static #descending(left, right) {
        return right - left
    }

    /**
     * Removes deleted circles from a private ascending list, keeping the order of the others.
     * @param {number[]} list Sub-list of a cell.
     * @returns {void}
     */
    #dropDeleted(list) {
        const blocks = this.#blocks
        let count = 0
        for (let i = 0; i < list.length; i++) {
            const id = list[i]
            if (blocks[id >>> 6][(id & 63) * 4 + 2] > 0) {
                list[count++] = id
            }
        }
        list.length = count
    }

    /**
     * Applies the purges of the last inspection to the physical list and rebuilds the sub-grid for its new length.
     * A list that became short, or whose circles became large, leaves the sub-grid exactly materialized.
     * @param {number[]} ids Physical oldest-first registrations, all processed by the cell index.
     * @param {CircleCellSubgridState} cell Cell index of `ids`.
     * @returns {void}
     */
    #compact(ids, cell) {
        this.#materialize(ids, cell)
        cell.baseline = ids.length
        if (ids.length < MIN_INDEXED_LENGTH || !this.#resize(cell, ids, cell.size)) {
            this.#cells.delete(ids)
            return
        }
        for (let i = 0; i < cell.size; i++) {
            this.#register(cell, ids[i])
        }
    }

    /**
     * Removes the processed registrations purged by the cell's inspections, keeping the order and any unprocessed tail.
     * @param {number[]} ids Physical oldest-first registrations.
     * @param {CircleCellSubgridState} cell Cell index up to its last inspection.
     * @returns {void}
     */
    #materialize(ids, cell) {
        let count = 0
        for (let i = 0; i < cell.size; i++) {
            const id = ids[i]
            if (!this.#purged(id, cell.visit)) {
                ids[count++] = id
            }
        }
        const removed = cell.size - count
        if (removed > 0) {
            ids.copyWithin(count, cell.size)
            ids.length -= removed
            cell.size = count
        }
    }

    /**
     * Reports whether an inspection with the given deletion number purged a registration.
     * A circle counts as deleted when its radius is not positive, as in CircleCellPages; one deleted before this index
     * existed has deletion number zero and is purged by the first inspection.
     * @param {number} id Registered element ID.
     * @param {number} visit Deletion number recorded by the cell's last inspection, or -1 before its first.
     * @returns {boolean} Whether the registration has been removed from the cell list.
     */
    #purged(id, visit) {
        const values = this.#blocks[id >>> 6]
        if (values !== undefined && !(values[(id & 63) * 4 + 2] <= 0)) {
            return false
        }
        const deaths = this.#deaths[id >>> 6]
        return (deaths === undefined ? 0 : deaths[id & 63]) <= visit
    }
}

/**
 * Keeps the diagnostic string-key Map while addressing integer cells directly.
 * Spatial grid hashes integer coordinates. Packing is used only where
 * IEEE safe integers prove that every cell has a distinct key; other cells keep
 * the ordinary string path. Lists and iteration retain their original ownership.
 */
export class CircleCellMap extends Map {
    #minU
    #maxU
    #minV
    #maxV
    #width
    // Packed IDs can exceed the maximum array index. A prototype-free sparse table also
    // handles those frames and allocates no storage for untouched cells.
    #index = Object.create(null)

    /**
     * Initializes an optional exact numeric cell frame and existing shared lists.
     * @param {number} minU Lowest U cell index.
     * @param {number} maxU Highest U cell index.
     * @param {number} minV Lowest V cell index.
     * @param {number} maxV Highest V cell index.
     * @param {Iterable<[string, number[]]>|null} [entries=null] Optional entries sharing the initial per-cell ID lists.
     */
    constructor(minU, maxU, minV, maxV, entries = null) {
        super()
        const width = maxU - minU + 1
        const height = maxV - minV + 1
        const safe = [minU, maxU, minV, maxV, width, height, width * height].every(Number.isSafeInteger) && width > 0 && height > 0
        this.#minU = minU
        this.#maxU = maxU
        this.#minV = minV
        this.#maxV = maxV
        this.#width = safe ? width : 0
        for (const [key, value] of entries ?? []) {
            this.set(key, value)
        }
    }

    /**
     * Returns a collision-free packed index, or null outside the safe frame.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {number} v V coordinate in the surface parameter space.
     * @returns {number|null} Collision-free integer address, or null if the ordinary Map must be used.
     */
    #packed(u, v) {
        if (
            !this.#width ||
            !Number.isSafeInteger(u) ||
            !Number.isSafeInteger(v) ||
            u < this.#minU ||
            u > this.#maxU ||
            v < this.#minV ||
            v > this.#maxV
        ) {
            return null
        }
        return u - this.#minU + (v - this.#minV) * this.#width
    }

    /**
     * Decodes only canonical public string keys; all other Map keys remain valid.
     * @param {unknown} key Public Map key, potentially outside the private numeric frame.
     * @returns {number|null} Collision-free integer address, or null if the ordinary Map must be used.
     */
    #decode(key) {
        if (typeof key !== 'string') {
            return null
        }
        const comma = key.indexOf(',')
        if (comma < 0) {
            return null
        }
        const u = Number(key.slice(0, comma))
        const v = Number(key.slice(comma + 1))
        if (`${u},${v}` !== key) {
            return null
        }
        return this.#packed(u, v)
    }

    /**
     * Appends an element to an inclusive rectangle of unshared cell lists in grid cell insertion order order.
     * @param {number} minU First U index (signed 32-bit).
     * @param {number} maxU Last U index (signed 32-bit).
     * @param {number} minV First V index (signed 32-bit).
     * @param {number} maxV Last V index (signed 32-bit).
     * @param {number} id Triangle to register in each list.
     * @returns {boolean} Whether the packed frame covered the rectangle. False leaves every list untouched.
     */
    appendRange(minU, maxU, minV, maxV, id) {
        const width = this.#width
        let row = this.#packed(minU, minV)
        if (row === null || this.#packed(maxU, maxV) === null) {
            return false
        }
        // The solver cells form consecutive rows. Checking both bounds once suffices for every address between them.
        const index = this.#index
        for (let v = minV; v <= maxV; v++) {
            let slot = row
            for (let u = minU; u <= maxU; u++) {
                const list = index[slot]
                if (list) {
                    list.push(id)
                } else {
                    this.setAt(u, v, [id])
                }
                slot++
            }
            row += width
        }
        return true
    }

    /**
     * Reads a list without allocating a string for an indexed integer cell.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {number} v V coordinate in the surface parameter space.
     * @returns {number[]|undefined} Registered list of triangle IDs, or undefined if the cell is empty.
     */
    getAt(u, v) {
        const packed = this.#packed(u, v)
        return packed === null ? super.get(`${u},${v}`) : this.#index[packed]
    }

    /**
     * Returns the canonical key for a diagnostic or shared cell list.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {number} v V coordinate in the surface parameter space.
     * @returns {string} Canonical public Map key for this cell.
     */
    keyAt(u, v) {
        return `${u},${v}`
    }

    /**
     * Replaces one list while retaining ordinary Map and clone semantics.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {number} v V coordinate in the surface parameter space.
     * @param {number[]} value Shared triangle list for this cell.
     * @returns {this} This cell map.
     */
    setAt(u, v, value) {
        const packed = this.#packed(u, v)
        const key = `${u},${v}`
        super.set(key, value)
        if (packed !== null) {
            this.#index[packed] = value
        }
        return this
    }

    /**
     * Synchronizes public string-key mutations with the private integer index.
     * @param {unknown} key Public Map key.
     * @param {number[]} value Shared triangle list for this cell.
     * @returns {this} This cell map.
     */
    set(key, value) {
        const packed = this.#decode(key)
        super.set(key, value)
        if (packed !== null) {
            this.#index[packed] = value
        }
        return this
    }

    /**
     * Deletes public and indexed references to the same list.
     * @param {unknown} key Public Map key.
     * @returns {boolean} Whether the key was registered.
     */
    delete(key) {
        const packed = this.#decode(key)
        if (packed !== null) {
            delete this.#index[packed]
        }
        return super.delete(key)
    }

    /**
     * Clears both representations without changing the configured integer frame.
     * @returns {void}
     */
    clear() {
        super.clear()
        this.#index = Object.create(null)
    }
}
