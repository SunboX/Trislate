import { BsplineKnotInsertion } from '../../../curves/bspline-knots.mjs'
import { BsplineSurfacePolynomial } from './surface-evaluation-polynomials.mjs'
import { BsplineBasis, FixedBsplineParameterCache } from './basis-evaluation.mjs'

// U and V of resolveSurfaceCacheSpans for the validity test, which reads them from storage.
// The test converts its parameter only through arithmetic and Math.abs, exactly the ToNumber of a
// Float64Array store, so every primitive coordinate keeps its result.
const argumentParameters = new Float64Array(2)

/**
 * Applies surface patch validity check before rebuilding both axis spans.
 * Subtracting span start before checking the distance to the next knot can round
 * differently from knot span lookup's direct knot subtraction. Reuse is therefore
 * observable at repeated knots even when both polynomial pieces are continuous.
 * A fresh search receives the original coordinates, whose finite-number check
 * rejects a coordinate that is not a number.
 * @param {object} surface Complete spline descriptor.
 * @param {number} u Normalized U parameter.
 * @param {number} v Normalized V parameter.
 * @param {number[]|null} previous Last adaptor-owned span pair.
 * @returns {number[]} Retained or freshly located U/V spans.
 */
export function resolveSurfaceCacheSpans(surface, u, v, previous) {
    if (previous) {
        argumentParameters[0] = u
        argumentParameters[1] = v
        if (
            isValid(surface.uKnotVector, surface.uDegree, surface.uPeriodic, argumentParameters, 0, previous[0]) &&
            isValid(surface.vKnotVector, surface.vDegree, surface.vPeriodic, argumentParameters, 1, previous[1])
        ) {
            return previous
        }
    }
    return [
        BsplineSurfacePolynomial.locateCacheSpan(surface.uKnotVector, surface.uDegree, u),
        BsplineSurfacePolynomial.locateCacheSpan(surface.vKnotVector, surface.vDegree, v)
    ]
}

/**
 * Runs {@link resolveSurfaceCacheSpans} on numeric U and V read from packed storage.
 * Hot evaluators keep their normalized parameters in a Float64Array; reading them here
 * instead of receiving them as arguments keeps both doubles unboxed when this call is
 * not inlined. The validity tests and span searches are the same statements.
 * @param {object} surface Complete spline descriptor.
 * @param {Float64Array} parameters Storage holding the normalized U at index 0 and V at index 1.
 * @param {number[]|null} previous Last adaptor-owned span pair.
 * @returns {number[]} Retained or freshly located U/V spans.
 */
export function resolveSurfaceCacheSpansAt(surface, parameters, previous) {
    if (
        previous &&
        isValid(surface.uKnotVector, surface.uDegree, surface.uPeriodic, parameters, 0, previous[0]) &&
        isValid(surface.vKnotVector, surface.vDegree, surface.vPeriodic, parameters, 1, previous[1])
    ) {
        return previous
    }
    return [
        BsplineSurfacePolynomial.locateCacheSpanAt(surface.uKnotVector, surface.uDegree, parameters, 0),
        BsplineSurfacePolynomial.locateCacheSpanAt(surface.vKnotVector, surface.vDegree, parameters, 1)
    ]
}

/**
 * Ports curve span validity check, including its first/final-span extension.
 * The parameter is read from storage, so it never crosses this call as a boxed double when
 * the compiler's inlining budget leaves the second axis test as a call.
 * @param {number[]} knots Expanded axis knots.
 * @param {number} degree Polynomial degree.
 * @param {boolean} periodic Whether periodic normalization applies.
 * @param {Float64Array} parameters Storage holding the requested axis parameter.
 * @param {number} index Index of the requested axis parameter inside `parameters`.
 * @param {number|null} span Last cache span.
 * @returns {boolean} Whether the previous span remains valid for this parameter.
 */
function isValid(knots, degree, periodic, parameters, index, span) {
    if (span == null) {
        return false
    }
    let parameter = parameters[index]
    const first = degree
    const last = knots.length - degree - 2
    const lower = knots[first]
    const upper = knots[last + 1]
    if (periodic) {
        parameter = normalizeCacheAxisParameter(parameter, lower, upper)
    }
    const delta = parameter - knots[span]
    const length = knots[span + 1] - knots[span]
    // The first and final polynomial pieces also cover extrapolation
    // outside the natural range at their respective ends.
    if ((delta < 0 && span !== first) || (delta >= length && span !== last)) {
        return false
    }
    if (span === last) {
        return true
    }
    // BsplineKnotInsertion.exceedsKnotEpsilon(gap, parameter, upper), written out: once the caller's
    // inlining budget is spent, that call would receive three boxed doubles. The relative bound decides
    // almost every query; only a gap within it reaches the exact local floating-point spacing.
    const gap = Math.abs(delta - length)
    const magnitude = Math.min(Math.abs(parameter), Math.abs(upper))
    return gap > Math.max(Number.MIN_VALUE, magnitude * Number.EPSILON) || gap > BsplineKnotInsertion.knotComparisonEpsilon(magnitude)
}

/**
 * Applies periodic curve parameter wrapping using the flat knot sequence's natural bounds.
 * @param {number} parameter Requested U or V value before periodic normalization.
 * @param {number} lower First knot of the natural interval.
 * @param {number} upper Last knot of the natural interval.
 * @returns {number} Equivalent parameter in the natural interval, with in-range endpoints kept as supplied.
 */
export function normalizeCacheAxisParameter(parameter, lower, upper) {
    const period = upper - lower
    if (parameter < lower) {
        return parameter + period * (Math.trunc((lower - parameter) / period) + 1)
    }
    if (parameter > upper) {
        return parameter - period * (Math.trunc((parameter - upper) / period) + 1)
    }
    return parameter
}

const DEFAULT_BASIS_ENTRY_LIMIT = 4096
const DEFAULT_POLYNOMIAL_ENTRY_LIMIT = 256
const DEFAULT_ISO_PROJECTION_ENTRY_LIMIT = 16384
const NEGATIVE_ZERO_POINT_PROJECTION_KEY = Symbol('negative-zero-point-projection-key')
const activeBsplineSurfaceEvaluationContexts = new WeakMap()

/**
 * Retains bounded evaluator data for B-spline surfaces used repeatedly in one synchronous operation.
 */
export class BsplineSurfaceEvaluationContext {
    #surfaceEntries
    #basisEntryLimit
    #polynomialEntryLimit
    #isoProjectionEntryLimit

    /**
     * Creates one operation-scoped evaluation context.
     *
     * @param {{basisEntryLimit?: number, polynomialEntryLimit?: number, isoProjectionEntryLimit?: number}} options Cache limits.
     */
    constructor({
        basisEntryLimit = DEFAULT_BASIS_ENTRY_LIMIT,
        polynomialEntryLimit = DEFAULT_POLYNOMIAL_ENTRY_LIMIT,
        isoProjectionEntryLimit = DEFAULT_ISO_PROJECTION_ENTRY_LIMIT
    } = {}) {
        this.#surfaceEntries = new WeakMap()
        this.#basisEntryLimit = BsplineSurfaceEvaluationContext.#normalizeEntryLimit(basisEntryLimit, DEFAULT_BASIS_ENTRY_LIMIT)
        this.#polynomialEntryLimit = BsplineSurfaceEvaluationContext.#normalizeEntryLimit(polynomialEntryLimit, DEFAULT_POLYNOMIAL_ENTRY_LIMIT)
        this.#isoProjectionEntryLimit = BsplineSurfaceEvaluationContext.#normalizeEntryLimit(isoProjectionEntryLimit, DEFAULT_ISO_PROJECTION_ENTRY_LIMIT)
    }

    /**
     * Resolves cached state dedicated to one surface identity.
     *
     * @param {object} surface B-spline surface descriptor.
     * @returns {BsplineSurfaceEvaluationEntry} Surface-local evaluation state.
     */
    resolveSurface(surface) {
        let entry = this.#surfaceEntries.get(surface)
        if (!entry) {
            entry = new BsplineSurfaceEvaluationEntry(
                surface,
                this.#basisEntryLimit,
                this.#polynomialEntryLimit,
                this.#isoProjectionEntryLimit
            )
            this.#surfaceEntries.set(surface, entry)
        }
        return entry
    }

    /**
     * Normalizes a bounded cache entry limit.
     *
     * @param {number} value Requested limit.
     * @param {number} fallback Default limit.
     * @returns {number} Positive integer limit.
     */
    static #normalizeEntryLimit(value, fallback) {
        return Math.max(1, Math.floor(Number(value) || fallback))
    }
}

/**
 * Holds exact-parameter and span-local data for one B-spline surface.
 */
class BsplineSurfaceEvaluationEntry {
    #surface
    #adaptorSpans = null
    #basisEntryLimit
    #basisCaches
    #basisEvaluationWorkspaces
    #derivativeCaches
    #derivativeSumWorkspaces
    #activeControlIndices
    #activeControlBlocks
    #activeControlBlockCount
    #activeControlBlockLimit
    #lastActiveControlUSpan
    #lastActiveControlVSpan
    #lastActiveControlBlock
    #pointProjectionEntries
    #pointProjectionEntryCount
    #pointProjectionEntryLimit
    #pointProjectionCoarseGrid
    #extremaLattice
    #isoProjectionEntries
    #isoProjectionEntryCount
    #isoProjectionEntryLimit
    #isoSampleEntries
    #isoSampleEntryCount
    #isoSampleEntryLimit
    #polynomialEntries
    #polynomialEntryCount
    #polynomialEntryLimit

    /**
     * Creates surface-local bounded caches.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number} basisEntryLimit Maximum exact-parameter entries per basis cache.
     * @param {number} polynomialEntryLimit Maximum span-pair polynomial entries.
     * @param {number} isoProjectionEntryLimit Maximum exact iso projection entries.
     */
    constructor(surface, basisEntryLimit, polynomialEntryLimit, isoProjectionEntryLimit) {
        this.#surface = surface
        this.#basisEntryLimit = basisEntryLimit
        this.#basisCaches = {
            u: new FixedBsplineParameterCache(basisEntryLimit),
            v: new FixedBsplineParameterCache(basisEntryLimit)
        }
        this.#basisEvaluationWorkspaces = {
            u: null,
            v: null
        }
        this.#derivativeCaches = {
            u: new Map(),
            v: new Map()
        }
        this.#derivativeSumWorkspaces = new Array(9)
        this.#activeControlIndices = {
            u: new Map(),
            v: new Map()
        }
        this.#activeControlBlocks = new Map()
        this.#activeControlBlockCount = 0
        this.#activeControlBlockLimit = polynomialEntryLimit
        this.#lastActiveControlUSpan = undefined
        this.#lastActiveControlVSpan = undefined
        this.#lastActiveControlBlock = undefined
        this.#pointProjectionEntries = new Map()
        this.#pointProjectionEntryCount = 0
        this.#pointProjectionEntryLimit = basisEntryLimit
        this.#pointProjectionCoarseGrid = null
        this.#extremaLattice = null
        this.#isoProjectionEntries = new Map()
        this.#isoProjectionEntryCount = 0
        this.#isoProjectionEntryLimit = isoProjectionEntryLimit
        this.#isoSampleEntries = [new Map(), new Map()]
        this.#isoSampleEntryCount = 0
        this.#isoSampleEntryLimit = polynomialEntryLimit
        this.#polynomialEntries = new Map()
        this.#polynomialEntryCount = 0
        this.#polynomialEntryLimit = polynomialEntryLimit
    }

    /**
     * Resolves the exact-parameter basis cache for one surface axis.
     *
     * @param {'u'|'v'} axis Surface parameter axis.
     * @returns {FixedBsplineParameterCache} Mutable bounded basis cache.
     */
    resolveBasisCache(axis) {
        return this.#basisCaches[axis]
    }

    /**
     * Resolves reusable basis-evaluation scratch storage for one surface axis.
     *
     * @param {'u'|'v'} axis Surface parameter axis.
     * @returns {object} Stable degree-fixed workspace owned by this surface entry.
     */
    resolveBasisEvaluationWorkspace(axis) {
        let workspace = this.#basisEvaluationWorkspaces[axis]
        if (!workspace) {
            const degree = axis === 'u' ? this.#surface.uDegree : this.#surface.vDegree
            workspace = BsplineBasis.createBasisEvaluationWorkspace(degree)
            this.#basisEvaluationWorkspaces[axis] = workspace
        }
        return workspace
    }

    /**
     * Resolves the exact-parameter derivative cache for one axis and order.
     *
     * @param {'u'|'v'} axis Surface parameter axis.
     * @param {number} derivativeOrder Highest derivative order.
     * @returns {FixedBsplineParameterCache} Mutable bounded derivative cache.
     */
    resolveDerivativeCache(axis, derivativeOrder) {
        const derivativeCaches = this.#derivativeCaches[axis]
        let cache = derivativeCaches.get(derivativeOrder)
        if (!cache) {
            cache = new FixedBsplineParameterCache(this.#basisEntryLimit)
            derivativeCaches.set(derivativeOrder, cache)
        }
        return cache
    }

    /**
     * Resolves zeroed derivative accumulation scratch for one bounded order pair.
     *
     * @param {number} uDerivativeOrder Highest U derivative order from zero through two.
     * @param {number} vDerivativeOrder Highest V derivative order from zero through two.
     * @returns {number[]} Stable zeroed scalar accumulation storage.
     */
    resolveDerivativeSumWorkspace(uDerivativeOrder, vDerivativeOrder) {
        const uOrder = Math.max(0, Math.min(2, Math.floor(Number(uDerivativeOrder) || 0)))
        const vOrder = Math.max(0, Math.min(2, Math.floor(Number(vDerivativeOrder) || 0)))
        const workspaceIndex = uOrder * 3 + vOrder
        const workspaceLength = (uOrder + 1) * (vOrder + 1) * 4
        let workspace = this.#derivativeSumWorkspaces[workspaceIndex]
        if (!workspace) {
            workspace = new Array(workspaceLength)
            this.#derivativeSumWorkspaces[workspaceIndex] = workspace
        }
        workspace.fill(0)
        return workspace
    }

    /**
     * Resolves the active control-point indices for one knot span.
     *
     * @param {'u'|'v'} axis Surface parameter axis.
     * @param {number} span Knot span index.
     * @returns {number[]} Stable active control-point index array.
     */
    resolveActiveControlIndices(axis, span) {
        const spanEntries = this.#activeControlIndices[axis]
        let indexes = spanEntries.get(span)
        if (indexes) {
            return indexes
        }

        const degree = axis === 'u' ? this.#surface.uDegree : this.#surface.vDegree
        const controlPointCount = axis === 'u' ? this.#surface.controlPoints.length : (this.#surface.controlPoints[0]?.length ?? 0)
        const periodic = axis === 'u' ? this.#surface.uPeriodic : this.#surface.vPeriodic
        indexes = new Array(degree + 1)
        for (let offset = 0; offset <= degree; offset += 1) {
            const index = span - degree + offset
            indexes[offset] = periodic ? ((index % controlPointCount) + controlPointCount) % controlPointCount : index
        }
        spanEntries.set(span, indexes)
        return indexes
    }

    /**
     * Resolves one immutable numeric control block in U-outer/V-inner order.
     *
     * @param {number} uSpan U knot span index.
     * @param {number} vSpan V knot span index.
     * @returns {{complete: boolean, values: number[], weights: number[]|null, valid: Uint8Array}} Compiled active control block.
     */
    resolveActiveControlBlock(uSpan, vSpan) {
        if (uSpan === this.#lastActiveControlUSpan && vSpan === this.#lastActiveControlVSpan) {
            return this.#lastActiveControlBlock
        }

        let vEntries = this.#activeControlBlocks.get(uSpan)
        const cachedBlock = vEntries?.get(vSpan)
        if (cachedBlock) {
            this.#lastActiveControlUSpan = uSpan
            this.#lastActiveControlVSpan = vSpan
            this.#lastActiveControlBlock = cachedBlock
            return cachedBlock
        }

        if (this.#activeControlBlockCount >= this.#activeControlBlockLimit) {
            this.clearActiveControlBlocks()
            vEntries = undefined
        }

        const uIndices = this.resolveActiveControlIndices('u', uSpan)
        const vIndices = this.resolveActiveControlIndices('v', vSpan)
        const controlCount = uIndices.length * vIndices.length
        const values = new Array(controlCount * 3)
        const weights = this.#surface.weights ? new Array(controlCount) : null
        const valid = new Uint8Array(controlCount)
        let complete = true
        let controlIndex = 0
        for (const rowIndex of uIndices) {
            const row = this.#surface.controlPoints[rowIndex]
            const weightRow = this.#surface.weights?.[rowIndex]
            for (const columnIndex of vIndices) {
                const point = row?.[columnIndex]
                if (point) {
                    const valueOffset = controlIndex * 3
                    values[valueOffset] = point[0]
                    values[valueOffset + 1] = point[1]
                    values[valueOffset + 2] = point[2]
                    valid[controlIndex] = 1
                } else {
                    complete = false
                }
                if (weights) {
                    // `?? 1` with a number tested first, which keeps a double from a holey weight row raw.
                    const storedWeight = weightRow?.[columnIndex]
                    weights[controlIndex] = typeof storedWeight === 'number' ? storedWeight : (storedWeight ?? 1)
                }
                controlIndex += 1
            }
        }

        const block = { complete, values, weights, valid }
        if (!vEntries) {
            vEntries = new Map()
            this.#activeControlBlocks.set(uSpan, vEntries)
        }
        vEntries.set(vSpan, block)
        this.#activeControlBlockCount += 1
        this.#lastActiveControlUSpan = uSpan
        this.#lastActiveControlVSpan = vSpan
        this.#lastActiveControlBlock = block
        return block
    }

    /**
     * Clears every compiled active control block.
     *
     * @returns {void}
     */
    clearActiveControlBlocks() {
        this.#activeControlBlocks.clear()
        this.#activeControlBlockCount = 0
        this.#lastActiveControlUSpan = undefined
        this.#lastActiveControlVSpan = undefined
        this.#lastActiveControlBlock = undefined
    }

    /**
     * Returns one cached projection for an exact finite 3D point.
     *
     * @param {number[]} point Exact 3D point.
     * @returns {number[]|undefined} Context-owned UV coordinates when cached.
     */
    getPointProjection(point) {
        const xKey = BsplineSurfaceEvaluationEntry.#resolvePointProjectionCoordinateKey(point?.[0])
        const yKey = BsplineSurfaceEvaluationEntry.#resolvePointProjectionCoordinateKey(point?.[1])
        const zKey = BsplineSurfaceEvaluationEntry.#resolvePointProjectionCoordinateKey(point?.[2])
        if (xKey === undefined || yKey === undefined || zKey === undefined) {
            return undefined
        }
        return this.#pointProjectionEntries.get(xKey)?.get(yKey)?.get(zKey)
    }

    /**
     * Stores one owned projection for an exact finite 3D point.
     *
     * @param {number[]} point Exact 3D point.
     * @param {number[]} uv Projected UV coordinates.
     * @returns {void}
     */
    setPointProjection(point, uv) {
        const xKey = BsplineSurfaceEvaluationEntry.#resolvePointProjectionCoordinateKey(point?.[0])
        const yKey = BsplineSurfaceEvaluationEntry.#resolvePointProjectionCoordinateKey(point?.[1])
        const zKey = BsplineSurfaceEvaluationEntry.#resolvePointProjectionCoordinateKey(point?.[2])
        if (xKey === undefined || yKey === undefined || zKey === undefined) {
            return
        }

        let yEntries = this.#pointProjectionEntries.get(xKey)
        let zEntries = yEntries?.get(yKey)
        if (zEntries?.has(zKey)) {
            zEntries.set(zKey, uv.slice(0, 2))
            return
        }
        if (this.#pointProjectionEntryCount >= this.#pointProjectionEntryLimit) {
            this.clearPointProjections()
            yEntries = undefined
            zEntries = undefined
        }
        if (!yEntries) {
            yEntries = new Map()
            this.#pointProjectionEntries.set(xKey, yEntries)
        }
        if (!zEntries) {
            zEntries = new Map()
            yEntries.set(yKey, zEntries)
        }
        zEntries.set(zKey, uv.slice(0, 2))
        this.#pointProjectionEntryCount += 1
    }

    /**
     * Returns the number of exact point projections retained by this entry.
     *
     * @returns {number} Projection entry count.
     */
    get pointProjectionCacheSize() {
        return this.#pointProjectionEntryCount
    }

    /**
     * Clears all exact point projections.
     *
     * @returns {void}
     */
    clearPointProjections() {
        this.#pointProjectionEntries.clear()
        this.#pointProjectionEntryCount = 0
    }

    /**
     * Resolves the last exact rectangular coarse grid evaluated in this operation scope.
     *
     * Every default nearest-point solve on one surface starts from the same parameter lattice.
     * Keeping that read-only lattice result avoids reevaluating every surface grid point for each
     * distinct 3D boundary sample while leaving the later point-dependent refinement unchanged.
     *
     * @template T
     * @param {number} uStart Exact U lower bound.
     * @param {number} uEnd Exact U upper bound.
     * @param {number} uSampleCount U interval count.
     * @param {number} vStart Exact V lower bound.
     * @param {number} vEnd Exact V upper bound.
     * @param {number} vSampleCount V interval count.
     * @param {() => T} buildGrid Builds the grid on a cache miss.
     * @returns {T} Scope-owned read-only grid result.
     */
    resolvePointProjectionCoarseGrid(uStart, uEnd, uSampleCount, vStart, vEnd, vSampleCount, buildGrid) {
        const cached = this.#pointProjectionCoarseGrid
        if (
            cached &&
            Object.is(cached.uStart, uStart) &&
            Object.is(cached.uEnd, uEnd) &&
            cached.uSampleCount === uSampleCount &&
            Object.is(cached.vStart, vStart) &&
            Object.is(cached.vEnd, vEnd) &&
            cached.vSampleCount === vSampleCount
        ) {
            return cached.grid
        }

        const grid = buildGrid()
        this.#pointProjectionCoarseGrid = {
            uStart,
            uEnd,
            uSampleCount,
            vStart,
            vEnd,
            vSampleCount,
            grid
        }
        return grid
    }

    /**
     * Resolves the latest matching point-independent extrema lattice in this operation.
     *
     * Point projection evaluates the same surface parameter lattice for every distinct 3D
     * target. Only target distances, edge interpolation, face ownership, and root refinement vary.
     * Surface coordinates stay unchanged; an internal workspace may additionally
     * retain scratch buffers whose target-dependent values are refreshed per solve.
     *
     * @template T
     * @param {number[]} uParameters Exact ordered U parameters.
     * @param {number[]} vParameters Exact ordered V parameters.
     * @param {() => T} buildLattice Builds the surface-point lattice on a cache miss.
     * @returns {T} Scope-owned surface grid and optional reusable scratch.
     */
    resolveExtremaLattice(uParameters, vParameters, buildLattice) {
        const cached = this.#extremaLattice
        if (
            cached &&
            BsplineSurfaceEvaluationEntry.#areExactParameterSequencesEqual(cached.uParameters, uParameters) &&
            BsplineSurfaceEvaluationEntry.#areExactParameterSequencesEqual(cached.vParameters, vParameters)
        ) {
            return cached.lattice
        }

        const lattice = buildLattice()
        this.#extremaLattice = {
            uParameters: uParameters.slice(),
            vParameters: vParameters.slice(),
            lattice
        }
        return lattice
    }

    /**
     * Returns one cached exact iso-line projection.
     *
     * @param {number[]} point Exact projected 3D point.
     * @param {0|1} fixedAxis Fixed surface axis.
     * @param {0|1} boundarySide Lower or upper domain boundary.
     * @param {number} precision Resolved projection precision.
     * @param {boolean} extendBounds Whether ordered variable bounds may be extended.
     * @returns {{uv: number[], distance: number}|undefined} Owned projection result when cached.
     */
    getBoundaryIsoProjection(point, fixedAxis, boundarySide, precision, extendBounds) {
        const xKey = BsplineSurfaceEvaluationEntry.#resolvePointProjectionCoordinateKey(point?.[0])
        const yKey = BsplineSurfaceEvaluationEntry.#resolvePointProjectionCoordinateKey(point?.[1])
        const zKey = BsplineSurfaceEvaluationEntry.#resolvePointProjectionCoordinateKey(point?.[2])
        const precisionKey = BsplineSurfaceEvaluationEntry.#resolvePointProjectionCoordinateKey(precision)
        if (
            xKey === undefined ||
            yKey === undefined ||
            zKey === undefined ||
            precisionKey === undefined ||
            (fixedAxis !== 0 && fixedAxis !== 1) ||
            (boundarySide !== 0 && boundarySide !== 1)
        ) {
            return undefined
        }

        const branchIndex = fixedAxis * 4 + boundarySide * 2 + (extendBounds ? 1 : 0)
        const branches = this.#isoProjectionEntries.get(xKey)?.get(yKey)?.get(zKey)
        const entry = branches?.[branchIndex].get(precisionKey)
        return entry ? { uv: entry.uv.slice(0, 2), distance: entry.distance } : undefined
    }

    /**
     * Stores one owned exact iso-line projection.
     *
     * @param {number[]} point Exact projected 3D point.
     * @param {0|1} fixedAxis Fixed surface axis.
     * @param {0|1} boundarySide Lower or upper domain boundary.
     * @param {number} precision Resolved projection precision.
     * @param {boolean} extendBounds Whether ordered variable bounds may be extended.
     * @param {{uv: number[], distance: number}} result Exact projection result.
     * @returns {void}
     */
    setBoundaryIsoProjection(point, fixedAxis, boundarySide, precision, extendBounds, result) {
        const xKey = BsplineSurfaceEvaluationEntry.#resolvePointProjectionCoordinateKey(point?.[0])
        const yKey = BsplineSurfaceEvaluationEntry.#resolvePointProjectionCoordinateKey(point?.[1])
        const zKey = BsplineSurfaceEvaluationEntry.#resolvePointProjectionCoordinateKey(point?.[2])
        const precisionKey = BsplineSurfaceEvaluationEntry.#resolvePointProjectionCoordinateKey(precision)
        if (
            xKey === undefined ||
            yKey === undefined ||
            zKey === undefined ||
            precisionKey === undefined ||
            (fixedAxis !== 0 && fixedAxis !== 1) ||
            (boundarySide !== 0 && boundarySide !== 1) ||
            !Array.isArray(result?.uv)
        ) {
            return
        }

        const branchIndex = fixedAxis * 4 + boundarySide * 2 + (extendBounds ? 1 : 0)
        let yEntries = this.#isoProjectionEntries.get(xKey)
        let zEntries = yEntries?.get(yKey)
        let branches = zEntries?.get(zKey)
        if (branches?.[branchIndex].has(precisionKey)) {
            branches[branchIndex].set(precisionKey, { uv: result.uv.slice(0, 2), distance: result.distance })
            return
        }

        if (this.#isoProjectionEntryCount >= this.#isoProjectionEntryLimit) {
            this.clearIsoProjections()
            yEntries = undefined
            zEntries = undefined
            branches = undefined
        }
        if (!yEntries) {
            yEntries = new Map()
            this.#isoProjectionEntries.set(xKey, yEntries)
        }
        if (!zEntries) {
            zEntries = new Map()
            yEntries.set(yKey, zEntries)
        }
        if (!branches) {
            branches = [new Map(), new Map(), new Map(), new Map(), new Map(), new Map(), new Map(), new Map()]
            zEntries.set(zKey, branches)
        }
        branches[branchIndex].set(precisionKey, { uv: result.uv.slice(0, 2), distance: result.distance })
        this.#isoProjectionEntryCount += 1
    }

    /**
     * Clears every exact iso-line projection.
     *
     * @returns {void}
     */
    clearIsoProjections() {
        this.#isoProjectionEntries.clear()
        this.#isoProjectionEntryCount = 0
    }

    /**
     * Returns the context-owned coarse samples for one exact fixed iso parameter.
     *
     * Each fixed parameter retains the latest precision for both bounds-extension branches.
     * The returned batch is internal read-only evaluator state.
     *
     * @param {0|1} fixedAxis Fixed surface axis.
     * @param {number} fixedValue Exact fixed surface parameter.
     * @param {number} precision Resolved projection precision.
     * @param {boolean} extendBounds Whether ordered variable bounds may be extended.
     * @returns {object|undefined} Stable context-owned sample batch when cached.
     */
    getIsoSampleBatch(fixedAxis, fixedValue, precision, extendBounds) {
        const fixedValueKey = BsplineSurfaceEvaluationEntry.#resolvePointProjectionCoordinateKey(fixedValue)
        const precisionKey = BsplineSurfaceEvaluationEntry.#resolvePointProjectionCoordinateKey(precision)
        if (fixedValueKey === undefined || precisionKey === undefined || (fixedAxis !== 0 && fixedAxis !== 1)) {
            return undefined
        }

        const entry = this.#isoSampleEntries[fixedAxis].get(fixedValueKey)?.[extendBounds ? 1 : 0]
        return entry?.precisionKey === precisionKey ? entry.batch : undefined
    }

    /**
     * Stores the context-owned coarse samples for one exact fixed iso parameter.
     *
     * @param {0|1} fixedAxis Fixed surface axis.
     * @param {number} fixedValue Exact fixed surface parameter.
     * @param {number} precision Resolved projection precision.
     * @param {boolean} extendBounds Whether ordered variable bounds may be extended.
     * @param {object} batch Prepared fixed state, curve, parameter bounds, and evaluated points.
     * @returns {void}
     */
    setIsoSampleBatch(fixedAxis, fixedValue, precision, extendBounds, batch) {
        const fixedValueKey = BsplineSurfaceEvaluationEntry.#resolvePointProjectionCoordinateKey(fixedValue)
        const precisionKey = BsplineSurfaceEvaluationEntry.#resolvePointProjectionCoordinateKey(precision)
        if (fixedValueKey === undefined || precisionKey === undefined || (fixedAxis !== 0 && fixedAxis !== 1) || !batch) {
            return
        }

        let branches = this.#isoSampleEntries[fixedAxis].get(fixedValueKey)
        if (!branches) {
            if (this.#isoSampleEntryCount >= this.#isoSampleEntryLimit) {
                this.clearIsoSampleBatches()
            }
            branches = [undefined, undefined]
            this.#isoSampleEntries[fixedAxis].set(fixedValueKey, branches)
            this.#isoSampleEntryCount += 1
        }
        branches[extendBounds ? 1 : 0] = { precisionKey, batch }
    }

    /**
     * Clears all prepared iso-line coarse batches.
     *
     * @returns {void}
     */
    clearIsoSampleBatches() {
        this.#isoSampleEntries[0].clear()
        this.#isoSampleEntries[1].clear()
        this.#isoSampleEntryCount = 0
    }

    /**
     * Resolves the last scalar adaptor span pair using cache validity.
     * @param {number} u Normalized U parameter.
     * @param {number} v Normalized V parameter.
     * @returns {number[]} Reused or rebuilt knot spans.
     */
    resolveAdaptorSpans(u, v) {
        this.#adaptorSpans = resolveSurfaceCacheSpans(this.#surface, u, v, this.#adaptorSpans)
        return this.#adaptorSpans
    }

    /**
     * Advances the same span history as {@link BsplineSurfaceEvaluationEntry#resolveAdaptorSpans}
     * for U and V read from packed storage, so neither double crosses the call boxed.
     * @param {Float64Array} parameters Normalized U at index 0 and V at index 1.
     * @returns {number[]} Reused or rebuilt knot spans.
     */
    resolveAdaptorSpansAt(parameters) {
        this.#adaptorSpans = resolveSurfaceCacheSpansAt(this.#surface, parameters, this.#adaptorSpans)
        return this.#adaptorSpans
    }

    /**
     * Reuses the point-to-surface distance extrema initialization of one private, immutable STEP support.
     * The initial tangent probe may retain its incoming span at a knot. Matching the selected
     * first spans makes the rest of the boundary-iso evaluation sequence deterministic.
     * Restore its final spans on a hit so the following surface evaluator call sees
     * exactly the same side of each knot as it would after ordinary initialization.
     * @param {{extremaParameters?: import('../extrema/types.mjs').ExtremaParameterState}} owner Private working support storage.
     * @param {number[][]} bounds Exact U/V ranges of this initialization, including any extensions.
     * @param {number[]} firstUv First boundary-iso probe normalized for the adaptor.
     * @param {() => number[][]} build Computes both lattice axes and advances this adaptor's span state.
     * @returns {number[][]} Ordered read-only U and V parameters owned by this support.
     */
    resolveExtremaParameters(owner, bounds, firstUv, build) {
        const spans = this.resolveAdaptorSpans(firstUv[0], firstUv[1])
        const entry = owner.extremaParameters
        const [uMin, uMax] = bounds[0]
        const [vMin, vMax] = bounds[1]
        if (
            entry && Object.is(entry.uMin, uMin) && Object.is(entry.uMax, uMax) &&
            Object.is(entry.vMin, vMin) && Object.is(entry.vMax, vMax) &&
            entry.first[0] === spans[0] && entry.first[1] === spans[1]
        ) {
            this.#adaptorSpans = entry.last
            return entry.parameters
        }
        const parameters = build()
        owner.extremaParameters = { uMin, uMax, vMin, vMax, first: spans, last: this.#adaptorSpans, parameters }
        return parameters
    }

    /**
     * Reads polynomial coefficients without changing the scalar adaptor span.
     * @param {number} uSpan U knot span index.
     * @param {number} vSpan V knot span index.
     * @returns {object|undefined} Prepared span entry.
     */
    getPolynomialEntry(uSpan, vSpan) {
        return this.#polynomialEntries.get(uSpan)?.get(vSpan)
    }

    /**
     * Stores one prepared polynomial entry for an exact span pair.
     *
     * @param {number} uSpan U knot span index.
     * @param {number} vSpan V knot span index.
     * @param {object} entry Prepared span entry.
     * @returns {void}
     */
    setPolynomialEntry(uSpan, vSpan, entry) {
        let vEntries = this.#polynomialEntries.get(uSpan)
        if (vEntries?.has(vSpan)) {
            vEntries.set(vSpan, entry)
            return
        }

        if (this.#polynomialEntryCount >= this.#polynomialEntryLimit) {
            this.clearPolynomialEntries()
            vEntries = undefined
        }
        if (!vEntries) {
            vEntries = new Map()
            this.#polynomialEntries.set(uSpan, vEntries)
        }
        vEntries.set(vSpan, entry)
        this.#polynomialEntryCount += 1
    }

    /**
     * Clears every prepared polynomial span-pair entry.
     *
     * @returns {void}
     */
    clearPolynomialEntries() {
        this.#polynomialEntries.clear()
        this.#polynomialEntryCount = 0
    }

    /**
     * Reports whether two parameter sequences have identical values, including signed zero.
     *
     * @param {number[]} first First parameter sequence.
     * @param {number[]} second Second parameter sequence.
     * @returns {boolean} Whether both sequences match exactly.
     * @private
     */
    static #areExactParameterSequencesEqual(first, second) {
        if (!Array.isArray(first) || !Array.isArray(second) || first.length !== second.length) {
            return false
        }
        for (let index = 0; index < first.length; index += 1) {
            if (!Object.is(first[index], second[index])) {
                return false
            }
        }
        return true
    }

    /**
     * Resolves one exact numeric map key without merging signed zero.
     *
     * @param {number} value Point coordinate.
     * @returns {number|symbol|undefined} Exact map key, or undefined for non-finite input.
     * @private
     */
    static #resolvePointProjectionCoordinateKey(value) {
        if (!Number.isFinite(value)) {
            return undefined
        }
        return Object.is(value, -0) ? NEGATIVE_ZERO_POINT_PROJECTION_KEY : value
    }
}

/**
 * Runs one synchronous callback with an operation-scoped B-spline evaluation context.
 *
 * @template T
 * @param {object} surface B-spline surface descriptor.
 * @param {(context: BsplineSurfaceEvaluationContext) => T} callback Synchronous operation.
 * @returns {T} Callback result.
 */
export function withBsplineSurfaceEvaluationContext(surface, callback) {
    const activeContext = activeBsplineSurfaceEvaluationContexts.get(surface)
    if (activeContext) {
        return callback(activeContext)
    }

    const context = new BsplineSurfaceEvaluationContext()
    activeBsplineSurfaceEvaluationContexts.set(surface, context)
    try {
        return callback(context)
    } finally {
        activeBsplineSurfaceEvaluationContexts.delete(surface)
    }
}

/**
 * Resolves an explicitly supplied or currently active surface evaluation context.
 *
 * @param {object} surface B-spline surface descriptor.
 * @param {{evaluationContext?: BsplineSurfaceEvaluationContext}} options Evaluation options.
 * @returns {BsplineSurfaceEvaluationContext|null} Available context, or null outside a scope.
 */
export function resolveBsplineSurfaceEvaluationContext(surface, options = {}) {
    return options?.evaluationContext ?? activeBsplineSurfaceEvaluationContexts.get(surface) ?? null
}
