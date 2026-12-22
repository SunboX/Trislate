import { CircleCellSubgrid } from './circle-cell-subgrid.mjs'
import { ElementDomain } from './element-domain.mjs'
import { ReplayStateExport } from './replay-state-export.mjs'
import { ReplayTriangleGeometry } from './replay-triangle-utils.mjs'
import { DelaunayTriangles } from './triangle-cleanup.mjs'
import { CircleCellMap } from './circle-cell-map.mjs'
import { computedCellIndex } from '../../triangulation/cell-index.mjs'

/** Builds circle selection contexts and orders replay triangle candidates. */
export class ReplayCircumcircleSelection {
    static #DELAUNAY_BOX_MARGIN = 1e-9

    /**
     * Collects replay triangles whose circumcircles contain one point in the active scan order.
     *
     * Circumcircle lookup returns one ordered shot-circle list that the insertion
     * routine reuses both to choose the seed triangle and to expand the deleted cavity. Reusing the
     * same ordered candidate list keeps the JS replay closer to that lifecycle.
     *
     * @param {number[][]} geometryPositions Full geometry-position list.
     * @param {{triangles: Map<number, {edgeIds: number[], edgeOrientations: boolean[]}>}} replayState Current replay mesh state.
     * @param {number[]} point Inserted geometry-space point.
     * @returns {number[]} Ordered replay triangle ids whose circumcircles contain the point.
     * @internal
     */
    static collectOrderedCircumcircleCandidateTriangleIds(geometryPositions, replayState, point) {
        const candidateTriangleIds = []
        const selectedTriangleIds = replayState?.computedCircleSelection?.selectTriangleIds?.(point)
        if (Array.isArray(selectedTriangleIds)) {
            // Circumcircle removal and triangle removal run together in a private mesh. The selector
            // has already removed dead elements, and every allocated element has three indexed links.
            if (replayState.triangles instanceof ElementDomain) {
                return selectedTriangleIds
            }
            // The selector owns the ID list. Only the subsequent containment pass
            // needs the triangle's nodes. Check the indexed link slots here
            // without allocating a pair and a discarded node triplet for each ID.
            let count = 0
            for (const triangleId of selectedTriangleIds) {
                const triangle = replayState.triangles.get(triangleId)
                if (triangle && ReplayStateExport.hasReplayTriangleNodeSlots(replayState, triangle)) {
                    selectedTriangleIds[count++] = triangleId
                }
            }
            selectedTriangleIds.length = count
            return selectedTriangleIds
        }
        const replayTriangles = [...replayState.triangles.entries()].reverse()
        for (const [triangleId, triangle] of replayTriangles) {
            const triangleNodes = ReplayStateExport.resolveTriangleNodes(replayState, triangle)
            if (
                !triangleNodes ||
                (selectedTriangleIds == null &&
                    !DelaunayTriangles.triangleCircumcircleContainsPoint(geometryPositions, triangleNodes, point))
            ) {
                continue
            }

            candidateTriangleIds.push(triangleId)
        }

        return candidateTriangleIds
    }

    /**
     * Builds the circle-cell selection bounds for one Delaunay pass.
     *
     * @param {number[][]} positions Mesh vertices before insertion of the super-triangle nodes.
     * @param {number[][]} geometryPositions Full geometry-position list used for circle construction.
     * @param {number[]|null|undefined} circleCellCounts Optional cell count result.
     * @returns {CircleSelector|null} Cell-filter selector, or null for fewer than three positions.
     * @internal
     */
    static buildCircleSelectionContext(positions, geometryPositions, circleCellCounts = null) {
        if ((positions?.length ?? 0) < 3) {
            return null
        }

        const precision = ReplayCircumcircleSelection.#DELAUNAY_BOX_MARGIN
        // Circumcircle index initialization inserts each UV into one 2D bounding box in node order.
        let minU = positions[0][0]
        let maxU = minU
        let minV = positions[0][1]
        let maxV = minV
        for (let i = 1; i < positions.length; i++) {
            const uv = positions[i]
            if (uv[0] < minU) {
                minU = uv[0]
            }
            if (uv[0] > maxU) {
                maxU = uv[0]
            }
            if (uv[1] < minV) {
                minV = uv[1]
            }
            if (uv[1] > maxV) {
                maxV = uv[1]
            }
        }
        const min = [minU - precision, minV - precision]
        const max = [maxU + precision, maxV + precision]
        const scaler = positions.length > 100 ? 5 : 2
        const cellCountU = Math.max(Number(circleCellCounts?.[0]) || scaler, scaler)
        const cellCountV = Math.max(Number(circleCellCounts?.[1]) || scaler, scaler)
        return new CircleSelector(min, max, [(max[0] - min[0]) / cellCountU, (max[1] - min[1]) / cellCountV], geometryPositions)
    }
}

// Element IDs addressed by unpublished numeric circle storage; `id >>> 6` and typed-array offsets stay exact below 2^30.
const MAX_UNPUBLISHED_ELEMENT_ID = 0x3fffffff
// Quotient span in which computedCellIndex (grid cell) converts directly, without its fmod reduction.
const MIN_DIRECT_CELL_QUOTIENT = -2147483647
const MAX_DIRECT_CELL_QUOTIENT = 2147483646

/**
 * Mutable ordered circle-cell selector.
 *
 * The spatial grid keeps a newest-first linked list per cell and marks deleted
 * circles for lazy purge. Keeping the same cell-indexed order avoids scanning every triangle and
 * preserves the candidate order used by the seed and cavity passes.
 *
 * circumcircle index itself stores only numeric circles. An ordinary selector does the same and
 * materializes the diagnostic `circles` record Map on first request, on `clone()` or when a public
 * binder runs. From then on the records are authoritative and maintained exactly as before.
 */
class CircleSelector {
    #min
    #max
    #cellSize
    #geometryPositions
    /** @type {CircleCellMap} */
    #cells
    // Published diagnostic records, or null while the numeric blocks below are the only circle store.
    /** @type {Map<unknown, {center: number[], radius: number, radiusSquared: number, nodes: unknown}>|null} */
    #circles
    // Index a segmented vector by reusable integer element
    // IDs. Numeric blocks avoid hash and object lookups for every shot-circle
    // predicate. Forks own their blocks; diagnostic records remain shared until
    // changed. A 64-slot block uses 2 KiB, matching circumcircle index's minimum reserved
    // circle count while avoiding a large first allocation for a small face.
    /** @type {Float64Array[]} */
    #circleBlocks = []
    /** @type {CircleCellSubgrid|null} */
    #cellIndex = null
    #largestBoundId = 0
    // Until publication: the bound node triplet of every element (three Int32 slots per ID) and the first
    // successful bind order of the IDs, which is the insertion order of the record Map they will populate.
    /** @type {Int32Array[]|null} */
    #nodeBlocks
    // Element IDs are normally first bound in ascending order. That order is then the ascending order of the
    // nonzero radius slots up to `#lastAscendingId` and needs no list. `#bindOrder` holds the explicit order only
    // from the first binding that arrives below an earlier one; it is the whole order from then on.
    /** @type {number[]|null} */
    #bindOrder = null
    #lastAscendingId = 0
    // A selector owns every allocation until it is forked. Track ownership
    // only after sharing begins; ordinary meshing needs no per-circle Set.
    /** @type {Set<string>|null} */
    #ownedCellKeys
    /** @type {Set<unknown>|null} */
    #ownedCircleIds
    #eligible
    #family

    /**
     * Initializes an empty selector or a structurally shared clone.
     * @param {number[]} min Clipped face minimum.
     * @param {number[]} max Clipped face maximum.
     * @param {number[]} cellSize Cell size per axis.
     * @param {number[][]} initialPositions Full geometry-position list.
     * @param {Map<string, number[]>|null} [initialCells=null] Structurally shared cell lists for a clone.
     * @param {Map<number, object>|null} [initialCircles=null] Structurally shared circle records for a clone.
     * @param {boolean} [eligible=true] Whether all bindings so far used increasing element IDs.
     * @param {{exposed: boolean}} [family={exposed: false}] Tracks public access to cell lists shared by copy-on-write branches.
     */
    constructor(
        min,
        max,
        cellSize,
        initialPositions,
        initialCells = null,
        initialCircles = null,
        eligible = true,
        family = { exposed: false }
    ) {
        this.#min = min
        this.#max = max
        this.#cellSize = cellSize
        this.#geometryPositions = initialPositions
        this.#cells = new CircleCellMap(
            computedCellIndex(min[0], cellSize[0]),
            computedCellIndex(max[0], cellSize[0]),
            computedCellIndex(min[1], cellSize[1]),
            computedCellIndex(max[1], cellSize[1]),
            initialCells
        )
        this.#circles = initialCircles
        this.#nodeBlocks = initialCircles ? null : []
        this.#eligible = eligible
        this.#family = family
        if (initialCircles) {
            for (const [id, circle] of initialCircles) {
                this.#storeCircle(id, circle)
            }
        }
        this.#ownedCellKeys = initialCells ? new Set() : null
        this.#ownedCircleIds = initialCircles ? new Set() : null
    }

    /**
     * Finishes deferred cell purges before diagnostics or non-monotonic ID bindings resume.
     * @returns {void}
     */
    #exposeCells() {
        this.#cellIndex?.flush()
        this.#cellIndex = null
        this.#eligible = false
    }

    /**
     * Tracks the monotone IDs produced by triangle insertion and invalidates the changed circle page.
     * @param {number} id Newly bound ID. Rebinding or a diagnostic ID restores ordinary list traversal.
     * @returns {void}
     */
    #advanceId(id) {
        if (this.#eligible && (!Number.isInteger(id) || id <= this.#largestBoundId || id > MAX_UNPUBLISHED_ELEMENT_ID)) {
            this.#exposeCells()
        }
        this.#largestBoundId = id
        this.#cellIndex?.invalidate(id)
    }

    /**
     * Retains the same binary64 circle coefficients for repeated cell predicates.
     * @param {number} id Identity used to look up or register this item.
     * @param {{ center: number[], radius: number, radiusSquared: number }} circle Input circle supplying `radius`, `center`.
     * @returns {void}
     */
    #storeCircle(id, circle) {
        const blockIndex = id >>> 6
        const values = this.#circleBlocks[blockIndex] ?? (this.#circleBlocks[blockIndex] = new Float64Array(64 * 4))
        const offset = (id & 63) * 4
        this.#advanceId(id)
        values[offset] = circle.center[0]
        values[offset + 1] = circle.center[1]
        values[offset + 2] = circle.radius
        values[offset + 3] = circle.radius * circle.radius
    }

    /**
     * Lists the element IDs bound while unpublished in ascending order, read from their radius slots.
     * An unpublished slot is nonzero exactly when its ID was bound: circle construction stores more than 2 * machine epsilon
     * (or NaN) and deletion stores -1. The result is the first-bind order while `#bindOrder` is still null.
     * @param {number} excludedId ID whose first binding is being recorded and must be left out, or 0 for none.
     * @returns {number[]} New caller-owned list of the bound IDs up to `#lastAscendingId`.
     */
    #ascendingBoundIds(excludedId) {
        const ids = []
        const lastBlockIndex = this.#lastAscendingId >>> 6
        for (let blockIndex = 0; blockIndex <= lastBlockIndex; blockIndex += 1) {
            const values = this.#circleBlocks[blockIndex]
            if (!values) {
                continue
            }
            for (let slot = 0; slot < 64; slot += 1) {
                const id = blockIndex * 64 + slot
                if (id <= this.#lastAscendingId && id !== excludedId && values[slot * 4 + 2] !== 0) {
                    ids.push(id)
                }
            }
        }
        return ids
    }

    /**
     * Materializes the diagnostic record Map from the numeric store, once.
     * Each record carries the stored center, radius (negative once deleted), squared radius and an
     * independent node triplet, exactly as the record-keeping binder would have left it.
     * @returns {Map<unknown, {center: number[], radius: number, radiusSquared: number, nodes: unknown}>} The authoritative records.
     */
    #publishCircles() {
        if (this.#circles) {
            return this.#circles
        }
        const records = new Map()
        for (const id of this.#bindOrder ?? this.#ascendingBoundIds(0)) {
            const values = this.#circleBlocks[id >>> 6]
            const offset = (id & 63) * 4
            const nodes = this.#nodeBlocks[id >>> 6]
            const nodeOffset = (id & 63) * 3
            records.set(id, {
                center: [values[offset], values[offset + 1]],
                radius: values[offset + 2],
                radiusSquared: values[offset + 3],
                nodes: [nodes[nodeOffset], nodes[nodeOffset + 1], nodes[nodeOffset + 2]]
            })
        }
        this.#circles = records
        this.#nodeBlocks = null
        this.#bindOrder = null
        return records
    }

    /**
     * Appends one bound circle to every cell its clipped bounding box touches.
     * Circumcircle registration clips the box to the face range before spatial grid insertion.
     * The circle is read from its numeric slot here: three float64 arguments would each be boxed
     * on every bind for which this method is not inlined into its binder.
     * @param {unknown} triangleId Element identity stored in the cell lists.
     * @param {Float64Array} values Circle block holding center U, center V and the stored the solver radius.
     * @param {number} offset Index of the center U slot in `values`.
     * @returns {void}
     */
    #registerCells(triangleId, values, offset) {
        const cells = this.#cells
        const cellSize = this.#cellSize
        const min = this.#min
        const max = this.#max
        const ownedCellKeys = this.#ownedCellKeys
        const centerU = values[offset]
        const centerV = values[offset + 1]
        const radius = values[offset + 2]
        // computedCellIndex returns `quotient | 0` whenever the quotient lies in its direct int32 span. That case is
        // decided here on the same quotient, because a float64 argument is boxed wherever the call is not inlined;
        // every other quotient, NaN included, still goes through computedCellIndex.
        const lowU = Math.max(centerU - radius, min[0])
        const lowQuotientU = lowU / cellSize[0]
        const minCellU =
            lowQuotientU >= MIN_DIRECT_CELL_QUOTIENT && lowQuotientU <= MAX_DIRECT_CELL_QUOTIENT
                ? lowQuotientU | 0
                : computedCellIndex(lowU, cellSize[0])
        const lowV = Math.max(centerV - radius, min[1])
        const lowQuotientV = lowV / cellSize[1]
        const minCellV =
            lowQuotientV >= MIN_DIRECT_CELL_QUOTIENT && lowQuotientV <= MAX_DIRECT_CELL_QUOTIENT
                ? lowQuotientV | 0
                : computedCellIndex(lowV, cellSize[1])
        const highU = Math.min(centerU + radius, max[0])
        const highQuotientU = highU / cellSize[0]
        const maxCellU =
            highQuotientU >= MIN_DIRECT_CELL_QUOTIENT && highQuotientU <= MAX_DIRECT_CELL_QUOTIENT
                ? highQuotientU | 0
                : computedCellIndex(highU, cellSize[0])
        const highV = Math.min(centerV + radius, max[1])
        const highQuotientV = highV / cellSize[1]
        const maxCellV =
            highQuotientV >= MIN_DIRECT_CELL_QUOTIENT && highQuotientV <= MAX_DIRECT_CELL_QUOTIENT
                ? highQuotientV | 0
                : computedCellIndex(highV, cellSize[1])
        // Before publication or cloning, each list belongs to this selector alone. Register the whole rectangle
        // in cell insertion order without repeating coordinate validation in each cell.
        if (!this.#circles && !this.#family.exposed && cells.appendRange(minCellU, maxCellU, minCellV, maxCellV, triangleId)) {
            return
        }
        for (let cellV = minCellV; cellV <= maxCellV; cellV += 1) {
            for (let cellU = minCellU; cellU <= maxCellU; cellU += 1) {
                const key = ownedCellKeys ? cells.keyAt(cellU, cellV) : null
                let triangleIds = cells.getAt(cellU, cellV)
                if (!triangleIds) {
                    triangleIds = []
                    cells.setAt(cellU, cellV, triangleIds)
                    ownedCellKeys?.add(key)
                } else if (ownedCellKeys && !ownedCellKeys.has(key)) {
                    triangleIds = triangleIds.slice()
                    cells.setAt(cellU, cellV, triangleIds)
                    ownedCellKeys.add(key)
                }
                // Store circles oldest-first so appending a circle takes amortized
                // constant time. Walk the list backwards to preserve the newest-first
                // selection order.
                triangleIds.push(triangleId)
            }
        }
    }

    /**
     * Binds circle values and cell bounds without temporary coordinate arrays.
     * Triangle lookup creates a private triplet. Keep a separate snapshot
     * for direct callers and use scalar coordinates for the cell bounds.
     * Publishes the record Map first, because this path maintains the records.
     * @param {unknown} triangleId Reusable element identity.
     * @param {number[]} triangleNodes Node triplet.
     * @param {boolean} ownsTriplet Whether the node array was privately allocated here.
     * @returns {boolean} Whether circle construction accepted the triangle.
     * @private
     */
    #bindOwnedTriangleNodes(triangleId, triangleNodes, ownsTriplet) {
        const records = this.#publishCircles()
        const circumcircle = DelaunayTriangles.describeSelectionCircle2D(
            this.#geometryPositions[triangleNodes[0]],
            this.#geometryPositions[triangleNodes[1]],
            this.#geometryPositions[triangleNodes[2]]
        )
        if (!circumcircle) {
            return false
        }

        records.set(triangleId, circumcircle)
        this.#storeCircle(triangleId, circumcircle)
        this.#ownedCircleIds?.add(triangleId)
        circumcircle.nodes = ownsTriplet ? triangleNodes : triangleNodes.slice()
        // storeCircle has just copied this record's center and radius into the slot addressed here.
        this.#registerCells(triangleId, this.#circleBlocks[triangleId >>> 6], (triangleId & 63) * 4)
        return true
    }

    /**
     * Binds one element while no record Map exists, writing circle construction directly into the numeric store.
     * The coefficients, cell registration and bind order equal what bindOwnedTriangleNodes records.
     * A rejected circle leaves any earlier binding of the same ID untouched.
     * @param {number} triangleId Positive integer element ID no larger than MAX_UNPUBLISHED_ELEMENT_ID.
     * @param {number} firstNode First int32 node in addTriangle order.
     * @param {number} secondNode Second int32 node.
     * @param {number} thirdNode Third int32 node.
     * @returns {boolean} Whether circle construction accepted the triangle.
     */
    #bindUnpublished(triangleId, firstNode, secondNode, thirdNode) {
        const circleBlocks = this.#circleBlocks
        const geometryPositions = this.#geometryPositions
        const blockIndex = triangleId >>> 6
        const values = circleBlocks[blockIndex] ?? (circleBlocks[blockIndex] = new Float64Array(64 * 4))
        const offset = (triangleId & 63) * 4
        // A zero radius slot was never bound: accepted radii exceed 2 * machine epsilon and deletion stores -1.
        const firstBinding = values[offset + 2] === 0
        if (
            !DelaunayTriangles.writeCircumcircle2D(
                geometryPositions[firstNode],
                geometryPositions[secondNode],
                geometryPositions[thirdNode],
                values,
                offset
            )
        ) {
            return false
        }

        this.#advanceId(triangleId)
        if (firstBinding) {
            if (this.#bindOrder) {
                this.#bindOrder.push(triangleId)
            } else if (triangleId > this.#lastAscendingId) {
                this.#lastAscendingId = triangleId
            } else {
                // First binding below an earlier one: list the ascending order so far, without this slot,
                // which circle construction has just written, and continue with the explicit order.
                this.#bindOrder = this.#ascendingBoundIds(triangleId)
                this.#bindOrder.push(triangleId)
            }
        }
        const nodeBlocks = this.#nodeBlocks
        const nodes = nodeBlocks[blockIndex] ?? (nodeBlocks[blockIndex] = new Int32Array(64 * 3))
        const nodeOffset = (triangleId & 63) * 3
        nodes[nodeOffset] = firstNode
        nodes[nodeOffset + 1] = secondNode
        nodes[nodeOffset + 2] = thirdNode
        this.#registerCells(triangleId, values, offset)
        return true
    }

    /**
     * Updates the coordinate pool used when later triangles are bound.
     *
     * @param {number[][]} nextPositions Geometry positions for active mesh nodes.
     * @returns {void}
     */
    setPositions(nextPositions) {
        this.#geometryPositions = nextPositions
    }

    /**
     * Adds a triangle circle to every touched cell in newest-first order.
     *
     * @param {object} replayState Current replay state.
     * @param {number} triangleId Triangle id to bind.
     * @returns {boolean} Whether the circle can be constructed.
     */
    bindTriangle(replayState, triangleId) {
        const triangle = replayState?.triangles?.get(triangleId)
        const triangleNodes = triangle ? ReplayStateExport.resolveTriangleNodes(replayState, triangle) : null
        if (!triangleNodes) {
            return false
        }

        // Triangle lookup produced a fresh private triplet. Preserve public
        // overrides while transferring that array only to our own binder.
        return this.bindTriangleNodes === CircleSelector.#computedBinder
            ? this.#bindOwnedTriangleNodes(triangleId, triangleNodes, true)
            : this.bindTriangleNodes(triangleId, triangleNodes)
    }

    /**
     * Adds a triangle node triplet to every touched cell in newest-first order.
     *
     * @param {number} triangleId Triangle id to bind.
     * @param {number[]} triangleNodes Triangle node triplet.
     * @returns {boolean} Whether the circle can be constructed.
     */
    bindTriangleNodes(triangleId, triangleNodes) {
        return this.#bindOwnedTriangleNodes(triangleId, triangleNodes, false)
    }

    /**
     * Binds the addTriangle node order given as scalars, for replay paths that hold no triplet.
     *
     * A replaced `bindTriangleNodes` still receives every bind, with `nodes` or a fresh triplet.
     * Otherwise this is `bindTriangleNodes(triangleId, nodes ?? [first, second, third])`, stored
     * numerically while no record Map exists and the circle constructors are unchanged.
     *
     * @param {number} triangleId Element ID to bind.
     * @param {number} firstNode First node in addTriangle order.
     * @param {number} secondNode Second node.
     * @param {number} thirdNode Third node.
     * @param {number[]|null} [nodes=null] Caller-owned triplet holding the same nodes, or null when none exists.
     * @returns {boolean|undefined} Whether the circle can be constructed; a replaced binder's own result.
     */
    bindNodeValues(triangleId, firstNode, secondNode, thirdNode, nodes = null) {
        const binder = this.bindTriangleNodes
        if (binder !== CircleSelector.#computedBinder) {
            return binder?.call(this, triangleId, nodes ?? [firstNode, secondNode, thirdNode])
        }
        if (
            !this.#circles &&
            Number.isInteger(triangleId) &&
            triangleId > 0 &&
            triangleId <= MAX_UNPUBLISHED_ELEMENT_ID &&
            firstNode === (firstNode | 0) &&
            secondNode === (secondNode | 0) &&
            thirdNode === (thirdNode | 0) &&
            DelaunayTriangles.constructsSelectionCircles()
        ) {
            return this.#bindUnpublished(triangleId, firstNode, secondNode, thirdNode)
        }
        return nodes
            ? this.#bindOwnedTriangleNodes(triangleId, nodes, false)
            : this.#bindOwnedTriangleNodes(triangleId, [firstNode, secondNode, thirdNode], true)
    }

    /**
     * Marks one triangle circle deleted.
     *
     * @param {number} triangleId Deleted triangle id.
     * @returns {void}
     */
    deleteTriangle(triangleId) {
        if (!this.#circles) {
            // Unpublished circles exist exactly for the positive integer IDs bound numerically.
            if (Number.isInteger(triangleId) && triangleId > 0 && triangleId <= MAX_UNPUBLISHED_ELEMENT_ID) {
                const block = this.#circleBlocks[triangleId >>> 6]
                const radiusOffset = (triangleId & 63) * 4 + 2
                if (block && block[radiusOffset] > 0) {
                    block[radiusOffset] = -1
                    this.#cellIndex?.retire(triangleId)
                }
            }
            return
        }
        const circle = this.#circles.get(triangleId)
        if (circle && circle.radius > 0) {
            if (!this.#ownedCircleIds || this.#ownedCircleIds.has(triangleId)) {
                circle.radius = -1
            } else {
                const deleted = { ...circle, radius: -1 }
                this.#circles.set(triangleId, deleted)
                this.#ownedCircleIds.add(triangleId)
            }
            // The exposed diagnostic Map also accepts records with no indexed binding.
            const block = this.#circleBlocks[triangleId >>> 6]
            if (block) {
                block[(triangleId & 63) * 4 + 2] = -1
                this.#cellIndex?.retire(triangleId)
            }
        }
    }

    /**
     * Selects shot-circle triangle ids for one point in cell-list order.
     *
     * @param {number[]} point Geometry-space point.
     * @returns {number[]} Candidate triangle ids.
     */
    selectTriangleIds(point) {
        // Circumcircle query setup copies coordinate pair before any cell-list purge.
        const pointU = point[0]
        const pointV = point[1]
        const cells = this.#cells
        const cellSize = this.#cellSize
        const circleBlocks = this.#circleBlocks
        const ownedCellKeys = this.#ownedCellKeys
        const cellU = computedCellIndex(pointU, cellSize[0])
        const cellV = computedCellIndex(pointV, cellSize[1])
        let triangleIds = cells.getAt(cellU, cellV) ?? []
        const selectedTriangleIds = []
        const debugReplay = ReplayTriangleGeometry.shouldDebugPoint(point)
        const cellKey = debugReplay || ownedCellKeys ? cells.keyAt(cellU, cellV) : null
        // The sub-grid index shares the exact cell membership and circumcircle test predicate. Reserve it for
        // dense lists with at least 256 registrations to amortize its construction.
        if (
            this.#eligible &&
            !this.#family.exposed &&
            !debugReplay &&
            triangleIds.length >= 4 * 64 &&
            (!ownedCellKeys || ownedCellKeys.has(cellKey))
        ) {
            const tolerance = DelaunayTriangles.circleSelectionTolerance()
            if (tolerance !== null) {
                this.#cellIndex ??= new CircleCellSubgrid(circleBlocks, cellSize[0], cellSize[1])
                const selected = this.#cellIndex.select(triangleIds, cellU, cellV, pointU, pointV, tolerance)
                if (selected !== null) {
                    return selected
                }
            }
            this.#exposeCells()
        } else if (this.#cellIndex && (debugReplay || this.#family.exposed)) {
            this.#exposeCells()
        }
        if (!this.#circles && !this.#family.exposed && !debugReplay) {
            const tolerance = DelaunayTriangles.circleSelectionTolerance()
            if (tolerance !== null) {
                // Each unexposed registration has a numeric circumcircle index slot. With the standard circumcircle test
                // predicate the tests are independent, so compact stale entries forward in the same list and
                // reverse only the accepted IDs to recover the newest-first order.
                let live = 0
                for (let i = 0; i < triangleIds.length; ++i) {
                    const id = triangleIds[i]
                    const values = circleBlocks[id >>> 6]
                    const offset = (id & 63) * 4
                    if (values[offset + 2] < 0) {
                        continue
                    }
                    triangleIds[live++] = id
                    const du = pointU - values[offset]
                    const dv = pointV - values[offset + 1]
                    if (du * du + dv * dv - values[offset + 3] <= tolerance) {
                        selectedTriangleIds.push(id)
                    }
                }
                if (live < triangleIds.length) {
                    triangleIds.length = live
                }
                selectedTriangleIds.reverse()
                return selectedTriangleIds
            }
        }
        const debugMissedContaining = debugReplay ? [] : null
        const debugPoint = debugReplay ? [pointU, pointV] : null
        const debugCellTriangleIds = debugReplay ? triangleIds.slice().reverse() : null
        let retainedIndex = triangleIds.length - 1
        for (let triangleIndex = triangleIds.length - 1; triangleIndex >= 0; triangleIndex -= 1) {
            const triangleId = triangleIds[triangleIndex]
            const values = circleBlocks[triangleId >>> 6]
            const offset = (triangleId & 63) * 4
            // Circle construction adds 2*machine epsilon, so a bound live radius is
            // strictly positive; zero marks an unallocated numeric slot.
            // The radius is read only inside the block test: merging the float64 slot with the
            // fallback of a missing block makes the engine box one number per inspected circle.
            let dead = true
            if (values) {
                const radius = values[offset + 2]
                dead = radius === 0 || radius < 0
            }
            if (dead) {
                if (ownedCellKeys && !ownedCellKeys.has(cellKey)) {
                    triangleIds = triangleIds.slice()
                    cells.setAt(cellU, cellV, triangleIds)
                    ownedCellKeys.add(cellKey)
                }
                continue
            }

            // Compact backwards while selecting newest first. Writes stay
            // above the unread prefix, preserving cell-list order.
            if (retainedIndex !== triangleIndex) {
                triangleIds[retainedIndex] = triangleId
            }
            retainedIndex -= 1
            const distanceSquared = (pointU - values[offset]) ** 2 + (pointV - values[offset + 1]) ** 2
            const radiusSquared = values[offset + 3]
            const delta = distanceSquared - radiusSquared
            const selectionTolerance = DelaunayTriangles.resolveCircleSelectionTolerance(distanceSquared, radiusSquared)
            if (delta <= selectionTolerance) {
                selectedTriangleIds.push(triangleId)
            }
        }
        if (retainedIndex >= 0) {
            // Spatial cell inspection unlinks dead slots from this cell. The entire
            // discarded prefix can be removed together, preserving the same list.
            // V8 left-trims a front splice in place; shifting the suffix instead is linear per inspection.
            triangleIds.splice(0, retainedIndex + 1)
        }
        if (debugReplay) {
            const selectedIds = new Set(selectedTriangleIds)
            const debugSelected = []
            for (const [triangleId, circle] of this.#publishCircles().entries()) {
                if (circle.radius < 0) {
                    continue
                }

                const distanceSquared = (pointU - circle.center[0]) ** 2 + (pointV - circle.center[1]) ** 2
                const delta = distanceSquared - circle.radius * circle.radius
                const selectionTolerance = DelaunayTriangles.resolveCircleSelectionTolerance(
                    distanceSquared,
                    circle.radius * circle.radius
                )
                if (selectedIds.has(triangleId)) {
                    debugSelected.push({
                        triangleId,
                        delta,
                        nodes: circle.nodes
                    })
                }
                if ((delta <= selectionTolerance || Math.abs(delta) <= 1e-12) && !selectedIds.has(triangleId)) {
                    debugMissedContaining.push({
                        triangleId,
                        delta,
                        center: circle.center,
                        radius: circle.radius,
                        nodes: circle.nodes
                    })
                }
            }
            console.log(
                '[replay-debug] circle-select',
                JSON.stringify({
                    point: ReplayTriangleGeometry.formatDebugPoint(debugPoint),
                    cellKey,
                    cellTriangleIds: debugCellTriangleIds,
                    selectedTriangleIds,
                    selected: debugSelected,
                    missedContaining: debugMissedContaining
                })
            )
        }
        return selectedTriangleIds
    }

    /**
     * Clones the selector lists and stored circles for replay-state cloning.
     * The fork shares the published records until either side changes one.
     *
     * @returns {CircleSelector} Cloned selector.
     */
    clone() {
        this.#cellIndex?.flush()
        const records = this.#publishCircles()
        this.#ownedCellKeys = new Set()
        this.#ownedCircleIds = new Set()
        return new CircleSelector(
            this.#min,
            this.#max,
            this.#cellSize,
            this.#geometryPositions,
            new Map(this.#cells),
            new Map(records),
            this.#eligible,
            this.#family
        )
    }
    /**
     * Publishes the current cell lists, retaining their identity and lazy deletion state.
     * @returns {CircleCellMap} Mutable canonical cell lists, also shared by untouched clone branches.
     */
    get cells() {
        this.#family.exposed = true
        this.#exposeCells()
        // The public field was writable. Preserve a replacement assigned by a diagnostic caller independently
        // of the internal cell map, just as a plain property does.
        if (Object.isExtensible(this)) {
            Object.defineProperty(this, 'cells', { value: this.#cells, writable: true, enumerable: true, configurable: true })
        }
        return this.#cells
    }

    /**
     * Replaces the public cell map as a writable data property without changing the selector's private map.
     * @param {Map<string, number[]>} replacement Cell data published by a diagnostic caller.
     */
    set cells(replacement) {
        this.#family.exposed = true
        this.#exposeCells()
        Object.defineProperty(this, 'cells', { value: replacement, writable: true, enumerable: true, configurable: true })
    }

    /**
     * Exposes the diagnostic circle records keyed by element ID, publishing them on first access.
     * The returned Map stays the same object and is maintained by every later bind and deletion.
     *
     * @returns {Map<unknown, {center: number[], radius: number, radiusSquared: number, nodes: unknown}>} Circle records in first-bind order.
     */
    get circles() {
        this.#family.exposed = true
        this.#exposeCells()
        return this.#publishCircles()
    }

    // Binder of an unmodified selector; an own or patched `bindTriangleNodes` differs from it.
    static #computedBinder = CircleSelector.prototype.bindTriangleNodes
}
