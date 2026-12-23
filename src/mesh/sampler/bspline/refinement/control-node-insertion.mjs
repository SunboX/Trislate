import { TriangleRefinement, UvPairMap } from '../../triangulation/triangle-refinement.mjs'
import { ReplayInteriorInsertion } from '../polygons/interior-insertion.mjs'
import { ScaledConstraintTriangulation } from './scaled-constrained-triangulation.mjs'
import { BsplineRefinementCandidates } from './candidate-collection.mjs'
import { BsplinePrecontrol } from './precontrol-and-scale.mjs'
import { BsplineRangeScale } from './range-scale.mjs'
import { createUvPointLookup } from '../../geometry/uv-point-lookup.mjs'
import { resolveDelaunayInsertionOrder, readInteriorNodeEvaluationOrigins } from '../polygons/sample.mjs'

/**
 * Collects the 12-decimal UV keys of exactly those nodes whose key can equal a candidate's key.
 *
 * `TriangleRefinement.trimmedUvKey` prints each coordinate with toFixed(12). Below 1e21 that picks the
 * multiple of 1e-12 nearest to the value, so two values with the same printed coordinate lie within
 * 1e-12 of each other; from 1e21 on toFixed prints the shortest round-trip string, which only equal
 * values share. A node can therefore share a candidate's key only when each of its coordinates lies
 * within 1e-12 of that candidate's coordinate. The filter scales coordinates by 2^20, which is exact, so
 * two such coordinates fall in the same or adjacent cells of width 2^-20 (about 9.5e-7); a bitmap marks
 * every candidate cell together with both neighbours. Only nodes in a marked U cell and a marked V cell
 * are formatted. Hashing cells into the bitmap can only add nodes, never drop one, and exact string
 * equality stays authoritative, so `has` answers every candidate key as on the keys of all nodes.
 * The cell width derives only from toFixed(12)'s bin width; it changes no meshing tolerance.
 */
export class CandidateUvKeys {
    // Power-of-two cell scale: multiplying by it is exact for every finite double that does not overflow.
    static #SCALE = 2 ** 20
    // Bitmap slots per coordinate; a power of two so the slot is the cell modulo the slot count.
    static #SLOTS = 2 ** 16
    static #uCells = new Uint8Array(CandidateUvKeys.#SLOTS / 8)
    static #vCells = new Uint8Array(CandidateUvKeys.#SLOTS / 8)

    /**
     * Collects active node keys that can equal a candidate's existing 12-decimal UV key.
     * Nodes are active when they belong to the frontier prefix or a live triangle.
     * @param {number[][]} positions Existing insertion-space UVs.
     * @param {number} boundaryCount Always-active frontier prefix.
     * @param {number[]} indices Live triangle connectivity.
     * @param {number[][]} candidates UVs whose membership will be queried.
     * @param {function(number[]): string} [keyOf=TriangleRefinement.trimmedUvKey] Key formatter; a caller may pass one
     * that returns cached strings, as long as it returns the same `trimmedUvKey` value for every UV.
     * @returns {Set<string>} Relevant active UV keys.
     */
    static active(positions, boundaryCount, indices, candidates, keyOf = TriangleRefinement.trimmedUvKey) {
        const keys = new Set()
        if (candidates.length === 0) {
            return keys
        }
        const filtered = CandidateUvKeys.#mark(candidates)
        // Interior nodes near a candidate are few; their activity is decided by one scan of the connectivity
        // instead of a set of every index. Pending nodes are flagged by node index, so the scan reads one typed
        // element per index; it ends once every pending node has been seen.
        let pending = null
        let pendingCount = 0
        for (let index = 0; index < positions.length; index += 1) {
            const uv = positions[index]
            if (filtered && !CandidateUvKeys.#marked(uv)) {
                continue
            }
            if (index < boundaryCount) {
                keys.add(keyOf(uv))
            } else {
                pending ??= new Uint8Array(positions.length)
                pending[index] = 1
                pendingCount += 1
            }
        }
        if (filtered) {
            CandidateUvKeys.#unmark(candidates)
        }
        for (let offset = 0; offset < indices.length && pendingCount !== 0; offset += 1) {
            const index = indices[offset]
            // Connectivity holds integral node indices; one outside the node range reads undefined and is skipped.
            if (pending[index] === 1) {
                keys.add(keyOf(positions[index]))
                pending[index] = 0
                pendingCount -= 1
            }
        }
        return keys
    }

    /**
     * Collects the keys of all nodes that can equal a candidate's 12-decimal UV key.
     * @param {number[][]} positions Node UVs.
     * @param {number[][]} candidates UVs whose membership will be queried.
     * @param {function(number[]): string} [keyOf=TriangleRefinement.trimmedUvKey] Key formatter with the contract of `active`.
     * @returns {Set<string>} Relevant node UV keys.
     */
    static all(positions, candidates, keyOf = TriangleRefinement.trimmedUvKey) {
        const keys = new Set()
        if (candidates.length === 0) {
            return keys
        }
        const filtered = CandidateUvKeys.#mark(candidates)
        for (let index = 0; index < positions.length; index += 1) {
            const uv = positions[index]
            if (!filtered || CandidateUvKeys.#marked(uv)) {
                keys.add(keyOf(uv))
            }
        }
        if (filtered) {
            CandidateUvKeys.#unmark(candidates)
        }
        return keys
    }

    /**
     * Marks the cells of every candidate and both neighbours of each.
     * @param {number[][]} candidates Candidate UVs.
     * @returns {boolean} Whether the bitmaps are valid; false leaves them clear and asks the caller to keep every node,
     * because a candidate coordinate is not finite or overflows when scaled.
     */
    static #mark(candidates) {
        for (const uv of candidates) {
            if (!CandidateUvKeys.#scalable(uv[0]) || !CandidateUvKeys.#scalable(uv[1])) {
                return false
            }
        }
        for (const uv of candidates) {
            CandidateUvKeys.#markCell(CandidateUvKeys.#uCells, Math.floor(uv[0] * CandidateUvKeys.#SCALE))
            CandidateUvKeys.#markCell(CandidateUvKeys.#vCells, Math.floor(uv[1] * CandidateUvKeys.#SCALE))
        }
        return true
    }

    /**
     * Clears both bitmaps after a marked collection.
     * @param {number[][]} candidates Candidate UVs passed to the matching #mark call.
     * @returns {void}
     */
    static #unmark(candidates) {
        if (candidates.length * 6 > CandidateUvKeys.#uCells.length) {
            CandidateUvKeys.#uCells.fill(0)
            CandidateUvKeys.#vCells.fill(0)
            return
        }
        for (const uv of candidates) {
            CandidateUvKeys.#clearCell(CandidateUvKeys.#uCells, Math.floor(uv[0] * CandidateUvKeys.#SCALE))
            CandidateUvKeys.#clearCell(CandidateUvKeys.#vCells, Math.floor(uv[1] * CandidateUvKeys.#SCALE))
        }
    }

    /**
     * Reports whether a node lies in a marked U cell and a marked V cell.
     * A NaN or infinite node coordinate has no slot and is not marked: it cannot print like a finite candidate.
     * @param {number[]} uv Node UV.
     * @returns {boolean} Whether the node may share a candidate key.
     */
    static #marked(uv) {
        return (
            CandidateUvKeys.#cellMarked(CandidateUvKeys.#uCells, Math.floor(uv[0] * CandidateUvKeys.#SCALE)) &&
            CandidateUvKeys.#cellMarked(CandidateUvKeys.#vCells, Math.floor(uv[1] * CandidateUvKeys.#SCALE))
        )
    }

    /**
     * Reports whether a candidate coordinate can be scaled into a finite cell.
     * @param {unknown} value Candidate coordinate.
     * @returns {boolean} Whether the value and its scaled value are finite numbers.
     */
    static #scalable(value) {
        return Number.isFinite(value) && Number.isFinite(value * CandidateUvKeys.#SCALE)
    }

    /**
     * Maps an integral cell to its bitmap slot.
     * @param {number} cell Integral cell index, possibly beyond the int32 range.
     * @returns {number} Slot in [0, #SLOTS), or NaN for a non-finite cell.
     */
    static #slot(cell) {
        // The remainder of an integral double by a power of two is exact.
        const slot = cell % CandidateUvKeys.#SLOTS
        return slot < 0 ? slot + CandidateUvKeys.#SLOTS : slot
    }

    /**
     * Sets the bits of a candidate cell and both neighbours.
     * @param {Uint8Array} cells Bitmap of one coordinate.
     * @param {number} cell Integral candidate cell.
     * @returns {void}
     */
    static #markCell(cells, cell) {
        for (let offset = -1; offset <= 1; offset += 1) {
            const slot = CandidateUvKeys.#slot(cell + offset) | 0
            cells[slot >>> 3] |= 1 << (slot & 7)
        }
    }

    /**
     * Clears the bytes holding the bits of a candidate cell and both neighbours.
     * @param {Uint8Array} cells Bitmap of one coordinate.
     * @param {number} cell Integral candidate cell.
     * @returns {void}
     */
    static #clearCell(cells, cell) {
        for (let offset = -1; offset <= 1; offset += 1) {
            cells[(CandidateUvKeys.#slot(cell + offset) | 0) >>> 3] = 0
        }
    }

    /**
     * Reads the bit of one node cell.
     * @param {Uint8Array} cells Bitmap of one coordinate.
     * @param {number} cell Integral node cell, or NaN or an infinity.
     * @returns {boolean} Whether the cell is marked; false for a non-finite cell.
     */
    static #cellMarked(cells, cell) {
        if (!Number.isFinite(cell)) {
            return false
        }
        const slot = CandidateUvKeys.#slot(cell) | 0
        return (cells[slot >>> 3] & (1 << (slot & 7))) !== 0
    }
}

/** Inserts B-spline control candidates and records the replay outcomes. */
export class ControlNodeInsertion {
    // First evaluation UV per node coordinate, rebuilt by each compacted insertion batch; see insertInteriorUvsIntoScaledTriangulation.
    /** @type {UvPairMap<number[]>} */
    static #evaluationUvsByNode = new UvPairMap()

    /**
     * Inserts one new control-node batch into the current ordered constrained triangulation.
     *
     * Deflection control keeps iterating on the current face mesh after each accepted control
     * batch. Replaying that insertion step directly avoids rebuilding a fresh triangulation whose
     * local diagonal choices already diverge from after the first pass.
     *
     * @param {number[][]} boundaryUvs Ordered boundary UV coordinates.
     * @param {{positions: number[][], scaledPositions?: number[][], computedScaledPositions?: number[][], predicateUsesRawUvs?: boolean, indices: number[], triangleOrders?: number[], replayState?: object, rangeScale: object|null}} triangulation Current ordered triangulation.
     * @param {number[][]} appendedInteriorUvs Newly accepted interior UV coordinates.
     * @param {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number}|null} rangeScale Ordered face-basis scale.
     * @param {'filtered'|'lawson'|'replay'} constraintMode Boundary-constraint replay strategy.
     * @param {{registeredNodeIndices?: number[], captureReplayNode?: function(object, object, boolean): void, consumeReplayState?: boolean, applyReplayFrontierAdjust?: boolean, forceReplayFrontierAdjust?: boolean, constraintEdges?: number[][]|null, constraintBoundaryEdges?: number[][]|null, constraintEdgeOrderMode?: 'stored'|'boundary', cleanupAtEnd?: boolean, interiorInsertionOrder?: 'source'|'sum', preserveReplayTriangleOrder?: boolean, collectReplayOutcomes?: boolean, collectReplayDetails?: boolean}} [options={}] Replay insertion options.
     * @returns {{positions: number[][], scaledPositions?: number[][], computedScaledPositions?: number[][], predicateUsesRawUvs?: boolean, indices: number[], triangleOrders?: number[], rangeScale: object|null, insertedUvs: number[][], replayOutcomes?: {pointIndex: number, uv: number[], outcome: string}[]}} Updated raw UVs, the solver positions and indices. A private graph still omits the source-scaled copy.
     * @internal
     */
    static insertInteriorUvsIntoScaledTriangulation(
        boundaryUvs,
        triangulation,
        appendedInteriorUvs,
        rangeScale,
        constraintMode,
        options = {}
    ) {
        if (appendedInteriorUvs.length === 0 && options?.forceReplayFrontierAdjust !== true) {
            return {
                ...triangulation,
                insertedUvs: []
            }
        }

        const predicateUsesRawUvs = triangulation?.predicateUsesRawUvs === true
        // The insertion reads only the length of its boundary list, and the raw-UV predicate never reads the
        // face-basis boundary, so that list is built only for the scaled predicate.
        const insertionBoundaryUvs = predicateUsesRawUvs
            ? boundaryUvs
            : rangeScale
              ? boundaryUvs.map((uv) => BsplineRangeScale.scaleUvToFaceBasis(uv, rangeScale))
              : boundaryUvs.map((uv) => uv.slice())
        // The insertion clones its base positions before appending to them, and this method only reads them
        // afterwards, so the current coordinates are passed without another copy. The same holds for the
        // index buffer and the element IDs, which the insertion reads or copies but never changes.
        const currentInsertionPositions = predicateUsesRawUvs
            ? (triangulation.computedScaledPositions ??
              triangulation.positions.map((uv) => BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, rangeScale)))
            : (triangulation.scaledPositions ?? triangulation.positions)
        const appendedInsertionUvs = predicateUsesRawUvs
            ? appendedInteriorUvs.map((uv) => BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, rangeScale))
            : appendedInteriorUvs.map((uv) => (rangeScale ? BsplineRangeScale.scaleUvToFaceBasis(uv, rangeScale) : uv.slice()))
        const updatedTriangulation = ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation(
            insertionBoundaryUvs,
            {
                positions: currentInsertionPositions,
                indices: triangulation.indices,
                triangleOrders: Array.isArray(triangulation.triangleOrders) ? triangulation.triangleOrders : undefined,
                replayState: triangulation.replayState
            },
            appendedInsertionUvs,
            {
                registeredNodeIndices: options?.registeredNodeIndices,
                captureReplayNode: options?.captureReplayNode,
                interiorInsertionOrder: options?.interiorInsertionOrder === 'source' ? 'source' : 'sum',
                constraintMode,
                geometryScale: predicateUsesRawUvs
                    ? null
                    : ScaledConstraintTriangulation.buildPredicateGeometryScale(rangeScale),
                applyReplayFrontierAdjust: options?.applyReplayFrontierAdjust,
                constraintEdges: options?.constraintEdges,
                constraintBoundaryEdges: options?.constraintBoundaryEdges,
                constraintEdgeOrderMode: options?.constraintEdgeOrderMode,
                cleanupAtEnd: options?.cleanupAtEnd,
                collectReplayOutcomes: options?.collectReplayOutcomes === true,
                collectReplayDetails: options?.collectReplayDetails === true,
                consumeReplayState: options?.consumeReplayState === true
            }
        )
        const orderedTriangulation =
            options?.preserveReplayTriangleOrder === true
                ? updatedTriangulation
                : ScaledConstraintTriangulation.orderTrianglesByInsertedVertexTier(updatedTriangulation, boundaryUvs.length)
        // An uncompacted mesh vertex index retains every allocation, including unused nodes.
        // Determine which IDs were inactive without formatting a second set of UV keys.
        const keepsAllocations =
            options?.cleanupAtEnd === false && currentInsertionPositions.length >= 3 && triangulation.indices.length >= 3
        let insertedUvs
        if (keepsAllocations && options.registeredNodeIndices) {
            const activeIndices = new Set(triangulation.indices)
            insertedUvs = []
            for (const [candidateIndex, nodeIndex] of options.registeredNodeIndices.entries()) {
                if (nodeIndex < boundaryUvs.length || activeIndices.has(nodeIndex)) {
                    continue
                }
                insertedUvs.push(appendedInteriorUvs[candidateIndex].slice())
                activeIndices.add(nodeIndex)
            }
        } else {
            // Only candidate keys are queried, so only nodes that can share one need a key. Each candidate key is
            // formatted once and shared by the node sets and the membership tests below.
            const candidateKeys = new CandidateKeyMemo(appendedInsertionUvs)
            const retainedScaledUvKeys = keepsAllocations
                ? null
                : CandidateUvKeys.all(updatedTriangulation.positions, appendedInsertionUvs, candidateKeys.keyOf)
            const baseScaledUvKeys = CandidateUvKeys.active(
                currentInsertionPositions,
                boundaryUvs.length,
                triangulation.indices,
                appendedInsertionUvs,
                candidateKeys.keyOf
            )
            insertedUvs = appendedInteriorUvs
                .filter((unusedUv, index) => {
                    const key = candidateKeys.at(index)
                    return (retainedScaledUvKeys === null || retainedScaledUvKeys.has(key)) && !baseScaledUvKeys.has(key)
                })
                .map((uv) => uv.slice())
        }
        // A compacting insertion returns a fresh list of fresh coordinate copies, referenced by no graph, cache or
        // registry. Adopt those coordinates directly. An uncompacted list is the allocation
        // registry itself, which the evaluation-origin table and the circle selector may still reference.
        const ownsCompactedPositions = options?.cleanupAtEnd !== false
        const rawPositions = predicateUsesRawUvs
            ? orderedTriangulation.positions.map((uv) => BsplineRangeScale.unscaleUvFromOrderedFaceBasis(uv, rangeScale))
            : rangeScale
              ? orderedTriangulation.positions.map((uv) => BsplineRangeScale.unscaleUvFromFaceBasis(uv, rangeScale))
              : orderedTriangulation.positions.map((uv) => uv.slice())
        // The point map belongs to registration, before normalized UV storage. Retain
        // the first evaluated coordinate when Delaunay vertex insertion retries an existing node ID.
        const origins = readInteriorNodeEvaluationOrigins(orderedTriangulation.positions)
        let nodeEvaluationUvs
        if (origins) {
            // Uncompacted replay retains allocation order. Registration already
            // resolved duplicate keys; reuse its numeric provenance instead of
            // building another coordinate-string map on every control batch.
            nodeEvaluationUvs = origins.map((origin) =>
                (origin < currentInsertionPositions.length
                    ? (triangulation.nodeEvaluationUvs?.[origin] ?? triangulation.positions[origin])
                    : appendedInteriorUvs[origin - currentInsertionPositions.length]
                ).slice()
            )
        } else {
            // Keyed like the former `${u},${v}` strings without formatting them; the first coordinate wins.
            // The map is reused across batches and nothing below calls back into this method.
            const evaluationUvsByNode = ControlNodeInsertion.#evaluationUvsByNode
            evaluationUvsByNode.clear()
            for (let index = 0; index < currentInsertionPositions.length; index += 1) {
                const uv = currentInsertionPositions[index]
                evaluationUvsByNode.setIfAbsent(uv[0], uv[1], triangulation.nodeEvaluationUvs?.[index] ?? triangulation.positions[index])
            }
            for (let index = 0; index < appendedInsertionUvs.length; index += 1) {
                const uv = appendedInsertionUvs[index]
                evaluationUvsByNode.setIfAbsent(uv[0], uv[1], appendedInteriorUvs[index])
            }
            nodeEvaluationUvs = orderedTriangulation.positions.map((uv, index) =>
                (evaluationUvsByNode.get(uv[0], uv[1]) ?? rawPositions[index]).slice()
            )
            evaluationUvsByNode.clear()
        }

        return {
            positions: rawPositions,
            nodeEvaluationUvs,
            scaledPositions:
                predicateUsesRawUvs && rangeScale
                    ? triangulation.scaledPositions
                        ? rawPositions.map((uv) => BsplineRangeScale.scaleUvToFaceBasis(uv, rangeScale))
                        : undefined
                    : orderedTriangulation.positions.map((uv) => uv.slice()),
            computedScaledPositions: rangeScale
                ? predicateUsesRawUvs
                    ? ownsCompactedPositions
                        ? orderedTriangulation.positions
                        : orderedTriangulation.positions.map((uv) => uv.slice())
                    : rawPositions.map((uv) => BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, rangeScale))
                : undefined,
            // The insertion returns a fresh index buffer and fresh element IDs that nothing else references.
            indices: orderedTriangulation.indices,
            triangleOrders: Array.isArray(orderedTriangulation.triangleOrders) ? orderedTriangulation.triangleOrders : undefined,
            replayState: orderedTriangulation.replayState,
            predicateUsesRawUvs,
            rangeScale,
            insertedUvs,
            ...(Array.isArray(updatedTriangulation.replayOutcomes)
                ? {
                      replayOutcomes: updatedTriangulation.replayOutcomes.map((entry) => ({
                          ...entry,
                          uv: predicateUsesRawUvs
                              ? BsplineRangeScale.unscaleUvFromOrderedFaceBasis(entry.uv, rangeScale)
                              : !rangeScale
                                ? entry.uv.slice()
                                : BsplineRangeScale.unscaleUvFromFaceBasis(entry.uv, rangeScale)
                      }))
                  }
                : {}),
            ...(Array.isArray(updatedTriangulation.preFrontierAdjustIndices)
                ? { preFrontierAdjustIndices: updatedTriangulation.preFrontierAdjustIndices.slice() }
                : {})
        }
    }

    /**
     * Selects distinct new coordinates for refinement without a face mesh vertex index.
     *
     * @param {number[][]} candidates Generated control candidates in traversal order.
     * @param {number} budget Maximum number of distinct candidates to retain.
     * @param {number[][]} activeUvs UV coordinates already present in the live triangulation.
     * @param {number[][]} registeredUvs Persistent ordered vertex registry.
     * @param {{rangeU?: number[], rangeV?: number[]}|null} rangeScale Active range-splitter scale.
     * @param {function(number[], number[]): void|null} [registerNodePosition=null] Retains first XYZ while evaluating every registration.
     * @param {import('./types.mjs').ControlUvLookupCache|null} [lookupCache=null] Point lookup retained by the caller across its
     * control passes. The caller appends to `registeredUvs` only through this method while it holds the cache. Without a cache,
     * or when its tolerances or registry length no longer match, the lookup is rebuilt from `registeredUvs`.
     * @returns {number[][]} Distinct registered coordinates to hand to live triangulation.
     * @internal
     */
    static retainNewControlUvs(candidates, budget, activeUvs, registeredUvs, rangeScale, registerNodePosition = null, lookupCache = null) {
        // The former `${Number(u)},${Number(v)}` keys, compared without formatting them. Like the former
        // `map`, the loop skips holes of a sparse list.
        const activeList = activeUvs ?? []
        const activeKeys = new UvPairMap(activeList.length)
        for (let index = 0; index < activeList.length; index += 1) {
            if (index in activeList) {
                const uv = activeList[index]
                activeKeys.setIfAbsent(Number(uv?.[0]), Number(uv?.[1]), true)
            }
        }
        const selected = []
        const rangeU = rangeScale?.rangeU ?? [0, 1]
        const rangeV = rangeScale?.rangeV ?? [0, 1]
        const toleranceU = Math.max(Math.abs(Number(rangeU[1]) - Number(rangeU[0])) * 1e-7, 1e-12)
        const toleranceV = Math.max(Math.abs(Number(rangeV[1]) - Number(rangeV[0])) * 1e-7, 1e-12)
        const lookup = ControlNodeInsertion.#resolveRegistryLookup(registeredUvs, toleranceU, toleranceV, lookupCache)
        for (const candidate of candidates ?? []) {
            if (selected.length >= budget) {
                break
            }

            const registeredUv = ControlNodeInsertion.#registerControlUv(candidate, registeredUvs, toleranceU, toleranceV, lookup)
            registerNodePosition?.(candidate, registeredUv)
            if (!activeKeys.setIfAbsent(Number(registeredUv?.[0]), Number(registeredUv?.[1]), true)) {
                continue
            }

            selected.push(registeredUv)
        }
        if (lookupCache) {
            lookupCache.count = registeredUvs.length
        }
        return selected
    }

    /**
     * Returns a point lookup that indexes exactly the current registry entries.
     *
     * The lookup only narrows the candidates of the nearest-within-tolerance search in #registerControlUv,
     * whose winner does not depend on visit order. A lookup kept from an earlier pass indexes the same entries as a
     * fresh one when the registry has grown only through #registerControlUv, which adds every appended
     * entry, and the inspector radii are unchanged. The cache records the registry, its length and both radii; any
     * mismatch rebuilds the lookup.
     * @param {number[][]} registeredUvs Persistent ordered vertex registry.
     * @param {number} toleranceU U inspector radius of this pass.
     * @param {number} toleranceV V inspector radius of this pass.
     * @param {import('./types.mjs').ControlUvLookupCache|null} lookupCache Caller-owned cache, updated in place.
     * @returns {{add: function(number): void, visit: function(number[], function(number): boolean): boolean}} Registry lookup.
     */
    static #resolveRegistryLookup(registeredUvs, toleranceU, toleranceV, lookupCache) {
        if (
            lookupCache?.lookup &&
            lookupCache.registry === registeredUvs &&
            lookupCache.count === registeredUvs.length &&
            Object.is(lookupCache.toleranceU, toleranceU) &&
            Object.is(lookupCache.toleranceV, toleranceV)
        ) {
            return lookupCache.lookup
        }
        const lookup = createUvPointLookup(registeredUvs, toleranceU, toleranceV)
        if (lookupCache) {
            lookupCache.lookup = lookup
            lookupCache.registry = registeredUvs
            lookupCache.toleranceU = toleranceU
            lookupCache.toleranceV = toleranceV
            lookupCache.count = registeredUvs.length
        }
        return lookup
    }

    /**
     * Applies the free-vertex insertion gate for one control-candidate batch.
     *
     * Deflection control still inserts generated control vertices through
     * retriangulation around inserted vertices, so candidates that fall too close to the
     * current non-free frontier are skipped even after the deflection walk has already generated them.
     * Replaying that gate sequentially closes the remaining pure-shoulder gap without broadening the
     * rejection rule beyond the active constrained mesh.
     *
     * @param {number[][]} boundaryUvs Ordered polygon boundary UV coordinates.
     * @param {{positions: number[][], scaledPositions?: number[][], computedScaledPositions?: number[][], predicateUsesRawUvs?: boolean, indices: number[], rangeScale: object|null}} triangulation Current ordered triangulation.
     * @param {number[][]} candidateUvs Ordered control candidates selected from the current iteration.
     * @param {{uv: number[], source: string, iteration: number, outcome: string}[]} decisionEntries Recorded control-node decisions.
     * @param {number} iteration Active control iteration number.
     * @param {'filtered'|'lawson'|'replay'} constraintMode Boundary-constraint replay strategy.
     * @param {number} [frontierEdgeSkipDistanceFactor] Boundary-edge proximity factor for the free-vertex gate.
     * @param {'sum'|'source'} [controlCandidateOrdering='sum'] Ordering used by the control replay gate.
     * @param {{useStoredTriangleOrientation?: boolean, edgeStrictStoredContainment?: boolean, candidateSource?: string}|null} [classificationOptions=null] Containment options.
     * @param {number[][]|null} [constraintEdges=null] Explicit boundary-link seed order.
     * @param {'stored'|'boundary'} [constraintEdgeOrderMode='stored'] Interpretation of explicit constraint-edge directions.
     * @returns {number[][]} Control candidates that survive the ordered replay gate.
     * @internal
     */
    static retainControlReplayCandidates(
        boundaryUvs,
        triangulation,
        candidateUvs,
        decisionEntries,
        iteration,
        constraintMode,
        frontierEdgeSkipDistanceFactor,
        controlCandidateOrdering = 'sum',
        classificationOptions = null,
        constraintEdges = null,
        constraintEdgeOrderMode = 'stored'
    ) {
        if (candidateUvs.length === 0) {
            return []
        }

        const rangeScale = triangulation.rangeScale ?? null
        // Constraint keys use original vertex IDs. Scaling leaves those IDs and their order unchanged.
        const boundaryEdgeKeys = BsplineRefinementCandidates.buildBoundaryEdgeKeys(boundaryUvs.length, constraintEdges)
        const retainedCandidates = []
        let currentTriangulation = triangulation

        const orderedCandidateUvs = candidateUvs.map((uv, index) => ({
            uv,
            scaledUv: rangeScale ? BsplineRangeScale.scaleUvToFaceBasis(uv, rangeScale) : uv.slice(),
            computedScaledUv: rangeScale ? BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, rangeScale) : uv.slice(),
            index
        }))
        if (controlCandidateOrdering !== 'source') {
            const heapOrder = resolveDelaunayInsertionOrder(
                orderedCandidateUvs.map((entry) => entry.scaledUv),
                0,
                'sum'
            )
            const orderBySourceIndex = new Map(heapOrder.map((sourceIndex, orderIndex) => [sourceIndex, orderIndex]))
            orderedCandidateUvs.sort((left, right) => orderBySourceIndex.get(left.index) - orderBySourceIndex.get(right.index))
        }

        for (const { uv: candidateUv, computedScaledUv: scaledCandidate } of orderedCandidateUvs) {
            const candidateSource = ControlNodeInsertion.#resolveRecordedControlCandidateSource(decisionEntries, candidateUv, iteration)
            const replayClassificationOptions = candidateSource
                ? {
                      ...(classificationOptions ?? {}),
                      candidateSource,
                      candidateUv
                  }
                : classificationOptions
            const outcome = BsplinePrecontrol.resolvePreControlReplayDecision(
                currentTriangulation,
                scaledCandidate,
                boundaryEdgeKeys,
                frontierEdgeSkipDistanceFactor,
                replayClassificationOptions
            )
            const debugControlReplay =
                typeof process !== 'undefined' &&
                process?.env?.DEBUG_CONTROL_REPLAY_UV === candidateUv.map((value) => Number(value.toFixed(6))).join(',')
            if (debugControlReplay) {
                console.error(
                    'DEBUG_CONTROL_REPLAY_GATE',
                    JSON.stringify({
                        candidateUv,
                        outcome,
                        positions: currentTriangulation.positions,
                        indices: currentTriangulation.indices
                    })
                )
            }
            if (outcome !== 'inserted') {
                ControlNodeInsertion.#updateRecordedControlDecisionOutcome(decisionEntries, candidateUv, iteration, outcome)
                continue
            }

            const insertedTriangulation = ControlNodeInsertion.insertInteriorUvsIntoScaledTriangulation(
                boundaryUvs,
                currentTriangulation,
                [candidateUv],
                rangeScale,
                constraintMode,
                {
                    constraintEdges,
                    constraintEdgeOrderMode,
                    // This probe mutates a clone of the already frontier-adjusted live mesh in the
                    // same way as Delaunay vertex insertion. Boundary construction is not repeated for
                    // each control candidate; doing so can delete an otherwise accepted new vertex.
                    applyReplayFrontierAdjust: false,
                    collectReplayOutcomes: debugControlReplay,
                    collectReplayDetails: debugControlReplay
                }
            )
            if (debugControlReplay) {
                console.error(
                    'DEBUG_CONTROL_REPLAY_MUTATION',
                    JSON.stringify({
                        replayOutcomes: insertedTriangulation.replayOutcomes,
                        insertedUvs: insertedTriangulation.insertedUvs,
                        positionCount: insertedTriangulation.positions.length,
                        triangleCount: insertedTriangulation.indices.length / 3
                    })
                )
            }
            if (insertedTriangulation.insertedUvs.length === 0) {
                if (debugControlReplay) {
                    console.error('DEBUG_CONTROL_REPLAY_INSERTION', JSON.stringify({ candidateUv, outcome: 'skipped_no_triangle' }))
                }
                ControlNodeInsertion.#updateRecordedControlDecisionOutcome(decisionEntries, candidateUv, iteration, 'skipped_no_triangle')
                continue
            }

            if (debugControlReplay) {
                console.error('DEBUG_CONTROL_REPLAY_INSERTION', JSON.stringify({ candidateUv, outcome: 'inserted' }))
            }

            retainedCandidates.push(candidateUv.slice())
            currentTriangulation = insertedTriangulation
        }

        return retainedCandidates
    }

    /**
     * Updates one previously generated control-node decision when ordered replay rejects the node.
     *
     * Candidate generation records the first accepted source as `inserted` before the sequential replay
     * gate runs. When the later ordered insertion walk skips that candidate on the frontier, the
     * recorded decision needs to be rewritten so the JS decision trace stays aligned with the solver
     * control replay.
     *
     * @param {{uv: number[], source: string, iteration: number, outcome: string}[]} decisionEntries Recorded control-node decisions.
     * @param {number[]} uv Candidate UV coordinate.
     * @param {number} iteration Active control iteration number.
     * @param {'skipped_frontier'|'skipped_no_triangle'|'inserted'} outcome Replay outcome.
     * @returns {void}
     * @private
     */
    static #updateRecordedControlDecisionOutcome(decisionEntries, uv, iteration, outcome) {
        if (!Array.isArray(decisionEntries) || outcome === 'inserted') {
            return
        }

        const key = TriangleRefinement.trimmedUvKey(uv)
        for (let index = decisionEntries.length - 1; index >= 0; index -= 1) {
            const entry = decisionEntries[index]
            if (entry.iteration !== iteration || entry.outcome !== 'inserted') {
                continue
            }
            if (TriangleRefinement.trimmedUvKey(entry.uv) !== key) {
                continue
            }

            entry.outcome = outcome
            return
        }
    }

    /**
     * Looks up a control coordinate for refinement callers without a persistent face mesh vertex index.
     *
     * @param {number[]} uv Generated control UV.
     * @param {number[][]} registeredUvs Persistent ordered vertex registry.
     * @param {number} toleranceU Existing U inspector radius.
     * @param {number} toleranceV Existing V inspector radius.
     * @param {object} lookup Conservative point-cell lookup.
     * @returns {number[]} Registered coordinate retained by the ordered vertex tool.
     * @private
     */
    static #registerControlUv(uv, registeredUvs, toleranceU, toleranceV, lookup) {
        let closestUv = null
        let closestSquaredDistance = Number.POSITIVE_INFINITY
        let closestIndex = Number.POSITIVE_INFINITY
        lookup.visit(uv, (index) => {
            const registeredUv = registeredUvs[index]
            const deltaU = uv[0] - registeredUv[0]
            const deltaV = uv[1] - registeredUv[1]
            if (deltaU * deltaU >= toleranceU * toleranceU || deltaV * deltaV >= toleranceV * toleranceV) {
                return false
            }

            const squaredDistance = deltaU * deltaU + deltaV * deltaV
            if (
                squaredDistance < closestSquaredDistance ||
                (closestUv !== null && squaredDistance === closestSquaredDistance && index < closestIndex)
            ) {
                closestSquaredDistance = squaredDistance
                closestUv = registeredUv
                closestIndex = index
            }
            return false
        })

        if (closestUv) {
            return closestUv.slice()
        }

        const registeredUv = uv.slice()
        registeredUvs.push(registeredUv)
        lookup.add(registeredUvs.length - 1)
        return registeredUv.slice()
    }

    /**
     * Resolves the candidate source recorded by the generation pass for one replay UV.
     *
     * @param {{uv: number[], source: string, iteration: number, outcome: string}[]} decisionEntries Recorded control-node decisions.
     * @param {number[]} uv Candidate UV coordinate.
     * @param {number} iteration Active control iteration number.
     * @returns {string|null} Candidate source label, or `null` when unavailable.
     * @private
     */
    static #resolveRecordedControlCandidateSource(decisionEntries, uv, iteration) {
        if (!Array.isArray(decisionEntries)) {
            return null
        }

        const key = TriangleRefinement.trimmedUvKey(uv)
        for (let index = decisionEntries.length - 1; index >= 0; index -= 1) {
            const entry = decisionEntries[index]
            if (entry.iteration !== iteration || entry.outcome !== 'inserted') {
                continue
            }
            if (TriangleRefinement.trimmedUvKey(entry.uv) !== key) {
                continue
            }

            return typeof entry.source === 'string' ? entry.source : null
        }

        return null
    }
}

/**
 * Formats the 12-decimal key of each candidate once and answers the key of any coordinate pair.
 *
 * `TriangleRefinement.trimmedUvKey` depends only on the two coordinate values. Two number pairs that are
 * equal under SameValueZero per coordinate print alike: toFixed prints -0 like +0 and every NaN as "NaN".
 * A node with exactly a candidate's number coordinates therefore reuses that candidate's string, and the
 * sets built from such strings hash each key only once. Any other pair is formatted as before.
 */
class CandidateKeyMemo {
    /** @type {string[]} Key of each candidate, in candidate order. */
    #keys
    /** @type {UvPairMap<string>} First candidate key per number coordinate pair. */
    #byPair

    /**
     * Formats every candidate key.
     * @param {number[][]} candidates Candidate UVs, read once.
     */
    constructor(candidates) {
        this.#keys = new Array(candidates.length)
        this.#byPair = new UvPairMap(candidates.length)
        for (let index = 0; index < candidates.length; index += 1) {
            const uv = candidates[index]
            const key = TriangleRefinement.trimmedUvKey(uv)
            this.#keys[index] = key
            if (typeof uv[0] === 'number' && typeof uv[1] === 'number') {
                this.#byPair.setIfAbsent(uv[0], uv[1], key)
            }
        }
    }

    /**
     * Returns the key of one candidate.
     * @param {number} index Candidate index.
     * @returns {string} The candidate's `trimmedUvKey`.
     */
    at(index) {
        return this.#keys[index]
    }

    /**
     * Returns `TriangleRefinement.trimmedUvKey(uv)`, reusing a candidate's string for equal number coordinates.
     * @param {number[]} uv Node or candidate UV.
     * @returns {string} Its 12-decimal key.
     */
    keyOf = (uv) => {
        if (typeof uv[0] === 'number' && typeof uv[1] === 'number') {
            const key = this.#byPair.get(uv[0], uv[1])
            if (key !== undefined) {
                return key
            }
        }
        return TriangleRefinement.trimmedUvKey(uv)
    }
}
