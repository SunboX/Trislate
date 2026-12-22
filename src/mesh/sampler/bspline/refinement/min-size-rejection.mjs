import { ReplayCircumcircleSelection } from '../polygons/replay-circle-selection.mjs'
import { BsplineRangeScale } from './range-scale.mjs'
import { ReplayStateExport } from '../polygons/replay-state-export.mjs'
import { DelaunayTriangles } from '../polygons/triangle-cleanup.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'

/**
 * Rejects candidates that lie closer than the minimum 3D spacing to a node
 * of any triangle whose circumcircle contains the candidate in UV space.
 */
export class MinSizeRejection {
    // Selector per detached triangulation, built once on first query; see #circleSelection.
    static #selections = new WeakMap()

    /**
     * Reports whether one candidate falls below the ordered neighborhood min-size budget.
     *
     * Deflection control queries the face-basis circle tool to find the triangles shot by one
     * candidate point, then rejects that point when any unique node in the selected neighborhood sits
     * closer than minimum mesh size. Each registered XYZ is read at its first occurrence in triangle order.
     *
     * @param {number[]} uv Candidate raw UV coordinate.
     * @param {number[]} position Candidate 3D position.
     * @param {{scaledPositions?: number[][], positions: number[][], indices: number[], rangeScale: object|null}} triangulation Current triangulation.
     * @param {{position: number[]}[]} evaluations Surface evaluations for the triangulation nodes.
     * @param {number} minSizeSquared Minimum allowed squared 3D spacing.
     * @param {object|null} [controlCircleState=null] Unfiltered live graph for the current registered control batch.
     * @param {{stamps: Uint32Array, generation: number, active: boolean}|null} [nodeVisits=null] Optional control-pass workspace.
     * The query marks dense node IDs for its generation and releases the workspace on return or exception.
     * @returns {boolean} `true` when the candidate should be rejected.
     * @internal
     */
    static rejects(uv, position, triangulation, evaluations, minSizeSquared, controlCircleState = null, nodeVisits = null) {
        const scaledCandidate = triangulation.rangeScale ? BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, triangulation.rangeScale) : uv
        // Each control pass owns its dense node slots. A nested query receives the ordinary sparse set until its caller returns.
        const visits = nodeVisits && !nodeVisits.active ? nodeVisits : null
        if (visits) {
            visits.generation = (visits.generation + 1) >>> 0
            if (visits.generation === 0) {
                visits.stamps.fill(0)
                visits.generation = 1
            }
            visits.active = true
        }
        let checkedVertexIndices = null
        /**
         * Tests one selected node unless this candidate already tested it.
         * @param {number} index Registered node ID.
         * @returns {boolean} Whether the node is previously unseen and strictly inside the squared spacing limit.
         */
        function isNearNode(index) {
            if (visits && Number.isInteger(index) && index >= 0 && index < visits.stamps.length) {
                if (visits.stamps[index] === visits.generation) {
                    return false
                }
                visits.stamps[index] = visits.generation
            } else {
                checkedVertexIndices ??= new Set()
                if (checkedVertexIndices.has(index)) {
                    return false
                }
                checkedVertexIndices.add(index)
            }
            return Vector3.squareDistance(position, evaluations[index].position) < minSizeSquared
        }
        /**
         * Tests each selected node at most once for this candidate.
         * @param {number[]} nodes Registered node IDs of a selected triangle in stored order.
         * @returns {boolean} Whether any previously unseen node is strictly inside the squared spacing limit.
         */
        function hasNearVertex(nodes) {
            for (const index of nodes) {
                if (isNearNode(index)) {
                    return true
                }
            }
            return false
        }

        try {
            // Use the same live circumcircle index for refinement and spacing tests.
            // Read the triangle nodes directly from the corresponding mesh. A
            // detached or compacted triangulation builds its own selector below.
            const live = controlCircleState === triangulation.replayState ? controlCircleState : null
            if (live?.computedCircleSelection) {
                for (const id of live.computedCircleSelection.selectTriangleIds(scaledCandidate)) {
                    const nodes = ReplayStateExport.resolveElementNodes(live, id)
                    if (nodes && hasNearVertex(nodes)) {
                        return true
                    }
                }
                return false
            }
            const circleSelection = MinSizeRejection.#circleSelection(triangulation)
            if (circleSelection) {
                // The shot triangles in selection order, each read from the triplet stored when it was bound.
                const { selector, offsets, nodes } = circleSelection
                for (const triangleId of selector.selectTriangleIds(scaledCandidate)) {
                    const offset = offsets.get(triangleId)
                    if (
                        offset !== undefined &&
                        (isNearNode(nodes[offset]) || isNearNode(nodes[offset + 1]) || isNearNode(nodes[offset + 2]))
                    ) {
                        return true
                    }
                }
                return false
            }

            const scaledPositions = MinSizeRejection.#computedPositions(triangulation)
            for (let index = 0; index < triangulation.indices.length; index += 3) {
                const firstIndex = triangulation.indices[index]
                const secondIndex = triangulation.indices[index + 1]
                const thirdIndex = triangulation.indices[index + 2]
                const circumcircle = DelaunayTriangles.describeCircumcircle2D(
                    scaledPositions[firstIndex],
                    scaledPositions[secondIndex],
                    scaledPositions[thirdIndex]
                )
                if (!circumcircle) {
                    continue
                }

                const distanceSquared =
                    (scaledCandidate[0] - circumcircle.center[0]) ** 2 + (scaledCandidate[1] - circumcircle.center[1]) ** 2
                if (distanceSquared > circumcircle.radiusSquared + 1e-9) {
                    continue
                }

                if (hasNearVertex([firstIndex, secondIndex, thirdIndex])) {
                    return true
                }
            }

            return false
        } finally {
            if (visits) {
                visits.active = false
            }
        }
    }

    /**
     * Uses parameter scaling(true), matching the circle tool and its query point.
     * @param {object} triangulation Raw UVs and optional retained working coordinates.
     * @returns {number[][]} Nodes in the circle-query metric.
     */
    static #computedPositions(triangulation) {
        return (
            triangulation.computedScaledPositions ??
            (triangulation.rangeScale
                ? triangulation.positions.map((uv) => BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, triangulation.rangeScale))
                : (triangulation.scaledPositions ?? triangulation.positions))
        )
    }

    /**
     * Resolves a cached ordered circle selector for the active control mesh.
     *
     * Only nodes of triangles found by the circumcircle query participate in
     * the spacing test. Build one cell selector per triangulation to avoid
     * scanning every triangle for each candidate.
     * Each bound triangle keeps its node triplet in one packed array, addressed by its element ID; a later
     * triangle with the same ID replaces the earlier triplet, as its bind replaces the earlier circle.
     *
     * @param {{positions: number[][], scaledPositions?: number[][], indices: number[], triangleOrders?: number[], rangeScale?: object|null}} triangulation Current triangulation.
     * @returns {import('./types.mjs').MinSizeCircleSelection|null} Bound triangle selector, or null if unavailable.
     */
    static #circleSelection(triangulation) {
        if (!triangulation || typeof triangulation !== 'object') {
            return null
        }

        if (MinSizeRejection.#selections.has(triangulation)) {
            return MinSizeRejection.#selections.get(triangulation)
        }

        const positions = MinSizeRejection.#computedPositions(triangulation)
        const indices = triangulation.indices ?? []
        if ((positions?.length ?? 0) < 3 || indices.length < 3) {
            MinSizeRejection.#selections.set(triangulation, null)
            return null
        }

        const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(
            positions,
            positions,
            triangulation.rangeScale?.circleCellCounts
        )
        if (!selector) {
            MinSizeRejection.#selections.set(triangulation, null)
            return null
        }
        const offsets = new Map()
        // Validated node IDs lie in [0, positions.length) and therefore fit int32.
        const nodes = new Int32Array(indices.length - (indices.length % 3))
        for (let index = 0; index + 2 < indices.length; index += 3) {
            const triangleIndex = index / 3
            const triangleId =
                Array.isArray(triangulation.triangleOrders) && Number.isInteger(triangulation.triangleOrders[triangleIndex])
                    ? triangulation.triangleOrders[triangleIndex]
                    : triangleIndex + 1
            const first = indices[index]
            const second = indices[index + 1]
            const third = indices[index + 2]
            if (
                !MinSizeRejection.#isNode(first, positions.length) ||
                !MinSizeRejection.#isNode(second, positions.length) ||
                !MinSizeRejection.#isNode(third, positions.length)
            ) {
                continue
            }

            nodes[index] = first
            nodes[index + 1] = second
            nodes[index + 2] = third
            offsets.set(triangleId, index)
            // A fresh selector keeps its own binder, so binding the scalars equals binding the triplet.
            selector.bindNodeValues(triangleId, first, second, third)
        }

        const selection = { selector, offsets, nodes }
        MinSizeRejection.#selections.set(triangulation, selection)
        return selection
    }

    /**
     * Checks one triangle node against the node pool.
     * @param {unknown} nodeIndex Value read from the index buffer.
     * @param {number} count Number of nodes.
     * @returns {boolean} Whether it is an integer node ID in [0, count).
     */
    static #isNode(nodeIndex, count) {
        return Number.isInteger(nodeIndex) && nodeIndex >= 0 && nodeIndex < count
    }
}
