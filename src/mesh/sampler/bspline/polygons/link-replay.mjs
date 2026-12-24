import { ElementDomain, LiveReplayCleanup } from './element-domain.mjs'
import { NodeLinkIncidence, ReplayNodeLinkIteration, ReplayStateExport } from './node-incidence.mjs'
import { BoundaryConstraintEdges, ReplayLinkIndex } from './boundary-constraint-edges.mjs'
import { ReplayPolygonPredicates, ReplayPolygonCleanup } from './polygon-predicates.mjs'
import { ReplayTriangles } from './cavity-state.mjs'
import { CavityEdges, IntegerDataMap } from './cavity-edge-workspace.mjs'
import { IndexedLinkMap, PackedMap } from './packed-tables.mjs'

/** Maintains link incidence and traversal during constrained polygon replay. */
export class ReplayLinks {
    /**
     * Removes the replay state link.
     * @param {unknown} replayState Replay state used by the operation.
     * @param {unknown} edgeId Edge ID used by the operation.
     * @returns {void}
     */
    static removeLink(replayState, edgeId) {
        ReplayLinks.#removeLink(replayState, edgeId, false)
    }

    /**
     * Removes one empty replay-state link even when it was originally marked as frontier.
     *
     * Free link removal turns every empty link back into a free link before
     * passing it through the same deletion queue used by mesh link removal.
     * This helper implements that post-frontier cleanup without changing ordinary constrained deletions.
     *
     * @param {object} replayState Current replay state.
     * @param {number} edgeId Replay-state link id.
     * @returns {void}
     * @internal
     */
    static forceRemoveLink(replayState, edgeId) {
        ReplayLinks.#removeLink(replayState, edgeId, true)
    }

    /**
     * Removes one triangle and toggles each of its edges in the cavity loop.
     *
     * @param {object} replayState Current replay mesh state.
     * @param {number} triangleId Replay-state triangle id.
     * @param {Map<number, boolean>|null} [loopEdges=null] Optional loop-edge toggle map.
     * @returns {void}
     * @internal
     */
    static deleteTriangle(replayState, triangleId, loopEdges = null) {
        const domain = replayState.triangles
        const page = domain instanceof ElementDomain ? domain.page(triangleId) : null
        const triangle = page ? null : domain.get(triangleId)
        if (!page && !triangle) {
            return
        }

        // Triangle insertion appends each integer ID once. Its signed slots survive removal of the membership bit.
        const offset = page ? (triangleId & 63) * 3 : 0
        replayState.computedCircleSelection?.deleteTriangle?.(triangleId)
        replayState.triangles.delete(triangleId)
        for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
            const signed = page ? page[offset + edgeIndex] : 0
            const edgeId = page ? Math.abs(signed) : triangle.edgeIds[edgeIndex]
            const link = replayState.links.get(edgeId)
            if (link) {
                const incident = link.triangleIds
                const triangleIndex = incident.indexOf(triangleId)
                if (triangleIndex >= 0) {
                    // Adjacent triangle removal slides the second slot over the first.
                    for (let index = triangleIndex + 1; index < incident.length; index++) {
                        incident[index - 1] = incident[index]
                    }
                    incident.pop()
                    if (incident.length === 0) {
                        LiveReplayCleanup.recordReplayEmptyLink(replayState, link)
                    }
                }
            }

            if (loopEdges instanceof CavityEdges) {
                if (loopEdges.toggle(edgeId, page ? signed > 0 : triangle.edgeOrientations[edgeIndex])) {
                    ReplayLinks.removeLink(replayState, edgeId)
                }
                continue
            }
            if (!(loopEdges instanceof Map)) {
                continue
            }

            if (loopEdges.has(edgeId)) {
                // Try insertion before removal. Even an existing key can cause a rehash
                // when the transient cavity has exceeded capacity.
                loopEdges.set(edgeId, page ? signed > 0 : triangle.edgeOrientations[edgeIndex])
                loopEdges.delete(edgeId)
                ReplayLinks.removeLink(replayState, edgeId)
            } else {
                loopEdges.set(edgeId, page ? signed > 0 : triangle.edgeOrientations[edgeIndex])
            }
        }
    }

    /**
     * Removes the first live replay-state triangle touching one external edge.
     *
     * @param {object} replayState Current replay mesh state.
     * @param {number} edgeId Replay-state external-edge id.
     * @param {Map<number, boolean>} loopEdges Loop-edge toggle map rebuilt by deleteTriangle.
     * @returns {void}
     * @internal
     */
    static deleteFirstTriangleTouchingEdge(replayState, edgeId, loopEdges) {
        const link = replayState.links.get(edgeId)
        if (!link || link.triangleIds.length === 0) {
            return
        }

        ReplayLinks.deleteTriangle(replayState, link.triangleIds[0], loopEdges)
    }

    /**
     * Removes the loop links left without elements after a cavity deletion, in hash map order.
     *
     * Only the link IDs are read, so the key snapshot replaces the former entry snapshot; the
     * removals never touch `loopEdges`.
     * @param {object} replayState Input replay state supplying `links`.
     * @param {IntegerDataMap|Map<number, boolean>} loopEdges Loop-edge toggles collected by deleteTriangle.
     * @param {Set<number>|null} [retainedEdgeIds=null] Link IDs kept even when they become free.
     * @returns {void}
     */
    static cleanupLoopEdges(replayState, loopEdges, retainedEdgeIds = null) {
        const edgeIds = (loopEdges instanceof IntegerDataMap ? loopEdges : new IntegerDataMap(loopEdges)).computedKeys()
        for (const edgeId of edgeIds) {
            if (retainedEdgeIds?.has(edgeId)) {
                continue
            }
            const link = replayState.links.get(edgeId)
            if (!link || link.triangleIds.length !== 0) {
                continue
            }

            ReplayLinks.removeLink(replayState, edgeId)
        }
    }

    /**
     * Removes the first live triangle on the material side of every oriented polygon edge.
     *
     * This implements polygon cleanup, including its recursive interior
     * deletion. The polygon triangulation replaces those triangles; retaining them would layer duplicate elements
     * into the replay mesh and make every later adjacency and intersection walk progressively slower.
     *
     * @param {object} replayState Current replay mesh state.
     * @param {number[]} polygonVertices Ordered polygon vertex indices.
     * @param {number[][]} positions Geometry coordinates.
     * @returns {number} Number of live replay triangles deleted from the polygon side.
     * @internal
     */
    static cleanupPolygonLeftTriangles(replayState, polygonVertices, positions) {
        const loopEdges = new IntegerDataMap()
        const polygonEdgeIds = new Set()
        let deletedTriangleCount = 0

        for (let vertexIndex = 0; vertexIndex < polygonVertices.length; vertexIndex += 1) {
            const firstNode = polygonVertices[vertexIndex]
            const lastNode = polygonVertices[(vertexIndex + 1) % polygonVertices.length]
            const edgeId = ReplayLinkIndex.resolveId(replayState, firstNode, lastNode)
            const link = replayState.links.get(edgeId)
            if (!link) {
                continue
            }
            polygonEdgeIds.add(edgeId)

            const isForward = link.firstNode === firstNode && link.lastNode === lastNode
            for (const triangleId of link.triangleIds.slice()) {
                const triangle = replayState.triangles.get(triangleId)
                if (!triangle) {
                    continue
                }

                const triangleEdgeIndex = triangle.edgeIds.indexOf(edgeId)
                if (triangleEdgeIndex < 0 || triangle.edgeOrientations[triangleEdgeIndex] !== isForward) {
                    continue
                }

                ReplayLinks.deleteTriangle(replayState, triangleId, loopEdges)
                deletedTriangleCount += 1
                break
            }
        }

        deletedTriangleCount += ReplayPolygonCleanup.run(replayState, polygonVertices, positions, polygonEdgeIds, loopEdges)

        // Keep all boundary links, including free links, for retriangulation.
        // Recreating them would change link identities and later adjacency order.
        ReplayLinks.cleanupLoopEdges(replayState, loopEdges, polygonEdgeIds)
        return deletedTriangleCount
    }

    /**
     * Creates one ordered replay triangle decision for one cavity boundary edge.
     *
     * @param {object} replayState Current replay mesh state.
     * @param {number[][]} positions Full geometry-position list.
     * @param {number} boundaryInfo Signed replay-state boundary-edge info.
     * @param {number} pointIndex Inserted point index.
     * @param {boolean} [captureNodes=true] Whether to capture nodes.
     * @returns {{outcome: 'direct'|'deferred', triangleNodes?: number[], externalEdgeId?: number}|null} Ordered replay triangle decision.
     * @internal
     */
    static createTriangleDecision(replayState, positions, boundaryInfo, pointIndex, captureNodes = true) {
        const boundaryLink = replayState.links.get(Math.abs(boundaryInfo))
        if (!boundaryLink) {
            return null
        }

        const firstIndex = boundaryInfo > 0 ? boundaryLink.firstNode : boundaryLink.lastNode
        const secondIndex = boundaryInfo > 0 ? boundaryLink.lastNode : boundaryLink.firstNode
        // ReplayTriangles.createCavityTriangle shares these steps for ordinary insertions without a decision record.
        const side = ReplayTriangles.classifyCavityEdge(positions, firstIndex, secondIndex, pointIndex)
        if (side === 0) {
            return null
        }

        const firstLinkInfo = ReplayTriangles.ensureLink(replayState, pointIndex, firstIndex, false)
        const lastLinkInfo = ReplayTriangles.ensureLink(replayState, secondIndex, pointIndex, false)
        if (side > 0) {
            const triangleId = ReplayTriangles.addTriangleFromNodeValues(
                replayState,
                Math.abs(firstLinkInfo),
                firstLinkInfo > 0,
                Math.abs(boundaryInfo),
                boundaryInfo > 0,
                Math.abs(lastLinkInfo),
                lastLinkInfo > 0,
                firstIndex,
                pointIndex,
                secondIndex
            )
            return {
                outcome: 'direct',
                triangleId,
                // addTriangle may remove the element when its circle cannot be bound.
                // Retain the attempted node order for insertion diagnostics in that case.
                triangleNodes: captureNodes
                    ? replayState.triangles.has(triangleId)
                        ? ReplayStateExport.resolveTriangleNodes(replayState, replayState.triangles.get(triangleId))
                        : [pointIndex, firstIndex, secondIndex]
                    : null
            }
        }

        return {
            outcome: 'deferred',
            externalEdgeId: ReplayTriangles.deferredExternalLinkId(
                positions,
                firstIndex,
                secondIndex,
                pointIndex,
                firstLinkInfo,
                lastLinkInfo
            )
        }
    }

    /**
     * Removes one replay-state edge id from one node adjacency list.
     *
     * @param {Map<number, number[]>} edgesByNode Replay-mesh node adjacency.
     * @param {number} nodeIndex Node index.
     * @param {number} edgeId Replay-state link id.
     * @returns {void}
     * @internal
     */
    static removeMeshNodeEdge(edgesByNode, nodeIndex, edgeId) {
        const currentEdges = edgesByNode.get(nodeIndex)
        if (!currentEdges) {
            return
        }

        ReplayNodeLinkIteration.removeTrackedLink(edgesByNode, nodeIndex, edgeId)
        // The previous array stays intact for readers that still hold it.
        const nextEdges = NodeLinkIncidence.without(currentEdges, edgeId)
        if (nextEdges.length === 0) {
            edgesByNode.delete(nodeIndex)
        } else {
            edgesByNode.set(nodeIndex, nextEdges)
        }
    }

    /**
     * Collects the polygon that stays on the left side of one deferred replay edge from one replay mesh graph.
     *
     * @param {number[][]} positions Full UV position list.
     * @param {object} mesh Live replay state with numeric link IDs, or an independent graph with endpoint-pair keys.
     * @param {Set<string>} constrainedEdges Stable constrained boundary-edge keys.
     * @param {number[]} startEdge Oriented `[firstIndex, secondIndex]` start edge.
     * @param {Set<number>|null} [skippedFrontierIds=null] Frontiers excluded by intersection correction.
     * @returns {number[]} Ordered polygon vertex indices.
     * @internal
     */
    static collectLeftPolygonVerticesFromMesh(positions, mesh, constrainedEdges, startEdge, skippedFrontierIds = null) {
        const startKey = mesh.linkIdsByKey
            ? ReplayLinkIndex.findStoredId(mesh, startEdge[0], startEdge[1])
            : BoundaryConstraintEdges.edgeKey(startEdge[0], startEdge[1])
        if (!mesh.links.has(startKey) || !positions[startEdge[0]] || !positions[startEdge[1]]) {
            return []
        }

        const polygonEdges = [
            {
                first: startEdge[0],
                last: startEdge[1],
                key: startKey
            }
        ]
        const polygonBoxes = [ReplayPolygonPredicates.buildBox(positions[startEdge[0]], positions[startEdge[1]])]
        const deadEdges = new Set()
        const leprousEdges = new Set([startKey])
        let skipLeprous = true
        let firstNode = startEdge[0]
        let startNode = startEdge[0]
        let pivotNode = startEdge[1]
        let referenceDirection = [positions[pivotNode][0] - positions[startNode][0], positions[pivotNode][1] - positions[startNode][1]]
        if (referenceDirection[0] * referenceDirection[0] + referenceDirection[1] * referenceDirection[1] < 1e-18) {
            return []
        }

        while (pivotNode !== firstNode) {
            const nextEdge = ReplayLinks.findNextPolygonEdge(
                positions,
                mesh,
                constrainedEdges,
                polygonEdges,
                polygonBoxes,
                firstNode,
                pivotNode,
                referenceDirection,
                deadEdges,
                leprousEdges,
                skipLeprous,
                skippedFrontierIds
            )
            if (nextEdge) {
                startNode = pivotNode
                pivotNode = nextEdge.otherNode
                referenceDirection = nextEdge.direction
                polygonEdges.push({
                    first: startNode,
                    last: pivotNode,
                    key: nextEdge.key
                })
                polygonBoxes.push(nextEdge.box)
                skipLeprous = true
                continue
            }

            if (polygonEdges.length <= 1) {
                return []
            }

            const deadKey = polygonEdges.at(-1).key
            deadEdges.add(deadKey)
            leprousEdges.delete(deadKey)
            polygonEdges.pop()
            polygonBoxes.pop()
            if (polygonEdges.length === 0) {
                return []
            }

            firstNode = startEdge[0]
            startNode = polygonEdges.at(-1).first
            pivotNode = polygonEdges.at(-1).last
            referenceDirection = [positions[pivotNode][0] - positions[startNode][0], positions[pivotNode][1] - positions[startNode][1]]
            skipLeprous = false
        }

        return polygonEdges.length >= 3 ? polygonEdges.map((edge) => edge.first) : []
    }

    /**
     * Finds the next polygon edge for one deferred replay remesh walk.
     *
     * @param {number[][]} positions Full UV position list.
     * @param {object} mesh Live replay state with numeric link IDs, or an independent graph with endpoint-pair keys.
     * @param {Set<string>} constrainedEdges Stable constrained boundary-edge keys.
     * @param {{first: number, last: number, key: string}[]} polygonEdges Current polygon edges.
     * @param {{min: number[], max: number[]}[]} polygonBoxes Current polygon boxes.
     * @param {number} firstNode Polygon start node.
     * @param {number} pivotNode Current polygon pivot node.
     * @param {number[]} referenceDirection Current reference direction.
     * @param {Set<string>} deadEdges Dead-edge keys.
     * @param {Set<string>} leprousEdges Temporarily skipped edge keys.
     * @param {boolean} skipLeprous Whether to skip leprous edges during this search.
     * @param {Set<number>|null} [skippedFrontierIds=null] Excluded frontier link IDs.
     * @returns {{key: string, otherNode: number, direction: number[], box: {min: number[], max: number[]}}|null} Next polygon edge payload.
     * @internal
     */
    static findNextPolygonEdge(
        positions,
        mesh,
        constrainedEdges,
        polygonEdges,
        polygonBoxes,
        firstNode,
        pivotNode,
        referenceDirection,
        deadEdges,
        leprousEdges,
        skipLeprous,
        skippedFrontierIds = null
    ) {
        let bestEdge = null
        let bestAngle = Number.NEGATIVE_INFINITY

        // Walk the links incident on the pivot and query their current triangles.
        // Each repair must see every preceding edit.
        const adjacent = mesh.nodeLinks ?? mesh.edgesByNode
        for (const key of adjacent.get(pivotNode) ?? []) {
            if (deadEdges.has(key)) {
                continue
            }
            if (skipLeprous && leprousEdges.has(key)) {
                continue
            }

            const link = mesh.links.get(key)
            if (!link || skippedFrontierIds?.has(link.id)) {
                continue
            }

            const otherNode = link.firstNode === pivotNode ? link.lastNode : link.firstNode
            if (!positions[pivotNode] || !positions[otherNode]) {
                deadEdges.add(key)
                continue
            }
            const direction = [positions[otherNode][0] - positions[pivotNode][0], positions[otherNode][1] - positions[pivotNode][1]]
            if (direction[0] * direction[0] + direction[1] * direction[1] < 1e-18) {
                deadEdges.add(key)
                continue
            }

            if (!leprousEdges.has(key)) {
                leprousEdges.add(key)
            }

            const incidentTriangles = link.triangleIds ?? mesh.trianglesByEdge.get(key) ?? []
            // The solver treats fixed internal links separately from frontier links:
            // both constrain the mesh, but only free links without triangles are dead.
            const constraintKey = mesh.nodeLinks ? BoundaryConstraintEdges.edgeKey(link.firstNode, link.lastNode) : key
            const isFrontier = constrainedEdges.has(constraintKey) && link.fixed !== true
            if (!isFrontier && link.fixed !== true && incidentTriangles.length === 0) {
                deadEdges.add(key)
                continue
            }

            let angle = ReplayPolygonPredicates.signedAngle(referenceDirection, direction)
            let considerPointOnEdge = true
            if (isFrontier && Math.abs(Math.abs(angle) - Math.PI) < 1e-12) {
                considerPointOnEdge = false
                angle = Math.abs(angle)
            }
            if (angle <= bestAngle) {
                continue
            }

            const candidateBox = ReplayPolygonPredicates.buildBox(positions[pivotNode], positions[otherNode])
            const candidateIntersectsPolygon = polygonEdges.slice(0, -1).some((edge, index) => {
                if (ReplayPolygonPredicates.boxesDisjoint(candidateBox, polygonBoxes[index])) {
                    return false
                }
                const storedPolygonLink = mesh.links.get(edge.key)
                // Skip intersection checks only between two frontier links.
                // A fixed polygon link still participates in the check.
                const polygonConstraintKey = mesh.nodeLinks ? BoundaryConstraintEdges.edgeKey(edge.first, edge.last) : edge.key
                if (isFrontier && constrainedEdges.has(polygonConstraintKey) && storedPolygonLink?.fixed !== true) {
                    return false
                }
                // Use both links in their stored directions for the segment test.
                // Near-collinear endpoint classification can change after a reversal.
                return ReplayPolygonPredicates.segmentsIntersect(
                    positions[link.firstNode],
                    positions[link.lastNode],
                    positions[storedPolygonLink.firstNode],
                    positions[storedPolygonLink.lastNode],
                    otherNode !== firstNode,
                    considerPointOnEdge
                )
            })
            if (candidateIntersectsPolygon) {
                continue
            }

            bestAngle = angle
            bestEdge = {
                key,
                otherNode,
                direction,
                box: candidateBox
            }
        }

        return bestEdge
    }

    /**
     * Appends a newly allocated edge to one replay-mesh node adjacency list.
     *
     * The list cannot hold the edge yet: removing a link takes it out of the lists of both end nodes before its ID is
     * reused. Only a link that starts and ends at the same node arrives twice, and then its first entry is the last one.
     *
     * @param {Map<number, string[]>} edgesByNode Replay-mesh node adjacency.
     * @param {number} nodeIndex Node index.
     * @param {string} key Edge key.
     * @returns {void}
     * @internal
     */
    static appendMeshNodeEdge(edgesByNode, nodeIndex, key) {
        if (!edgesByNode.has(nodeIndex)) {
            edgesByNode.set(nodeIndex, [])
        }
        const currentEdges = edgesByNode.get(nodeIndex)
        if (currentEdges.at(-1) !== key) {
            currentEdges.push(key)
        }
    }

    /**
     * Normalizes one polygon cycle key so repeated deferred edges do not remesh the same polygon twice.
     *
     * @param {number[]} polygonVertices Ordered polygon vertex indices.
     * @returns {string} Stable polygon-cycle key.
     * @internal
     */
    static normalizePolygonCycleKey(polygonVertices) {
        const forwardKey = ReplayLinks.#buildPolygonCycleKey(polygonVertices)
        const reversedKey = ReplayLinks.#buildPolygonCycleKey(polygonVertices.slice().reverse())
        return forwardKey < reversedKey ? forwardKey : reversedKey
    }

    /**
     * Builds one rotation-normalized polygon cycle key.
     *
     * @param {number[]} polygonVertices Ordered polygon vertex indices.
     * @returns {string} Rotation-normalized polygon-cycle key.
     * @private
     */
    static #buildPolygonCycleKey(polygonVertices) {
        let bestKey = ''
        for (let startIndex = 0; startIndex < polygonVertices.length; startIndex += 1) {
            const rotated = []
            for (let offset = 0; offset < polygonVertices.length; offset += 1) {
                rotated.push(polygonVertices[(startIndex + offset) % polygonVertices.length])
            }
            const key = rotated.join('>')
            if (!bestKey || key < bestKey) {
                bestKey = key
            }
        }
        return bestKey
    }

    /**
     * Classifies one replay triangle against the ordered containment and frontier gate.
     *
     * The solver does not only skip vertices that land exactly on the constrained trim boundary. It also
     * rejects free vertices whose nearest containing-triangle edge is a non-free frontier edge and
     * remains within the same `edgeLengthSquared / 5` gate used by triangle containment test.
     * Replaying that triangle-level gate prevents the upper torus candidates from puncturing the
     * specialized frontier and falling back to the coarse torus band.
     *
     * @param {number[][]} positions Full UV position list.
     * @param {number[]} triangle Triangle triplet.
     * @param {number[]} point Inserted UV point.
     * @param {Set<string>} constrainedEdges Stable constrained boundary-edge keys.
     * @param {{vertexMovability?: 'free'|'frontier', squaredTolerance?: number, edgeIds?: number[], links?: Map<number, object>}} [options={}] Containment options.
     * @returns {{contains: boolean, strictContains?: boolean, outcome: 'inserted'|'skipped_frontier'|'touches_free_edge', edge: number[]|null}} Ordered triangle classification.
     * @internal
     */
    static classifyTriangleContainment(positions, triangle, point, constrainedEdges, options = {}) {
        // Evaluate all three sides in the same operand order as the containment test.
        // Only the returned record and its edge pair are allocated.
        const first = positions[triangle[0]]
        const second = positions[triangle[1]]
        const third = positions[triangle[2]]
        const firstU = second[0] - first[0]
        const firstV = second[1] - first[1]
        const firstLengthSquared = firstU * firstU + firstV * firstV
        if (firstLengthSquared <= 1e-18) {
            return ReplayLinks.#outsideContainment()
        }
        const firstDistance = firstU * (point[1] - first[1]) - firstV * (point[0] - first[0])
        const firstDistanceSquared = (firstDistance * firstDistance) / firstLengthSquared

        const secondU = third[0] - second[0]
        const secondV = third[1] - second[1]
        const secondLengthSquared = secondU * secondU + secondV * secondV
        if (secondLengthSquared <= 1e-18) {
            return ReplayLinks.#outsideContainment()
        }
        const secondDistance = secondU * (point[1] - second[1]) - secondV * (point[0] - second[0])
        const secondDistanceSquared = (secondDistance * secondDistance) / secondLengthSquared

        const thirdU = first[0] - third[0]
        const thirdV = first[1] - third[1]
        const thirdLengthSquared = thirdU * thirdU + thirdV * thirdV
        if (thirdLengthSquared <= 1e-18) {
            return ReplayLinks.#outsideContainment()
        }
        const thirdDistance = thirdU * (point[1] - third[1]) - thirdV * (point[0] - third[0])
        const thirdDistanceSquared = (thirdDistance * thirdDistance) / thirdLengthSquared

        // The nearest side is the first strictly smaller normalized squared distance; an unordered
        // (NaN) quotient never replaces the current side, and side 0 stays selected when none compares.
        let edgeOn = 0
        let minDistanceSquared = Number.POSITIVE_INFINITY
        if (firstDistanceSquared < minDistanceSquared) {
            minDistanceSquared = firstDistanceSquared
        }
        if (secondDistanceSquared < minDistanceSquared) {
            minDistanceSquared = secondDistanceSquared
            edgeOn = 1
        }
        if (thirdDistanceSquared < minDistanceSquared) {
            minDistanceSquared = thirdDistanceSquared
            edgeOn = 2
        }

        const replayTolerance = Number.isFinite(options?.squaredTolerance) ? options.squaredTolerance : 1e-12
        // Use the stored orientation of the triangle nodes and require
        // every signed distance to be nonnegative. Its near-edge tolerance controls the
        // frontier decision only; it never expands the containing triangle.
        if (!(firstDistance >= 0 && secondDistance >= 0 && thirdDistance >= 0)) {
            return ReplayLinks.#outsideContainment()
        }

        const orientedEdgeDistance = edgeOn === 0 ? firstDistance : edgeOn === 1 ? secondDistance : thirdDistance
        const edgeLengthSquared = edgeOn === 0 ? firstLengthSquared : edgeOn === 1 ? secondLengthSquared : thirdLengthSquared
        const edgeFirst = triangle[edgeOn]
        const edgeLast = triangle[(edgeOn + 1) % 3]
        // Read the triangle's stored edge at this
        // index; in a degenerate frontier its endpoints need not match the
        // reconstructed geometric pair used to calculate the distance.
        const liveLink = options?.links?.get(options?.edgeIds?.[edgeOn])
        const isBoundaryEdge = liveLink ? liveLink.frontier : constrainedEdges.has(BoundaryConstraintEdges.edgeKey(edgeFirst, edgeLast))
        const isFreeVertex = options?.vertexMovability !== 'frontier'
        if (minDistanceSquared > replayTolerance) {
            if (isFreeVertex && isBoundaryEdge && orientedEdgeDistance < edgeLengthSquared / 5) {
                return {
                    contains: true,
                    outcome: 'skipped_frontier',
                    edge: [edgeFirst, edgeLast]
                }
            }

            return {
                contains: true,
                outcome: 'inserted',
                edge: null
            }
        }

        if (isBoundaryEdge) {
            return {
                contains: false,
                outcome: 'inserted',
                edge: [edgeFirst, edgeLast]
            }
        }

        return {
            contains: true,
            strictContains: true,
            outcome: 'touches_free_edge',
            edge: [edgeFirst, edgeLast]
        }
    }

    /**
     * Builds the classification of a degenerate element or of a point outside the stored orientation.
     * @returns {{contains: false, outcome: 'inserted', edge: null}} New record owned by the caller.
     */
    static #outsideContainment() {
        return {
            contains: false,
            outcome: 'inserted',
            edge: null
        }
    }

    /**
     * Tests an unobserved signed-link triangle against a candidate point in the working UV frame.
     * Triangle containment test uses the nearest normalized squared distance and the signed cross products.
     * The stored edge at the nearest slot determines movability even when a degenerate element reconnects its endpoints.
     * @param {Int32Array} page Element page.
     * @param {number} offset First of three consecutive signed links in the page.
     * @param {Map<number, import('./types.mjs').ReplayLink>} links Indexed links of the private mesh.
     * @param {number[][]} positions Read-only geometry-space UVs of the current batch.
     * @param {number[]} point Insertion UV in the same coordinate frame.
     * @param {boolean} freeVertex Whether the inserted vertex has free movability.
     * @param {number|undefined} squaredTolerance Working squared coincidenceTolerance distance. An absent or nonfinite value uses 1e-12.
     * @returns {number} One for a seed, zero for a miss, or minus one for a free vertex skipped on a frontier.
     */
    static classifyIndexedSeed(page, offset, links, positions, point, freeVertex, squaredTolerance) {
        const firstInfo = page[offset]
        const lastInfo = page[offset + 2]
        const firstLink = links.get(Math.abs(firstInfo))
        const lastLink = links.get(Math.abs(lastInfo))
        let first = positions[firstInfo > 0 ? firstLink.firstNode : firstLink.lastNode]
        let second = positions[firstInfo > 0 ? firstLink.lastNode : firstLink.firstNode]
        let third = positions[lastInfo > 0 ? lastLink.firstNode : lastLink.lastNode]
        let nearest = 0
        let minSquared = Number.POSITIVE_INFINITY
        let nearestDistance = 0
        let nearestLengthSquared = 0
        for (let side = 0; side < 3; side++) {
            const deltaU = second[0] - first[0]
            const deltaV = second[1] - first[1]
            const lengthSquared = deltaU * deltaU + deltaV * deltaV
            const distance = deltaU * (point[1] - first[1]) - deltaV * (point[0] - first[0])
            if (lengthSquared <= 1e-18 || !(distance >= 0)) {
                return 0
            }
            const squared = (distance * distance) / lengthSquared
            if (side === 0 || squared < minSquared) {
                // Keep the first slot for equal distances, infinite quotients or unordered input.
                if (squared < minSquared) {
                    nearest = side
                    minSquared = squared
                }
                nearestDistance = distance
                nearestLengthSquared = lengthSquared
            }
            const previous = first
            first = second
            second = third
            third = previous
        }
        const edge = links.get(Math.abs(page[offset + nearest]))
        if (!edge.frontier) {
            return 1
        }
        const tolerance = Number.isFinite(squaredTolerance) ? squaredTolerance : 1e-12
        if (minSquared <= tolerance) {
            return 0
        }
        return freeVertex && nearestDistance < nearestLengthSquared / 5 ? -1 : 1
    }

    /**
     * Removes one empty replay-state link and appends its id to the reuse queue.
     *
     * @param {object} replayState Current replay state.
     * @param {number} edgeId Replay-state link id.
     * @param {boolean} forceFrontier Whether frontier links may be removed.
     * @returns {void}
     * @private
     */
    static #removeLink(replayState, edgeId, forceFrontier) {
        const link = replayState.links.get(edgeId)
        if (!link || link.deleted || (!forceFrontier && link.frontier) || link.triangleIds.length !== 0) {
            return
        }

        ReplayLinkIndex.unregister(replayState, link)
        replayState.links.delete(edgeId)
        ReplayLinkIndex.forgetStoredKey(replayState, link)
        if (replayState.nodeLinks instanceof NodeLinkIncidence) {
            replayState.nodeLinks.remove(link.firstNode, edgeId, 0)
            if (link.firstNode !== link.lastNode) {
                replayState.nodeLinks.remove(link.lastNode, edgeId, 1)
            }
        } else {
            ReplayLinks.removeMeshNodeEdge(replayState.nodeLinks, link.firstNode, edgeId)
            ReplayLinks.removeMeshNodeEdge(replayState.nodeLinks, link.lastNode, edgeId)
        }
        // A live link's ID cannot already be in the reuse queue.
        replayState.deletedLinkIds?.push(edgeId)
    }
}

/** Copies replay domains and rewrites a live replay graph onto a compacted node buffer. */
export class CompactedReplayRemap {
    /**
     * Clones a domain map while preserving allocation and bucket history.
     * @param {Map<number, object>} domain Mesh domain.
     * @param {(value: object) => object} copyValue Mesh-value copier.
     * @returns {PackedMap} Independent domain state.
     */
    static cloneDomain(domain, copyValue) {
        if (domain instanceof ElementDomain) {
            // Equal to a clone of the published domain, without publishing the private source.
            return domain.copyToPackedMap(copyValue)
        }
        const computedDomain = domain instanceof PackedMap ? domain : new PackedMap(domain ?? [])
        return computedDomain.clone(copyValue)
    }

    /**
     * Remaps replay-state node indices after compacting the public position buffer.
     *
     * @param {object} replayState Current replay state.
     * @param {{usedIndices: Uint8Array, remappedIndices: Uint32Array, isIdentity: boolean}} positionRemap Position compaction index.
     * @returns {object} Replay state with node references rewritten to compacted indices.
     */
    static apply(replayState, positionRemap) {
        const usedIndices = positionRemap.usedIndices
        const remappedIndices = positionRemap.remappedIndices
        if (replayState.auxiliaryVertexIndices) {
            const previousAuxiliaryIndices = [...replayState.auxiliaryVertexIndices]
            replayState.auxiliaryVertexIndices.clear()
            for (const index of previousAuxiliaryIndices) {
                if (index >= usedIndices.length) {
                    replayState.auxiliaryVertexIndices.add(positionRemap.retainedCount + index - usedIndices.length)
                } else if (usedIndices[index] === 1) {
                    replayState.auxiliaryVertexIndices.add(remappedIndices[index])
                }
            }
        }
        if (positionRemap.isIdentity) {
            return replayState
        }
        // A graph still owned by its builder has published no string endpoint keys, and its pair table is the
        // only endpoint lookup. Its links keep distinct endpoint pairs under the injective remap, so the rebuilt
        // pair table stays authoritative: every resolve, register and removal answers as the published lookup
        // would. Keep it unpublished instead of formatting a key for every link of every later batch.
        const owned = ReplayLinkIndex.isOwned(replayState)
        const remappedLinks = CompactedReplayRemap.cloneDomain(replayState.links, (link) => link)
        const remappedLinkIdsByKey = owned ? null : new Map()
        // A private graph keeps its unpublished incidence chains: they answer every read like the ordered
        // per-node arrays built below and append and remove without copying lists. Only a self-link, which
        // the ordered arrays would hold twice, keeps the array form.
        const remappedNodeLinks =
            owned && replayState.nodeLinks instanceof NodeLinkIncidence && !CompactedReplayRemap.#hasSelfLink(replayState.links)
                ? new NodeLinkIncidence()
                : new Map()
        for (const link of replayState.links.values()) {
            const firstNode = usedIndices[link.firstNode] === 1 ? remappedIndices[link.firstNode] : undefined
            const lastNode = usedIndices[link.lastNode] === 1 ? remappedIndices[link.lastNode] : undefined
            if (firstNode == null || lastNode == null) {
                remappedLinks.delete(link.id)
                replayState.deletedLinkIds?.push(link.id)
                continue
            }

            const remappedLink = {
                ...link,
                firstNode,
                lastNode,
                triangleIds: link.triangleIds.slice()
            }
            if (remappedLinks instanceof IndexedLinkMap) {
                remappedLinks.substitute(link.id, remappedLink)
            } else {
                Map.prototype.set.call(remappedLinks, link.id, remappedLink)
            }
            remappedLinkIdsByKey?.set(BoundaryConstraintEdges.edgeKey(firstNode, lastNode), link.id)
            if (remappedNodeLinks instanceof NodeLinkIncidence) {
                remappedNodeLinks.append(firstNode, link.id, 0)
                remappedNodeLinks.append(lastNode, link.id, 1)
            } else {
                CompactedReplayRemap.#appendNodeLink(remappedNodeLinks, firstNode, link.id)
                CompactedReplayRemap.#appendNodeLink(remappedNodeLinks, lastNode, link.id)
            }
        }

        replayState.links = remappedLinks
        replayState.linkIdsByKey = remappedLinkIdsByKey ?? new Map()
        replayState.nodeLinks = remappedNodeLinks
        ReplayLinkIndex.rebuild(replayState, owned)
        for (const [triangleId, triangle] of [...replayState.triangles.entries()]) {
            if (!triangle.edgeIds.every((edgeId) => replayState.links.has(edgeId))) {
                // Triangle removal invalidates the stored circle before removing
                // the element. Later control batches still query this same lazy cell filter.
                ReplayLinks.deleteTriangle(replayState, triangleId)
            }
        }

        return replayState
    }

    /**
     * Reports whether any link starts and ends at the same node.
     * @param {Map<number, {firstNode: number, lastNode: number}>} links Live replay links by ID; they are only read.
     * @returns {boolean} Whether a self-link exists.
     * @private
     */
    static #hasSelfLink(links) {
        for (const link of links.values()) {
            if (link.firstNode === link.lastNode) {
                return true
            }
        }
        return false
    }

    /**
     * Appends one link id to a replay-state node adjacency map.
     *
     * @param {Map<number, number[]>} nodeLinks Node adjacency map.
     * @param {number} nodeIndex Node index.
     * @param {number} linkId Link id.
     * @returns {void}
     * @private
     */
    static #appendNodeLink(nodeLinks, nodeIndex, linkId) {
        if (!nodeLinks.has(nodeIndex)) {
            nodeLinks.set(nodeIndex, [])
        }
        nodeLinks.get(nodeIndex).push(linkId)
    }
}
