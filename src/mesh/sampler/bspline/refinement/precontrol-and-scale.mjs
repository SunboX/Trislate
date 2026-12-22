import { ControlNodeInsertion } from './control-node-insertion.mjs'
import { BsplineRefinementCandidates } from './candidate-collection.mjs'
import { BsplineRangeScale } from './range-scale.mjs'
import { ScaledConstraintTriangulation } from './scaled-constrained-triangulation.mjs'
import { ReplayStateExport } from '../polygons/replay-state-export.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { DelaunayTriangles } from '../polygons/triangle-cleanup.mjs'
import { StructuredBsplinePolygon } from '../polygons/sample.mjs'
import { TriangleRefinement } from '../../triangulation/triangle-refinement.mjs'
import { createRegisteredReplayInsertionSession } from './registered-replay-insertion-session.mjs'
import { ReplayInteriorInsertion } from '../polygons/interior-insertion.mjs'
import { resolveDelaunayInsertionOrder } from '../polygons/boundary-triangles.mjs'
import { allocateInteriorNodeIndices } from '../polygons/interior-node-allocation.mjs'
import { MinSizeRejection } from './min-size-rejection.mjs'

/** Prepares scaled control geometry and initial replay constraints for B-spline surfaces. */
export class BsplinePrecontrol {
    static #CIRCLE_SELECTION_TOLERANCE = 1e-18

    /**
     * Applies pre-control insertion for accepted interior range-splitter nodes.
     *
     * @param {number[][]} boundaryUvs Ordered polygon boundary UVs.
     * @param {number[][]} interiorUvs Candidate interior seed UVs.
     * @param {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number}|null} rangeScale Face-basis scale.
     * @param {{uv: number[], outcome: string}[]} [replayEntries=[]] Mutable replay decision log.
     * @param {'delaunay'|'incremental'|'bowyer_watson'} [triangulationMode='delaunay'] Pre-control triangulation mode.
     * @param {'filtered'|'lawson'|'replay'} [constraintMode='filtered'] Boundary constraint replay mode.
     * @param {number} [frontierEdgeSkipDistanceFactor] Boundary-edge proximity factor for the free-vertex gate.
     * @param {'sum'|'source'} [preControlCandidateOrdering='sum'] Range-node insertion ordering.
     * @param {number[][]|null} [constraintEdges=null] Explicit boundary-link seed order.
     * @param {'source'|'sum'} [boundaryInsertionOrder='sum'] Boundary node insertion order.
     * @param {'filtered'|'ordered_polygon'|'classifier_replay'|undefined} [boundaryBaseMode=undefined] Boundary-base triangulation mode.
     * @param {number[][]|undefined} [boundaryBaseUvs=undefined] Boundary loop used for polygon base.
     * @param {boolean} [cleanupAtEnd=true] Whether each replay insertion compacts loose nodes.
     * @param {boolean} [finalizeReplayFrontierAdjust=true] Whether to run frontier adjustment after the last seed insertion.
     * @param {boolean} [preserveReplayTriangleOrder=false] Whether to keep replay packed-map triangle order.
     * @param {boolean} [debugPreControlSnapshots=false] Whether to attach temporary per-step triangulation snapshots.
     * @param {boolean} [initialReplayFrontierAdjust=false] Whether to adjust the constrained frontier before inserting surface nodes.
     * @param {'stored'|'boundary'} [constraintEdgeOrderMode='stored'] Interpretation of explicit constraint-edge directions.
     * @param {number[][]|null} [constraintBoundaryEdges=null] Explicit material-boundary traversal independent of stored link direction.
     * @param {'filtered'|'lawson'|'replay'|undefined} [initialConstraintMode=undefined] Optional constraint mode used only while constructing the boundary frontier.
     * @param {boolean} [processEmptyReplayBatch=false] Generated nodes existed, but all were rejected by the classifier.
     * @param {function(number[], number[]): void|null} [registerNodePosition=null] Evaluates XYZ in pre-sort registration order.
     * @param {(function(number[]): number)|null} [registerNodeIndex=null] Persistent face vertex tool, seeded by the boundary pcurves.
     * @param {true|'private'} [retainReplayState=true] Publish the replay graph or transfer its ownership to the enclosing refinement.
     * @returns {{interiorUvs: number[][], triangulation: object|null}} Retained seed UVs and optional replay triangulation.
     */
    static retainPreControlInteriorUvs(
        boundaryUvs,
        interiorUvs,
        rangeScale,
        replayEntries = [],
        triangulationMode = 'delaunay',
        constraintMode = 'filtered',
        frontierEdgeSkipDistanceFactor,
        preControlCandidateOrdering = 'sum',
        constraintEdges = null,
        boundaryInsertionOrder = 'sum',
        boundaryBaseMode = undefined,
        boundaryBaseUvs = undefined,
        cleanupAtEnd = true,
        finalizeReplayFrontierAdjust = true,
        preserveReplayTriangleOrder = false,
        debugPreControlSnapshots = false,
        initialReplayFrontierAdjust = false,
        constraintEdgeOrderMode = 'stored',
        constraintBoundaryEdges = null,
        initialConstraintMode = undefined,
        processEmptyReplayBatch = false,
        registerNodePosition = null,
        registerNodeIndex = null,
        retainReplayState = true
    ) {
        if (!rangeScale || boundaryUvs.length < 3 || (interiorUvs.length === 0 && !processEmptyReplayBatch)) {
            for (const uv of interiorUvs) {
                replayEntries.push({
                    uv: uv.slice(),
                    outcome: 'inserted'
                })
            }
            return {
                interiorUvs: interiorUvs.slice(),
                triangulation: null
            }
        }

        // The frontier is indexed by node ID before coordinate scaling.
        const boundaryEdgeKeys = BsplineRefinementCandidates.buildBoundaryEdgeKeys(boundaryUvs.length, constraintEdges)
        const registerBeforeInsertion = triangulationMode === 'bowyer_watson' && constraintMode === 'replay'
        const registeredUvs = registerBeforeInsertion && registerNodeIndex ? boundaryUvs.slice() : null
        // Register each original point and append the returned ID. A
        // tolerance match reuses the stored UV and movability before Delaunay vertex insertion
        // heap-sorts the batch, including previously allocated frontier vertices.
        const orderedInteriorUvs = interiorUvs.map((candidateUv, index) => {
            const nodeId = registeredUvs ? registerNodeIndex(candidateUv) : -1
            const uv = registeredUvs ? (registeredUvs[nodeId] ??= candidateUv) : candidateUv
            if (registerBeforeInsertion) {
                registerNodePosition?.(candidateUv, uv)
            }
            return { uv, computedScaledUv: BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, rangeScale), nodeId, index }
        })
        if (preControlCandidateOrdering !== 'source') {
            const heapOrder = resolveDelaunayInsertionOrder(
                orderedInteriorUvs.map((entry) => entry.computedScaledUv),
                0,
                'sum'
            )
            const orderBySourceIndex = new Map(heapOrder.map((sourceIndex, orderIndex) => [sourceIndex, orderIndex]))
            orderedInteriorUvs.sort((left, right) => orderBySourceIndex.get(left.index) - orderBySourceIndex.get(right.index))
        }

        const retainedInteriorUvs = []
        let currentTriangulation = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(
            boundaryUvs,
            [],
            rangeScale,
            triangulationMode,
            initialConstraintMode ?? constraintMode,
            {
                applyReplayFrontierAdjust: initialReplayFrontierAdjust,
                constraintEdges,
                constraintBoundaryEdges,
                constraintEdgeOrderMode,
                boundaryInsertionOrder,
                boundaryBaseMode,
                boundaryBaseUvs,
                preserveReplayTriangleOrder,
                debugBoundaryReplay: debugPreControlSnapshots,
                retainReplayState
            }
        )
        const boundaryReplay = currentTriangulation.boundaryReplay
        // Snapshot after constraint enforcement and before Delaunay vertex insertion mutates the live frontier.
        const frontierSnapshot = debugPreControlSnapshots
            ? {
                  positions: currentTriangulation.positions.map((uv) => uv.slice()),
                  indices: currentTriangulation.indices.slice(),
                  triangleOrders: currentTriangulation.triangleOrders?.slice()
              }
            : undefined

        if (registerBeforeInsertion) {
            // Register every range node classified as inside the face before
            // sorting the IDs for insertion. A failed Watson insertion leaves the node
            // allocated, including IDs reused from the removed auxiliary triangle.
            const positions = registeredUvs
                ? currentTriangulation.positions.concat(registeredUvs.slice(boundaryUvs.length).map((uv) => uv.slice()))
                : allocateInteriorNodeIndices(currentTriangulation.positions, interiorUvs, true).positions
            const appendedPositions = positions.slice(currentTriangulation.positions.length)
            currentTriangulation = {
                ...currentTriangulation,
                positions,
                nodeEvaluationUvs: [
                    ...(currentTriangulation.nodeEvaluationUvs ?? currentTriangulation.positions),
                    ...appendedPositions.map((uv) => uv.slice())
                ],
                // Existing nodes already carry their registered coordinates. A fresh
                // scale/unscale round trip can change a Watson predicate by an ULP.
                scaledPositions: currentTriangulation.scaledPositions
                    ? [
                          ...currentTriangulation.scaledPositions,
                          ...appendedPositions.map((uv) => BsplineRangeScale.scaleUvToFaceBasis(uv, rangeScale))
                      ]
                    : undefined,
                computedScaledPositions: [
                    ...(currentTriangulation.computedScaledPositions ??
                        currentTriangulation.positions.map((uv) => BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, rangeScale))),
                    ...appendedPositions.map((uv) => BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, rangeScale))
                ]
            }
        }

        /**
         * Records Delaunay vertex insertion diagnostics without retaining mutable node, index or edge arrays.
         * @param {number[]} uv Point in the support surface’s UV parameter space.
         * @param {string} outcome Outcome used by the operation.
         * @param {object} mesh Input mesh supplying `positions`, `indices`, `replayState`.
         * @param {unknown[]|undefined} attempts Attempts used by the operation.
         * @returns {void} Updates the supplied mesh.
         */
        function recordReplayEntry(uv, outcome, mesh, attempts) {
            const entry = { uv: uv.slice(), outcome }
            if (debugPreControlSnapshots) {
                entry.positions = mesh.positions.map((position) => position.slice())
                entry.indices = mesh.indices.slice()
                entry.replayStats = BsplinePrecontrol.#buildPreControlReplayStateStats(mesh.replayState)
                if (attempts) {
                    entry.replayOutcomes = attempts.map((attempt) => ({ ...attempt, uv: attempt.uv.slice() }))
                }
            }
            replayEntries.push(entry)
        }

        if (
            registeredUvs &&
            !cleanupAtEnd &&
            finalizeReplayFrontierAdjust &&
            currentTriangulation.replayState &&
            currentTriangulation.indices.length >= 3 &&
            frontierEdgeSkipDistanceFactor === undefined
        ) {
            // Mesh node insertion calls Delaunay vertex insertion once with every returned mesh vertex index ID.
            // Each candidate uses the live circumcircle index exactly once. A retry can rebuild the cavity
            // without allocating a node, so retain its attempt and inspect active incidence separately.
            const positions = debugPreControlSnapshots
                ? currentTriangulation.computedScaledPositions.map((uv) => BsplineRangeScale.unscaleUvFromOrderedFaceBasis(uv, rangeScale))
                : null
            let replayIndex = 0
            const updated = ControlNodeInsertion.insertInteriorUvsIntoScaledTriangulation(
                boundaryUvs,
                currentTriangulation,
                orderedInteriorUvs.map((entry) => entry.uv),
                rangeScale,
                constraintMode,
                {
                    registeredNodeIndices: orderedInteriorUvs.map((entry) => entry.nodeId),
                    interiorInsertionOrder: 'source',
                    forceReplayFrontierAdjust: true,
                    constraintEdges,
                    constraintBoundaryEdges,
                    constraintEdgeOrderMode,
                    preserveReplayTriangleOrder,
                    cleanupAtEnd: false,
                    consumeReplayState: true,
                    collectReplayDetails: debugPreControlSnapshots,
                    /**
                     * Records the state of the triangulation at each attempted node insertion.
                     * @param {object} state Working state shared by this operation.
                     * @param {object} attempt Input attempt supplying `outcome`, `uv`.
                     * @param {boolean} wasActive Whether to was active.
                     * @returns {void} Updates the supplied state.
                     */
                    captureReplayNode(state, attempt, wasActive) {
                        const { uv } = orderedInteriorUvs[replayIndex++]
                        const outcome = attempt?.outcome ?? 'skipped_no_triangle'
                        if (outcome === 'inserted' && !wasActive) {
                            retainedInteriorUvs.push(uv)
                        }
                        let mesh
                        let attempts
                        if (debugPreControlSnapshots) {
                            // The solver records this domain before the single constraint enforcement at batch end.
                            const { triangles, triangleOrders } = ReplayStateExport.exportTriangulation(state)
                            const indices = triangles.flat()
                            mesh = { positions, indices, triangleOrders, replayState: state }
                            if (!preserveReplayTriangleOrder) {
                                mesh.indices = ScaledConstraintTriangulation.orderTrianglesByInsertedVertexTier(
                                    mesh,
                                    boundaryUvs.length
                                ).indices
                            }
                            if (outcome === 'inserted') {
                                attempts = [{ ...attempt, uv: BsplineRangeScale.unscaleUvFromOrderedFaceBasis(attempt.uv, rangeScale) }]
                            }
                        }
                        recordReplayEntry(uv, outcome, mesh, attempts)
                    }
                }
            )
            return { interiorUvs: retainedInteriorUvs, triangulation: { ...updated, boundaryReplay, frontierSnapshot } }
        }

        let ownsReplayBranch = false
        let insertionSession = null
        for (const { uv, computedScaledUv: scaledCandidate, nodeId } of orderedInteriorUvs) {
            // The preliminary free-vertex proximity gate does not apply to a reused
            // frontier ID. The containment test still runs against the actual live links.
            const outcome =
                nodeId >= 0 && nodeId < boundaryUvs.length
                    ? 'inserted'
                    : BsplinePrecontrol.resolvePreControlReplayDecision(
                          currentTriangulation,
                          scaledCandidate,
                          boundaryEdgeKeys,
                          frontierEdgeSkipDistanceFactor,
                          insertionSession ? { useLiveReplayState: true } : null
                      )
            if (outcome !== 'inserted') {
                recordReplayEntry(uv, outcome, currentTriangulation)
                continue
            }

            const sessionResult = insertionSession?.insert(uv)
            if (!sessionResult) {
                if (insertionSession) {
                    currentTriangulation = insertionSession.materialize()
                }
                insertionSession = null
            }
            // After the first branch is materialized, every insertion result replaces it,
            // including failed node retries. No snapshot owns it. With registered nodes the
            // first result replaces the frontier mesh as well, so that graph is transferred
            // in place of a fork whose source would be discarded unread.
            const consumeReplayState = ownsReplayBranch || registerBeforeInsertion
            if (!sessionResult && !ownsReplayBranch && consumeReplayState) {
                ReplayInteriorInsertion.adoptReplayBranch(currentTriangulation.replayState)
            }
            const insertedTriangulation =
                sessionResult ??
                ControlNodeInsertion.insertInteriorUvsIntoScaledTriangulation(
                    boundaryUvs,
                    currentTriangulation,
                    [uv],
                    rangeScale,
                    constraintMode,
                    {
                        applyReplayFrontierAdjust: false,
                        constraintEdges,
                        constraintBoundaryEdges,
                        constraintEdgeOrderMode,
                        cleanupAtEnd: registerBeforeInsertion ? false : cleanupAtEnd,
                        consumeReplayState,
                        preserveReplayTriangleOrder,
                        collectReplayOutcomes: debugPreControlSnapshots || registerBeforeInsertion,
                        collectReplayDetails: debugPreControlSnapshots
                    }
                )
            // Delaunay vertex insertion also retries IDs already present in live triangles.
            // Its cavity rebuild can change element/link lineage without allocating a
            // new node, so a zero new-node count must not discard that updated state.
            const retriedExistingNode =
                registerBeforeInsertion && insertedTriangulation.replayOutcomes?.some((entry) => entry.outcome === 'inserted')
            if (registerBeforeInsertion) {
                currentTriangulation = insertedTriangulation
                ownsReplayBranch = true
                if (!insertionSession && !debugPreControlSnapshots) {
                    insertionSession = createRegisteredReplayInsertionSession(boundaryUvs.length, currentTriangulation, rangeScale, {
                        constraintEdges,
                        preserveReplayTriangleOrder,
                        deferExports: true
                    })
                }
            }
            if (insertedTriangulation.insertedUvs.length === 0 && !retriedExistingNode) {
                recordReplayEntry(uv, 'skipped_no_triangle', currentTriangulation)
                continue
            }

            if (insertedTriangulation.insertedUvs.length > 0) {
                retainedInteriorUvs.push(uv)
            }
            currentTriangulation = insertedTriangulation
            recordReplayEntry(uv, outcome, currentTriangulation, insertedTriangulation.replayOutcomes)
        }

        if (insertionSession) {
            currentTriangulation = insertionSession.materialize()
        }
        if (finalizeReplayFrontierAdjust !== false) {
            // The closing constraint enforcement batch replaces currentTriangulation, whose graph no
            // recorded entry or snapshot retains. Transfer it in place of a fork.
            ReplayInteriorInsertion.adoptReplayBranch(currentTriangulation.replayState)
        }
        const finalizedTriangulation =
            finalizeReplayFrontierAdjust === false
                ? currentTriangulation
                : ControlNodeInsertion.insertInteriorUvsIntoScaledTriangulation(
                      boundaryUvs,
                      currentTriangulation,
                      [],
                      rangeScale,
                      constraintMode,
                      {
                          forceReplayFrontierAdjust: true,
                          constraintEdges,
                          constraintBoundaryEdges,
                          constraintEdgeOrderMode,
                          cleanupAtEnd,
                          preserveReplayTriangleOrder,
                          consumeReplayState: true
                      }
                  )

        return {
            interiorUvs: retainedInteriorUvs,
            triangulation: {
                ...finalizedTriangulation,
                boundaryReplay,
                frontierSnapshot
            }
        }
    }

    /**
     * Applies the pre-control accepted-seed walk for one candidate in the current triangulation.
     *
     * Retriangulation around inserted vertices scans every containing triangle selected
     * by the circle tool, keeps looking after a frontier-adjacent hit, and only gives up when every
     * containing path still lands on the non-free frontier gate. Replaying that triangle scan closes
     * the remaining gap that a static distance-to-boundary filter leaves on the pure-spline shoulder
     * family.
     *
     * @param {{positions: number[][], scaledPositions?: number[][], computedScaledPositions?: number[][], indices: number[]}} triangulation Current ordered triangulation.
     * @param {number[]} scaledCandidate Candidate UV in ordered face-basis coordinates.
     * @param {Set<string>} boundaryEdgeKeys Stable non-free boundary edge keys.
     * @param {number} [frontierEdgeSkipDistanceFactor] Boundary-edge proximity factor for the free-vertex gate.
     * @param {{useStoredTriangleOrientation?: boolean, edgeStrictStoredContainment?: boolean, invertStoredEdgeContainment?: boolean, candidateSource?: string, candidateUv?: number[]}|null} [classificationOptions=null] Containment options.
     * @returns {'inserted'|'skipped_frontier'|'skipped_no_triangle'} Ordered replay outcome.
     * @internal
     */
    static resolvePreControlReplayDecision(
        triangulation,
        scaledCandidate,
        boundaryEdgeKeys,
        frontierEdgeSkipDistanceFactor,
        classificationOptions = null
    ) {
        const debugControlReplayValue = typeof process !== 'undefined' ? process?.env?.DEBUG_CONTROL_REPLAY_UV : null
        const debugControlReplay =
            typeof debugControlReplayValue === 'string' &&
            debugControlReplayValue.length > 0 &&
            debugControlReplayValue === classificationOptions?.candidateUv?.map((value) => Number(value.toFixed(6))).join(',')
        const liveState = classificationOptions?.useLiveReplayState === true ? triangulation.replayState : null
        // Retriangulation around inserted vertices queries the retained
        // Circumcircle index before Contains. The registered insertion session updates this
        // same selector as links/elements change; rebuilding every circle for every
        // range node repeats work already retained by the data structure.
        const selectedIds = !debugControlReplay ? liveState?.computedCircleSelection?.selectTriangleIds?.(scaledCandidate) : null
        const liveTriangles = selectedIds ? null : liveState?.triangles.values()
        const triangleCount = selectedIds ? selectedIds.length : liveState ? liveState.triangles.size : triangulation.indices.length / 3
        if (triangleCount === 0) {
            return 'skipped_no_triangle'
        }

        let touchedFreeEdge = false
        let skippedOnFrontier = false
        const scaledPositions = triangulation.computedScaledPositions?.length
            ? triangulation.computedScaledPositions
            : triangulation.scaledPositions?.length
              ? triangulation.scaledPositions
              : triangulation.positions
        for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex += 1) {
            const offset = triangleIndex * 3
            const triangle = liveState
                ? selectedIds
                    ? liveState.triangles.get(selectedIds[triangleIndex])
                    : liveTriangles.next().value
                : null
            if (liveState && !triangle) {
                continue
            }
            const triangleVertexIndices = liveState
                ? ReplayStateExport.resolveTriangleNodes(liveState, triangle)
                : [triangulation.indices[offset], triangulation.indices[offset + 1], triangulation.indices[offset + 2]]
            if (!triangleVertexIndices) {
                continue
            }
            if (
                !selectedIds &&
                !BsplinePrecontrol.#isPointInTriangleCircumcircle(scaledPositions, triangleVertexIndices, scaledCandidate)
            ) {
                continue
            }

            const classification = BsplinePrecontrol.classifyPreControlTriangle(
                scaledPositions,
                triangleVertexIndices,
                scaledCandidate,
                boundaryEdgeKeys,
                frontierEdgeSkipDistanceFactor,
                classificationOptions
            )
            if (debugControlReplay) {
                console.error(
                    'DEBUG_CONTROL_REPLAY_TRIANGLE',
                    JSON.stringify({
                        triangleIndex,
                        triangleVertexIndices,
                        triangleUvs: triangleVertexIndices.map((index) => scaledPositions[index]),
                        classification
                    })
                )
            }
            if (!classification.contains) {
                continue
            }

            if (classification.outcome === 'skipped_frontier') {
                skippedOnFrontier = true
                continue
            }
            if (classification.outcome === 'touches_free_edge') {
                touchedFreeEdge = true
                continue
            }

            if (debugControlReplay) {
                console.error('DEBUG_CONTROL_REPLAY_RESULT', JSON.stringify({ outcome: 'inserted', triangleIndex }))
            }
            return 'inserted'
        }

        if (skippedOnFrontier) {
            if (debugControlReplay) {
                console.error('DEBUG_CONTROL_REPLAY_RESULT', JSON.stringify({ outcome: 'skipped_frontier' }))
            }
            return 'skipped_frontier'
        }
        if (touchedFreeEdge) {
            // Triangle containment test accepts points on free links. Delaunay vertex insertion only checks the
            // link's movability; the origin of a generated control node is not available there.
            const outcome = 'inserted'
            if (debugControlReplay) {
                console.error('DEBUG_CONTROL_REPLAY_RESULT', JSON.stringify({ outcome }))
            }
            return outcome
        }

        if (debugControlReplay) {
            console.error('DEBUG_CONTROL_REPLAY_RESULT', JSON.stringify({ outcome: 'skipped_no_triangle' }))
        }
        return 'skipped_no_triangle'
    }

    /**
     * Classifies one candidate against one oriented triangle in the current ordered replay mesh.
     *
     * @param {number[][]} scaledPositions Current replay triangulation positions in face-basis coordinates.
     * @param {number[]} triangleVertexIndices Triangle vertex indices.
     * @param {number[]} scaledCandidate Candidate UV in ordered face-basis coordinates.
     * @param {Set<string>} boundaryEdgeKeys Stable non-free boundary edge keys.
     * @param {number} [frontierEdgeSkipDistanceFactor] Boundary-edge proximity factor for the free-vertex gate.
     * @param {{useStoredTriangleOrientation?: boolean, edgeStrictStoredContainment?: boolean, invertStoredEdgeContainment?: boolean, candidateSource?: string, candidateUv?: number[]}|null} [options=null] Containment options.
     * @returns {{contains: boolean, strictContains?: boolean, edgeKey?: string, outcome: 'inserted'|'skipped_frontier'|'touches_free_edge'}} Triangle classification.
     * @internal
     */
    static classifyPreControlTriangle(
        scaledPositions,
        triangleVertexIndices,
        scaledCandidate,
        boundaryEdgeKeys,
        frontierEdgeSkipDistanceFactor,
        options = null
    ) {
        const replayTolerance = 1e-12
        const storedTriangle = {
            points: triangleVertexIndices.map((index) => scaledPositions[index]),
            indices: triangleVertexIndices.slice()
        }
        const orientedTriangle = BsplinePrecontrol.#orientTriangleVertices(scaledPositions, triangleVertexIndices)
        let computedTriangle = options?.useStoredTriangleOrientation === true ? storedTriangle : orientedTriangle
        let edgeDistances = BsplinePrecontrol.calculateTriangleDistances(computedTriangle.points, scaledCandidate)
        if (options?.edgeStrictStoredContainment === true) {
            const storedEdgeDistances = BsplinePrecontrol.#resolveStoredTriangleEdgeDistances(
                storedTriangle.points,
                scaledCandidate,
                options
            )
            if (storedEdgeDistances && storedEdgeDistances.minDistanceSquared <= 1e-24) {
                computedTriangle = storedTriangle
                edgeDistances = storedEdgeDistances
            }
        }
        if (!edgeDistances) {
            return {
                contains: false,
                outcome: 'inserted'
            }
        }

        const boundaryFlags = [
            boundaryEdgeKeys.has(BsplineRefinementCandidates.buildEdgeKey(computedTriangle.indices[0], computedTriangle.indices[1])),
            boundaryEdgeKeys.has(BsplineRefinementCandidates.buildEdgeKey(computedTriangle.indices[1], computedTriangle.indices[2])),
            boundaryEdgeKeys.has(BsplineRefinementCandidates.buildEdgeKey(computedTriangle.indices[2], computedTriangle.indices[0]))
        ]
        const isBoundaryEdge = boundaryFlags[edgeDistances.edgeOn]
        const skipDistanceFactor = Number.isFinite(Number(frontierEdgeSkipDistanceFactor))
            ? Math.max(Number(frontierEdgeSkipDistanceFactor), 0)
            : 1 / 5
        const contains = edgeDistances.distances.every((value) => value >= 0)
        if (!contains) {
            return {
                contains: false,
                outcome: 'inserted'
            }
        }

        const touchedEdgeKey = BsplineRefinementCandidates.buildEdgeKey(
            computedTriangle.indices[edgeDistances.edgeOn],
            computedTriangle.indices[(edgeDistances.edgeOn + 1) % 3]
        )

        if (edgeDistances.minDistanceSquared > replayTolerance) {
            if (
                isBoundaryEdge &&
                skipDistanceFactor > 0 &&
                edgeDistances.distances[edgeDistances.edgeOn] < edgeDistances.edgeLengthSquared[edgeDistances.edgeOn] * skipDistanceFactor
            ) {
                return {
                    contains: true,
                    outcome: 'skipped_frontier'
                }
            }
        } else if (isBoundaryEdge) {
            return {
                contains: false,
                outcome: 'inserted'
            }
        } else {
            return {
                contains: true,
                strictContains: true,
                edgeKey: touchedEdgeKey,
                outcome: 'touches_free_edge'
            }
        }

        return {
            contains: true,
            outcome: 'inserted'
        }
    }

    /**
     * Orients one replay triangle counter-clockwise before evaluating ordered edge distances.
     *
     * The JS constrained polygon triangulator can emit mixed winding, while the geometry kernel evaluates the
     * containment predicate on consistently oriented triangle nodes. Normalizing the winding avoids
     * sign-flipped inside tests without introducing fixture-local templates.
     *
     * @param {number[][]} scaledPositions Current replay triangulation positions in face-basis coordinates.
     * @param {number[]} triangleVertexIndices Triangle vertex indices.
     * @returns {{points: number[][], indices: number[]}} Counter-clockwise triangle payload.
     * @private
     */
    static #orientTriangleVertices(scaledPositions, triangleVertexIndices) {
        const points = triangleVertexIndices.map((index) => scaledPositions[index])
        if (PlanarGeometry.signedTriangleArea2D(points[0], points[1], points[2]) >= 0) {
            return {
                points,
                indices: triangleVertexIndices.slice()
            }
        }

        return {
            points: [points[0], points[2], points[1]],
            indices: [triangleVertexIndices[0], triangleVertexIndices[2], triangleVertexIndices[1]]
        }
    }

    /**
     * Computes the edge-distance payload used by triangle containment test.
     *
     * @param {number[][]} trianglePoints Counter-clockwise triangle points in face-basis coordinates.
     * @param {number[]} scaledCandidate Candidate UV in ordered face-basis coordinates.
     * @returns {{distances: number[], edgeLengthSquared: number[], edgeOn: number, minDistanceSquared: number}|null} Distance payload.
     * @internal
     */
    static calculateTriangleDistances(trianglePoints, scaledCandidate) {
        const distances = []
        const edgeLengthSquared = []
        let edgeOn = 0
        let minDistanceSquared = Number.POSITIVE_INFINITY

        for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
            const first = trianglePoints[edgeIndex]
            const second = trianglePoints[(edgeIndex + 1) % 3]
            const edge = [second[0] - first[0], second[1] - first[1]]
            const lengthSquared = edge[0] * edge[0] + edge[1] * edge[1]
            if (lengthSquared <= 1e-18) {
                return null
            }

            const signedDistance = edge[0] * (scaledCandidate[1] - first[1]) - edge[1] * (scaledCandidate[0] - first[0])
            const distanceSquared = (signedDistance * signedDistance) / lengthSquared
            distances.push(signedDistance)
            edgeLengthSquared.push(lengthSquared)

            if (distanceSquared < minDistanceSquared) {
                minDistanceSquared = distanceSquared
                edgeOn = edgeIndex
            }
        }

        return {
            distances,
            edgeLengthSquared,
            edgeOn,
            minDistanceSquared
        }
    }

    /**
     * Reports whether one candidate falls below the ordered neighborhood min-size budget.
     * See `MinSizeRejection.rejects`, which owns the circle-tool neighborhood query.
     * @param {number[]} uv Candidate raw UV coordinate.
     * @param {number[]} position Candidate 3D position.
     * @param {{scaledPositions?: number[][], positions: number[][], indices: number[], rangeScale: object|null}} triangulation Current triangulation.
     * @param {{position: number[]}[]} evaluations Surface evaluations for the triangulation nodes.
     * @param {number} minSizeSquared Minimum allowed squared 3D spacing.
     * @param {object|null} [controlCircleState=null] Unfiltered live graph for the current registered control batch.
     * @param {{stamps: Uint32Array, generation: number, active: boolean}|null} [nodeVisits=null] Optional control-pass workspace.
     * @returns {boolean} `true` when the candidate should be rejected.
     * @internal
     */
    static rejectCandidateByMinSize(
        uv,
        position,
        triangulation,
        evaluations,
        minSizeSquared,
        controlCircleState = null,
        nodeVisits = null
    ) {
        return MinSizeRejection.rejects(uv, position, triangulation, evaluations, minSizeSquared, controlCircleState, nodeVisits)
    }

    /**
     * Removes duplicated and out-of-domain interior UV candidates.
     *
     * @param {number[][]} interiorUvs Candidate interior UVs.
     * @param {number[][]} boundaryUvs Ordered polygon boundary UV coordinates.
     * @param {(uv: number[]) => boolean} [domainContainsUv] Tolerance-aware classifier, when available.
     * @param {boolean} [preserveMultiplicity=false] Whether Delaunay vertex insertion must visit repeated registered IDs.
     * @returns {number[][]} Classified interior UVs, optionally retaining repeated batch entries.
     * @internal
     */
    static dedupeInteriorUvs(interiorUvs, boundaryUvs, domainContainsUv, preserveMultiplicity = false) {
        const deduped = []
        const seen = new Set()

        for (const uv of interiorUvs) {
            if (
                domainContainsUv
                    ? !domainContainsUv(uv)
                    : !PlanarGeometry.pointInsidePolygon(uv, boundaryUvs) ||
                      StructuredBsplinePolygon.pointOnPolygonBoundary2D(uv, boundaryUvs)
            ) {
                continue
            }

            const key = TriangleRefinement.trimmedUvKey(uv)
            if (!preserveMultiplicity && seen.has(key)) {
                continue
            }

            seen.add(key)
            deduped.push(uv.slice())
        }

        return deduped
    }

    /**
     * Summarizes replay-state link allocation history for result agreement diagnostics.
     *
     * @param {object|null|undefined} replayState Current replay mesh state.
     * @returns {{nextLinkId: number|null, linkCount: number, deletedLinkCount: number, deletedLinkIds: number[]}|null} Replay stats.
     * @private
     */
    static #buildPreControlReplayStateStats(replayState) {
        if (!replayState) {
            return null
        }

        return {
            nextLinkId: Number.isInteger(replayState.nextLinkId) ? replayState.nextLinkId : null,
            linkCount: replayState.links?.size ?? 0,
            deletedLinkCount: Array.isArray(replayState.deletedLinkIds) ? replayState.deletedLinkIds.length : 0,
            deletedLinkIds: Array.isArray(replayState.deletedLinkIds) ? replayState.deletedLinkIds.slice() : []
        }
    }

    /**
     * Reports whether a triangle belongs to the shot-circle candidate list for one point.
     *
     * A containment test runs only on triangles whose IDs were
     * returned by circumcircle lookup. A candidate can therefore be geometrically inside a
     * triangle and still be reported as `skipped_no_triangle` when no live triangle circumcircle shoots
     * that point.
     *
     * @param {number[][]} scaledPositions Current replay triangulation positions in face-basis coordinates.
     * @param {number[]} triangleVertexIndices Triangle vertex indices.
     * @param {number[]} scaledCandidate Candidate UV in ordered face-basis coordinates.
     * @returns {boolean} Whether the point is inside the triangle's expanded circumcircle.
     * @private
     */
    static #isPointInTriangleCircumcircle(scaledPositions, triangleVertexIndices, scaledCandidate) {
        const circumcircle = DelaunayTriangles.describeCircumcircle2D(
            scaledPositions[triangleVertexIndices[0]],
            scaledPositions[triangleVertexIndices[1]],
            scaledPositions[triangleVertexIndices[2]]
        )
        if (!circumcircle) {
            return false
        }

        const distanceSquared = (scaledCandidate[0] - circumcircle.center[0]) ** 2 + (scaledCandidate[1] - circumcircle.center[1]) ** 2
        const storedRadiusSquared = circumcircle.radius * circumcircle.radius
        return distanceSquared - storedRadiusSquared <= BsplinePrecontrol.#CIRCLE_SELECTION_TOLERANCE
    }

    /**
     * Computes edge distances in stored order, with an optional orientation reversal.
     *
     * @param {number[][]} trianglePoints Stored triangle points in face-basis coordinates.
     * @param {number[]} scaledCandidate Candidate UV in ordered face-basis coordinates.
     * @param {{invertStoredEdgeContainment?: boolean}|null} [options=null] Containment options.
     * @returns {{distances: number[], edgeLengthSquared: number[], edgeOn: number, minDistanceSquared: number}|null} Distance payload.
     * @private
     */
    static #resolveStoredTriangleEdgeDistances(trianglePoints, scaledCandidate, options = null) {
        const edgeDistances = BsplinePrecontrol.calculateTriangleDistances(trianglePoints, scaledCandidate)
        if (!edgeDistances || options?.invertStoredEdgeContainment !== true) {
            return edgeDistances
        }

        return {
            ...edgeDistances,
            distances: edgeDistances.distances.map((value) => -value)
        }
    }
}
