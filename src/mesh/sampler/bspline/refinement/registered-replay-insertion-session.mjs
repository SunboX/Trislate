import { BoundaryConstraintEdges } from '../polygons/boundary-constraint-edges.mjs'
import { ReplayStateExport } from '../polygons/replay-state-export.mjs'
import { LiveReplayCleanup } from '../polygons/live-replay-cleanup.mjs'
import { ReplayBoundaryTriangles } from '../polygons/boundary-triangles.mjs'
import { ReplayInteriorInsertion } from '../polygons/interior-insertion.mjs'
import { ScaledConstraintTriangulation } from './scaled-constrained-triangulation.mjs'
import { BsplineRangeScale } from './range-scale.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { TriangleRefinement } from '../../triangulation/triangle-refinement.mjs'
import { collectEarlierDuplicateUvIds } from '../../geometry/uv-point-lookup.mjs'

/**
 * Continues an exclusively owned replay branch whose range nodes are already registered.
 * Delaunay vertex insertion changes links/elements without moving that node registry. After
 * the first ordinary insertion, its the solver/raw/evaluation UV arrays are likewise stable: another
 * scale/unscale and allocation pass would only copy the same binary64 coordinates.
 * This session is internal to one pre-control operation; callers must own its live graph.
 * @param {number} boundaryCount Registered boundary prefix.
 * @param {object} triangulation Owned branch after the first ordinary insertion.
 * @param {object} rangeScale Fixed face-basis scale.
 * @param {{constraintEdges?: number[][], preserveReplayTriangleOrder?: boolean, deferExports?: boolean}} options Ordering/constraint settings.
 * @returns {{insert: function(number[]): object|null, materialize: function(): object}|null} Registered-node insertion session.
 */
export function createRegisteredReplayInsertionSession(boundaryCount, triangulation, rangeScale, options = {}) {
    const positions = triangulation?.computedScaledPositions
    const state = triangulation?.replayState
    if (
        triangulation?.predicateUsesRawUvs !== true ||
        !Array.isArray(positions) ||
        positions.length < 3 ||
        !state?.nodeLinks ||
        !state?.links ||
        !state?.triangles ||
        triangulation.indices.length < 3
    ) {
        return null
    }
    const registeredIds = new Map()
    const roundedIds = new Map()
    positions.forEach((uv, index) => {
        const key = `${uv[0]},${uv[1]}`
        if (!registeredIds.has(key)) {
            registeredIds.set(key, index)
        }
        const rounded = TriangleRefinement.trimmedUvKey(uv)
        let ids = roundedIds.get(rounded)
        if (!ids) {
            ids = []
            roundedIds.set(rounded, ids)
        }
        ids.push(index)
    })
    const earlierDuplicateUvIds = collectEarlierDuplicateUvIds(positions, PlanarGeometry.pointsEqual)
    const constrainedEdges = BoundaryConstraintEdges.buildEdgeSet(boundaryCount, options.constraintEdges)
    state.computedCircleSelection?.setPositions?.(positions)
    let tracksLiveCleanup = options.deferExports === true && LiveReplayCleanup.beginCleanup(state)
    let current = triangulation
    let pendingExport = false
    /**
     * Materializes only when a consumer needs flat triangles or ordering diagnostics.
     * @returns {object} Current triangulation with stable flat indices, element IDs, and its pre-frontier index snapshot.
     */
    function materialize() {
        // Export returns the graph to its caller. Subsequent ordinary control
        // batches must not retain this session's historical empty-link worklist.
        if (tracksLiveCleanup) {
            LiveReplayCleanup.endCleanup(state)
        }
        tracksLiveCleanup = false
        if (!pendingExport) {
            return current
        }
        const { indices, triangleOrders } = ReplayStateExport.exportFlatTriangulation(state)
        const insertion = { positions, indices, triangleOrders }
        const ordered =
            options.preserveReplayTriangleOrder === true
                ? insertion
                : ScaledConstraintTriangulation.orderTrianglesByInsertedVertexTier(insertion, boundaryCount)
        current = {
            ...current,
            indices: ordered.indices,
            triangleOrders: ordered.triangleOrders,
            preFrontierAdjustIndices: indices.slice()
        }
        pendingExport = false
        return current
    }
    return {
        materialize,
        /**
         * Inserts an existing registration, or requests ordinary allocation when no ID exists.
         * @param {number[]} uv Point in the support surface’s UV parameter space.
         * @returns {unknown} Value produced by the current operation.
         */
        insert(uv) {
            const surfaceUv = BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, rangeScale)
            const pointIndex = registeredIds.get(`${surfaceUv[0]},${surfaceUv[1]}`)
            if (pointIndex === undefined) {
                return null
            }
            if (options.deferExports === true && !tracksLiveCleanup) {
                tracksLiveCleanup = LiveReplayCleanup.beginCleanup(state)
            }
            const wasActive = (roundedIds.get(TriangleRefinement.trimmedUvKey(surfaceUv)) ?? []).some(
                (id) => id < boundaryCount || ReplayStateExport.isRegisteredNodeActive(state, id)
            )
            const outcomes = []
            ReplayBoundaryTriangles.insertReplayPoint(positions, positions, state, pointIndex, constrainedEdges, outcomes, {
                vertexMovability: pointIndex < boundaryCount ? 'frontier' : 'free',
                earlierDuplicateUvIds
            })
            if (options.deferExports === true) {
                ReplayInteriorInsertion.synchronizeStateToLiveTriangles(state)
            } else {
                ReplayInteriorInsertion.synchronizeStateToExportedDomain(state, ReplayStateExport.exportTriangulation(state).triangleOrders)
            }
            current = {
                ...current,
                insertedUvs: wasActive ? [] : [uv.slice()],
                replayOutcomes: outcomes.map((outcome) => ({
                    ...outcome,
                    uv: BsplineRangeScale.unscaleUvFromOrderedFaceBasis(outcome.uv, rangeScale)
                }))
            }
            pendingExport = true
            return options.deferExports === true ? current : materialize()
        }
    }
}
