import { createExactDataTupleKey } from '../../../../runtime/exact-data-key.mjs'
import { ExactOperationGeometryKeys } from '../../analytic/exact-operation-geometry-keys.mjs'
import { StepMeshingScope } from '../../../transfer/private-step-meshing-scope.mjs'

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
