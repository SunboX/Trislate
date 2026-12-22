import { ControlNodeInsertion } from './control-node-insertion.mjs'
import { BsplineRangeScale } from './range-scale.mjs'
import { BsplinePrecontrol } from './precontrol-and-scale.mjs'
import { ScaledConstraintTriangulation } from './scaled-constrained-triangulation.mjs'
import { BsplineRefinementCandidates } from './candidate-collection.mjs'
import { createRegisteredControlNodeTable } from './registered-control-node-table.mjs'
import { filterTriangulationTrianglesByDomainBoundary, buildBoundaryNodePositionOverrides } from './orchestrator.mjs'
import { DomainLoopClassifier } from './domain-loop-classifier.mjs'

/**
 * Refines one trimmed B-spline polygon through ordered Delaunay control-point insertion.
 *
 * The solver seeds NURBS faces with a regular UV grid, builds a Delaunay mesh, then iteratively inserts
 * triangle centers and non-frontier edge midpoints whose surface deflection still exceeds the face
 * budget. Each accepted batch updates the live element domain before the next pass.
 *
 * @param {object} surface Hosting B-spline surface descriptor.
 * @param {number[][]} boundaryUvs Ordered polygon boundary UV coordinates.
 * @param {number[][]} initialInteriorUvs Initial interior UV seed set.
 * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
 * @param {{targetInteriorCount: number, maxIterations?: number, allowPartial?: boolean, triangulationMode?: 'delaunay'|'incremental'|'bowyer_watson', constraintMode?: 'filtered'|'lawson'|'replay', preControlConstraintMode?: 'filtered'|'lawson'|'replay', preControlInitialConstraintMode?: 'filtered'|'lawson'|'replay', controlConstraintMode?: 'filtered'|'lawson'|'replay', constraintEdges?: number[][], constraintBoundaryEdges?: number[][], constraintEdgeOrderMode?: 'stored'|'boundary', domainBoundaryUvs?: number[][], domainInnerBoundaryUvs?: number[][][], boundaryInsertionOrder?: 'source'|'sum', preControlCandidateOrdering?: 'sum'|'source', initialPreControlReplayFrontierAdjust?: boolean, finalizePreControlReplayFrontierAdjust?: boolean, preControlCleanupAtEnd?: boolean, filterPreControlTrianglesByDomain?: boolean, filterControlTrianglesByDomain?: boolean, preserveReplayTriangleOrder?: boolean, rebuildControlTriangulationEachIteration?: boolean, candidateTriangleTraversalMode?: 'boundary_first'|'ordered_replay'|null, candidateTriangleVertexOrdering?: 'inserted_first'|null, controlCandidateOrdering?: 'sum'|'source', controlInsertionOrder?: 'sum'|'source', controlReplayTriangleContainment?: 'stored_strict'|'stored_strict_inverted'|null, disableAngularLinkCandidates?: boolean, controlReplayFrontierAdjust?: boolean, controlCleanupAtEnd?: boolean, persistProcessedEdgesAcrossIterations?: boolean, rejectLinkMidpointDeflectionUv?: (uv: number[]) => boolean, rejectAngularLinkCandidateUv?: (uv: number[], startUv: number[], endUv: number[], startIndex: number, endIndex: number) => boolean, rangeScaleSourceUvs?: number[][], boundaryNodePositions?: number[][], supportTransform?: number[][], preControlFrontierEdgeSkipDistanceFactor?: number, frontierEdgeSkipDistanceFactor?: number, collectDiagnostics?: boolean, debugPreControlSnapshots?: boolean, debugControlReplayOutcomes?: boolean}} options Refinement budget.
 * @param {object} [options.rangeScale] Adjusted range already measured for the frontier's mesh vertex index.
 * @param {function(number[], number[]=): void} [options.registerNodePosition] Evaluates every node registration.
 * @param {function(number[]): number} [options.registerNodeIndex] Registers each candidate in the persistent face mesh vertex index.
 * @param {function(number[]): number[]|undefined} [options.readRegisteredNodePosition] Reads first-registered XYZ without changing adaptor state.
 * @returns {{positions: number[][], indices: number[], interiorUvs: number[][], controlIterationTriangulations?: {iteration: number, positions: number[][], indices: number[], replayOutcomes?: {pointIndex: number, uv: number[], outcome: string}[]}[], controlNodeDecisions?: {uv: number[], source: string, iteration: number, outcome: string}[]}|null} Refined triangulation or `null`.
 */
export function refineConstrainedBsplinePolygonInteriorUvsByDeflection(surface, boundaryUvs, initialInteriorUvs, settings, options) {
    return refineFace(surface, boundaryUvs, initialInteriorUvs, settings, options, null)
}

/**
 * Refines a complete trimmed B-spline face with its first-registration position owner.
 * @param {object} surface Transferred B-spline adaptor.
 * @param {number[][]} boundaryUvs Registered frontier U/Vs.
 * @param {number[][]} initialInteriorUvs Range-splitter nodes.
 * @param {object} settings Working deflection and placement.
 * @param {object} options Control and trace settings.
 * @param {object} nodePositions Node registry created for this face.
 * @returns {object|null} Refined mesh or null when the control domain is unavailable.
 */
export function refineRegisteredBsplineFace(surface, boundaryUvs, initialInteriorUvs, settings, options, nodePositions) {
    return refineFace(surface, boundaryUvs, initialInteriorUvs, settings, options, nodePositions)
}

/**
 * Runs the same deflection test on a transferred or externally supplied frontier.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {number[][]} boundaryUvs Boundary uvs used by the operation.
 * @param {number[][]} initialInteriorUvs Initial interior uvs used by the operation.
 * @param {{ linearDeflection: number, angularDeflection: number }} settings Meshing settings for the current face or occurrence.
 * @param {object|null} options Optional overrides for this operation with `controlReplayTriangleContainment`, `preserveReplayTriangleOrder`, `preControlConstraintMode`.
 * @param {unknown} nodePositions Node positions used by the operation.
 * @returns {object[]|null} Value, or null when unavailable.
 */
function refineFace(surface, boundaryUvs, initialInteriorUvs, settings, options, nodePositions) {
    const targetInteriorCount = Number(options?.targetInteriorCount) || 0
    if (targetInteriorCount <= 0 || boundaryUvs.length < 3) {
        return null
    }

    // Deflection-controlled Delaunay refinement compares triangle-center and
    // link-midpoint deflection directly against the face deflection. Keeping the replay on the same
    // threshold avoids over-inserting control nodes once the pre-control seed walk already matches
    // the mesh.
    const linearDeflection = Math.max(Number(settings?.linearDeflection) || 0, 1e-6)
    const minSize = Math.max(Number(settings?.minimumCurveLength) || linearDeflection * 0.1, 1e-7)
    const angleInterior = Math.max((Number(settings?.angularDeflection) || 0) * 2, 1e-6)
    const maxIterations = Math.max(Number(options?.maxIterations) || 11, 1)
    const triangulationMode =
        options?.triangulationMode === 'incremental'
            ? 'incremental'
            : options?.triangulationMode === 'bowyer_watson'
              ? 'bowyer_watson'
              : 'delaunay'
    const constraintMode = options?.constraintMode === 'lawson' ? 'lawson' : options?.constraintMode === 'replay' ? 'replay' : 'filtered'
    const preControlConstraintMode =
        options?.preControlConstraintMode === 'lawson'
            ? 'lawson'
            : options?.preControlConstraintMode === 'replay'
              ? 'replay'
              : options?.preControlConstraintMode === 'filtered'
                ? 'filtered'
                : constraintMode
    const controlConstraintMode =
        options?.controlConstraintMode === 'lawson'
            ? 'lawson'
            : options?.controlConstraintMode === 'replay'
              ? 'replay'
              : options?.controlConstraintMode === 'filtered'
                ? 'filtered'
                : constraintMode
    const usesLiveControlReplay = triangulationMode === 'bowyer_watson' && controlConstraintMode === 'replay'
    const registerNodeIndex =
        usesLiveControlReplay && preControlConstraintMode === 'replay' && options.rebuildControlTriangulationEachIteration !== true
            ? options.registerNodeIndex
            : null
    const candidateTriangleTraversalMode =
        options?.candidateTriangleTraversalMode === 'ordered_replay'
            ? 'ordered_replay'
            : options?.candidateTriangleTraversalMode === 'boundary_first'
              ? 'boundary_first'
              : null
    const candidateTriangleVertexOrdering = options?.candidateTriangleVertexOrdering === 'inserted_first' ? 'inserted_first' : null
    const controlCandidateOrdering = options?.controlCandidateOrdering === 'source' ? 'source' : 'sum'
    const controlInsertionOrder = options?.controlInsertionOrder === 'source' ? 'source' : 'sum'
    const constraintEdges = Array.isArray(options?.constraintEdges) ? options.constraintEdges : null
    const constraintBoundaryEdges = Array.isArray(options?.constraintBoundaryEdges) ? options.constraintBoundaryEdges : null
    const constraintEdgeOrderMode = options?.constraintEdgeOrderMode === 'boundary' ? 'boundary' : 'stored'
    const domainBoundaryUvs =
        Array.isArray(options?.domainBoundaryUvs) && options.domainBoundaryUvs.length >= 3 ? options.domainBoundaryUvs : boundaryUvs
    const domainInnerBoundaryUvs = Array.isArray(options?.domainInnerBoundaryUvs)
        ? options.domainInnerBoundaryUvs.filter((loop) => Array.isArray(loop) && loop.length >= 3)
        : []
    // The classifier loops stay unchanged during refinement. Their slab index is built at the first query and
    // answers exactly as pointInsidePolygon and pointOnPolygonBoundary2D over the same loops.
    /** @type {DomainLoopClassifier|null} */
    let domainLoops = null
    /**
     * Reports whether a UV lies inside or on the outer domain loop and strictly outside every inner loop.
     * @param {number[]} uv Candidate in the working UV space of the classifier loops.
     * @returns {boolean} Whether the candidate belongs to the closed outer and open inner domain.
     */
    const defaultDomainContainsUv = (uv) =>
        (domainLoops ??= new DomainLoopClassifier(domainBoundaryUvs, domainInnerBoundaryUvs)).containsUv(uv)
    const domainContainsUv = options?.domainContainsUv ?? defaultDomainContainsUv
    /**
     * Reports whether a UV lies on an edge of the outer domain loop or of an inner loop.
     * @param {number[]} uv Candidate in the working UV space of the classifier loops.
     * @returns {boolean} Whether any classifier loop edge holds the candidate.
     */
    const domainBoundaryContainsUv = (uv) =>
        (domainLoops ??= new DomainLoopClassifier(domainBoundaryUvs, domainInnerBoundaryUvs)).boundaryContainsUv(uv)
    const boundaryInsertionOrder = options?.boundaryInsertionOrder === 'source' ? 'source' : 'sum'
    const boundaryBaseMode =
        options?.boundaryBaseMode === 'classifier_replay'
            ? 'classifier_replay'
            : options?.boundaryBaseMode === 'ordered_polygon'
              ? 'ordered_polygon'
              : undefined
    const boundaryBaseUvs =
        Array.isArray(options?.boundaryBaseUvs) && options.boundaryBaseUvs.length === boundaryUvs.length
            ? options.boundaryBaseUvs
            : undefined
    const preControlCleanupAtEnd = !registerNodeIndex && options?.preControlCleanupAtEnd !== false
    const controlReplayClassificationOptions =
        options?.controlReplayTriangleContainment === 'stored_strict' ||
        options?.controlReplayTriangleContainment === 'stored_strict_inverted'
            ? {
                  ...(options?.controlReplayTriangleContainment === 'stored_strict' ||
                  options?.controlReplayTriangleContainment === 'stored_strict_inverted'
                      ? { edgeStrictStoredContainment: true }
                      : {}),
                  ...(options?.controlReplayTriangleContainment === 'stored_strict_inverted' ? { invertStoredEdgeContainment: true } : {})
              }
            : null
    const disableAngularLinkCandidates = options?.disableAngularLinkCandidates === true
    const skipControlReplayGate = options?.skipControlReplayGate === true
    const rejectLinkMidpointDeflectionUv =
        typeof options?.rejectLinkMidpointDeflectionUv === 'function' ? options.rejectLinkMidpointDeflectionUv : null
    // Candidate rejection hooks run with the control options as their receiver. They can retain
    // its live controlCircleState and independently inspect or edit the public endpoint Map.
    const retainReplayState =
        rejectLinkMidpointDeflectionUv || typeof options?.rejectAngularLinkCandidateUv === 'function' ? true : 'private'
    const frontierEdgeSkipDistanceFactor = Number.isFinite(Number(options?.frontierEdgeSkipDistanceFactor))
        ? Math.max(Number(options.frontierEdgeSkipDistanceFactor), 0)
        : undefined
    const rangeScale =
        options.rangeScale ??
        BsplineRangeScale.buildSurfaceRangeScale(surface, options?.rangeScaleSourceUvs ?? boundaryUvs, settings)
    const processedControlEdges = options?.persistProcessedEdgesAcrossIterations === true ? new Set() : null
    const debugControlReplayOutcomes = options?.debugControlReplayOutcomes === true
    const preControlReplay = []
    const preControlState = BsplinePrecontrol.retainPreControlInteriorUvs(
        boundaryUvs,
        BsplinePrecontrol.dedupeInteriorUvs(
            initialInteriorUvs,
            domainBoundaryUvs,
            options?.domainContainsUv,
            triangulationMode === 'bowyer_watson' && preControlConstraintMode === 'replay'
        ),
        rangeScale,
        preControlReplay,
        triangulationMode,
        preControlConstraintMode,
        options?.preControlFrontierEdgeSkipDistanceFactor,
        options?.preControlCandidateOrdering,
        constraintEdges,
        boundaryInsertionOrder,
        boundaryBaseMode,
        boundaryBaseUvs,
        preControlCleanupAtEnd,
        options?.finalizePreControlReplayFrontierAdjust !== false,
        options?.preserveReplayTriangleOrder === true,
        options?.debugPreControlSnapshots === true,
        options?.initialPreControlReplayFrontierAdjust === true,
        constraintEdgeOrderMode,
        constraintBoundaryEdges,
        options?.preControlInitialConstraintMode,
        // Even if the classifier rejects every candidate, the empty insertion
        // batch must pass through constraint enforcement.
        triangulationMode === 'bowyer_watson' &&
            preControlConstraintMode === 'replay' &&
            initialInteriorUvs.length > 0 &&
            options?.finalizePreControlReplayFrontierAdjust !== false,
        options.registerNodePosition,
        options.registerNodeIndex,
        retainReplayState
    )
    const preControlInteriorUvs = preControlState.interiorUvs
    const interiorUvs = preControlInteriorUvs.slice()
    const seedCount = interiorUvs.length
    const iterationCandidateCounts = []
    // Skip the pre-control and iteration snapshots when no tracing session
    // is active. This avoids copying the mesh during an ordinary import.
    // Keep this internal helper's existing diagnostic default; production callers
    // can opt out, while explicit trace requests always retain their snapshots.
    const collectDiagnostics =
        options?.collectDiagnostics !== false || options?.debugPreControlSnapshots === true || debugControlReplayOutcomes
    const controlNodeDecisions = collectDiagnostics ? [] : null
    const controlIterationTriangulations = []

    let triangulation =
        preControlState.triangulation ??
        ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(
            boundaryUvs,
            interiorUvs,
            rangeScale,
            triangulationMode,
            preControlConstraintMode,
            {
                // This refinement returns coordinates and indices. The writable graph stays inside Delaunay vertex insertion.
                retainReplayState,
                constraintEdges,
                constraintBoundaryEdges,
                constraintEdgeOrderMode,
                boundaryInsertionOrder,
                boundaryBaseMode,
                boundaryBaseUvs,
                // The classifier replay already completed the boundary construction before its
                // triangles were remapped onto stored edge-node indices. Reapplying frontier adjust to
                // that live base duplicates cavity triangles.
                applyReplayFrontierAdjust: boundaryBaseMode === 'classifier_replay' ? false : undefined,
                preserveReplayTriangleOrder: options?.preserveReplayTriangleOrder === true
            }
        )
    if (options?.filterPreControlTrianglesByDomain === true) {
        triangulation = filterTriangulationTrianglesByDomainBoundary(triangulation, domainBoundaryUvs, domainInnerBoundaryUvs)
    }
    const preControlTriangulation = collectDiagnostics
        ? {
              positions: triangulation.positions.map((uv) => uv.slice()),
              indices: triangulation.indices.slice(),
              triangleOrders: Array.isArray(triangulation.triangleOrders) ? triangulation.triangleOrders.slice() : undefined
          }
        : {}
    const registeredControlUvs = (
        registerNodeIndex ? (triangulation.nodeEvaluationUvs ?? triangulation.positions) : triangulation.positions
    ).slice()
    // Without a face mesh vertex index the registry above grows only through retainNewControlUvs, so its point lookup
    // can follow the registry from pass to pass instead of being rebuilt for every pass.
    const controlUvLookupCache = registerNodeIndex ? null : { lookup: null, registry: null, toleranceU: 0, toleranceV: 0, count: 0 }
    // Registered XYZ and surface normal estimation are pure for a retained node's unchanged UV.
    // Keep their values local to this surface/placement/control operation.
    const controlNodeEvaluations = options?.cacheControlNodeEvaluations === false ? null : []
    // A registered replay never compacts its node table. Its unfiltered elements
    // and the circumcircle index belong to the same graph throughout refinement.
    const usesRegisteredDomain =
        registerNodeIndex && options.filterPreControlTrianglesByDomain !== true && options.filterControlTrianglesByDomain !== true
    const settledTriangles =
        usesRegisteredDomain && processedControlEdges && controlNodeEvaluations && !collectDiagnostics ? new WeakMap() : null
    const nodeTable =
        nodePositions && usesRegisteredDomain && !collectDiagnostics && options.preserveReplayTriangleOrder === true
            ? createRegisteredControlNodeTable(
                  triangulation,
                  boundaryUvs.length,
                  rangeScale,
                  constraintEdges,
                  constraintBoundaryEdges,
                  constraintEdgeOrderMode,
                  nodePositions
              )
            : null
    for (let iteration = 0; iteration < maxIterations && interiorUvs.length < targetInteriorCount; iteration += 1) {
        const candidates = BsplineRefinementCandidates.collectDeflectionRefinementCandidates(
            surface,
            boundaryUvs,
            triangulation,
            linearDeflection,
            minSize,
            angleInterior,
            controlNodeDecisions,
            iteration + 1,
            candidateTriangleTraversalMode,
            {
                deferNodeRegistration: Boolean(registerNodeIndex),
                disableAngularLinkCandidates,
                registeredControlNodeTable: nodeTable,
                nodePositions: nodeTable
                    ? null
                    : options.readRegisteredNodePosition
                      ? triangulation.positions.map((uv, index) =>
                            options.readRegisteredNodePosition(triangulation.nodeEvaluationUvs?.[index] ?? uv)
                        )
                      : buildBoundaryNodePositionOverrides(options?.boundaryNodePositions, triangulation.positions.length),
                nodeWorkingPositions: nodeTable
                    ? null
                    : options.readRegisteredWorkingNodePosition
                      ? triangulation.positions.map((uv, index) =>
                            options.readRegisteredWorkingNodePosition(triangulation.nodeEvaluationUvs?.[index] ?? uv)
                        )
                      : null,
                storedWorkingSurface: options.storedWorkingSurface,
                workingSurfaceTransform: options.workingSurfaceTransform,
                supportTransform: options?.supportTransform ?? settings?.supportTransform,
                constraintEdges,
                domainContainsUv,
                domainBoundaryContainsUv,
                rejectLinkMidpointDeflectionUv,
                rejectAngularLinkCandidateUv:
                    typeof options?.rejectAngularLinkCandidateUv === 'function' ? options.rejectAngularLinkCandidateUv : null,
                triangleVertexOrdering: candidateTriangleVertexOrdering,
                processedNodePairs: processedControlEdges,
                settledTriangles,
                // Read the current result's graph at each pass. A clone or a
                // replacement mesh can have different circles for the same IDs.
                controlCircleState: usesRegisteredDomain && triangulation.predicateUsesRawUvs ? triangulation.replayState : null,
                nodeEvaluationCache: controlNodeEvaluations
            }
        )
        iterationCandidateCounts.push(candidates.length)
        if (candidates.length === 0) {
            break
        }

        const remainingBudget = targetInteriorCount - interiorUvs.length
        let selectedCandidates
        let registeredNodeIndices
        if (registerNodeIndex) {
            // Delaunay node insertion submits every returned ID
            // in source order. A retry keeps the first UV/XYZ and remains in the batch
            // even when this ID was already active or was just registered.
            selectedCandidates = []
            registeredNodeIndices = []
            for (const candidate of candidates) {
                if (selectedCandidates.length >= remainingBudget) {
                    break
                }
                if (!domainContainsUv(candidate)) {
                    continue
                }
                const nodeIndex = registerNodeIndex(candidate)
                const registeredUv = (registeredControlUvs[nodeIndex] ??= candidate)
                options.registerNodePosition?.(candidate, registeredUv)
                selectedCandidates.push(registeredUv)
                registeredNodeIndices.push(nodeIndex)
            }
        } else {
            // Node IDs referenced by a live triangle. The filter below only asks about IDs of existing nodes, so flags
            // per node answer exactly as a set of the whole index buffer.
            const activeIndices = new Uint8Array(triangulation.positions.length)
            for (const index of triangulation.indices) {
                activeIndices[index] = 1
            }
            selectedCandidates = ControlNodeInsertion.retainNewControlUvs(
                candidates,
                remainingBudget,
                triangulation.positions.filter((uv, index) => index < boundaryUvs.length || activeIndices[index] === 1),
                registeredControlUvs,
                rangeScale,
                options.registerNodePosition,
                controlUvLookupCache
            )
        }
        if (selectedCandidates.length === 0 && !registerNodeIndex) {
            break
        }
        // The solver submits one complete candidate batch to Delaunay vertex insertion. The live replay performs
        // circle selection and Contains while inserting that batch. A separate probe rebuilds
        // geometry and can reject a point that the stored live triangles accept, particularly
        // when an earlier candidate places a free link through a later triangle center.
        const replayAcceptedCandidates =
            skipControlReplayGate || usesLiveControlReplay
                ? selectedCandidates.map((uv) => uv.slice())
                : ControlNodeInsertion.retainControlReplayCandidates(
                      boundaryUvs,
                      triangulation,
                      selectedCandidates,
                      controlNodeDecisions,
                      iteration + 1,
                      controlConstraintMode,
                      frontierEdgeSkipDistanceFactor,
                      controlCandidateOrdering,
                      controlReplayClassificationOptions,
                      constraintEdges,
                      constraintEdgeOrderMode
                  )
        if (replayAcceptedCandidates.length === 0 && !registerNodeIndex) {
            break
        }

        if (
            options?.rebuildControlTriangulationEachIteration === true &&
            triangulationMode === 'bowyer_watson' &&
            (controlConstraintMode === 'lawson' || controlConstraintMode === 'replay')
        ) {
            interiorUvs.push(...selectedCandidates)
            triangulation = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(
                boundaryUvs,
                interiorUvs,
                rangeScale,
                triangulationMode,
                controlConstraintMode,
                {
                    retainReplayState,
                    constraintEdges,
                    constraintBoundaryEdges,
                    constraintEdgeOrderMode,
                    boundaryInsertionOrder,
                    applyReplayFrontierAdjust: false,
                    preserveReplayTriangleOrder: options?.preserveReplayTriangleOrder === true
                }
            )
        } else if (triangulationMode === 'bowyer_watson') {
            const insertedTriangulation =
                nodeTable && registeredNodeIndices && triangulation.indices.length >= 3
                    ? nodeTable.insert(
                          replayAcceptedCandidates,
                          registeredNodeIndices,
                          triangulation,
                          controlInsertionOrder,
                          options.controlReplayFrontierAdjust === true
                      )
                    : ControlNodeInsertion.insertInteriorUvsIntoScaledTriangulation(
                          boundaryUvs,
                          triangulation,
                          replayAcceptedCandidates,
                          rangeScale,
                          controlConstraintMode,
                          {
                              registeredNodeIndices,
                              // A generated list rejected entirely by the classifier still
                              // reaches Delaunay vertex insertion with an empty vector.
                              forceReplayFrontierAdjust: registeredNodeIndices?.length === 0,
                              constraintEdges,
                              constraintBoundaryEdges,
                              constraintEdgeOrderMode,
                              interiorInsertionOrder: controlInsertionOrder,
                              // Retriangulate the live mesh after each insertion batch and
                              // reapply the constraints to the updated triangles.
                              applyReplayFrontierAdjust: options?.controlReplayFrontierAdjust === true,
                              cleanupAtEnd: registerNodeIndex ? false : options?.controlCleanupAtEnd,
                              preserveReplayTriangleOrder: options?.preserveReplayTriangleOrder === true,
                              collectReplayOutcomes: debugControlReplayOutcomes,
                              collectReplayDetails: debugControlReplayOutcomes,
                              // Delaunay vertex insertion mutates the same mesh between control batches.
                              // This graph is local to this refinement; diagnostic snapshots
                              // already own independent coordinate and index arrays.
                              consumeReplayState: true
                          }
                      )
            // The solver continues after any nonempty vector of registered IDs.
            // Retrying an active node can change the stored element/link order.
            if (!registeredNodeIndices && insertedTriangulation.insertedUvs.length === 0) {
                break
            }
            interiorUvs.push(...insertedTriangulation.insertedUvs)
            triangulation = insertedTriangulation
        } else {
            interiorUvs.push(...replayAcceptedCandidates)
            triangulation = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(
                boundaryUvs,
                interiorUvs,
                rangeScale,
                triangulationMode,
                controlConstraintMode,
                {
                    retainReplayState,
                    constraintEdges,
                    constraintEdgeOrderMode
                }
            )
        }
        if (options?.filterControlTrianglesByDomain === true) {
            triangulation = filterTriangulationTrianglesByDomainBoundary(triangulation, domainBoundaryUvs, domainInnerBoundaryUvs)
        }
        if (registeredNodeIndices?.length === 0) {
            break
        }
        if (collectDiagnostics) {
            controlIterationTriangulations.push({
                iteration: iteration + 1,
                positions: triangulation.positions.map((uv) => uv.slice()),
                indices: triangulation.indices.slice(),
                ...(debugControlReplayOutcomes && Array.isArray(triangulation.replayOutcomes)
                    ? { replayOutcomes: triangulation.replayOutcomes.map((entry) => ({ ...entry, uv: entry.uv.slice() })) }
                    : {}),
                ...(debugControlReplayOutcomes && Array.isArray(triangulation.preFrontierAdjustIndices)
                    ? { preFrontierAdjustIndices: triangulation.preFrontierAdjustIndices.slice() }
                    : {})
            })
        }
    }

    if (interiorUvs.length !== targetInteriorCount && options?.allowPartial !== true) {
        return null
    }

    return {
        positions: triangulation.positions,
        nodeEvaluationUvs: triangulation.nodeEvaluationUvs,
        indices: triangulation.indices,
        interiorUvs,
        preControlInteriorUvs,
        preControlPositions: preControlTriangulation.positions,
        preControlIndices: preControlTriangulation.indices,
        preControlTriangleOrders: preControlTriangulation.triangleOrders,
        preControlFrontierPositions: preControlState.triangulation?.frontierSnapshot?.positions,
        preControlFrontierIndices: preControlState.triangulation?.frontierSnapshot?.indices,
        preControlFrontierTriangleOrders: preControlState.triangulation?.frontierSnapshot?.triangleOrders,
        preControlReplay,
        preControlBoundaryReplay: Array.isArray(preControlState.triangulation?.boundaryReplay)
            ? preControlState.triangulation.boundaryReplay
            : undefined,
        rangeScale,
        insertedInteriorUvs: interiorUvs.slice(seedCount),
        iterationCandidateCounts,
        controlIterationTriangulations,
        controlNodeDecisions
    }
}
