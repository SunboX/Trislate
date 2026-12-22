import { computedCellIndex } from './cell-index.mjs'

/**
 * Creates mesh vertex index's coordinate-based registry for frontier allocation.
 * Inputs use the mesher's scaled UV basis. Node identity depends only on UV and
 * the configured inspector tolerance, independently of topological vertex IDs.
 * @param {number} toleranceU Scaled U tolerance.
 * @param {number} toleranceV Scaled V tolerance.
 * @param {{cellSizeU?: number, cellSizeV?: number}} [options={}] spatial grid cell dimensions.
 * @returns {UvNodeRegistry} Zero-based node registry.
 */
export function createUvNodeRegistry(toleranceU, toleranceV, options = {}) {
    return new UvNodeRegistry(toleranceU, toleranceV, options)
}

/** Stores and looks up mesh vertices during boundary registration. */
class UvNodeRegistry {
    // Registered UVs as consecutive (U, V) pairs: node N occupies slots 2N and 2N + 1.
    /** @type {number[]} */
    #coordinates = []
    // Spatial grid cells addressed by their int32 U index, then their int32 V index.
    // Lookups take the two exact integers instead of a formatted "U,V" key; only get/set are used.
    /** @type {Map<number, Map<number, number[]>>} */
    #cells = new Map()
    #toleranceU
    #toleranceV
    #squareToleranceU
    #squareToleranceV
    #cellSizeU
    #cellSizeV

    /**
     * Initializes the inspector tolerance and node-insertion grid.
     * @param {number} toleranceU Tolerance u used by the operation.
     * @param {number} toleranceV Tolerance v used by the operation.
     * @param {object} options Optional overrides for this operation with `cellSizeU`, `cellSizeV`.
     */
    constructor(toleranceU, toleranceV, options) {
        this.#toleranceU = toleranceU
        this.#toleranceV = toleranceV
        this.#squareToleranceU = toleranceU * toleranceU
        this.#squareToleranceV = toleranceV * toleranceV
        this.#cellSizeU = options.cellSizeU ?? 14 * toleranceU
        this.#cellSizeV = options.cellSizeV ?? 14 * toleranceV
        if (![toleranceU, toleranceV, this.#cellSizeU, this.#cellSizeV].every((value) => Number.isFinite(value) && value > 0)) {
            throw new RangeError('UV node tolerances and cell sizes must be positive finite numbers')
        }
    }

    /**
     * Returns the number of distinct registered nodes.
     * @returns {number} Value.
     */
    get size() {
        return this.#coordinates.length / 2
    }

    /**
     * Finds the nearest coincident node, or returns -1.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @returns {number} Value.
     */
    find(uv) {
        const candidates = this.#cells.get(computedCellIndex(uv[0], this.#cellSizeU))?.get(computedCellIndex(uv[1], this.#cellSizeV))
        if (candidates === undefined) {
            return -1
        }
        const coordinates = this.#coordinates
        let found = -1
        let minimumSquaredDistance = Number.MAX_VALUE
        // Spatial grid prepends targets. A strict nearest comparison therefore
        // keeps the most recently inserted node when distances are equal.
        for (let index = candidates.length - 1; index >= 0; index -= 1) {
            const node = candidates[index]
            const du = uv[0] - coordinates[node * 2],
                dv = uv[1] - coordinates[node * 2 + 1]
            const squareU = du * du,
                squareV = dv * dv
            const squareDistance = squareU + squareV
            // Vertex proximity test compares its already-squared V tolerance with
            // Linear tolerance before choosing the circular/rectangular test.
            const withinTolerance =
                this.#squareToleranceV < 1e-7
                    ? squareDistance < this.#squareToleranceU
                    : squareU < this.#squareToleranceU && squareV < this.#squareToleranceV
            if (withinTolerance && squareDistance < minimumSquaredDistance) {
                minimumSquaredDistance = squareDistance
                found = node
            }
        }
        return found
    }

    /**
     * Registers a finite UV point or reuses the nearest node inside tolerance.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @returns {number} Value.
     */
    register(uv) {
        if (!Array.isArray(uv) || uv.length < 2 || !Number.isFinite(uv[0]) || !Number.isFinite(uv[1])) {
            throw new TypeError('UV node coordinates must be finite numbers')
        }
        const found = this.find(uv)
        if (found >= 0) {
            return found
        }
        const node = this.#coordinates.length / 2
        this.#coordinates.push(uv[0], uv[1])
        const firstU = computedCellIndex(uv[0] - this.#toleranceU, this.#cellSizeU)
        const lastU = computedCellIndex(uv[0] + this.#toleranceU, this.#cellSizeU)
        const firstV = computedCellIndex(uv[1] - this.#toleranceV, this.#cellSizeV)
        const lastV = computedCellIndex(uv[1] + this.#toleranceV, this.#cellSizeV)
        for (let v = firstV; v <= lastV; v += 1) {
            for (let u = firstU; u <= lastU; u += 1) {
                this.#cell(u, v).push(node)
            }
        }
        return node
    }

    /**
     * Returns the node list of one cell, creating an empty list on first use.
     * @param {number} u Int32 cell index along U from computedCellIndex.
     * @param {number} v Int32 cell index along V from computedCellIndex.
     * @returns {number[]} Mutable node list of the cell, oldest registration first.
     */
    #cell(u, v) {
        let column = this.#cells.get(u)
        if (column === undefined) {
            column = new Map()
            this.#cells.set(u, column)
        }
        let candidates = column.get(v)
        if (candidates === undefined) {
            candidates = []
            column.set(v, candidates)
        }
        return candidates
    }
}
