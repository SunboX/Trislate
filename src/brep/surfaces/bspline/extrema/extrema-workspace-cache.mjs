import { createExactDataTupleKey } from '../../../../runtime/data-utils.mjs'
import { ExactOperationGeometryKeys } from '../../analytic/exact-operation-geometry-keys.mjs'
import { StepMeshingScope } from '../../../transfer/step-meshing-scope.mjs'

/**
 * Proves for square blocks of a surface distance search lattice which endpoint every grid edge selects.
 *
 * For an edge from node A to node B, grid edge parameter calculation compares |T-A|^2 - |T-B|^2 with the squared
 * chord. In exact arithmetic that difference is 2 (T-A).(B-A) - |B-A|^2, so the edge keeps A when
 * (T-A).(B-A) <= 0 and B when (T-B).(B-A) >= 0. Both are linear in the target T. Interval bounds of the
 * edge vectors of a block therefore decide all of its edges with two dot products. A margin far above the
 * rounding error of the comparison makes that decision equal to the rounded one; every block
 * closer to a change of sign is left to the ordinary scan.
 */
export class ExtremaGridBlocks {
    /** Faces per block side. A block reads `SIZE + 1` nodes along each axis. */
    static SIZE = 6
    /** Block whose edges and faces need the ordinary scan. */
    static ACTIVE = -1
    // Values per block: center, squared half diagonal, then for U and V edges the center and half
    // width of the edge-vector interval, the least (A-P).(B-A) and the greatest (B-P).(B-A).
    static #STRIDE = 20
    // The rounded comparison and these bounds accumulate less than 2^-46 (|T-P|^2 + r^2).
    static #MARGIN = 2 ** -40

    /**
     * Precomputes the target-independent bounds of every block.
     * @param {Float64Array} points Packed node coordinates with five scalars per node, XYZ from index two.
     * @param {number} nu Number of U lattice parameters.
     * @param {number} nv Number of V lattice parameters.
     * @returns {import('./types.mjs').ExtremaGridBlockBounds} Block bounds in U-major order.
     */
    static create(points, nu, nv) {
        const size = ExtremaGridBlocks.SIZE
        const rows = Math.ceil((nu - 1) / size)
        const columns = Math.ceil((nv - 1) / size)
        const bounds = new Float64Array(rows * columns * ExtremaGridBlocks.#STRIDE)
        let offset = 0
        for (let row = 0; row < rows; row += 1) {
            const firstU = row * size
            const lastU = Math.min(firstU + size, nu - 1)
            for (let column = 0; column < columns; column += 1) {
                const firstV = column * size
                const lastV = Math.min(firstV + size, nv - 1)
                ExtremaGridBlocks.#writeCenter(points, nv, firstU, lastU, firstV, lastV, bounds, offset)
                ExtremaGridBlocks.#writeEdges(points, nv, nv, firstU, lastU - 1, firstV, lastV, bounds, offset, offset + 4)
                ExtremaGridBlocks.#writeEdges(points, nv, 1, firstU, lastU, firstV, lastV - 1, bounds, offset, offset + 12)
                offset += ExtremaGridBlocks.#STRIDE
            }
        }
        return { rows, columns, bounds }
    }

    /**
     * Writes the center of a block's bounding box and its squared half diagonal.
     * @param {Float64Array} points Packed node coordinates.
     * @param {number} nv Number of nodes per lattice row.
     * @param {number} firstU First node row.
     * @param {number} lastU Last node row, inclusive.
     * @param {number} firstV First node column.
     * @param {number} lastV Last node column, inclusive.
     * @param {Float64Array} bounds Block records.
     * @param {number} offset Start of this block's record.
     * @returns {void}
     */
    static #writeCenter(points, nv, firstU, lastU, firstV, lastV, bounds, offset) {
        let lowerX = Infinity
        let lowerY = Infinity
        let lowerZ = Infinity
        let upperX = -Infinity
        let upperY = -Infinity
        let upperZ = -Infinity
        for (let u = firstU; u <= lastU; u += 1) {
            let at = (u * nv + firstV) * 5 + 2
            for (let v = firstV; v <= lastV; v += 1) {
                const x = points[at]
                const y = points[at + 1]
                const z = points[at + 2]
                lowerX = Math.min(lowerX, x)
                lowerY = Math.min(lowerY, y)
                lowerZ = Math.min(lowerZ, z)
                upperX = Math.max(upperX, x)
                upperY = Math.max(upperY, y)
                upperZ = Math.max(upperZ, z)
                at += 5
            }
        }
        const halfX = 0.5 * (upperX - lowerX)
        const halfY = 0.5 * (upperY - lowerY)
        const halfZ = 0.5 * (upperZ - lowerZ)
        bounds[offset] = lowerX + halfX
        bounds[offset + 1] = lowerY + halfY
        bounds[offset + 2] = lowerZ + halfZ
        bounds[offset + 3] = halfX * halfX + halfY * halfY + halfZ * halfZ
    }

    /**
     * Writes the edge-vector interval and the two extreme offsets of one edge direction of a block.
     * @param {Float64Array} points Packed node coordinates.
     * @param {number} nv Number of nodes per lattice row.
     * @param {number} step Node index difference between an edge's endpoints.
     * @param {number} firstU First node row that starts an edge.
     * @param {number} lastU Last node row that starts an edge, inclusive.
     * @param {number} firstV First node column that starts an edge.
     * @param {number} lastV Last node column that starts an edge, inclusive.
     * @param {Float64Array} bounds Block records.
     * @param {number} center Start of this block's record, holding its center.
     * @param {number} offset Start of this direction's eight scalars.
     * @returns {void}
     */
    static #writeEdges(points, nv, step, firstU, lastU, firstV, lastV, bounds, center, offset) {
        const px = bounds[center]
        const py = bounds[center + 1]
        const pz = bounds[center + 2]
        let lowerX = Infinity
        let lowerY = Infinity
        let lowerZ = Infinity
        let upperX = -Infinity
        let upperY = -Infinity
        let upperZ = -Infinity
        let leastStart = Infinity
        let greatestEnd = -Infinity
        for (let u = firstU; u <= lastU; u += 1) {
            for (let v = firstV; v <= lastV; v += 1) {
                const a = (u * nv + v) * 5 + 2
                const b = a + step * 5
                const x = points[b] - points[a]
                const y = points[b + 1] - points[a + 1]
                const z = points[b + 2] - points[a + 2]
                lowerX = Math.min(lowerX, x)
                lowerY = Math.min(lowerY, y)
                lowerZ = Math.min(lowerZ, z)
                upperX = Math.max(upperX, x)
                upperY = Math.max(upperY, y)
                upperZ = Math.max(upperZ, z)
                const start = (points[a] - px) * x + (points[a + 1] - py) * y + (points[a + 2] - pz) * z
                const end = (points[b] - px) * x + (points[b + 1] - py) * y + (points[b + 2] - pz) * z
                leastStart = Math.min(leastStart, start)
                greatestEnd = Math.max(greatestEnd, end)
            }
        }
        bounds[offset] = 0.5 * (lowerX + upperX)
        bounds[offset + 1] = 0.5 * (lowerY + upperY)
        bounds[offset + 2] = 0.5 * (lowerZ + upperZ)
        bounds[offset + 3] = 0.5 * (upperX - lowerX)
        bounds[offset + 4] = 0.5 * (upperY - lowerY)
        bounds[offset + 5] = 0.5 * (upperZ - lowerZ)
        bounds[offset + 6] = leastStart
        bounds[offset + 7] = greatestEnd
    }

    /**
     * Classifies every block for one target.
     * @param {import('./types.mjs').ExtremaGridBlockBounds} blocks Bounds of an ordinary grid, all of whose chords
     * exceed the difference tolerance.
     * @param {number[]} target Cartesian projection target. A target that is not finite leaves all blocks active.
     * @param {number} nv Number of nodes per lattice row.
     * @param {Int32Array} corners Receives per block the node offset from a face's lower vertex to the corner that owns
     * the face, or {@link ExtremaGridBlocks.ACTIVE}.
     * @returns {void}
     */
    static classify(blocks, target, nv, corners) {
        const { bounds } = blocks
        const tx = target[0]
        const ty = target[1]
        const tz = target[2]
        const margin = ExtremaGridBlocks.#MARGIN
        const count = blocks.rows * blocks.columns
        for (let block = 0, at = 0; block < count; block += 1, at += 20) {
            const x = tx - bounds[at]
            const y = ty - bounds[at + 1]
            const z = tz - bounds[at + 2]
            const ax = Math.abs(x)
            const ay = Math.abs(y)
            const az = Math.abs(z)
            const scale = x * x + y * y + z * z + bounds[at + 3]
            // Grid edge parameter calculation takes the interior branch for Infinity - Infinity.
            // A rounded box center P can lie up to the full diagonal 2r from a node A. Thus
            // |T-A|² <= (|T-P| + 2r)² <= 5 (|T-P|² + r²). Reserve the next power of two for rounding.
            if (!(scale <= Number.MAX_VALUE / 8)) {
                corners[block] = ExtremaGridBlocks.ACTIVE
                continue
            }
            const limit = margin * scale
            let corner = ExtremaGridBlocks.ACTIVE
            let middle = x * bounds[at + 4] + y * bounds[at + 5] + z * bounds[at + 6]
            let spread = ax * bounds[at + 7] + ay * bounds[at + 8] + az * bounds[at + 9]
            // (T-A).(B-A) = (T-P).(B-A) - (A-P).(B-A), and likewise for the second endpoint.
            if (middle + spread - bounds[at + 10] < -limit) {
                corner = 0
            } else if (middle - spread - bounds[at + 11] > limit) {
                corner = nv
            }
            if (corner >= 0) {
                middle = x * bounds[at + 12] + y * bounds[at + 13] + z * bounds[at + 14]
                spread = ax * bounds[at + 15] + ay * bounds[at + 16] + az * bounds[at + 17]
                if (middle - spread - bounds[at + 19] > limit) {
                    corner += 1
                } else if (!(middle + spread - bounds[at + 18] < -limit)) {
                    corner = ExtremaGridBlocks.ACTIVE
                }
            }
            corners[block] = corner
        }
    }
}

const CACHE_BYTE_LIMIT = 64 * 1024 * 1024
let activeCache = null

/**
 * Owns bounded surface distance search grid storage during one synchronous import or mesh job.
 * Geometry retains this point lattice between Perform calls. Descriptor reconstruction
 * must not rebuild identical point-independent nodes for each short-lived JS evaluation scope.
 * @template T
 * @param {function(): T} operation Synchronous mesh operation.
 * @returns {T} Operation result.
 */
export function withExtremaWorkspaceCache(operation) {
    if (activeCache) {
        return operation()
    }
    const cache = {
        entries: new Map(),
        projectionSources: new WeakMap(),
        derivedSupports: new WeakMap(),
        latticeKeys: new WeakMap(),
        scratch: null,
        countedScratch: null,
        bytes: 0
    }
    cache.geometryKeys = new ExactOperationGeometryKeys({
        /**
         * Computes get for extrema workspace cache.
         * @param {unknown} key Key used by the operation.
         * @returns {unknown} Value produced by the current operation.
         */
        get: (key) => readRetainedValue(cache, key),
        /**
         * Computes set for extrema workspace cache.
         * @param {unknown} key Key used by the operation.
         * @param {unknown} value Input value to evaluate or validate.
         * @param {unknown} bytes Bytes used by the operation.
         * @returns {void}
         */
        set: (key, value, bytes) => retainValue(cache, key, value, bytes)
    })
    activeCache = cache
    try {
        return operation()
    } finally {
        activeCache = null
    }
}

/**
 * Associates a newly converted working surface with its private STEP transfer for this operation.
 * The working adaptor and its mutable span history remain local to the caller.
 * @param {object} source Original surface in document units.
 * @param {object} working Fresh surface descriptor in working units.
 * @returns {object} The original working descriptor.
 */
export function registerProjectionSurface(source, working) {
    if (activeCache && StepMeshingScope.getUnobservedGeometryState(source)) {
        activeCache.projectionSources.set(working, source)
    }
    return working
}

/**
 * Records that an operation-owned working support is a pure conversion of an unobserved STEP support.
 * The conversion identity names every input besides the source, so equal sources and identities give
 * equal working control nets and equal surface distance search lattices. Grid keys can then name the source's
 * retained support token and the identity instead of encoding the converted net a second time.
 * @param {object} source Original surface in document units.
 * @param {object} working Frozen working copy built from `source` alone by the named conversion.
 * @param {string} conversion Complete conversion identity, including every scale factor.
 * @returns {object} The working descriptor.
 */
export function registerDerivedProjectionSupport(source, working, conversion) {
    if (activeCache && working !== source && StepMeshingScope.getUnobservedGeometryState(source)) {
        activeCache.derivedSupports.set(working, { source, conversion })
    }
    return working
}

/**
 * Locates the private STEP support that produced a working projection surface in this import.
 * @param {object} working Transferred support in working units.
 * @returns {object|null} Source descriptor, or null for foreign or diagnostically exposed geometry.
 */
export function unobservedProjectionSource(working) {
    const source = activeCache?.projectionSources.get(working)
    return source && StepMeshingScope.getUnobservedGeometryState(source) ? source : null
}

/**
 * Retains the independent point projection result for an exact support, target and precision.
 * Point-to-surface projection runs point-to-surface extrema for the supplied point. Seeded projection from the previous UV
 * still runs its local Newton search before reaching this independent fallback.
 * @param {object} surface Working surface, including its axis placement and basis curve.
 * @param {number[]} point Target XYZ in the same working coordinates.
 * @param {number} precision Effective projection precision in working units.
 * @param {() => number[]|null} project Computes the ordinary UV or null if projection fails.
 * @returns {number[]|null} Independent UV coordinates or the ordinary failure result.
 */
export function resolveUnseededProjection(surface, point, precision, project) {
    const source = unobservedProjectionSource(surface)
    if (!source) {
        return project()
    }
    // The complete working descriptor distinguishes scaled supports and any local trim overrides.
    const key = createExactDataTupleKey('surface projection', surface, point, precision)
    if (key === null) {
        return project()
    }
    const retained = readRetainedValue(activeCache, key)
    if (retained) {
        return retained.slice()
    }
    const uv = project()
    if (uv && StepMeshingScope.getUnobservedGeometryState(source)) {
        retainValue(activeCache, key, uv.slice(), key.length * 2 + 128)
    }
    return uv
}

/**
 * Reuses a grid only when the complete support and both parameter arrays match exactly.
 * Workspaces own numeric storage, retain no source descriptors, and refresh all target-dependent
 * state before use. SurfaceExtremaGrid.collectSeeds supplies independent scratch for nested use.
 * @param {object} surface Surface descriptor.
 * @param {number[]} uParameters Exact U lattice.
 * @param {number[]} vParameters Exact V lattice.
 * @param {function(): import('./types.mjs').ExtremaWorkspace} build Evaluates the lattice once on a cache miss.
 * @returns {import('./types.mjs').ExtremaWorkspace} Grid workspace owned by this synchronous operation.
 */
export function resolveExtremaWorkspace(surface, uParameters, vParameters, build) {
    if (!activeCache) {
        return build()
    }
    // Surface distance search retains its support between Perform calls. Converted
    // STEP supports are immutable in this scope; foreign surfaces still receive
    // a fresh exact encoding on every call, including hidden fields and -0.
    const support = resolveSupportToken(activeCache, surface)
    const initialization = StepMeshingScope.surfacePolynomialState(surface)?.extremaParameters
    // Surface distance search initialization owns these read-only axes across Perform calls. Keep the
    // encoding of each initialization's pair. Each call still validates the support, looks
    // up the workspace in the bounded cache and runs the target-dependent surface search grid construction probes.
    const usesOwnedAxes = initialization && initialization.parameters[0] === uParameters && initialization.parameters[1] === vParameters
    const retainedKey = usesOwnedAxes ? activeCache.latticeKeys.get(initialization) : undefined
    let key
    if (retainedKey !== undefined && retainedKey.support === support) {
        key = retainedKey.key
    } else {
        key = createExactDataTupleKey(support, uParameters, vParameters)
        if (usesOwnedAxes && (typeof support === 'number' || typeof support === 'string') && key !== null) {
            activeCache.latticeKeys.set(initialization, { support, key })
        }
    }
    if (key === null) {
        return build()
    }
    const cached = readRetainedValue(activeCache, key)
    if (cached) {
        return cached
    }
    const workspace = build()
    // The block table belongs to this lattice, while its per-target classifications live in scratch.
    let bytes = key.length * 2 + countArrayBytes(workspace) + (workspace.blocks?.bounds?.byteLength ?? 0)
    // Consecutive supports of one grid shape share their scratch storage; charge it to the first of them.
    if (workspace.scratch && workspace.scratch !== activeCache.countedScratch) {
        bytes += countArrayBytes(workspace.scratch)
        activeCache.countedScratch = workspace.scratch
    }
    retainValue(activeCache, key, workspace, bytes)
    return workspace
}

/**
 * Shares the target-dependent storage of consecutive grids with equal shape inside one operation.
 * Outside an operation every grid owns its storage, so nothing outlives the import.
 * @param {number} nu Number of U lattice parameters.
 * @param {number} nv Number of V lattice parameters.
 * @param {(nu: number, nv: number) => import('./types.mjs').ExtremaScratch} create Allocates storage for one grid shape.
 * @returns {import('./types.mjs').ExtremaScratch} Storage of this shape. It may be `busy` while another grid is scanned.
 */
export function resolveExtremaScratch(nu, nv, create) {
    if (!activeCache) {
        return create(nu, nv)
    }
    const retained = activeCache.scratch
    if (retained !== null && retained.nu === nu && retained.nv === nv) {
        return retained
    }
    activeCache.scratch = create(nu, nv)
    return activeCache.scratch
}

/**
 * Sums the numeric storage directly owned by one grid record.
 * @param {object} record Grid workspace or scratch record.
 * @returns {number} Bytes of its typed arrays.
 * @private
 */
function countArrayBytes(record) {
    return Object.values(record).reduce((total, value) => total + (ArrayBuffer.isView(value) ? value.byteLength : 0), 0)
}

/**
 * Resolves the exact identity of a grid support. A registered working conversion of a support that is
 * still unobserved is named by its conversion and the source's token: the source's canonical encoding is
 * shared with the pcurve cache, while encoding the converted net would repeat the whole inspection. A
 * string can never equal the numeric token or the flagged array of an ordinary support.
 * @param {object} cache Operation storage.
 * @param {object} surface Working surface.
 * @returns {number|string|unknown[]} Support token for the grid key.
 * @private
 */
function resolveSupportToken(cache, surface) {
    const derived = cache.derivedSupports.get(surface)
    if (derived !== undefined && StepMeshingScope.getUnobservedGeometryState(derived.source)) {
        const source = cache.geometryKeys.resolve(derived.source, true)
        if (typeof source === 'number') {
            return derived.conversion + '#' + source
        }
    }
    return cache.geometryKeys.resolve(surface, true)
}

/**
 * Reads and promotes one workspace or exact support token from the shared byte budget.
 * @param {object} cache Operation storage.
 * @param {string} key Exact key.
 * @returns {unknown} Retained value, or undefined.
 * @private
 */
function readRetainedValue(cache, key) {
    const entry = cache.entries.get(key)
    if (!entry) {
        return undefined
    }
    cache.entries.delete(key)
    cache.entries.set(key, entry)
    return entry.value
}

/**
 * Retains a grid or canonical support encoding without exceeding the operation budget.
 * @param {object} cache Operation storage.
 * @param {string} key Exact key.
 * @param {unknown} value Internal immutable support token or reusable workspace.
 * @param {number} bytes Estimated retained storage.
 * @returns {void}
 * @private
 */
function retainValue(cache, key, value, bytes) {
    if (bytes > CACHE_BYTE_LIMIT) {
        return
    }
    const previous = cache.entries.get(key)
    if (previous) {
        cache.bytes -= previous.bytes
        cache.entries.delete(key)
    }
    while (cache.bytes + bytes > CACHE_BYTE_LIMIT && cache.entries.size > 0) {
        const oldestKey = cache.entries.keys().next().value
        cache.bytes -= cache.entries.get(oldestKey).bytes
        cache.entries.delete(oldestKey)
    }
    cache.entries.set(key, { value, bytes })
    cache.bytes += bytes
}
