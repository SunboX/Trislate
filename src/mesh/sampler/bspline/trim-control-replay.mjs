import { MeshShapeTolerances } from '../wires/shape-tolerances.mjs'
import { BsplineSeamComposition } from './missing-seam.mjs'
import { BsplineSurfaceWire } from '../ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { BsplineNodeRegistry } from './node-registry.mjs'
import { CachedSurfaceEvaluation } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { EdgeSamplingSettings } from '../sampling/edge-settings.mjs'
import { BsplineGridControls } from './grids/trimmed-grid-controls.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { DelaunayTriangles } from './polygons/triangle-cleanup.mjs'
import { StructuredBsplinePolygon } from './polygons/sample.mjs'
import { createBsplineNodePositions } from './node-positions.mjs'
import { refineRegisteredBsplineFace } from './refinement/refinement-control-loop.mjs'
import { allocateBsplineSurfaceWireReplay } from './wires/allocation.mjs'
import { createMeshClassifier } from '../triangulation/mesh-classifier.mjs'
import { collectTriangulationNodes } from '../triangulation/triangulation-commit.mjs'
import { addBsplineNaturalBoundary } from './natural-boundary.mjs'
import { resolveOrderedWorkingBsplineSurface } from '../../../brep/surfaces/bspline/adaptors/working-surface.mjs'

/**
 * Unclamped surface point evaluation options shared by every evaluation in this module. The surface
 * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
 * @type {Readonly<{clampUv: false}>}
 */
const UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

/**
 * Applies B-spline trim wires in edge-node allocation order.
 *
 * Meshing preserves the stored pcurve classifier, allocates the edge polygons, inserts the
 * complete NURBS range-node batch, and runs deflection control until no candidate remains.
 * Explicit frontier links retain their material orientation independently of node allocation.
 *
 * @param {object} face Face descriptor with an outer trim and optional holes.
 * @param {object} surface B-spline support surface.
 * @param {object} settings Meshing settings.
 * @param {{requireMissingSeam?:boolean}} [options={}] Whether ordinary closed trims should be left to another dispatcher.
 * @returns {{positions: number[][], normals: number[][], indices: number[], retainedBoundaryVertexCount?: number}} Control replay or an empty sample.
 */
export function sampleBsplineTrimControlReplay(face, surface, settings, options = {}) {
    if (surface?.type !== 'bspline_surface' || !face?.bounds?.length) {
        return PlanarGeometry.createEmptySample()
    }
    const resolvedSamplingSettings = {
        ...EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings),
        directTrimmedBsplineBoundarySampling: false
    }
    // Visit the outer wire first. Measure all the classification wires
    // before allocating the shared vertex index.
    const outerIndex = Math.max(
        face.bounds.findIndex((bound) => bound.type === 'outer'),
        0
    )
    const bounds = [face.bounds[outerIndex], ...face.bounds.filter((_, index) => index !== outerIndex)]
    const composedWires = BsplineSeamComposition.compose(face, surface, resolvedSamplingSettings)
    if (options.requireMissingSeam && !composedWires) {
        return PlanarGeometry.createEmptySample()
    }
    let preparedWires =
        composedWires ??
        bounds.map((bound, index) =>
            BsplineSurfaceWire.sampleWireReplay(bound, surface, resolvedSamplingSettings, {
                faceSameSense: face.sameSense !== false,
                closePcurveGaps: true,
                isOuterWire: index === 0,
                deferAllocation: true
            })
        )
    if (preparedWires.every(Boolean)) {
        preparedWires = addBsplineNaturalBoundary(surface, preparedWires, resolvedSamplingSettings)
    }
    if (!preparedWires || preparedWires.some((wire) => !wire || wire.classifierLoop.length < 3)) {
        return PlanarGeometry.createEmptySample()
    }
    // Surface parameter subdivision uses the trimmed face surface adaptor bounds, whose
    // periodic span can differ from the original support by a rounded ULP.
    resolvedSamplingSettings.rangeAdaptorBounds = preparedWires[0].adaptorBounds
    const classifierSamples = preparedWires.flatMap((wire) => wire.classifierLoop)
    const classifierUvs = classifierSamples.map((sample) => sample.uv)
    // Edge tessellation keeps its own deflection. Only the face deflection
    // increases to twice the greatest healed edge or vertex tolerance. The minimum
    // size remains unchanged for range filtering and subsequent surface control.
    const controlSettings = {
        ...resolvedSamplingSettings,
        // Mesh deflection raises face deflection to twice the largest
        // healed shape tolerance before face discretization uses it.
        linearDeflection: Math.max(
            MeshShapeTolerances.resolveFaceDeflection(face, resolvedSamplingSettings),
            composedWires ? 2e-5 / (Number(resolvedSamplingSettings.lengthUnitScale) || 1) : 0,
            ...preparedWires.map((wire) => 2 * (wire.computedHealedTolerance ?? 0))
        )
    }
    const rangeContext = BsplineNodeRegistry.resolveRangeContext(surface, classifierUvs, controlSettings)
    // All nodes of the face use the same adjusted range.
    // An invalid range commits an empty frontier; no later sampler retries it.
    if (!rangeContext) {
        return { ...PlanarGeometry.createEmptySample(), replayComplete: true }
    }
    const registry = BsplineNodeRegistry.createNodeRegistryFromRange(rangeContext)
    const boundaryLoop = []
    const allocation = { samples: boundaryLoop, registry, wires: preparedWires }
    const wires = preparedWires.map((wire) => allocateBsplineSurfaceWireReplay(wire, allocation))
    if (wires.some((wire) => !wire)) {
        return PlanarGeometry.createEmptySample()
    }
    const constraintEdges = allocation.constraintEdges
    const boundaryConstraintEdges = []
    for (const wire of wires) {
        boundaryConstraintEdges.push(...wire.boundaryConstraintEdges)
    }
    const wire = wires[0]
    const innerBoundaryUvs = wires.slice(1).map((inner) => inner.classifierLoop.map((sample) => sample.uv))
    const classify = createMeshClassifier(
        preparedWires.map((wire) => wire.classifierLoop.map((sample) => sample.uv)),
        rangeContext.tolerances,
        rangeContext.range.rangeU,
        rangeContext.range.rangeV
    )
    const seedUvs = BsplineGridControls.collectTrimmedBsplineSurfaceNodeUvs(surface, classifierSamples, controlSettings, {
        preservePrecision: true,
        useContinuityIntervalParams: true,
        rangeBounds: [rangeContext.range.rangeU, rangeContext.range.rangeV],
        adaptorBounds: preparedWires[0].adaptorBounds
    })
    const debugSelection = globalThis.process?.env?.DEBUG_RATIONAL_REPLAY_FACE_ID
    const traceReplay = debugSelection === '*' || debugSelection === String(face.id)
    const scale = Number(resolvedSamplingSettings.lengthUnitScale) || 1
    const workingSurface = resolveOrderedWorkingBsplineSurface(surface, scale)
    const nodePositions = createBsplineNodePositions(surface, scale, boundaryLoop)
    const triangulation = refineRegisteredBsplineFace(
        surface,
        boundaryLoop.map((sample) => sample.uv),
        seedUvs,
        controlSettings,
        {
            targetInteriorCount: Infinity,
            registerNodeIndex: registry.register,
            registerNodePosition: nodePositions.register,
            readRegisteredNodePosition: nodePositions.read,
            readRegisteredWorkingNodePosition: nodePositions.readWorking,
            storedWorkingSurface: workingSurface,
            workingSurfaceTransform: resolvedSamplingSettings.workingSurfaceTransform ?? null,
            allowPartial: true,
            triangulationMode: 'bowyer_watson',
            constraintMode: 'replay',
            constraintEdges,
            constraintBoundaryEdges: boundaryConstraintEdges,
            domainBoundaryUvs: wire.classifierLoop.map((sample) => sample.uv),
            domainInnerBoundaryUvs: innerBoundaryUvs,
            /**
             * Tests a candidate against the face boundary and its holes.
             * @param {number[]} uv Coordinates in the working UV domain.
             * @returns {boolean} Whether the classifier accepts this point as interior.
             */
            domainContainsUv: (uv) => classify(uv) === 0,
            boundaryInsertionOrder: 'sum',
            boundaryNodePositions: boundaryLoop.map((sample) => sample.position),
            rangeScale: rangeContext.range,
            initialPreControlReplayFrontierAdjust: true,
            // Restore constraints after every batch of Delaunay insertions.
            // This includes both the initial range nodes and the nodes
            // introduced during deflection refinement.
            finalizePreControlReplayFrontierAdjust: true,
            controlReplayFrontierAdjust: true,
            // Track processed links across all refinement iterations on this
            // face. Rejecting an insertion does not make the original link
            // eligible for another split.
            persistProcessedEdgesAcrossIterations: true,
            preserveReplayTriangleOrder: true,
            // Mesh generation binds frontier nodes before control; keep their live IDs even
            // when no accepted triangle references them. Public commit filters interiors.
            preControlCleanupAtEnd: false,
            controlCleanupAtEnd: false,
            // Diagnostics own full mesh snapshots; ordinary imports consume only the live result.
            collectDiagnostics: traceReplay || !!globalThis.process?.env?.DEBUG_CONTROL_REPLAY_UV,
            debugPreControlSnapshots: traceReplay,
            debugControlReplayOutcomes: traceReplay
        },
        nodePositions
    )
    let replayDebugResult
    if (traceReplay) {
        // Preserve the existing diagnostic contract after consolidating rational and pure
        // trims. Candidate generation and insertion remain entirely independent of logging.
        const classifierUvs = wire.classifierLoop.map((sample) => sample.uv)
        replayDebugResult = {
            faceId: face.id,
            meshingBudget: {
                edgeDeflection: resolvedSamplingSettings.linearDeflection,
                faceDeflection: controlSettings.linearDeflection,
                faceTolerance: resolvedSamplingSettings.faceShapeToleranceById?.get(face.id),
                minimumSize: resolvedSamplingSettings.minimumCurveLength
            },
            boundaryLoop,
            preparedWireReplays: preparedWires,
            wireReplay: wire,
            wireReplays: wires,
            classifierBoundaryLoop: wire.classifierLoop,
            candidateSeedUvs: seedUvs,
            seedUvs: seedUvs.filter(
                (uv) =>
                    PlanarGeometry.pointInsidePolygon(uv, classifierUvs) &&
                    !StructuredBsplinePolygon.pointOnPolygonBoundary2D(uv, classifierUvs) &&
                    !innerBoundaryUvs.some((loop) => PlanarGeometry.pointInsidePolygon(uv, loop) || StructuredBsplinePolygon.pointOnPolygonBoundary2D(uv, loop))
            ),
            triangulation,
            compactedTriangulation: null
        }
        globalThis.__rationalReplayDebugResult = replayDebugResult
    }
    if (!triangulation) {
        return PlanarGeometry.createEmptySample()
    }
    // A completed frontier can legitimately contain no elements. Keep that
    // result distinct from an unsupported wire so dispatch cannot refill its right side.
    if (triangulation.indices.length === 0) {
        return { ...PlanarGeometry.createEmptySample(), replayComplete: true }
    }
    if (triangulation.indices.length < 3) {
        return PlanarGeometry.createEmptySample()
    }
    const committedNodes = collectTriangulationNodes(
        triangulation.indices,
        boundaryLoop.map((_, index) => index)
    )
    const committedTriangulation = {
        positions: committedNodes.sourceIndices.map((index) => triangulation.positions[index]),
        indices: committedNodes.indices
    }
    if (replayDebugResult) {
        replayDebugResult.compactedTriangulation = committedTriangulation
    }
    // Surface point evaluation registers the adaptor's cached point evaluation in transferred
    // coordinates. Rebuilding these nodes with a basis sum changes Poly normals.
    const evaluationUvs = committedNodes.sourceIndices.map(
        (index) => triangulation.nodeEvaluationUvs?.[index] ?? triangulation.positions[index]
    )
    const workingPositions = evaluationUvs.map((uv, index) =>
        index < boundaryLoop.length
            ? (WorkingPoint.read(boundaryLoop[index].position, scale) ?? boundaryLoop[index].position.map((value) => value * scale))
            : (nodePositions.readWorking(uv) ??
              CachedSurfaceEvaluation.evaluateCachedPoint(workingSurface, uv, UNCLAMPED_SURFACE_VALUE))
    )
    const interiorPoints = workingPositions.slice(boundaryLoop.length).map((point) => point.map((value) => value / scale))
    return {
        replayComplete: true,
        ...DelaunayTriangles.buildTrimmedSurfacePolygonSample(surface, face.sameSense, boundaryLoop, committedTriangulation, interiorPoints, {
            triangleOrientation: 'face-winding',
            indexedOutput: settings.indexedOutput
        }),
        workingUnitPositions: workingPositions,
        // Mesh initialization binds every registered frontier slot.
        // Append interior slots only when a triangle references them.
        retainedBoundaryVertexCount: boundaryLoop.length
    }
}
