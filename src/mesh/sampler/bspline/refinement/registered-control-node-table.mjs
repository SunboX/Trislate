import { BoundaryConstraintEdges } from '../polygons/boundary-constraint-edges.mjs'
import { ReplayInteriorInsertion } from '../polygons/interior-insertion.mjs'
import { BsplineRangeScale } from './range-scale.mjs'
import { resolveDelaunayInsertionOrder } from '../polygons/boundary-triangles.mjs'
import { GenerationMarks } from '../../triangulation/generation-marks.mjs'

/** Tracks below-threshold centers by their ordered nodes in one registered Delaunay graph. */
class SettledElementNodes {
    // Each allocated page covers 256 consecutive element slots. Recycled slots can hold different triplets.
    static #elementsPerPage = 256
    #pages = []

    /**
     * Checks each ID in the triangle's stored node order. All three are in the immutable registration prefix.
     * @param {number} element Positive element ID from this face.
     * @param {number} first Zero-based first registered node.
     * @param {number} second Zero-based second registered node.
     * @param {number} third Zero-based third registered node.
     * @returns {boolean} Whether splitTriangleGeometry already accepted this exact ordered triangle.
     */
    has(element, first, second, third) {
        const page = this.#pages[Math.floor(element / SettledElementNodes.#elementsPerPage)]
        const offset = (element % SettledElementNodes.#elementsPerPage) * 3
        return page !== undefined && page[offset] === first + 1 && page[offset + 1] === second && page[offset + 2] === third
    }

    /**
     * Records a center strictly within the allowed deviation for the immutable registered nodes.
     * @param {number} element Positive element ID from this face.
     * @param {number} first Zero-based first registered node.
     * @param {number} second Zero-based second registered node.
     * @param {number} third Zero-based third registered node.
     * @returns {void}
     */
    record(element, first, second, third) {
        const index = Math.floor(element / SettledElementNodes.#elementsPerPage)
        const page = (this.#pages[index] ??= new Uint32Array(SettledElementNodes.#elementsPerPage * 3))
        const offset = (element % SettledElementNodes.#elementsPerPage) * 3
        // Zero in the first slot denotes an element whose center has not yet passed the control.
        page[offset] = first + 1
        page[offset + 1] = second
        page[offset + 2] = third
    }
}

/**
 * Owns one transferred B-spline face's normalized mesh vertex coordinates during
 * mesh refinement. A new registration appends its UV. Delaunay vertex insertion can retry an existing ID,
 * retaining that ID's first evaluated XYZ and previously stored normalized coordinate.
 * @param {object} initial Pre-control triangulation with its live Delaunay domain.
 * @param {number} boundaryCount Size of the frontier prefix in the node registry.
 * @param {object} rangeScale Adjusted face range used by mesh node registration.
 * @param {number[][]|null} constraints Stored physical constraint occurrences.
 * @param {number[][]|null} boundaryConstraints Forward and reversed frontier occurrences.
 * @param {string} edgeOrderMode Constraint traversal order.
 * @param {object} pointOwner Face's first-registration document and working XYZ reader.
 * @returns {object|null} Private control table or null when the prepared domain is unavailable.
 */
export function createRegisteredControlNodeTable(
    initial,
    boundaryCount,
    rangeScale,
    constraints,
    boundaryConstraints,
    edgeOrderMode,
    pointOwner
) {
    if (!initial.predicateUsesRawUvs || !initial.replayState || !initial.computedScaledPositions || initial.indices.length < 3) {
        return null
    }
    const state = initial.replayState
    let scaled
    let positions
    let evaluations
    let constrainedEdges
    let boundaryEdgeOrder
    const batchMarks = new GenerationMarks()
    return {
        pointOwner,
        settledElements: new SettledElementNodes(),
        // Nodes without a retained XYZ are queried again after later registrations.
        evaluatedPrefix: 0,
        /**
         * Inserts the registered batch in the same heap order and live graph as Delaunay vertex insertion.
         * @param {number[][]} uvs Submitted first-registration UVs, including duplicate IDs.
         * @param {number[]} ids mesh vertex index IDs in submission order.
         * @param {object} current Mesh before this batch.
         * @param {string} insertionOrder Heap or supplied source order.
         * @param {boolean} adjustFrontier Whether to run constraint enforcement after insertion.
         * @returns {object} Live domain and its ordered coordinates and triangles.
         */
        insert(uvs, ids, current, insertionOrder, adjustFrontier) {
            if (!scaled) {
                // Pre-control can retain diagnostics or earlier range seeds. Take independent
                // copies once, at the first actual Delaunay vertex insertion call on the control-owned table.
                scaled = current.computedScaledPositions.map((uv) => uv.slice())
                positions = scaled.map((uv) => BsplineRangeScale.unscaleUvFromOrderedFaceBasis(uv, rangeScale))
                evaluations = (current.nodeEvaluationUvs ?? current.positions).map((uv) => uv.slice())
                constrainedEdges = BoundaryConstraintEdges.buildEdgeSet(boundaryCount, constraints)
                boundaryEdgeOrder = BoundaryConstraintEdges.buildEdgeOrder(boundaryCount, boundaryConstraints ?? constraints, edgeOrderMode)
            }
            const insertedUvs = []
            let activeIndices
            for (const [candidateIndex, nodeIndex] of ids.entries()) {
                const uv = uvs[candidateIndex]
                if (nodeIndex >= scaled.length) {
                    const stored = BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, rangeScale)
                    scaled.push(stored)
                    positions.push(BsplineRangeScale.unscaleUvFromOrderedFaceBasis(stored, rangeScale))
                    evaluations.push(uv.slice())
                } else {
                    if (nodeIndex < boundaryCount) {
                        continue
                    }
                    // Only a previously allocated ID can already be active in this domain or batch.
                    if (!activeIndices) {
                        // The members of a Set built over the current index buffer, stamped instead of hashed.
                        activeIndices = batchMarks.begin()
                        for (const index of current.indices) {
                            activeIndices.add(index)
                        }
                        for (let earlier = 0; earlier < candidateIndex; earlier += 1) {
                            activeIndices.add(ids[earlier])
                        }
                    }
                    if (activeIndices.has(nodeIndex)) {
                        continue
                    }
                }
                insertedUvs.push(uv.slice())
                activeIndices?.add(nodeIndex)
            }
            const insertion = resolveDelaunayInsertionOrder(
                ids.map((id) => scaled[id]),
                0,
                insertionOrder
            ).map((index) => ids[index])
            ReplayInteriorInsertion.insertIntoReplayDomain(
                scaled,
                scaled,
                state,
                insertion,
                boundaryCount,
                constrainedEdges,
                boundaryEdgeOrder,
                true,
                null,
                {
                    applyReplayFrontierAdjust: adjustFrontier,
                    constraintBoundaryEdges: boundaryConstraints
                }
            )
            const { indices, triangleOrders } = ReplayInteriorInsertion.exportControlDomain(state)
            return {
                positions,
                nodeEvaluationUvs: evaluations,
                computedScaledPositions: scaled,
                predicateUsesRawUvs: true,
                indices,
                triangleOrders,
                replayState: state,
                rangeScale,
                insertedUvs
            }
        }
    }
}
