import {
    ControlSurfaceEvaluation,
    CandidateTriangleWalk,
    computeControlTriangleNormal,
    controlPlaneOffset,
    sameStoredComponents,
    squareControlChordDeflection
} from './candidate-walk.mjs'
import { StepMeshingScope } from '../../../../brep/transfer/step-meshing-scope.mjs'
import { AffineTransform } from '../../../../brep/placement/transforms.mjs'
import { BsplinePrecontrol } from './precontrol-and-scale.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { StructuredBsplinePolygon } from '../polygons/sample.mjs'
import { TriangleRefinement, TrimmedUvKeyIndex } from '../../triangulation/triangle-refinement.mjs'
import { vectorAngle } from '../segment-sampling.mjs'
import { RevolutionTips } from '../../../../brep/surfaces/analytic/adaptors/revolution-parameters.mjs'

/** Collects control and surface-insertion candidates. */
export class BsplineRefinementCandidates {
    /**
     * Walks the current triangles for deflection-controlled Delaunay refinement's surface and angular deviations.
     * @param {object} surface Parametric support used for point and normal evaluations.
     * @param {number[][]} boundaryUvs Registered frontier prefix.
     * @param {object} triangulation Current node coordinates, placement and live triangles.
     * @param {number} linearDeflection Allowed chord deviation.
     * @param {number} minSize Minimum working edge length in source units.
     * @param {number} angleInterior Allowed angular deviation between endpoint normals.
     * @param {object[]|null} [decisionEntries=null] Optional ordered diagnostics.
     * @param {number} [iteration=0] Control iteration number.
     * @param {string|null} [candidateTriangleTraversalMode=null] Triangle traversal policy.
     * @param {object} [options={}] Surface, geometric and registration settings.
     * @param {boolean} [options.deferNodeRegistration] Leave classification and duplicate resolution to node insertion.
     * @returns {number[][]} Generated control parameters in triangle traversal order.
     */
    static collectDeflectionRefinementCandidates(
        surface,
        boundaryUvs,
        triangulation,
        linearDeflection,
        minSize,
        angleInterior,
        decisionEntries = null,
        iteration = 0,
        candidateTriangleTraversalMode = null,
        options = {}
    ) {
        const boundaryVertexCount = boundaryUvs.length
        const suppliedBoundary = options?.boundaryEdgeKeys instanceof Set
        const boundaryEdgeKeys = suppliedBoundary
            ? options.boundaryEdgeKeys
            : CandidateTriangleWalk.boundaryEdgeKeys(boundaryVertexCount, options?.constraintEdges)
        const domainContainsUv =
            typeof options?.domainContainsUv === 'function'
                ? options.domainContainsUv
                : (uv) => PlanarGeometry.pointInsidePolygon(uv, boundaryUvs)
        const domainBoundaryContainsUv =
            typeof options?.domainBoundaryContainsUv === 'function'
                ? options.domainBoundaryContainsUv
                : (uv) => StructuredBsplinePolygon.pointOnPolygonBoundary2D(uv, boundaryUvs)
        const suppliedProcessed = options?.processedEdges instanceof Set
        const nodePairs = options?.processedNodePairs
        const processedEdges = suppliedProcessed ? options.processedEdges : nodePairs instanceof Set ? nodePairs : new Set()
        const settledTriangles =
            !decisionEntries && options?.nodeEvaluationCache && nodePairs instanceof Set ? options.settledTriangles : null
        let minSizeVisits = null
        const controlCircleState = options?.controlCircleState
        // Deflection-controlled Delaunay refinement appends after testing geometric deviation
        // and minimum size. The face classifier and vertex index run later, during node insertion.
        // The keys of the frontier and of every live node, formatted only near a queried candidate.
        // The node array stays fixed for the whole pass, so the index reads it lazily.
        const selectedUvKeys = options?.deferNodeRegistration
            ? null
            : new TrimmedUvKeyIndex(triangulation.positions, boundaryVertexCount, triangulation.indices)
        const candidates = []
        const minSizeSquared = minSize * minSize
        const deflectionLimit = linearDeflection
        const evaluationOptions =
            surface?.type === 'bspline_surface'
                ? { clampUv: false, workingUnitScale: Number(triangulation?.rangeScale?.workingUnitScale) || 1 }
                : undefined
        const supportTransform = BsplineRefinementCandidates.#isTransformMatrix(options?.supportTransform)
            ? options.supportTransform
            : null
        const nodeTable = options?.registeredControlNodeTable
        // Reuse one placed position for both the squared deviation and the minimum spacing test.
        // Separate working supports or unequal point transforms still require both evaluations.
        const surfaceOwner = nodeTable && !decisionEntries && StepMeshingScope.getUnobservedGeometryState(surface)
        const shareWorkingPoint =
            surfaceOwner &&
            surface === options.storedWorkingSurface &&
            options.deferNodeRegistration &&
            !options.rejectLinkMidpointDeflectionUv &&
            !options.rejectAngularLinkCandidateUv &&
            StepMeshingScope.hasSamePointPlacement(supportTransform, options.workingSurfaceTransform)
        const registeredPointOwner = nodeTable?.pointOwner
        /**
         * Resolves the surface and first-registration values used by splitTriangleGeometry for one vertex.
         * @param {unknown} uv Point in the support surface’s UV parameter space.
         * @param {number} index Zero-based index in the current sequence.
         * @returns {unknown} Value produced by the current node.
         */
        function evaluateNode(uv, index) {
            const controlUv = BsplineRefinementCandidates.#roundTripControlUv(triangulation, uv, index)
            const evaluationUv = triangulation.nodeEvaluationUvs?.[index]
            // The triangle uses XYZ from the registered node map, while normals
            // and midpoint construction use the independently scaled/stored UV.
            const firstRegistration = evaluationUv ?? uv
            const registeredPoint = registeredPointOwner
                ? registeredPointOwner.read(firstRegistration)
                : Array.isArray(options?.nodePositions)
                  ? options.nodePositions[index]
                  : null
            const registeredWorkingPoint = registeredPointOwner
                ? registeredPointOwner.readWorking(firstRegistration)
                : Array.isArray(options?.nodeWorkingPositions)
                  ? options.nodeWorkingPositions[index]
                  : null
            const pointUv =
                evaluationUv && (evaluationUv[0] !== controlUv[0] || evaluationUv[1] !== controlUv[1]) ? evaluationUv : controlUv
            const cached = options?.nodeEvaluationCache?.[index]
            const hasRegisteredPoint = BsplineRefinementCandidates.#isFinitePoint3d(registeredPoint)
            const hasRegisteredWorkingPoint = BsplineRefinementCandidates.#isFinitePoint3d(registeredWorkingPoint)
            if (
                nodeTable &&
                options.nodeEvaluationCache &&
                index === nodeTable.evaluatedPrefix &&
                hasRegisteredPoint &&
                hasRegisteredWorkingPoint
            ) {
                // Mesh generation retains the first XYZ for each allocated ID for the lifetime of this face.
                nodeTable.evaluatedPrefix += 1
            }
            if (
                cached &&
                sameStoredComponents(cached.uv, controlUv) &&
                sameStoredComponents(cached.pointUv, pointUv) &&
                (hasRegisteredPoint
                    ? cached.registeredPoint && sameStoredComponents(cached.registeredPoint, registeredPoint)
                    : cached.registeredPoint === null) &&
                (hasRegisteredWorkingPoint
                    ? cached.registeredWorkingPoint && sameStoredComponents(cached.registeredWorkingPoint, registeredWorkingPoint)
                    : cached.registeredWorkingPoint === null)
            ) {
                return cached
            }
            const position = BsplineRefinementCandidates.#isFinitePoint3d(registeredPoint)
                ? supportTransform
                    ? AffineTransform.point(registeredPoint, supportTransform)
                    : registeredPoint.slice()
                : ControlSurfaceEvaluation.evaluateControlPoint(surface, pointUv, evaluationOptions, supportTransform)
            const entry = {
                uv: controlUv,
                position,
                workingPosition: hasRegisteredWorkingPoint
                    ? options.workingSurfaceTransform
                        ? AffineTransform.point(registeredWorkingPoint, options.workingSurfaceTransform)
                        : registeredWorkingPoint.slice()
                    : null,
                pointUv: pointUv.slice(),
                registeredPoint: hasRegisteredPoint ? registeredPoint.slice() : null,
                registeredWorkingPoint: hasRegisteredWorkingPoint ? registeredWorkingPoint.slice() : null
            }
            if (options?.nodeEvaluationCache) {
                options.nodeEvaluationCache[index] = entry
            }
            return entry
        }
        let evaluations
        if (nodeTable && options.nodeEvaluationCache) {
            evaluations = options.nodeEvaluationCache
            for (let index = nodeTable.evaluatedPrefix; index < triangulation.positions.length; index += 1) {
                evaluations[index] = evaluateNode(triangulation.positions[index], index)
            }
        } else {
            evaluations = triangulation.positions.map(evaluateNode)
        }
        const isTurned = surface?.type === 'surface_of_revolution'
        /**
         * Tells whether a node lies in a tip of a turned profile.
         * There, all angles are the same point, and the angle that the node stores means nothing.
         * @param {{uv: number[], inTip?: boolean}} node Evaluated node, which keeps the answer.
         * @returns {boolean} Whether the ring through the node is not wider than the shortest edge of the mesh.
         */
        function isInTip(node) {
            return (node.inTip ??= isTurned && RevolutionTips.ringDiameter(surface, node.uv[1]) <= minSize)
        }
        /**
         * Finds the parameters at which a link or a triangle is compared with the surface.
         * This is the middle of its nodes. A node in a tip has no angle of its own, so that only the other nodes give the angle: a link from
         * the tip of a cone to its rim follows the ruling through the node on the rim, and has no deviation.
         * @param {{uv: number[]}[]} nodes Two or three evaluated nodes.
         * @returns {number[]} New surface parameters.
         */
        function middleUv(nodes) {
            const uv =
                nodes.length === 2
                    ? BsplineRefinementCandidates.#midpointUvPair(nodes[0].uv, nodes[1].uv)
                    : TriangleRefinement.averageUv3(nodes[0].uv, nodes[1].uv, nodes[2].uv)
            if (isTurned) {
                const angles = nodes.filter((node) => !isInTip(node)).map((node) => node.uv[0])
                if (angles.length > 0 && angles.length < nodes.length) {
                    uv[0] = angles.reduce((sum, angle) => sum + angle, 0) / angles.length
                }
            }
            return uv
        }
        /**
         * Retains one pure surface normal estimation result per stored UV during this immutable control pass.
         * @param {number} index Zero-based index in the current sequence.
         * @returns {number[]|null} Unit normal, or null in a tip or another singular point, which has no direction to compare.
         */
        function nodeNormal(index) {
            const entry = evaluations[index]
            if (entry.normal === undefined) {
                entry.normal = isInTip(entry) ? null : ControlSurfaceEvaluation.evaluateControlNormal(surface, entry.uv, evaluationOptions)
            }
            return entry.normal
        }
        // Only the two reordering modes need a materialized offset list. Every other mode walks
        // the stored triangles front to back.
        const reordersTriangles =
            candidateTriangleTraversalMode === 'ordered_replay' ||
            (candidateTriangleTraversalMode === 'boundary_first' && boundaryVertexCount > 0)
        const triangleOffsets = reordersTriangles
            ? CandidateTriangleWalk.offsets(triangulation, boundaryVertexCount, candidateTriangleTraversalMode)
            : null
        const triangleVisitCount = triangleOffsets ? triangleOffsets.length : Math.ceil((triangulation?.indices ?? []).length / 3)

        /**
         * Records one ordered control-node decision for targeted parity debugging.
         *
         * @param {number[]} uv Candidate UV coordinate.
         * @param {string} source Ordered candidate source.
         * @param {string} outcome Ordered candidate outcome.
         * @param {number[][]|null} [supportUvs=null] Optional support UVs for parity traces.
         * @param {{squareDeflection?: number, squareThreshold?: number}|null} [metrics=null] Optional ordered comparison metrics.
         * @param {{point?: number[], supportPoints?: number[][]}|null} [points=null] Optional ordered 3D point trace.
         * @returns {void}
         */
        function recordDecision(uv, source, outcome, supportUvs = null, metrics = null, points = null) {
            if (!decisionEntries) {
                return
            }

            const entry = {
                uv: uv.slice(),
                source,
                iteration,
                outcome
            }
            if (Array.isArray(supportUvs)) {
                entry.supportUvs = supportUvs.map((supportUv) => supportUv.slice())
            }
            if (Number.isFinite(metrics?.squareDeflection)) {
                entry.squareDeflection = metrics.squareDeflection
            }
            if (Number.isFinite(metrics?.squareThreshold)) {
                entry.squareThreshold = metrics.squareThreshold
            }
            if (BsplineRefinementCandidates.#isFinitePoint3d(points?.point)) {
                entry.point = points.point.slice(0, 3)
            }
            if (Array.isArray(points?.supportPoints)) {
                const supportPoints = points.supportPoints.filter(BsplineRefinementCandidates.#isFinitePoint3d)
                if (supportPoints.length === points.supportPoints.length) {
                    entry.supportPoints = supportPoints.map((supportPoint) => supportPoint.slice(0, 3))
                }
            }
            decisionEntries.push(entry)
        }

        /**
         * Appends one candidate when it stays inside the trimmed polygon and does not violate min-size constraints.
         *
         * The geometry kernel applies the wider circle-tool min-size gate to deflection candidates, but only
         * checks split-link endpoints directly for the angular-only fallback. Reusing that split keeps
         * the mirrored pure-shoulder control-node walk aligned with the decision trace.
         *
         * The arguments are positional so that a pass without diagnostics allocates no per-candidate
         * record: `trace` carries everything that only recordDecision reads.
         *
         * @param {number[]} uv Candidate UV; copied before it is stored.
         * @param {string} source Ordered candidate source label.
         * @param {number[]|null} point Document-frame point evaluation result of the caller, or null when it has none.
         * @param {number[]|null} workingPoint Working-frame point evaluation result of the caller, or null when it has none.
         * @param {boolean} skipTriangulationMinSize Whether the candidate bypasses the triangulation min-size gate.
         * @param {boolean} rejectAsWithinDeflection Whether a caller-side hook already classified the candidate as within deflection.
         * @param {object|null} trace Diagnostic context that only recordDecision reads; callers pass null unless decisions are recorded.
         * @param {number[][]} trace.supportUvs Stored UVs of the nodes supporting the candidate.
         * @param {number[][]} trace.supportPoints Document-frame positions of those nodes.
         * @param {{squareDeflection: number, squareThreshold: number}|null} trace.metrics Compared squares; null for an angular candidate.
         * @returns {'inserted'|'rejected_min_size'|'rejected_duplicate'|'rejected_outside'} Ordered append outcome.
         */
        function appendCandidate(uv, source, point, workingPoint, skipTriangulationMinSize, rejectAsWithinDeflection, trace) {
            const supportUvs = trace ? trace.supportUvs : null
            const metrics = trace ? trace.metrics : null
            const points = trace
                ? {
                      point,
                      supportPoints: trace.supportPoints
                  }
                : null
            if (rejectAsWithinDeflection) {
                recordDecision(uv, source, 'within_deflection', supportUvs, metrics, points)
                return 'rejected_outside'
            }

            let key
            if (selectedUvKeys) {
                if (!domainContainsUv(uv) || domainBoundaryContainsUv(uv)) {
                    return 'rejected_outside'
                }
                key = TriangleRefinement.trimmedUvKey(uv)
                if (selectedUvKeys.has(key, uv)) {
                    return 'rejected_duplicate'
                }
            }

            // Reuse the surface position already computed for the deviation test
            // when checking the minimum distance to other nodes. Angular-only
            // candidates still need a position, so evaluate it here.
            let position = point
            if (
                position == null &&
                shareWorkingPoint &&
                workingPoint &&
                StepMeshingScope.getUnobservedGeometryState(surface) === surfaceOwner
            ) {
                position = workingPoint
            }
            position ??= ControlSurfaceEvaluation.evaluateControlPoint(surface, uv, evaluationOptions, supportTransform)
            if (!skipTriangulationMinSize) {
                // The registered node array stays fixed throughout this candidate pass.
                minSizeVisits ??= { stamps: new Uint32Array(triangulation.positions.length), generation: 0, active: false }
                if (
                    BsplinePrecontrol.rejectCandidateByMinSize(
                        uv,
                        position,
                        triangulation,
                        evaluations,
                        minSizeSquared,
                        controlCircleState,
                        minSizeVisits
                    )
                ) {
                    recordDecision(uv, source, 'rejected_min_size', supportUvs, null, points)
                    return 'rejected_min_size'
                }
            }

            selectedUvKeys?.add(key)
            candidates.push(uv.slice())
            recordDecision(uv, source, 'inserted', supportUvs, metrics, points)
            return 'inserted'
        }

        const registeredElements = settledTriangles && nodeTable?.settledElements
        const fixedNodeCount = registeredElements ? nodeTable.evaluatedPrefix : 0
        // Owned by this pass, so a reentrant pass started by a callback cannot overwrite it.
        const triangleNormalScratch = new Float64Array(3)
        for (let triangleVisit = 0; triangleVisit < triangleVisitCount; triangleVisit += 1) {
            const triangleOffset = triangleOffsets ? triangleOffsets[triangleVisit] : triangleVisit * 3
            let firstIndex = triangulation.indices[triangleOffset]
            let secondIndex = triangulation.indices[triangleOffset + 1]
            let thirdIndex = triangulation.indices[triangleOffset + 2]
            if (options?.triangleVertexOrdering === 'inserted_first') {
                // Every other ordering keeps the stored node order, so only this mode needs an index triple.
                const triangle = CandidateTriangleWalk.rotate(
                    [firstIndex, secondIndex, thirdIndex],
                    boundaryVertexCount,
                    'inserted_first',
                    boundaryEdgeKeys,
                    triangulation.positions
                )
                firstIndex = triangle[0]
                secondIndex = triangle[1]
                thirdIndex = triangle[2]
            }
            const order = settledTriangles && triangulation.triangleOrders?.[triangleOffset / 3]
            // Each evaluated node below the private table's prefix has permanent UV and XYZ.
            // Matching all three IDs in order computes the same center and oriented links,
            // even if the Delaunay graph has reused this element slot between control passes.
            const stableNodes = order && firstIndex < fixedNodeCount && secondIndex < fixedNodeCount && thirdIndex < fixedNodeCount
            if (stableNodes && registeredElements.has(order, firstIndex, secondIndex, thirdIndex)) {
                continue
            }
            const first = evaluations[firstIndex]
            const second = evaluations[secondIndex]
            const third = evaluations[thirdIndex]

            // Externally supplied evaluations and nonregistered nodes can change between passes.
            // For those, the element object and all three evaluated records must still match.
            const liveTriangle = !stableNodes && settledTriangles && triangulation.replayState?.triangles.get(order)
            const settled = liveTriangle && settledTriangles.get(liveTriangle)
            if (settled && settled[0] === first && settled[1] === second && settled[2] === third) {
                continue
            }
            const workingScale = Number(triangulation.rangeScale?.workingUnitScale) || 1
            const useWorkingPoints =
                first.workingPosition && second.workingPosition && third.workingPosition && options.storedWorkingSurface
            // The normal is read only by the plane offset below, before the next triangle reuses the storage.
            const triangleNormal = computeControlTriangleNormal(
                first,
                second,
                third,
                useWorkingPoints ? 1 : workingScale,
                Boolean(useWorkingPoints),
                triangleNormalScratch
            )
            if (!triangleNormal) {
                continue
            }

            const centerUv = middleUv([first, second, third])
            // The solver constructs the triangle plane and evaluates the surface in its working units.
            const centerPosition =
                !useWorkingPoints || decisionEntries
                    ? ControlSurfaceEvaluation.evaluateControlPoint(surface, centerUv, evaluationOptions, supportTransform)
                    : null
            const centerWorking = useWorkingPoints
                ? ControlSurfaceEvaluation.evaluateControlPoint(
                      options.storedWorkingSurface,
                      centerUv,
                      evaluationOptions,
                      options.workingSurfaceTransform
                  )
                : null
            const planeOrigin = useWorkingPoints ? first.workingPosition : first.position
            const planeDeflection = Math.abs(controlPlaneOffset(triangleNormal, centerWorking ?? centerPosition, planeOrigin))
            const planeDeflectionSquared = planeDeflection * planeDeflection
            const deflectionThreshold = useWorkingPoints ? deflectionLimit * workingScale : deflectionLimit
            const deflectionThresholdSquared = deflectionThreshold * deflectionThreshold
            // Centers above the deflection limit still need a spacing check against the current
            // graph. Nearby allocated nodes and their shot circles can change.
            if (planeDeflectionSquared < deflectionThresholdSquared) {
                if (stableNodes) {
                    registeredElements.record(order, firstIndex, secondIndex, thirdIndex)
                } else if (liveTriangle) {
                    settledTriangles.set(liveTriangle, [first, second, third])
                }
            }
            if (planeDeflectionSquared >= deflectionThresholdSquared) {
                appendCandidate(
                    centerUv,
                    'triangle_center',
                    centerPosition,
                    centerWorking,
                    false,
                    false,
                    decisionEntries
                        ? {
                              supportUvs: [first.uv, second.uv, third.uv],
                              supportPoints: [first.position, second.position, third.position],
                              metrics: {
                                  squareDeflection: planeDeflectionSquared,
                                  squareThreshold: deflectionThresholdSquared
                              }
                          }
                        : null
                )
            } else if (decisionEntries) {
                recordDecision(
                    centerUv,
                    'triangle_center',
                    'within_deflection',
                    [first.uv, second.uv, third.uv],
                    {
                        squareDeflection: planeDeflectionSquared,
                        squareThreshold: deflectionThresholdSquared
                    },
                    {
                        point: centerPosition,
                        supportPoints: [first.position, second.position, third.position]
                    }
                )
            }

            for (let edge = 0; edge < 3; edge += 1) {
                const startIndex = edge === 0 ? firstIndex : edge === 1 ? secondIndex : thirdIndex
                const endIndex = edge === 0 ? secondIndex : edge === 1 ? thirdIndex : firstIndex
                // splitLinks skips a frontier before looking up its canonical pair of node indices.
                // A locally built frontier contains only nodes bound before interior point insertion.
                const mayBeFrontier = suppliedBoundary || (startIndex < boundaryVertexCount && endIndex < boundaryVertexCount)
                const stringKey = mayBeFrontier || suppliedProcessed ? CandidateTriangleWalk.edgeKey(startIndex, endIndex) : null
                if (mayBeFrontier && boundaryEdgeKeys.has(stringKey)) {
                    continue
                }
                const pair = suppliedProcessed ? stringKey : BsplineRefinementCandidates.#controlNodePairKey(startIndex, endIndex)
                if (processedEdges.has(pair)) {
                    continue
                }
                processedEdges.add(pair)

                const start = evaluations[startIndex]
                const end = evaluations[endIndex]
                const midpointUv = middleUv([start, end])
                const hasWorkingLink = start.workingPosition && end.workingPosition && options.storedWorkingSurface
                const midpointPosition =
                    !hasWorkingLink || decisionEntries
                        ? ControlSurfaceEvaluation.evaluateControlPoint(
                              surface,
                              midpointUv,
                              evaluationOptions,
                              supportTransform
                          )
                        : null
                const midpointWorking = hasWorkingLink
                    ? ControlSurfaceEvaluation.evaluateControlPoint(
                          options.storedWorkingSurface,
                          midpointUv,
                          evaluationOptions,
                          options.workingSurfaceTransform
                      )
                    : null
                const midpointDeflectionSquared = BsplineRefinementCandidates.squareDeflectionOfSegment(
                    midpointWorking ?? midpointPosition,
                    hasWorkingLink ? start.workingPosition : start.position,
                    hasWorkingLink ? end.workingPosition : end.position
                )
                const midpointThreshold = hasWorkingLink ? deflectionLimit * workingScale : deflectionLimit
                const deflectionThresholdSquared = midpointThreshold * midpointThreshold

                if (midpointDeflectionSquared >= deflectionThresholdSquared) {
                    // The caller-side hook classifies a midpoint as within deflection only by returning exactly `true`.
                    const hookRejects =
                        typeof options?.rejectLinkMidpointDeflectionUv === 'function' &&
                        options.rejectLinkMidpointDeflectionUv(midpointUv) === true
                    const deflectionOutcome = appendCandidate(
                        midpointUv,
                        'link_midpoint_deflection',
                        midpointPosition,
                        midpointWorking,
                        false,
                        hookRejects,
                        decisionEntries
                            ? {
                                  supportUvs: [start.uv, end.uv],
                                  supportPoints: [start.position, end.position],
                                  metrics: {
                                      squareDeflection: midpointDeflectionSquared,
                                      squareThreshold: deflectionThresholdSquared
                                  }
                              }
                            : null
                    )
                    if (deflectionOutcome === 'inserted') {
                        continue
                    }
                } else if (decisionEntries) {
                    recordDecision(
                        midpointUv,
                        'link_midpoint_deflection',
                        'within_deflection',
                        [start.uv, end.uv],
                        {
                            squareDeflection: midpointDeflectionSquared,
                            squareThreshold: deflectionThresholdSquared
                        },
                        {
                            point: midpointPosition,
                            supportPoints: [start.position, end.position]
                        }
                    )
                }

                // Test the midpoint spacing before estimating normals for an angular split.
                const midpointForSize = midpointWorking ?? midpointPosition
                const firstPosition = hasWorkingLink ? start.workingPosition : start.position
                const lastPosition = hasWorkingLink ? end.workingPosition : end.position
                const minWorkingSize = hasWorkingLink ? minSize * workingScale : minSize
                if (
                    PlanarGeometry.squaredDistance3D(firstPosition, midpointForSize) < minWorkingSize * minWorkingSize ||
                    PlanarGeometry.squaredDistance3D(lastPosition, midpointForSize) < minWorkingSize * minWorkingSize
                ) {
                    if (decisionEntries) {
                        recordDecision(midpointUv, 'link_midpoint_angular', 'rejected_min_size', [start.uv, end.uv])
                    }
                    continue
                }

                const rejectAngularLinkCandidate =
                    typeof options?.rejectAngularLinkCandidateUv === 'function' &&
                    options.rejectAngularLinkCandidateUv(midpointUv, start.uv, end.uv, startIndex, endIndex)
                if (options?.disableAngularLinkCandidates === true || rejectAngularLinkCandidate) {
                    if (decisionEntries) {
                        recordDecision(midpointUv, 'link_midpoint_angular', 'within_angular', [start.uv, end.uv])
                    }
                } else if (
                    nodeNormal(startIndex) !== null &&
                    nodeNormal(endIndex) !== null &&
                    vectorAngle(nodeNormal(startIndex), nodeNormal(endIndex)) > angleInterior
                ) {
                    // Angular-only candidates have no point evaluation yet; appendCandidate evaluates it.
                    appendCandidate(
                        midpointUv,
                        'link_midpoint_angular',
                        null,
                        null,
                        true,
                        false,
                        decisionEntries
                            ? { supportUvs: [start.uv, end.uv], supportPoints: [start.position, end.position], metrics: null }
                            : null
                    )
                } else {
                    if (decisionEntries) {
                        recordDecision(midpointUv, 'link_midpoint_angular', 'within_angular', [start.uv, end.uv])
                    }
                }
            }
        }

        return candidates
    }

    /**
     * Computes the squared 3D deflection from a chord's supporting line.
     *
     * squared chord deviation uses squared point-to-line distance when the chord
     * exceeds squared linear tolerance. Despite the method name, that is an unbounded
     * line distance rather than a closest-point distance clamped to the segment endpoints.
     *
     * @param {number[]} point Probe point.
     * @param {number[]} first Chord start.
     * @param {number[]} last Chord end.
     * @returns {number} Squared chord deflection.
     */
    static squareDeflectionOfSegment(point, first, last) {
        return squareControlChordDeflection(point, first, last)
    }

    /**
     * Builds the set of boundary edge keys for one polygon; see `CandidateTriangleWalk.boundaryEdgeKeys`.
     * @param {number} boundaryVertexCount Number of boundary vertices.
     * @param {number[][]|null} [constraintEdges=null] Explicit boundary links.
     * @returns {Set<string>} Boundary edge keys.
     * @internal
     */
    static buildBoundaryEdgeKeys(boundaryVertexCount, constraintEdges = null) {
        return CandidateTriangleWalk.boundaryEdgeKeys(boundaryVertexCount, constraintEdges)
    }

    /**
     * Builds one stable undirected edge key; see `CandidateTriangleWalk.edgeKey`.
     * @param {number} firstIndex First vertex index.
     * @param {number} secondIndex Second vertex index.
     * @returns {string} Stable edge key.
     * @internal
     */
    static buildEdgeKey(firstIndex, secondIndex) {
        return CandidateTriangleWalk.edgeKey(firstIndex, secondIndex)
    }

    /**
     * Computes the midpoint of two UV coordinates.
     *
     * @param {number[]} firstUv First UV coordinate.
     * @param {number[]} secondUv Second UV coordinate.
     * @returns {number[]} UV midpoint.
     * @private
     */
    static #midpointUvPair(firstUv, secondUv) {
        return TriangleRefinement.midpointUv(firstUv, secondUv)
    }

    /**
     * Applies the face-basis storage round trip before deflection-control arithmetic.
     *
     * Mesh vertices use scaled face coordinates. Convert the stored
     * coordinates back to surface parameters before computing triangle centers and link midpoints, so
     * the recovered UV can differ from the source parameter by one floating-point step.
     *
     * @param {{computedScaledPositions?: number[][], rangeScale?: object|null}} triangulation Current replay triangulation.
     * @param {number[]} uv Source UV coordinate.
     * @param {number} index Vertex index in the triangulation.
     * @returns {number[]} UV recovered from face-basis storage.
     * @private
     */
    static #roundTripControlUv(triangulation, uv, index) {
        const rangeScale = triangulation?.rangeScale
        const scaledUv = triangulation?.computedScaledPositions?.[index]
        const deltaU = Number(rangeScale?.gridStepU)
        const deltaV = Number(rangeScale?.gridStepV)
        const rangeU0 = Number(rangeScale?.rangeU?.[0])
        const rangeV0 = Number(rangeScale?.rangeV?.[0])
        if (
            !Array.isArray(scaledUv) ||
            !Number.isFinite(scaledUv[0]) ||
            !Number.isFinite(scaledUv[1]) ||
            !Number.isFinite(deltaU) ||
            !Number.isFinite(deltaV) ||
            !Number.isFinite(rangeU0) ||
            !Number.isFinite(rangeV0)
        ) {
            return uv
        }

        return [scaledUv[0] * deltaU + rangeU0, scaledUv[1] * deltaV + rangeV0]
    }

    /**
     * Reports whether a value is a finite 3D point.
     *
     * @param {number[]|null|undefined} point Candidate point.
     * @returns {boolean} `true` when the first three coordinates are finite numbers.
     * @private
     */
    static #isFinitePoint3d(point) {
        return (
            Array.isArray(point) && point.length >= 3 && Number.isFinite(point[0]) && Number.isFinite(point[1]) && Number.isFinite(point[2])
        )
    }

    /**
     * Reports whether a value is a 4x4 transform matrix.
     *
     * @param {unknown} matrix Candidate matrix.
     * @returns {boolean} Whether the matrix can transform 3D points.
     * @private
     */
    static #isTransformMatrix(matrix) {
        return Array.isArray(matrix) && matrix.length >= 3 && matrix.every((row) => Array.isArray(row) && row.length >= 4)
    }

    /**
     * Addresses oriented mesh edge's sorted node pair with a triangular integer index.
     * Each row starts immediately after the previous row. Larger pairs keep exact string keys.
     * @param {number} first First zero-based node index.
     * @param {number} second Second zero-based node index.
     * @returns {number|string} Collision-free undirected pair key across refinement iterations.
     */
    static #controlNodePairKey(first, second) {
        const upper = Math.max(first, second)
        const lower = Math.min(first, second)
        const key = (upper * (upper + 1)) / 2 + lower
        return Number.isSafeInteger(key) ? key : CandidateTriangleWalk.edgeKey(lower, upper)
    }
}
