import { ReplayLinks } from './link-replay.mjs'
import { ElementDomain, LinkReuseQueue } from './element-domain.mjs'
import { NodeLinkIncidence, ReplayStateExport } from './node-incidence.mjs'
import { DirectInsertion, ReplayTriangles } from './cavity-state.mjs'
import { BoundaryConstraintEdges, ReplayTriangleGeometry, ReplayLinkIndex } from './boundary-constraint-edges.mjs'
import { ReplayCircumcircleSelection } from './replay-circle-selection.mjs'
import { ReplayInteriorInsertion } from './interior-insertion.mjs'
import { ReplayCavity } from './cavity-replay.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { StructuredBsplinePolygon, resolveDelaunayInsertionOrder } from './sample.mjs'
import { DelaunayTriangles } from './triangle-cleanup.mjs'
import { IntegerDataMap } from './cavity-edge-workspace.mjs'
import { collectEarlierDuplicateUvIds } from '../../geometry/uv-point-lookup.mjs'
import { IndexedLinkMap, PackedMap } from './packed-tables.mjs'

/** Removes meshing's auxiliary super-triangle elements from a replay element domain. */
class AuxiliarySuperElements {
    /**
     * Removes auxiliary elements from an element domain without publishing it as a packed map.
     *
     * The walk follows `forEachRebuiltId`, the order of a `PackedMap` freshly built from the
     * domain's Map order, which is what `orderEntriesByPackedMap` applies for a domain.
     * The ID and record snapshot is taken before any deletion, as `orderEntriesByPackedMap` does. Elements
     * still stored as signed links recover the triangle nodes from their first and last link without
     * materializing a mutable triangle record.
     *
     * @param {import('./types.mjs').ReplayMesh} replayState Current replay mesh state.
     * @param {import('./element-domain.mjs').ElementDomain} domain The state's element domain, private or published.
     * @param {number} firstSuperIndex First super-triangle node index.
     * @param {import('./cavity-edge-workspace.mjs').IntegerDataMap} loopEdges Loop-edge toggle map passed to every deletion.
     * @returns {void}
     */
    static removeFromPrivateDomain(replayState, domain, firstSuperIndex, loopEdges) {
        const removedIds = []
        domain.forEachRebuiltId((triangleId, page, offset) => {
            const links = replayState.links
            let firstInfo
            let lastInfo
            if (page) {
                firstInfo = page[offset]
                lastInfo = page[offset + 2]
            } else {
                const triangle = domain.get(triangleId)
                firstInfo = triangle.edgeOrientations[0] ? triangle.edgeIds[0] : -triangle.edgeIds[0]
                lastInfo = triangle.edgeOrientations[2] ? triangle.edgeIds[2] : -triangle.edgeIds[2]
            }
            const firstLink = links.get(Math.abs(firstInfo))
            const lastLink = links.get(Math.abs(lastInfo))
            if (!firstLink || !lastLink) {
                return
            }
            // Triangle node lookup: both nodes of the first link, then the
            // start node of the oriented last link.
            const first = firstInfo > 0 ? firstLink.firstNode : firstLink.lastNode
            const second = firstInfo > 0 ? firstLink.lastNode : firstLink.firstNode
            const third = lastInfo > 0 ? lastLink.firstNode : lastLink.lastNode
            if (first >= firstSuperIndex || second >= firstSuperIndex || third >= firstSuperIndex) {
                removedIds.push(triangleId)
            }
        })
        for (const triangleId of removedIds) {
            ReplayLinks.deleteTriangle(replayState, triangleId, loopEdges)
        }
    }
}

/** Allocates and inserts the constraints of the polygon triangulation. */
export class ReplayBoundaryTriangles {
    static #DELAUNAY_BOX_MARGIN = 1e-9

    /**
     * Builds the ordered boundary base triangulation with persistent element ids.
     *
     * The initial Bowyer-Watson pass allocates triangle ids monotonically as points are inserted,
     * then removes super-triangle and external elements without compacting the id space. Returning the
     * surviving ids lets later replay states preserve the active triangle set order.
     *
     * @param {number[][]} boundaryUvs Ordered polygon boundary UV coordinates.
     * @param {number[][]} positions Full point pool without super-triangle nodes.
     * @param {{boundaryInsertionOrder?: 'source'|'sum', constraintEdges?: number[][], constraintBoundaryEdges?: number[][], constraintEdgeOrderMode?: 'stored'|'boundary', geometryScale?: object|null, circleCellCounts?: number[], replaySquaredTolerance?: number, debugBoundaryReplay?: boolean}} [options={}] Insertion-order hints.
     * @returns {{triangles: number[][], triangleOrders: number[], replayState: object}} Live boundary triangles, element ids, and replay state.
     * @internal
     */
    static buildBaseTriangulation(boundaryUvs, positions, options = {}) {
        const result = ReplayBoundaryTriangles.buildPrivateBaseTriangulation(boundaryUvs, positions, options)
        ReplayLinkIndex.release(result.replayState)
        return result
    }

    /**
     * Builds a boundary mesh for one triangulation operation before any live graph is published.
     * @param {number[][]} boundaryUvs Registered boundary vertices in face parameters.
     * @param {number[][]} positions All nodes before adding the auxiliary super triangle.
     * @param {import('./types.mjs').ReplayPolygonOptions} [options={}] Insertion order, constraints and optional diagnostic outputs.
     * @param {boolean} [privateDomain=false] Whether the owning operation can use and publish compact element and adjacency storage.
     * @param {boolean|'boundary'} [exportDomain=true] True snapshots triangle triplets, false leaves export to
     *     the caller. 'boundary' allows a disposable private graph to return only flat indices and IDs
     *     when it is already closed and the remaining repair passes cannot change those outputs.
     * @param {number[][]|null} [metricPositions=null] Positions in the metric of the mesher when the caller has already
     * transformed them with the same `geometryScale`; they are only read. Null derives them here.
     * @returns {{triangles: number[][]|null, triangleOrders: number[]|null, replayState: import('./types.mjs').ReplayMesh,
     *     boundaryReplay?: object[]|null, frontierAdjusted?: boolean, preAuxiliaryRemoval?: object|null}|
     *     {completedBoundary: {indices: number[], triangleOrders: number[]}}} Live graph with optional snapshot and diagnostics,
     *     or just the final element stream when the graph was discarded.
     * @throws {import('../../triangulation/frontier.mjs').MeshingFailure} When an edge would have three incident elements.
     */
    static buildPrivateBaseTriangulation(
        boundaryUvs,
        positions,
        options = {},
        privateDomain = false,
        exportDomain = true,
        metricPositions = null
    ) {
        if ((boundaryUvs?.length ?? 0) < 3 || (positions?.length ?? 0) < 3) {
            return {
                triangles: [],
                triangleOrders: [],
                replayState: ReplayBoundaryTriangles.#createEmptyReplayState(privateDomain)
            }
        }

        const geometryPositions =
            metricPositions ?? StructuredBsplinePolygon.resolveTriangulationGeometryPositions(positions, options?.geometryScale)
        const allPoints = positions.map((uv) => uv.slice())
        const allGeometryPoints = geometryPositions.map((uv) => uv.slice())
        const bounds = ReplayTriangleGeometry.coordinateBounds(positions)
        const geometryBounds = ReplayTriangleGeometry.coordinateBounds(geometryPositions)
        const uMin = bounds[0] - ReplayBoundaryTriangles.#DELAUNAY_BOX_MARGIN
        const uMax = bounds[1] + ReplayBoundaryTriangles.#DELAUNAY_BOX_MARGIN
        const vMin = bounds[2] - ReplayBoundaryTriangles.#DELAUNAY_BOX_MARGIN
        const vMax = bounds[3] + ReplayBoundaryTriangles.#DELAUNAY_BOX_MARGIN
        const geometryUMin = geometryBounds[0] - ReplayBoundaryTriangles.#DELAUNAY_BOX_MARGIN
        const geometryUMax = geometryBounds[1] + ReplayBoundaryTriangles.#DELAUNAY_BOX_MARGIN
        const geometryVMin = geometryBounds[2] - ReplayBoundaryTriangles.#DELAUNAY_BOX_MARGIN
        const geometryVMax = geometryBounds[3] + ReplayBoundaryTriangles.#DELAUNAY_BOX_MARGIN
        const deltaU = uMax - uMin
        const deltaV = vMax - vMin
        const deltaMin = Math.min(deltaU, deltaV)
        const deltaMax = Math.max(deltaU, deltaV)
        const delta = deltaU + deltaV
        const midU = (uMin + uMax) / 2
        const geometryDeltaU = geometryUMax - geometryUMin
        const geometryDeltaV = geometryVMax - geometryVMin
        const geometryDeltaMin = Math.min(geometryDeltaU, geometryDeltaV)
        const geometryDeltaMax = Math.max(geometryDeltaU, geometryDeltaV)
        const geometryDelta = geometryDeltaU + geometryDeltaV
        const geometryMidU = (geometryUMin + geometryUMax) / 2
        const firstSuperIndex = allPoints.length
        allPoints.push([midU, vMax + deltaMax], [uMin - delta, vMin - deltaMin], [uMax + delta, vMin - deltaMin])
        allGeometryPoints.push(
            [geometryMidU, geometryVMax + geometryDeltaMax],
            [geometryUMin - geometryDelta, geometryVMin - geometryDeltaMin],
            [geometryUMax + geometryDelta, geometryVMin - geometryDeltaMin]
        )

        const constraintEdgePairs = BoundaryConstraintEdges.resolveEdgePairs(boundaryUvs.length, options?.constraintEdges)
        const constrainedEdges = BoundaryConstraintEdges.buildEdgeSet(boundaryUvs.length, constraintEdgePairs)
        const replayState = ReplayBoundaryTriangles.#createEmptyReplayState(privateDomain)
        if (Array.isArray(options?.constraintBoundaryEdges)) {
            const frontier = options.constraintBoundaryEdges
            // Mesh generation registers a fixed internal link only outside the oriented frontier.
            // Compare against the validated, dense pairs so invalid or sparse inputs still take
            // the normal set difference. An empty constraint list selects the default loop.
            const hasRepetitions = constrainedEdges.size !== constraintEdgePairs.length
            if (privateDomain && !hasRepetitions && ReplayBoundaryTriangles.#sameFrontier(constraintEdgePairs, frontier)) {
                replayState.fixedEdgeKeys = new Set()
            } else {
                const frontierEdges = BoundaryConstraintEdges.buildEdgeSet(boundaryUvs.length, frontier)
                const slits = hasRepetitions ? BoundaryConstraintEdges.findSlits(boundaryUvs, frontier) : frontierEdges
                replayState.fixedEdgeKeys = new Set(
                    [...constrainedEdges].filter((key) => !frontierEdges.has(key) || (hasRepetitions && slits.has(key)))
                )
            }
        }
        // Remember the three super-triangle vertex IDs after removing the auxiliary
        // elements. The next node registrations reuse these IDs, so later batches
        // must still check them during cleanup.
        replayState.auxiliaryVertexIndices = new Set([firstSuperIndex, firstSuperIndex + 1, firstSuperIndex + 2])
        // Store node tolerances in the same scaled face basis as
        // the nodes. Reuse these tolerances for every subsequent insertion batch.
        replayState.squaredTolerance = options?.replaySquaredTolerance ?? options?.geometryScale?.replaySquaredTolerance
        replayState.computedCircleSelection = ReplayCircumcircleSelection.buildCircleSelectionContext(
            geometryPositions,
            allGeometryPoints,
            options?.circleCellCounts
        )
        // Register frontier links in wire, edge, pcurve and sample order.
        // Each segment enters the mesh immediately without a later sorting
        // pass. Callers that supply no link table therefore receive the
        // segments in stored loop order.
        for (const [firstIndex, secondIndex] of constraintEdgePairs) {
            ReplayTriangles.ensureLink(replayState, firstIndex, secondIndex, true)
        }

        const superEdgeInfos = [
            ReplayTriangles.ensureLink(replayState, firstSuperIndex, firstSuperIndex + 1, false),
            ReplayTriangles.ensureLink(replayState, firstSuperIndex + 1, firstSuperIndex + 2, false),
            ReplayTriangles.ensureLink(replayState, firstSuperIndex + 2, firstSuperIndex, false)
        ]
        const boundaryInsertionOrder = resolveDelaunayInsertionOrder(
            geometryPositions.slice(0, boundaryUvs.length),
            0,
            options?.boundaryInsertionOrder
        )
        const boundaryReplay = options?.debugBoundaryReplay === true ? [] : null
        if (boundaryInsertionOrder.length > 0) {
            const first = boundaryInsertionOrder[0]
            let initialReplayDetails = null
            if (privateDomain && !boundaryReplay && DirectInsertion.accepts(replayState)) {
                const deferred = DirectInsertion.seed(replayState, allGeometryPoints, first, superEdgeInfos)
                if (deferred) {
                    ReplayCavity.meshDeferredEdges(
                        allPoints,
                        allGeometryPoints,
                        replayState,
                        first,
                        constrainedEdges,
                        deferred.edgeInfos,
                        deferred.externalEdgeIds
                    )
                }
            } else {
                const superEdges = new IntegerDataMap(superEdgeInfos.map((info) => [Math.abs(info), info > 0]))
                initialReplayDetails = ReplayCavity.rebuildCavityTriangulation(
                    allPoints,
                    allGeometryPoints,
                    replayState,
                    superEdges,
                    first,
                    constrainedEdges,
                    boundaryReplay !== null
                )
            }
            const boundaryReplayOutcomes = boundaryReplay ? [] : null
            const insertionOptions = {
                vertexMovability: 'frontier',
                squaredTolerance: options?.replaySquaredTolerance,
                includeReplayDetails: boundaryReplay !== null,
                earlierDuplicateUvIds: collectEarlierDuplicateUvIds(allPoints, PlanarGeometry.pointsEqual)
            }
            for (const pointIndex of boundaryInsertionOrder) {
                ReplayBoundaryTriangles.insertReplayPoint(
                    allPoints,
                    allGeometryPoints,
                    replayState,
                    pointIndex,
                    constrainedEdges,
                    boundaryReplayOutcomes,
                    insertionOptions
                )
                if (boundaryReplay) {
                    const replayOutcome = boundaryReplayOutcomes.pop()
                    const replayTriangulation = ReplayStateExport.exportTriangulation(replayState)
                    boundaryReplay.push({
                        uv: allPoints[pointIndex].slice(),
                        positions: allPoints.map((uv) => uv.slice()),
                        indices: replayTriangulation.triangles.flat(),
                        triangleOrders: replayTriangulation.triangleOrders.slice(),
                        replayDetails:
                            replayOutcome?.replayDetails ?? (pointIndex === boundaryInsertionOrder[0] ? initialReplayDetails : null),
                        replayOutcome: replayOutcome?.outcome ?? null,
                        deletedLinkIds: replayState.deletedLinkIds.slice()
                    })
                }
            }
        }

        const frontierAdjusted = options?.applyReplayFrontierAdjust !== false
        if (privateDomain && exportDomain === 'boundary' && frontierAdjusted && !boundaryReplay) {
            const completedBoundary = ReplayStateExport.exportClosedBoundary(replayState, firstSuperIndex)
            if (completedBoundary) {
                ReplayLinkIndex.release(replayState, false)
                return { completedBoundary }
            }
        }
        if (frontierAdjusted) {
            // Process frontier constraints while all three super-triangle nodes
            // are still live. Remove their auxiliary elements only after the
            // frontier pass has rebuilt every material-side boundary polygon.
            ReplayCavity.applyReplayFrontierAdjust(
                allPoints,
                allGeometryPoints,
                replayState,
                // Mesh frontier reads the already allocated live links in packed-map order.
                null,
                constrainedEdges,
                firstSuperIndex,
                Array.isArray(options?.constraintBoundaryEdges)
            )
        }
        const preAuxiliaryRemoval =
            globalThis.process?.env?.TRACE_CAD_FRONTIER_ADJUST === '1' ? ReplayStateExport.exportTriangulation(replayState) : null
        ReplayBoundaryTriangles.#removeReplayAuxiliarySuperElements(replayState, firstSuperIndex)
        ReplayBoundaryTriangles.#eraseReplayStateFreeLinksInOrder(replayState)
        const replayTriangulation = exportDomain === true ? ReplayStateExport.exportTriangulation(replayState) : null

        return {
            triangles: replayTriangulation?.triangles ?? null,
            triangleOrders: replayTriangulation?.triangleOrders ?? null,
            replayState,
            boundaryReplay,
            frontierAdjusted,
            preAuxiliaryRemoval
        }
    }

    /**
     * Checks whether the stored constraints already list exactly the physical frontier links.
     * @param {number[][]} pairs Dense, validated pairs passed to mesh link insertion.
     * @param {number[][]} frontier Explicit directed boundary links, possibly unvalidated.
     * @returns {boolean} True if the undirected constraint set cannot contain a fixed internal link.
     */
    static #sameFrontier(pairs, frontier) {
        if (!pairs.length || pairs.length !== frontier.length) {
            return false
        }
        for (let index = 0; index < pairs.length; index++) {
            const pair = pairs[index]
            const edge = frontier[index]
            if (edge?.[0] !== pair[0] || edge?.[1] !== pair[1]) {
                return false
            }
        }
        return true
    }

    /**
     * Triangulates one polygon through an explicit constrained-Delaunay replay.
     *
     * The geometry kernel keeps the trim frontier as hard mesh constraints and only legalizes the
     * non-frontier diagonals around it. Replaying that policy more closely than the older
     * centroid-filtered unconstrained Delaunay path fixes the remaining pure-shoulder frontier drift.
     *
     * @param {number[][]} boundaryUvs Ordered boundary-loop UV coordinates.
     * @param {number[][]} interiorUvs Interior UV coordinates.
     * @param {number[][]} positions Combined boundary and interior UV positions.
     * @param {{boundaryInsertionOrder?: 'source'|'sum', interiorInsertionOrder?: 'source'|'sum', boundaryBaseMode?: 'filtered'|'ordered_polygon'|'classifier_replay', boundaryBaseUvs?: number[][], constraintEdges?: number[][], constraintEdgeOrderMode?: 'stored'|'boundary'}} [options={}] Insertion-order hints.
     * @returns {{positions: number[][], indices: number[]}} UV vertices plus triangle indices.
     * @internal
     */
    static triangulateLawsonConstrainedPolygon(boundaryUvs, interiorUvs, positions, options = {}) {
        const geometryPositions = StructuredBsplinePolygon.resolveTriangulationGeometryPositions(positions, options?.geometryScale)
        const constrainedEdges = BoundaryConstraintEdges.buildEdgeSet(boundaryUvs.length, options?.constraintEdges)
        const boundaryEdgeOrder = BoundaryConstraintEdges.buildEdgeOrder(
            boundaryUvs.length,
            options?.constraintEdges,
            options?.constraintEdgeOrderMode
        )
        const boundaryBaseTriangulation =
            options?.boundaryBaseMode === 'ordered_polygon'
                ? {
                      triangles: ReplayInteriorInsertion.remapPolygonBoundaryTriangles(
                          options?.boundaryBaseUvs?.length === boundaryUvs.length ? options.boundaryBaseUvs : boundaryUvs,
                          boundaryUvs,
                          ReplayTriangleGeometry.toTriangleTriplets(
                              ReplayInteriorInsertion.triangulateSimplePolygon(
                                  options?.boundaryBaseUvs?.length === boundaryUvs.length ? options.boundaryBaseUvs : boundaryUvs
                              ).indices
                          )
                      ),
                      triangleOrders: null
                  }
                : ReplayBoundaryTriangles.#buildFilteredReplayBoundaryBaseTriangulation(boundaryUvs, positions, options)
        let triangles = boundaryBaseTriangulation.triangles
        if (triangles.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        let triangleOrders =
            boundaryBaseTriangulation.triangleOrders ?? ReplayTriangleGeometry.buildSequentialTriangleOrderIds(triangles.length)
        let nextTriangleOrder = ReplayStateExport.resolveNextTriangleOrder(triangleOrders)
        const legalizedBaseTriangulation = DelaunayTriangles.legalizeWithOrder(
            geometryPositions,
            triangles,
            triangleOrders,
            constrainedEdges
        )
        triangles = legalizedBaseTriangulation.triangles
        triangleOrders = legalizedBaseTriangulation.triangleOrders

        const interiorInsertionOrder = resolveDelaunayInsertionOrder(interiorUvs, boundaryUvs.length, options?.interiorInsertionOrder)
        for (const pointIndex of interiorInsertionOrder) {
            const insertedTriangulation = ReplayBoundaryTriangles.insertConstrainedPointWithOrder(
                positions,
                triangles,
                triangleOrders,
                pointIndex,
                constrainedEdges,
                nextTriangleOrder
            )
            triangles = insertedTriangulation.triangles
            triangleOrders = insertedTriangulation.triangleOrders
            nextTriangleOrder = insertedTriangulation.nextTriangleOrder
        }

        const frontierAdjustedTriangulation = ReplayCavity.applyFrontierAdjustToTriangulation(
            positions,
            positions,
            triangles,
            triangleOrders,
            boundaryEdgeOrder,
            constrainedEdges
        )
        return {
            positions,
            indices: frontierAdjustedTriangulation.triangles.flat(),
            triangleOrders: frontierAdjustedTriangulation.triangleOrders
        }
    }

    /**
     * Inserts one point into the current constrained triangulation while keeping ordered element age.
     *
     * The geometry kernel preserves triangle ids across free-edge legalization and only appends ids for newly
     * created triangles. Carrying an explicit order payload through the Lawson replay keeps the later
     * face traversal closer to the active triangle order than rebuilding it from final connectivity.
     * When insertion is skipped, the result reuses the caller's triangle and order arrays.
     *
     * @param {number[][]} positions Full UV position list.
     * @param {number[][]} triangles Current triangle triplets.
     * @param {number[]} triangleOrders Ordered triangle order ids aligned with `triangles`.
     * @param {number} pointIndex Inserted point index.
     * @param {Set<string>} constrainedEdges Stable constrained boundary-edge keys.
     * @param {number} nextTriangleOrder Next ordered triangle order id.
     * @returns {{triangles: number[][], triangleOrders: number[], nextTriangleOrder: number}} Updated triangle triplets plus order ids.
     * @internal
     */
    static insertConstrainedPointWithOrder(positions, triangles, triangleOrders, pointIndex, constrainedEdges, nextTriangleOrder) {
        const point = positions[pointIndex]
        if (!point) {
            return {
                triangles,
                triangleOrders,
                nextTriangleOrder
            }
        }

        for (let positionIndex = 0; positionIndex < pointIndex; positionIndex += 1) {
            if (PlanarGeometry.pointsEqual(point, positions[positionIndex])) {
                return {
                    triangles,
                    triangleOrders,
                    nextTriangleOrder
                }
            }
        }

        for (let triangleIndex = 0; triangleIndex < triangles.length; triangleIndex += 1) {
            const triangle = triangles[triangleIndex]
            if (!DelaunayTriangles.pointInsideTriangle2D(point, positions[triangle[0]], positions[triangle[1]], positions[triangle[2]])) {
                continue
            }

            const touchedEdges = []
            for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
                const firstIndex = triangle[edgeIndex]
                const secondIndex = triangle[(edgeIndex + 1) % 3]
                if (PlanarGeometry.pointOnSegment2D(point, positions[firstIndex], positions[secondIndex])) {
                    touchedEdges.push([firstIndex, secondIndex])
                }
            }

            if (touchedEdges.length >= 2) {
                return {
                    triangles,
                    triangleOrders,
                    nextTriangleOrder
                }
            }

            if (touchedEdges.length === 1) {
                const [firstIndex, secondIndex] = touchedEdges[0]
                const key = BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex)
                if (constrainedEdges.has(key)) {
                    return {
                        triangles,
                        triangleOrders,
                        nextTriangleOrder
                    }
                }

                const adjacency = ReplayTriangleGeometry.buildTriangleEdgeAdjacency(triangles)
                const adjacentTriangles = adjacency.get(key) ?? []
                if (adjacentTriangles.length !== 2) {
                    return {
                        triangles,
                        triangleOrders,
                        nextTriangleOrder
                    }
                }

                const firstTriangleIndex = adjacentTriangles[0].triangleIndex
                const secondTriangleIndex = adjacentTriangles[1].triangleIndex
                const firstOppositeIndex = ReplayTriangleGeometry.resolveOppositeTriangleVertex(
                    triangles[firstTriangleIndex],
                    firstIndex,
                    secondIndex
                )
                const secondOppositeIndex = ReplayTriangleGeometry.resolveOppositeTriangleVertex(
                    triangles[secondTriangleIndex],
                    firstIndex,
                    secondIndex
                )
                const nextTriangles = []
                const nextTriangleOrders = []
                for (let currentTriangleIndex = 0; currentTriangleIndex < triangles.length; currentTriangleIndex += 1) {
                    if (currentTriangleIndex === firstTriangleIndex || currentTriangleIndex === secondTriangleIndex) {
                        continue
                    }

                    nextTriangles.push(triangles[currentTriangleIndex])
                    nextTriangleOrders.push(triangleOrders[currentTriangleIndex])
                }
                nextTriangles.push(
                    [firstOppositeIndex, firstIndex, pointIndex],
                    [firstOppositeIndex, pointIndex, secondIndex],
                    [secondOppositeIndex, secondIndex, pointIndex],
                    [secondOppositeIndex, pointIndex, firstIndex]
                )
                nextTriangleOrders.push(nextTriangleOrder, nextTriangleOrder + 1, nextTriangleOrder + 2, nextTriangleOrder + 3)
                return DelaunayTriangles.legalizeWithOrder(
                    positions,
                    nextTriangles,
                    nextTriangleOrders,
                    constrainedEdges,
                    nextTriangleOrder + 4
                )
            }

            const nextTriangles = []
            const nextTriangleOrders = []
            for (let currentTriangleIndex = 0; currentTriangleIndex < triangles.length; currentTriangleIndex += 1) {
                if (currentTriangleIndex === triangleIndex) {
                    continue
                }

                nextTriangles.push(triangles[currentTriangleIndex])
                nextTriangleOrders.push(triangleOrders[currentTriangleIndex])
            }
            nextTriangles.push(
                [triangle[0], triangle[1], pointIndex],
                [triangle[1], triangle[2], pointIndex],
                [triangle[2], triangle[0], pointIndex]
            )
            nextTriangleOrders.push(nextTriangleOrder, nextTriangleOrder + 1, nextTriangleOrder + 2)
            return DelaunayTriangles.legalizeWithOrder(
                positions,
                nextTriangles,
                nextTriangleOrders,
                constrainedEdges,
                nextTriangleOrder + 3
            )
        }

        return {
            triangles,
            triangleOrders,
            nextTriangleOrder
        }
    }

    /**
     * Inserts one point through the ordered boundary-first cavity replay.
     *
     * The solver starts from the containing frontier triangle, marks it for deletion unconditionally, and
     * then expands the deleted cavity only through neighboring unconstrained triangles whose
     * circumcircles contain the inserted point. Rebuilding that connected cavity is what preserves the
     * toroidal corner diagonal that the fully filtered Bowyer-Watson mesh still flips.
     *
     * @param {number[][]} positions Full raw UV position list.
     * @param {number[][]} geometryPositions Full geometry-position list used by replay predicates.
     * @param {{links: Map<number, {id: number, firstNode: number, lastNode: number, frontier: boolean, triangleIds: number[]}>, triangles: Map<number, {id: number, edgeIds: number[], edgeOrientations: boolean[]}>}} replayState Current replay mesh state.
     * @param {number} pointIndex Inserted point index.
     * @param {Set<string>} constrainedEdges Stable constrained boundary-edge keys.
     * @param {{pointIndex: number, uv: number[], outcome: string}[]|null} [replayOutcomes=null] Optional replay-outcome collector.
     * @param {{vertexMovability?: 'free'|'frontier', squaredTolerance?: number, includeReplayDetails?: boolean, earlierDuplicateUvIds?: Set<number>}} [options={}] Replay hints.
     * @returns {void}
     * @internal
     */
    static insertReplayPoint(positions, geometryPositions, replayState, pointIndex, constrainedEdges, replayOutcomes = null, options = {}) {
        const point = positions[pointIndex]
        const geometryPoint = geometryPositions[pointIndex]
        if (!point) {
            return
        }
        const debugReplay = ReplayTriangleGeometry.shouldDebugPoint(point)

        let isDuplicate = options?.earlierDuplicateUvIds?.has(pointIndex) ?? false
        if (!options?.earlierDuplicateUvIds) {
            for (let index = 0; index < pointIndex; index += 1) {
                if (PlanarGeometry.pointsEqual(point, positions[index])) {
                    isDuplicate = true
                    break
                }
            }
        }
        if (isDuplicate) {
            replayOutcomes?.push({
                pointIndex,
                uv: point.slice(),
                outcome: 'skipped_duplicate'
            })
            return
        }

        let skippedOnFrontier = false
        let seedTriangleId = -1
        const candidateTriangleIds = ReplayCircumcircleSelection.collectOrderedCircumcircleCandidateTriangleIds(
            geometryPositions,
            replayState,
            geometryPoint
        )
        const containmentAttempts = options?.includeReplayDetails === true ? [] : null
        const candidateTriangleNodes =
            options?.includeReplayDetails === true
                ? candidateTriangleIds.map((triangleId) => {
                      const triangle = replayState.triangles.get(triangleId)
                      return {
                          triangleId,
                          nodes: triangle ? ReplayStateExport.resolveTriangleNodes(replayState, triangle) : null
                      }
                  })
                : null
        for (const triangleId of candidateTriangleIds) {
            if (!containmentAttempts && !debugReplay && replayState.triangles instanceof ElementDomain) {
                const page = replayState.triangles.page(triangleId)
                if (page) {
                    const selected = ReplayLinks.classifyIndexedSeed(
                        page,
                        (triangleId & 63) * 3,
                        replayState.links,
                        geometryPositions,
                        geometryPoint,
                        options?.vertexMovability !== 'frontier',
                        options?.squaredTolerance ?? replayState.squaredTolerance
                    )
                    if (selected > 0) {
                        seedTriangleId = triangleId
                        break
                    }
                    skippedOnFrontier ||= selected < 0
                    continue
                }
            }
            const triangle = replayState.triangles.get(triangleId)
            if (!triangle) {
                continue
            }

            const triangleNodes = ReplayStateExport.resolveTriangleNodes(replayState, triangle)
            if (!triangleNodes) {
                continue
            }

            const classification = ReplayLinks.classifyTriangleContainment(
                geometryPositions,
                triangleNodes,
                geometryPoint,
                constrainedEdges,
                {
                    vertexMovability: options?.vertexMovability,
                    edgeIds: triangle.edgeIds,
                    links: replayState.links,
                    squaredTolerance: options?.squaredTolerance ?? replayState.squaredTolerance
                }
            )
            containmentAttempts?.push({
                triangleId,
                triangleNodes: triangleNodes.slice(),
                trianglePositions: triangleNodes.map((vertexIndex) => geometryPositions[vertexIndex].slice()),
                point: geometryPoint.slice(),
                classification
            })
            if (debugReplay) {
                console.log(
                    '[replay-debug] seed',
                    JSON.stringify({
                        point: ReplayTriangleGeometry.formatDebugPoint(point),
                        triangleId,
                        triangle: triangleNodes.map((vertexIndex) => ReplayTriangleGeometry.formatDebugPoint(positions[vertexIndex])),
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
            // The solver accepts a containing triangle on a free link regardless of how the point was
            // generated. Source-dependent rejection changes the mesh before later control passes.
            seedTriangleId = triangleId
            break
        }

        if (seedTriangleId === -1) {
            replayOutcomes?.push({
                pointIndex,
                uv: point.slice(),
                outcome: skippedOnFrontier ? 'skipped_frontier' : 'skipped_no_triangle',
                ...(containmentAttempts ? { candidateTriangleNodes, containmentAttempts } : {})
            })
            return
        }

        if (options?.includeReplayDetails !== true && !debugReplay && DirectInsertion.accepts(replayState)) {
            const deferred = DirectInsertion.insert(replayState, geometryPositions, pointIndex, seedTriangleId, candidateTriangleIds)
            if (deferred) {
                ReplayCavity.meshDeferredEdges(
                    positions,
                    geometryPositions,
                    replayState,
                    pointIndex,
                    constrainedEdges,
                    deferred.edgeInfos,
                    deferred.externalEdgeIds
                )
            }
            replayOutcomes?.push({
                pointIndex,
                uv: point.slice(),
                outcome: 'inserted'
            })
            return
        }

        const cavityLoopEdges = ReplayCavity.collectCavityLoopEdges(
            geometryPositions,
            replayState,
            geometryPoint,
            seedTriangleId,
            candidateTriangleIds,
            options?.includeReplayDetails === true || debugReplay,
            options?.includeReplayDetails !== true && !debugReplay
        )

        if (debugReplay) {
            console.log(
                '[replay-debug] cavity',
                JSON.stringify({
                    point: ReplayTriangleGeometry.formatDebugPoint(point),
                    deletedTriangles: [...cavityLoopEdges.deletedTriangles].map((triangleId) => {
                        const triangle = cavityLoopEdges.deletedTriangleNodes.get(triangleId) ?? []
                        return triangle.map((vertexIndex) => ReplayTriangleGeometry.formatDebugPoint(positions[vertexIndex]))
                    }),
                    boundaryEdges: [...cavityLoopEdges.loopEdges.entries()].map(([edgeId, isPositive]) => {
                        const link = replayState.links.get(edgeId)
                        if (!link) {
                            return []
                        }

                        const firstIndex = isPositive ? link.firstNode : link.lastNode
                        const secondIndex = isPositive ? link.lastNode : link.firstNode
                        return [
                            ReplayTriangleGeometry.formatDebugPoint(positions[firstIndex]),
                            ReplayTriangleGeometry.formatDebugPoint(positions[secondIndex])
                        ]
                    })
                })
            )
        }

        const replayDetails = ReplayCavity.rebuildCavityTriangulation(
            positions,
            geometryPositions,
            replayState,
            cavityLoopEdges.loopEdges,
            pointIndex,
            constrainedEdges,
            options?.includeReplayDetails === true,
            cavityLoopEdges.orderedEdges,
            cavityLoopEdges.orderedInfos
        )
        if (options?.includeReplayDetails === true) {
            replayDetails.seedTriangleId = seedTriangleId
            replayDetails.candidateTriangleIds = candidateTriangleIds.slice()
            replayDetails.candidateTriangleNodes = candidateTriangleNodes
            replayDetails.containmentAttempts = containmentAttempts
            replayDetails.deletedTriangleIds = [...cavityLoopEdges.deletedTriangles]
            replayDetails.cavityLoopEdgeIds = [...cavityLoopEdges.loopEdges.entries()].map(([edgeId, isPositive]) =>
                isPositive ? edgeId : -edgeId
            )
        }
        if (debugReplay) {
            console.log(
                '[replay-debug] rebuilt',
                JSON.stringify({
                    point: ReplayTriangleGeometry.formatDebugPoint(point),
                    triangles: ReplayStateExport.exportTriangles(replayState).map((triangle) =>
                        triangle.map((vertexIndex) => ReplayTriangleGeometry.formatDebugPoint(positions[vertexIndex]))
                    )
                })
            )
        }
        replayOutcomes?.push({
            pointIndex,
            uv: point.slice(),
            outcome: 'inserted',
            ...(options?.includeReplayDetails === true ? { replayDetails } : {})
        })
    }

    /**
     * Builds the centroid-filtered Bowyer-Watson boundary base used by the Lawson constrained path.
     *
     * @param {number[][]} boundaryUvs Ordered polygon boundary UV coordinates.
     * @param {number[][]} positions Full point pool without super-triangle nodes.
     * @param {{boundaryInsertionOrder?: 'source'|'sum'}} [options={}] Insertion-order hints.
     * @returns {{triangles: number[][], triangleOrders: number[]}} Filtered live triangles and element ids.
     * @private
     */
    static #buildFilteredReplayBoundaryBaseTriangulation(boundaryUvs, positions, options = {}) {
        const allPoints = positions.map((uv) => uv.slice())
        const [uMin, uMax, vMin, vMax] = ReplayTriangleGeometry.coordinateBounds(positions)
        const deltaU = uMax - uMin
        const deltaV = vMax - vMin
        const deltaMin = Math.min(deltaU, deltaV)
        const deltaMax = Math.max(deltaU, deltaV)
        const delta = deltaU + deltaV
        const midU = (uMin + uMax) / 2
        const firstSuperIndex = allPoints.length
        allPoints.push([midU, vMax + deltaMax], [uMin - delta, vMin - deltaMin], [uMax + delta, vMin - deltaMin])
        let triangles = [[firstSuperIndex, firstSuperIndex + 1, firstSuperIndex + 2]]
        let triangleOrders = [0]
        let nextTriangleOrder = 1
        for (const pointIndex of resolveDelaunayInsertionOrder(boundaryUvs, 0, options?.boundaryInsertionOrder)) {
            const insertedTriangulation = DelaunayTriangles.insertPointWithOrder(
                allPoints,
                triangles,
                triangleOrders,
                pointIndex,
                nextTriangleOrder
            )
            triangles = insertedTriangulation.triangles
            triangleOrders = insertedTriangulation.triangleOrders
            nextTriangleOrder = insertedTriangulation.nextTriangleOrder
        }
        const filteredTriangles = []
        const filteredTriangleOrders = []
        for (let triangleIndex = 0; triangleIndex < triangles.length; triangleIndex += 1) {
            // Watson insertion yields node triplets, so the three corners are tested and read directly.
            const triangle = triangles[triangleIndex]
            if (triangle[0] >= positions.length || triangle[1] >= positions.length || triangle[2] >= positions.length) {
                continue
            }
            const first = positions[triangle[0]]
            const second = positions[triangle[1]]
            const third = positions[triangle[2]]
            if (Math.abs(PlanarGeometry.signedTriangleArea2D(first, second, third)) <= 1e-12) {
                continue
            }
            const centroid = [(first[0] + second[0] + third[0]) / 3, (first[1] + second[1] + third[1]) / 3]
            if (
                PlanarGeometry.pointInsidePolygon(centroid, boundaryUvs) ||
                StructuredBsplinePolygon.pointOnPolygonBoundary2D(centroid, boundaryUvs)
            ) {
                filteredTriangles.push(triangle)
                filteredTriangleOrders.push(triangleOrders[triangleIndex])
            }
        }
        return { triangles: filteredTriangles, triangleOrders: filteredTriangleOrders }
    }

    /**
     * Creates an empty replay mesh state with the same mutable collections as the ordered replay path.
     *
     * @param {boolean} privateDomain Whether this mesh stays within a private polygon insertion.
     * @returns {import('./types.mjs').ReplayMesh} Empty graph with private indexed storage only when requested.
     * @private
     */
    static #createEmptyReplayState(privateDomain) {
        const replayState = {
            links: new IndexedLinkMap(),
            linkIdsByKey: new Map(),
            nodeLinks: privateDomain ? new NodeLinkIncidence() : new Map(),
            triangles: privateDomain ? new ElementDomain() : new PackedMap(),
            deletedLinkIds: new LinkReuseQueue(),
            nextLinkId: 1,
            nextTriangleId: 1,
            computedCircleSelection: null
        }
        ReplayLinkIndex.rebuild(replayState, true)
        return replayState
    }

    /**
     * Removes auxiliary super-triangle elements from the live replay state.
     *
     * The solver deletes any element touching a super vertex after the initial frontier build, then removes
     * now-free auxiliary links while keeping their ids in the deleted-link queue for later reuse.
     *
     * @param {object} replayState Current replay mesh state.
     * @param {number} firstSuperIndex First super-triangle node index.
     * @returns {void}
     * @private
     */
    static #removeReplayAuxiliarySuperElements(replayState, firstSuperIndex) {
        const loopEdges = new IntegerDataMap()
        const domain = replayState.triangles
        // An element domain applies the order of a packed map rebuilt from its Map order, like the
        // general path below, without materializing records for elements still held as signed links.
        if (domain instanceof ElementDomain) {
            AuxiliarySuperElements.removeFromPrivateDomain(replayState, domain, firstSuperIndex, loopEdges)
            ReplayLinks.cleanupLoopEdges(replayState, loopEdges)
            return
        }
        for (const [triangleId, triangle] of ReplayStateExport.orderEntriesByPackedMap(domain)) {
            const triangleNodes = triangle ? ReplayStateExport.resolveTriangleNodes(replayState, triangle) : null
            if (!triangleNodes?.some((nodeIndex) => nodeIndex >= firstSuperIndex)) {
                continue
            }

            ReplayLinks.deleteTriangle(replayState, triangleId, loopEdges)
        }

        ReplayLinks.cleanupLoopEdges(replayState, loopEdges)
    }

    /**
     * Removes every empty link in the same ID scan used after frontier construction.
     *
     * Remove free links immediately after deleting the auxiliary elements.
     * Scan IDs from one to the link count and force-remove
     * any empty link, including frontier links that no surviving triangle references.
     *
     * @param {object} replayState Current replay mesh state.
     * @returns {void}
     * @private
     */
    static #eraseReplayStateFreeLinksInOrder(replayState) {
        for (let edgeId = 1; edgeId < replayState.nextLinkId; edgeId += 1) {
            const link = replayState.links.get(edgeId)
            if (link && link.triangleIds.length === 0) {
                ReplayLinks.forceRemoveLink(replayState, edgeId)
            }
        }
    }
}
