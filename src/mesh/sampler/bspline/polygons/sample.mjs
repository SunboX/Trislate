import { PlanarMesher } from '../../planar-mesher.mjs'
import { BoundaryConstraintEdges, ReplayLinkIndex } from './boundary-constraint-edges.mjs'
import { WorkingUv } from '../../geometry/working-point.mjs'
import { ReplayInteriorInsertion } from './interior-insertion.mjs'
import { ReplayBoundaryTriangles } from './boundary-triangles.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { DelaunayTriangles } from './triangle-cleanup.mjs'
import { UvPairMap } from '../../triangulation/triangle-refinement.mjs'
import { ReplayPolygonPredicates } from './polygon-predicates.mjs'
import { LongLists } from '../../../../runtime/data-utils.mjs'

/** Samples structured B-spline boundaries and prepares their triangulation. */
export class StructuredBsplinePolygon {
    // Source-unit scale pair handed to WorkingUv.read by scaleUvToGeometryBasis; rewritten before every read.
    static #sourceScale = [1, 1]

    /**
     * Reports whether one UV point lies on the sampled polygon boundary.
     *
     * @param {number[]} point Query UV point.
     * @param {number[][]} polygon Boundary UV polygon.
     * @returns {boolean} `true` when the point lies on one polygon edge.
     * @internal
     */
    static pointOnPolygonBoundary2D(point, polygon) {
        // Edges run from each node to the next, the last one closing the loop at node zero. The next index wraps by
        // comparison instead of a remainder per edge; the edges and their order are unchanged.
        const count = polygon.length
        for (let index = 0; index < count; index += 1) {
            const next = index + 1 === count ? 0 : index + 1
            if (PlanarGeometry.pointOnSegment2D(point, polygon[index], polygon[next])) {
                return true
            }
        }

        return false
    }

    /**
     * Triangulates one structured capacitor-cap polygon while inserting a fixed number of interior UV nodes.
     *
     * @param {number[][]} boundaryUvs Ordered boundary-loop UV coordinates.
     * @param {number[][]} interiorUvs Interior UV points to insert.
     * @returns {{positions: number[][], indices: number[]}} UV vertices plus triangle indices.
     * @internal
     */
    static triangulate(boundaryUvs, interiorUvs) {
        const positions = boundaryUvs.map((uv) => uv.slice())
        const baseIndices = PlanarMesher.triangulate(boundaryUvs.map((uv) => [uv[0], uv[1], 0])).indices
        if (baseIndices.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        const triangles = []
        for (let index = 0; index < baseIndices.length; index += 3) {
            triangles.push([baseIndices[index], baseIndices[index + 1], baseIndices[index + 2]])
        }

        for (const uv of interiorUvs) {
            let triangleIndex = -1
            for (let index = 0; index < triangles.length; index += 1) {
                const [firstIndex, secondIndex, thirdIndex] = triangles[index]
                if (DelaunayTriangles.pointInsideTriangle2D(uv, positions[firstIndex], positions[secondIndex], positions[thirdIndex])) {
                    triangleIndex = index
                    break
                }
            }

            if (triangleIndex === -1) {
                continue
            }

            const [firstIndex, secondIndex, thirdIndex] = triangles[triangleIndex]
            const pointIndex = positions.length
            positions.push(uv.slice())
            triangles.splice(
                triangleIndex,
                1,
                [firstIndex, secondIndex, pointIndex],
                [secondIndex, thirdIndex, pointIndex],
                [thirdIndex, firstIndex, pointIndex]
            )
        }

        return {
            positions,
            indices: triangles.flat()
        }
    }

    /**
     * Triangulates one simple trim polygon through a constrained Delaunay UV tessellation.
     *
     * Insert boundary and interior nodes incrementally. In `replay` mode, preserve
     * the node order, auxiliary triangulation and link recovery sequence.
     * The `filtered` mode performs a separate constrained triangulation.
     *
     * @param {number[][]} boundaryUvs Ordered boundary-loop UV coordinates.
     * @param {number[][]} interiorUvs Interior UV points to insert.
     * @param {{boundaryInsertionOrder?: 'source'|'sum'|number[], interiorInsertionOrder?: 'source'|'sum'|number[], constraintMode?: 'filtered'|'lawson'|'replay', boundaryBaseMode?: 'filtered'|'ordered_polygon'|'classifier_replay', boundaryBaseUvs?: number[][], geometryScale?: {rangeU: number[], rangeV: number[], deltaU: number, deltaV: number}, constraintEdges?: number[][], constraintBoundaryEdges?: number[][], collectReplayOutcomes?: boolean, collectReplayDetails?: boolean, applyReplayFrontierAdjust?: boolean, computedCircleSelection?: boolean, restoreMissingBoundaryConstraints?: boolean}} [options={}] Insertion-order hints.
     * @returns {{positions: number[][], indices: number[], triangleOrders?: number[], replayOutcomes?: {pointIndex: number, uv: number[], outcome: string}[]}} UV vertices plus triangle indices.
     * @internal
     */
    static triangulateConstrainedDelaunayPolygon(boundaryUvs, interiorUvs, options = {}) {
        const positions = [...boundaryUvs.map(WorkingUv.clone), ...interiorUvs.map(WorkingUv.clone)]
        if (positions.length < 3) {
            return PlanarGeometry.createEmptySample()
        }

        if (options?.constraintMode === 'replay') {
            return ReplayInteriorInsertion.triangulateReplayConstrainedPolygon(boundaryUvs, interiorUvs, positions, options)
        }

        if (options?.constraintMode === 'lawson') {
            return ReplayBoundaryTriangles.triangulateLawsonConstrainedPolygon(boundaryUvs, interiorUvs, positions, options)
        }

        const geometryPositions = StructuredBsplinePolygon.resolveTriangulationGeometryPositions(positions, options?.geometryScale)
        const allPoints = [...geometryPositions]
        const uValues = geometryPositions.map((uv) => uv[0])
        const vValues = geometryPositions.map((uv) => uv[1])
        const uMin = LongLists.minimum(uValues)
        const uMax = LongLists.maximum(uValues)
        const vMin = LongLists.minimum(vValues)
        const vMax = LongLists.maximum(vValues)
        const delta = Math.max(uMax - uMin, vMax - vMin, 1) * 20
        const midU = (uMin + uMax) / 2
        const midV = (vMin + vMax) / 2
        const firstSuperIndex = allPoints.length
        allPoints.push([midU - delta, midV - delta], [midU, midV + delta], [midU + delta, midV - delta])

        let triangles = [[firstSuperIndex, firstSuperIndex + 1, firstSuperIndex + 2]]
        let triangleOrders = [0]
        let nextTriangleOrder = 1
        const boundaryInsertionOrder = resolveDelaunayInsertionOrder(
            geometryPositions.slice(0, boundaryUvs.length),
            0,
            options?.boundaryInsertionOrder
        )
        const interiorInsertionOrder = resolveDelaunayInsertionOrder(
            geometryPositions.slice(boundaryUvs.length),
            boundaryUvs.length,
            options?.interiorInsertionOrder
        )

        for (const pointIndex of boundaryInsertionOrder) {
            const insertedTriangulation = DelaunayTriangles.insertPointWithOrder(
                allPoints,
                triangles,
                triangleOrders,
                pointIndex,
                nextTriangleOrder,
                options?.computedCircleSelection === true
            )
            triangles = insertedTriangulation.triangles
            triangleOrders = insertedTriangulation.triangleOrders
            nextTriangleOrder = insertedTriangulation.nextTriangleOrder
        }

        for (const pointIndex of interiorInsertionOrder) {
            const insertedTriangulation = DelaunayTriangles.insertPointWithOrder(
                allPoints,
                triangles,
                triangleOrders,
                pointIndex,
                nextTriangleOrder,
                options?.computedCircleSelection === true
            )
            triangles = insertedTriangulation.triangles
            triangleOrders = insertedTriangulation.triangleOrders
            nextTriangleOrder = insertedTriangulation.nextTriangleOrder
        }

        const geometryBoundaryUvs = geometryPositions.slice(0, boundaryUvs.length)
        const filteredTriangles = triangles.filter((triangle) => {
            if (triangle.some((index) => index >= positions.length)) {
                return false
            }

            const first = geometryPositions[triangle[0]]
            const second = geometryPositions[triangle[1]]
            const third = geometryPositions[triangle[2]]
            const area = Math.abs(PlanarGeometry.signedTriangleArea2D(first, second, third))
            if (area <= 1e-12) {
                return false
            }

            const centroid = [(first[0] + second[0] + third[0]) / 3, (first[1] + second[1] + third[1]) / 3]
            return (
                PlanarGeometry.pointInsidePolygon(centroid, geometryBoundaryUvs) ||
                StructuredBsplinePolygon.pointOnPolygonBoundary2D(centroid, geometryBoundaryUvs)
            )
        })
        const filteredTriangleOrders = triangleOrders.filter((unusedOrder, triangleIndex) =>
            filteredTriangles.includes(triangles[triangleIndex])
        )
        const constrainedTriangles =
            options?.restoreMissingBoundaryConstraints === false
                ? filteredTriangles.map((triangle) => triangle.slice())
                : StructuredBsplinePolygon.restoreMissingBoundaryConstraintTriangles(
                      filteredTriangles,
                      boundaryUvs.length,
                      positions.length
                  )
        while (filteredTriangleOrders.length < constrainedTriangles.length) {
            filteredTriangleOrders.push(nextTriangleOrder)
            nextTriangleOrder += 1
        }

        return {
            positions,
            indices: constrainedTriangles.flat(),
            triangleOrders: filteredTriangleOrders
        }
    }

    /**
     * Restores constrained boundary edges replaced by one unique two-edge frontier path.
     *
     * At a periodic surface singularity, a required trim edge can join two UV coordinates that map to
     * the same 3D pole. The unconstrained Delaunay filter can remove the closing triangle and expose its
     * other two edges as frontier links. The solver retains that degenerate constraint triangle. Reattaching
     * it preserves every ordered boundary edge without relying on a surface type or model identity.
     *
     * @param {number[][]} triangles Filtered triangle triplets.
     * @param {number} boundaryPointCount Number of ordered boundary vertices.
     * @param {number} pointCount Total triangulation vertex count.
     * @returns {number[][]} Triangle triplets with uniquely recoverable boundary closures appended.
     */
    static restoreMissingBoundaryConstraintTriangles(triangles, boundaryPointCount, pointCount) {
        const restored = (triangles ?? []).map((triangle) => triangle.slice())
        if (boundaryPointCount < 3 || pointCount < boundaryPointCount) {
            return restored
        }

        const edgeUseCounts = StructuredBsplinePolygon.#buildTriangleEdgeUseCounts(restored)
        for (let firstIndex = 0; firstIndex < boundaryPointCount; firstIndex += 1) {
            const secondIndex = (firstIndex + 1) % boundaryPointCount
            const boundaryKey = BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex)
            if ((edgeUseCounts.get(boundaryKey) ?? 0) !== 0) {
                continue
            }

            const bridgeCandidates = []
            for (let bridgeIndex = 0; bridgeIndex < pointCount; bridgeIndex += 1) {
                if (bridgeIndex === firstIndex || bridgeIndex === secondIndex) {
                    continue
                }
                if (
                    edgeUseCounts.get(BoundaryConstraintEdges.edgeKey(firstIndex, bridgeIndex)) === 1 &&
                    edgeUseCounts.get(BoundaryConstraintEdges.edgeKey(bridgeIndex, secondIndex)) === 1
                ) {
                    bridgeCandidates.push(bridgeIndex)
                }
            }
            if (bridgeCandidates.length !== 1) {
                continue
            }

            const triangle = [firstIndex, secondIndex, bridgeCandidates[0]]
            restored.push(triangle)
            StructuredBsplinePolygon.#incrementTriangleEdgeUseCounts(edgeUseCounts, triangle)
        }
        return restored
    }

    /**
     * Scales one UV point into the ordered face basis used by the range splitters.
     *
     * @param {number[]} uv Raw surface UV coordinate.
     * @param {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number, sourceScaleU?: number, sourceScaleV?: number}|null|undefined} geometryScale Optional face-basis scale.
     * @returns {number[]} Raw UV when no valid scale is available, otherwise the scaled face-basis point.
     * @internal
     */
    static scaleUvToGeometryBasis(uv, geometryScale) {
        const deltaU = Number(geometryScale?.deltaU)
        const deltaV = Number(geometryScale?.deltaV)
        const rangeUStart = Number(geometryScale?.rangeU?.[0])
        const rangeVStart = Number(geometryScale?.rangeV?.[0])
        const sourceScaleU = Number.isFinite(Number(geometryScale?.sourceScaleU)) ? Number(geometryScale.sourceScaleU) : 1
        const sourceScaleV = Number.isFinite(Number(geometryScale?.sourceScaleV)) ? Number(geometryScale.sourceScaleV) : 1
        if (
            !Number.isFinite(deltaU) ||
            !Number.isFinite(deltaV) ||
            !Number.isFinite(rangeUStart) ||
            !Number.isFinite(rangeVStart) ||
            Math.abs(deltaU) <= 1e-12 ||
            Math.abs(deltaV) <= 1e-12
        ) {
            return uv
        }

        // The solver transfers parameters into working units before subtracting the range minimum. Preserve
        // that operation order because multiplying by a unit scale is not bit-equivalent to dividing
        // the original parameter by the scale's reciprocal.
        // WorkingUv.read only compares the scale pair, so one reusable pair replaces a literal per point.
        const scale = StructuredBsplinePolygon.#sourceScale
        scale[0] = sourceScaleU
        scale[1] = sourceScaleV
        const working = WorkingUv.read(uv, scale)
        const workingU = working ? working[0] : uv[0] * sourceScaleU
        const workingV = working ? working[1] : uv[1] * sourceScaleV
        const workingUMin = geometryScale?.domainBoundsU?.[0] ?? rangeUStart * sourceScaleU
        const workingVMin = geometryScale?.domainBoundsV?.[0] ?? rangeVStart * sourceScaleV
        return [(workingU - workingUMin) / deltaU, (workingV - workingVMin) / deltaV]
    }

    /**
     * Resolves the geometry positions used for ordered triangulation decisions.
     *
     * Scale coordinates by the active face range before testing constrained
     * insertions. The torus and deflection-control passes both use this space
     * to decide which triangles belong to the cavity. Keep the unscaled UVs
     * for the exported triangulation.
     *
     * @param {number[][]} positions Raw UV position list.
     * @param {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number, sourceScaleU?: number, sourceScaleV?: number}|null|undefined} geometryScale Optional face-basis scale.
     * @returns {number[][]} Geometry positions used by the triangulation predicates.
     * @internal
     */
    static resolveTriangulationGeometryPositions(positions, geometryScale) {
        const firstScaled = StructuredBsplinePolygon.scaleUvToGeometryBasis(positions[0] ?? [0, 0], geometryScale)
        if (firstScaled === positions[0]) {
            return positions
        }

        return positions.map((uv) => StructuredBsplinePolygon.scaleUvToGeometryBasis(uv, geometryScale))
    }

    /**
     * Counts unordered triangle-edge uses.
     *
     * @param {number[][]} triangles Triangle triplets.
     * @returns {Map<string, number>} Edge-use count by canonical key.
     * @private
     */
    static #buildTriangleEdgeUseCounts(triangles) {
        const edgeUseCounts = new Map()
        for (const triangle of triangles) {
            StructuredBsplinePolygon.#incrementTriangleEdgeUseCounts(edgeUseCounts, triangle)
        }
        return edgeUseCounts
    }

    /**
     * Adds one triangle's three edge uses to a count map.
     *
     * @param {Map<string, number>} edgeUseCounts Mutable edge-use counts.
     * @param {number[]} triangle Triangle vertex indices.
     * @returns {void}
     * @private
     */
    static #incrementTriangleEdgeUseCounts(edgeUseCounts, triangle) {
        for (const [firstIndex, secondIndex] of [
            [triangle[0], triangle[1]],
            [triangle[1], triangle[2]],
            [triangle[2], triangle[0]]
        ]) {
            const key = BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex)
            edgeUseCounts.set(key, (edgeUseCounts.get(key) ?? 0) + 1)
        }
    }
}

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

const evaluationOrigins = new WeakMap()

/**
 * Reads first-registration source indices while the unchanged allocation array is retained.
 * @param {unknown} positions Positions used by the operation.
 * @returns {unknown} Value produced by the current interior node evaluation origins.
 */
export function readInteriorNodeEvaluationOrigins(positions) {
    return evaluationOrigins.get(positions) ?? null
}

/**
 * Registers one insertion batch without changing IDs of existing free nodes.
 *
 * Retry a registered node using its existing ID even when the previous
 * Watson insertion failed. Allocating a
 * duplicate would instead hit the replay's duplicate-coordinate rejection. The
 * controller has already canonicalized coordinates with the vertex tolerance.
 *
 * @param {number[][]} basePositions Existing registered UV coordinates.
 * @param {number[][]} interiorUvs Canonical candidate coordinates.
 * @param {boolean} reuseRegisteredNodes Whether replay owns node allocation.
 * @param {number[]|null} [registeredNodeIndices=null] mesh vertex index IDs in registration order, including repeated IDs.
 * @returns {{positions: number[][], insertedIndices: number[]}} Registry and insertion IDs.
 */
export function allocateInteriorNodeIndices(basePositions, interiorUvs, reuseRegisteredNodes, registeredNodeIndices = null) {
    const positions = basePositions.map(WorkingUv.clone)
    if (registeredNodeIndices) {
        const origins = basePositions.map((uv, index) => index)
        for (const [candidateIndex, nodeIndex] of registeredNodeIndices.entries()) {
            // Node registration has already resolved the tolerance and assigned this ID.
            // An existing ID keeps its original normalized UV and first evaluated XYZ.
            if (nodeIndex < positions.length) {
                continue
            }
            positions.push(WorkingUv.clone(interiorUvs[candidateIndex]))
            origins.push(basePositions.length + candidateIndex)
        }
        evaluationOrigins.set(positions, origins)
        return { positions, insertedIndices: registeredNodeIndices }
    }
    // Keyed exactly like the former `${u},${v}` strings (SameValueZero per coordinate) without formatting them.
    // Without node reuse the former map stayed empty, so no candidate can match and no key is needed.
    const registeredIndices = reuseRegisteredNodes ? new UvPairMap(positions.length + interiorUvs.length) : null
    const origins = reuseRegisteredNodes ? [] : null
    if (reuseRegisteredNodes) {
        // forEach, like the former loop, skips holes of a sparse list; the first index of each coordinate pair wins.
        positions.forEach((uv, index) => {
            registeredIndices.setIfAbsent(uv[0], uv[1], index)
            origins.push(registeredIndices.get(uv[0], uv[1]))
        })
    }
    const insertedIndices = interiorUvs.map((uv, candidateIndex) => {
        const existingIndex = registeredIndices?.get(uv[0], uv[1])
        if (existingIndex !== undefined) {
            return existingIndex
        }
        const index = positions.length
        positions.push(WorkingUv.clone(uv))
        if (reuseRegisteredNodes) {
            registeredIndices.setIfAbsent(uv[0], uv[1], index)
            origins.push(basePositions.length + candidateIndex)
        }
        return index
    })
    if (origins) {
        evaluationOrigins.set(positions, origins)
    }
    return { positions, insertedIndices }
}

/** Handles frontier intersections and retains the links needed to mesh a replay polygon. */
export class ReplayFrontierCuts {
    /**
     * Ports polygon triangulation, including frontier intersections before
     * simple polygon decomposition. Link allocation and triangle insertion happen
     * immediately, because later polygons observe the mesh's shared links.
     * @param {object} state Mutable replay state.
     * @param {number[][]} positions Metric UV positions.
     * @param {number[]} vertices Ordered vertices of the collected closed polygon.
     * @param {(first: number, last: number) => number} addLink Signed shared-link allocator.
     * @param {(triangle: number[], links?: number[]) => void} addTriangle Shared triangle insertion.
     * @param {Set<number>|null} [skipped=null] Intersecting frontiers excluded by subsequent polygon walks.
     * @param {number[]|null} [retainedPolygonLinks=null] Signed polygon links collected before boundary cleanup.
     * @returns {void}
     */
    static meshPolygonWithFrontierCuts(
        state,
        positions,
        vertices,
        addLink,
        addTriangle,
        skipped = null,
        retainedPolygonLinks = null
    ) {
        const links = state.links
        /**
         * Allocates through the live mesh, retaining signed orientation and IDs.
         * @param {number} first First scalar in the calculation.
         * @param {number} last Last scalar in the calculation.
         * @returns {number} Value.
         */
        const allocate = (first, last) => {
            const info = addLink(first, last)
            return info
        }
        const polygon =
            retainedPolygonLinks?.slice() ?? vertices.map((first, index) => allocate(first, vertices[(index + 1) % vertices.length]))
        /**
         * Returns oriented endpoints of a retained polygon link.
         * @param {unknown} info Info used by the operation.
         * @returns {number[]} Value.
         */
        const nodes = (info) => ReplayPolygonPredicates.orientedNodes(links, info)
        /**
         * Builds the enlarged edge box.
         * @param {number} info Info used by the operation.
         * @returns {{ min: number[], max: number[] }} Value.
         */
        const box = (info) => {
            const pair = nodes(info)
            return ReplayPolygonPredicates.buildBox(positions[pair[0]], positions[pair[1]])
        }
        /**
         * Integrates an edge sequence's signed area, including non-closed loop slices.
         * @param {unknown[]} loop Loop used by the operation.
         * @param {number} first First scalar in the calculation.
         * @param {number} last Last scalar in the calculation.
         * @returns {number} Value.
         */
        const area = (loop, first, last) => {
            if (first >= last || first >= loop.length) {
                return 0
            }
            const reference = positions[nodes(loop[first])[0]]
            let sum = 0
            for (let index = first + 1; index <= last; index += 1) {
                const pair = nodes(loop[index])
                sum += ReplayFrontierCuts.#crossFrom(reference, positions[pair[0]], positions[pair[1]])
            }
            return sum / 2
        }
        /**
         * Replaces or inserts a link and its corresponding box together.
         * @param {object} loop Input loop supplying `splice`.
         * @param {object} boxes Input boxes supplying `splice`.
         * @param {number} index Zero-based index in the current sequence.
         * @param {number[]} pair Pair used by the operation.
         * @param {boolean} [insert=false] Whether to insert.
         * @returns {number} Value.
         */
        const replace = (loop, boxes, index, pair, insert = false) => {
            const info = allocate(pair[0], pair[1])
            loop.splice(index + (insert ? 1 : 0), insert ? 0 : 1, info)
            boxes.splice(index + (insert ? 1 : 0), insert ? 0 : 1, box(info))
            return info
        }
        /**
         * Meshes an interior edge slice exactly as processLoop.
         * @param {object} loop Loop used by the operation.
         * @param {object} boxes Boxes used by the operation.
         * @param {number} first First scalar in the calculation.
         * @param {number} last Last scalar in the calculation.
         * @returns {void}
         */
        const processLoop = (loop, boxes, first, last) => {
            if (last - first - 1 >= 3) {
                mesh(loop.slice(first + 1, last), boxes.slice(first + 1, last), null)
            }
        }
        /**
         * Handles the three-link shortcut without reconstructing its edge orientation.
         * @param {unknown[]} loop Loop used by the operation.
         * @returns {boolean} Whether the operation succeeds.
         */
        const elementary = (loop) => {
            if (loop.length > 3) {
                return false
            }
            if (loop.length === 3) {
                const first = state.links.get(Math.abs(loop[0]))
                const second = state.links.get(Math.abs(loop[1]))
                const third = second.firstNode === first.firstNode || second.firstNode === first.lastNode ? second.lastNode : second.firstNode
                if (globalThis.process?.env?.TRACE_CAD_FRONTIER_ADJUST === '1') {
                    console.error('TRACE_FRONTIER_ELEMENTARY', JSON.stringify({
                    links: loop, nodes: loop.map((id) => [state.links.get(Math.abs(id)).firstNode, state.links.get(Math.abs(id)).lastNode]),
                    circleNodes: [first.firstNode, first.lastNode, third]
                }))
                }
                addTriangle([first.firstNode, first.lastNode, third], loop)
            }
            return true
        }
        /**
         * Corrects crossing frontiers, then decomposes the resulting edge sequences.
         * @param {number[]} loop Input loop supplying `splice`.
         * @param {{ min: number[], max: number[] }[]} boxes Input boxes supplying `splice`.
         * @param {Set<number>|null} skippedLinks Skipped links used by the operation.
         * @returns {void}
         */
        const mesh = (loop, boxes, skippedLinks) => {
            const trace = globalThis.process?.env?.TRACE_CAD_FRONTIER_ADJUST === '1'
            if (trace) {
                console.error('TRACE_FRONTIER_POLYGON_INPUT', JSON.stringify({ links: loop }))
            }
            if (elementary(loop)) {
                return
            }
            const smallLoopArea = 0.001 * Math.abs(area(loop, 0, loop.length - 1))
            for (let current = 0; current < loop.length - 1; current += 1) {
                let currentLink = state.links.get(Math.abs(loop[current]))
                if (!currentLink.frontier || currentLink.fixed) {
                    continue
                }
                const currentNodes = nodes(loop[current])
                for (let next = current + 1; next < loop.length; next += 1) {
                    const nextLink = state.links.get(Math.abs(loop[next]))
                    if (!nextLink.frontier || nextLink.fixed) {
                        continue
                    }
                    const nextNodes = nodes(loop[next])
                    // intSegSeg uses stored link directions, independently of polygon orientation.
                    const intersection = ReplayFrontierCuts.describeFrontierIntersection(
                        positions[currentLink.firstNode],
                        positions[currentLink.lastNode],
                        positions[nextLink.firstNode],
                        positions[nextLink.lastNode]
                    )
                    if (!intersection) {
                        continue
                    }
                    if (trace) {
                        console.error('TRACE_FRONTIER_POLYGON_INTERSECTION', JSON.stringify({
                        current, next, firstLink: loop[current], secondLink: loop[next], kind: intersection.kind, links: loop
                    }))
                    }
                    let removeFirst = false
                    let addReplacement = true
                    let removeTo = next
                    if (intersection.kind === 'cross') {
                        const loopArea =
                            area(loop, current + 1, next) +
                            ReplayFrontierCuts.#crossFrom(intersection.point, positions[currentNodes[1]], positions[nextNodes[0]]) / 2
                        if (Math.abs(loopArea) > smallLoopArea) {
                            replace(loop, boxes, next, [nextNodes[0], currentNodes[0]])
                            processLoop(loop, boxes, current, next)
                            return
                        }
                        const closeToStart =
                            ReplayFrontierCuts.#squareDistance(intersection.point, positions[nextNodes[0]]) <
                            ReplayFrontierCuts.#squareDistance(intersection.point, positions[nextNodes[1]])
                        currentNodes[1] = nextNodes[closeToStart ? 0 : 1]
                        if (closeToStart) {
                            removeTo -= 1
                        }
                        for (let index = current; skippedLinks && index <= removeTo; index += 1) {
                            skippedLinks.add(Math.abs(loop[index]))
                        }
                    } else if (intersection.kind === 'point_on_segment') {
                        const chopping = currentNodes.findIndex(
                            (node) => Math.abs(ReplayFrontierCuts.#crossFrom(positions[node], positions[nextNodes[0]], positions[nextNodes[1]])) < 1e-9
                        )
                        if (chopping >= 0) {
                            addReplacement = false
                            removeFirst = chopping === 0
                            replace(loop, boxes, next, [nextNodes[0], currentNodes[chopping]])
                            replace(loop, boxes, next, [currentNodes[chopping], nextNodes[1]], true)
                            processLoop(loop, boxes, current + chopping, removeTo)
                        } else {
                            replace(loop, boxes, current, [nextNodes[1], currentNodes[1]], true)
                            currentNodes[1] = nextNodes[1]
                            removeTo += 1
                            processLoop(loop, boxes, current + 1, removeTo)
                        }
                    } else if (intersection.kind === 'glued') {
                        if (currentNodes[1] === nextNodes[0]) {
                            currentNodes[1] = nextNodes[1]
                        }
                    } else if (intersection.kind === 'same') {
                        processLoop(loop, boxes, current, next)
                        removeFirst = true
                        addReplacement = false
                    }
                    if (addReplacement) {
                        currentLink = state.links.get(Math.abs(replace(loop, boxes, current, currentNodes)))
                    }
                    const removeFrom = removeFirst ? current : current + 1
                    loop.splice(removeFrom, removeTo - removeFrom + 1)
                    boxes.splice(removeFrom, removeTo - removeFrom + 1)
                    if (removeFirst) {
                        current -= 1
                        break
                    }
                    next = current
                }
            }
            if (trace) {
                console.error('TRACE_FRONTIER_POLYGON_CORRECTED', JSON.stringify({ links: loop }))
            }
            const pending = [{ loop, boxes }]
            while (pending.length > 0) {
                let { loop: current, boxes: currentBoxes } = pending.shift()
                while (!elementary(current)) {
                    const result = ReplayInteriorInsertion.decomposeOrderedSimplePolygon(current, currentBoxes, positions, links, allocate)
                    // The solver clears an unmeshable polygon; it does not substitute an ear-clipping fan.
                    if (!result) {
                        break
                    }
                    addTriangle(result.triangle, result.triangleLinks)
                    if (result.cutPolygon.length) {
                        pending.push({ loop: result.cutPolygon, boxes: result.cutPolygonBoxes })
                    }
                    current = result.remainingPolygon
                    currentBoxes = result.remainingPolygonBoxes
                }
            }
        }
        mesh(polygon, polygon.map(box), skipped)
    }

    /**
     * Returns segment intersection's detailed result with endpoint touch
     * disabled and point-on-segment enabled, as required for polygon triangulation.
     * @param {number[]} first First segment start.
     * @param {number[]} last First segment end.
     * @param {number[]} otherFirst Second segment start.
     * @param {number[]} otherLast Second segment end.
     * @returns {{kind: string, point?: number[]}|null} Intersection event.
     */
    static describeFrontierIntersection(first, last, otherFirst, otherLast) {
        const hashes = [
            ReplayPolygonPredicates.classifyPoint(first, last, otherFirst),
            ReplayPolygonPredicates.classifyPoint(first, last, otherLast),
            ReplayPolygonPredicates.classifyPoint(otherFirst, otherLast, first),
            ReplayPolygonPredicates.classifyPoint(otherFirst, otherLast, last)
        ]
        const sum = hashes.reduce((total, value) => total + value, 0)
        if (hashes[0] < 0 || hashes[1] < 0) {
            return sum === -1 ? { kind: 'glued' } : null
        }
        if (sum === 1) {
            return { kind: 'point_on_segment' }
        }
        if (sum === 2) {
            return { kind: 'glued' }
        }
        const direction = [last[0] - first[0], last[1] - first[1]]
        const otherDirection = [otherLast[0] - otherFirst[0], otherLast[1] - otherFirst[1]]
        const offset = [otherFirst[0] - first[0], otherFirst[1] - first[1]]
        const denominator = direction[0] * otherDirection[1] - direction[1] * otherDirection[0]
        const numerator = offset[0] * otherDirection[1] - offset[1] * otherDirection[0]
        if (Math.abs(denominator) < 2 ** -1022) {
            if (Math.abs(numerator) < 2 ** -1022 && sum < -2) {
                return { kind: 'same' }
            }
            return null
        }
        const parameter = numerator / denominator
        const otherParameter = (offset[0] * direction[1] - offset[1] * direction[0]) / denominator
        if (parameter < 1e-9 || parameter > 1 - 1e-9 || otherParameter < 1e-9 || otherParameter > 1 - 1e-9) {
            return null
        }
        return { kind: 'cross', point: [first[0] + parameter * direction[0], first[1] + parameter * direction[1]] }
    }

    /**
     * Captures the signed link IDs of a collected polygon before cleanup can delete their slots.
     * @param {object} state Working state shared by this operation with `links`.
     * @param {number[]} vertices Vertices used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static retainPolygonLinkInfos(state, vertices) {
        return vertices.map((first, index) => {
            const last = vertices[(index + 1) % vertices.length]
            const id = ReplayLinkIndex.findStoredId(state, first, last)
            const link = state.links.get(id)
            if (!link) {
                throw new Error('Missing collected polygon link before boundary cleanup')
            }
            return link.firstNode === first ? id : -id
        })
    }

    /**
     * Returns the cross product of vectors from one reference point.
     * @param {number[]} origin Origin used by the operation.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #crossFrom(origin, first, second) {
        return (first[0] - origin[0]) * (second[1] - origin[1]) - (first[1] - origin[1]) * (second[0] - origin[0])
    }

    /**
     * Returns squared distance with the multiply/add operation order.
     * @param {number[]|undefined} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squareDistance(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        return x * x + y * y
    }
}
