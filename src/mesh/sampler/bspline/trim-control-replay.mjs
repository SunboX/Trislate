import { GeometricSetBsplineFace } from '../geometric-sets.mjs'
import { MeshShapeTolerances } from '../wires/shape-tolerances.mjs'
import { BsplineSeamComposition } from './missing-seam.mjs'
import { BsplineSurfaceWire } from '../ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { RuledEdgeSampling } from '../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { BsplineNodeRegistry, createBsplineNodePositions, SharedBsplineWireHealing } from './shared-wire-healing.mjs'
import { CachedSurfaceEvaluation } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { EdgeSamplingSettings } from '../sampling/edge-settings.mjs'
import { BsplineGridControls } from './grids/trimmed-grid-controls.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { DelaunayTriangles } from './polygons/triangle-cleanup.mjs'
import { StructuredBsplinePolygon } from './polygons/sample.mjs'
import { refineRegisteredBsplineFace } from './refinement/refinement-control-loop.mjs'
import { allocateBsplineSurfaceWireReplay } from './wires/tolerances.mjs'
import { createMeshClassifier, collectTriangulationNodes, MultiwireFrontier } from '../triangulation/frontier.mjs'
import { resolveOrderedWorkingBsplineSurface } from '../../../brep/surfaces/bspline/adaptors/surface-adaptor.mjs'
import { resolveBsplineSurfaceClosure } from '../../../brep/surfaces/bspline/surface-domain.mjs'
import { SurfaceUvColumns } from './segment-sampling.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { TriangleRefinement } from '../triangulation/triangle-refinement.mjs'
import { RingStitchingUtils } from '../bands/fallback-bands.mjs'
import { BsplineWireShifts } from './wires/shifts.mjs'
import { StraightPcurve } from './projected-pcurves/straight-pcurve.mjs'
import { EdgePointAccess } from '../sampling/overrides/edge-point-access.mjs'
import { registerOwnedPcurveSampler } from '../pcurves/wire-pcurves.mjs'
import { transferBsplineFaceWires } from '../../../brep/topology/wires/edge-curves.mjs'
import { resolvePlanarBsplineBounds } from '../../../brep/planar/geometry/bspline-bounds.mjs'
import { NaturalRange } from '../geometry/bounds/natural-bound-intervals.mjs'
import { StepMeshingScope } from '../../../brep/transfer/step-meshing-scope.mjs'
import { LongLists } from '../../../runtime/data-utils.mjs'

/**
 * Applies natural boundary insertion for closed tensor-product supports.
 * Existing holes are translated by complete periods. Natural seams pass through
 * the middle of the largest free UV intervals, as widest free interval selection requires.
 * @param {object} surface Doubly periodic B-spline support.
 * @param {object[]} wires Prepared, forward-face pcurve wires.
 * @param {object} settings Edge sampling tolerances.
 * @returns {object[]|null} Natural outer wire followed by translated holes, or null when the holes leave no straight line free for one of
 *     the seams. The natural wire would cross them.
 */
function addBsplineNaturalBoundary(surface, wires, settings) {
    if (!wires.some((wire) => wire?.computedNaturalBoundaryRequired)) {
        return wires
    }
    const originalDomains = [surface.uDomain, surface.vDomain]
    const boxes = wires.map((wire) =>
        [0, 1].map((axis) => {
            const values = wire.classifierLoop.map((sample) => sample.uv[axis])
            return [LongLists.minimum(values), LongLists.maximum(values)]
        })
    )
    const domains = originalDomains.map(([lower, upper], axis) => {
        const period = upper - lower
        let free = [[lower, upper]]
        for (const box of boxes) {
            const [first, last] = box[axis]
            const start = Math.floor((lower - last) / period)
            const stop = Math.ceil((upper - first) / period)
            for (let index = start; index <= stop; index += 1) {
                free = cutIntervals(free, first + index * period, last + index * period)
            }
        }
        let best = null
        for (const interval of free) {
            if (!best || interval[1] - interval[0] > best[1] - best[0]) {
                best = interval
            }
        }
        const shift = best && (best[0] + best[1]) * 0.5
        return best && [shift, shift + period]
    })
    if (domains.includes(null)) {
        return null
    }
    const boundary = GeometricSetBsplineFace.buildBoundary(surface, settings, { domains })
    if (!boundary) {
        return null
    }
    const specs = [
        [0, 0, true],
        [1, 0, false],
        [0, 1, false],
        [1, 1, true]
    ]
    const identities = [{}, {}]
    const edges = specs.map(([axis, end, reversed]) => ({
        id: 0,
        physicalIdentity: identities[axis],
        curveMatchesEdgeOrientation: true,
        transferredParameterRange: domains[1 - axis].slice()
    }))
    const chains = specs.map(([axis, end, reversed], index) => {
        const samples = boundary.edgeIndices[index].map((node, sampleIndex) => ({
            ...boundary.samples[node],
            parameter: boundary.edgeParameters[index][sampleIndex]
        }))
        return { sourceIndex: index, reversed, samples: reversed ? samples.toReversed() : samples }
    })
    const natural = {
        edges,
        healedEdgeSampleChains: chains,
        classifierLoop: boundary.domainLoop,
        displacement: [0, 0],
        isOuterWire: true,
        adaptorBounds: domains
    }
    const holes = wires.map((wire, index) => {
        const shift = domains.map(([lower, upper], axis) => {
            const midpoint = (lower + upper) * 0.5
            const oldMidpoint = (boxes[index][axis][0] + boxes[index][axis][1]) * 0.5
            const period = upper - lower
            return Math.round((midpoint - oldMidpoint) / period) * period
        })
        /**
         * Translates a stored pcurve sample without changing its spatial edge polygon.
         * @param {object} sample Input sample supplying `uv`.
         * @returns {unknown} Value produced by the current operation.
         */
        const translate = (sample) => ({ ...sample, uv: sample.uv.map((value, axis) => value + shift[axis]) })
        return {
            ...wire,
            isOuterWire: false,
            classifierLoop: wire.classifierLoop.map(translate),
            healedEdgeSampleChains: wire.healedEdgeSampleChains.map((chain) => ({ ...chain, samples: chain.samples.map(translate) }))
        }
    })
    return [natural, ...holes]
}

/**
 * Tests whether wires bound a region of the parameter plane.
 *
 * A wire around a closed surface ends one period further, so that it bounds nothing without a seam. Where the largest wire is a hole,
 * the region has no outer border. The natural boundary is one, even when another wire is damaged and stays open.
 * @param {object} surface B-spline support.
 * @param {{classifierLoop: {uv: number[]}[], displacement: number[], computedNaturalBoundaryRequired?: boolean}[]} wires Prepared wires
 *     with the material on their left. When one of them requires the natural boundary, the list contains it.
 * @param {{lengthUnitScale?: number, repairPrecision?: number, modelPrecision?: number}} settings Precision of the transfer.
 * @returns {boolean} Whether the wires include the natural boundary, or all of them close and the largest one has the region inside.
 *     Always true on a surface that closes in no direction, because its wires can only be damaged.
 */
function encloseRegion(surface, wires, settings) {
    if (wires.some(({ computedNaturalBoundaryRequired }) => computedNaturalBoundaryRequired)) {
        return true
    }
    const sizes = [surface.uDomain, surface.vDomain].map(([lower, upper]) => upper - lower)
    const isOpen = wires.some(({ displacement }) => displacement.some((distance, axis) => Math.abs(distance) > 0.5 * sizes[axis]))
    if (!isOpen) {
        const polygons = wires.map(({ classifierLoop }) => classifierLoop.map(({ uv }) => uv))
        if (PlanarGeometry.signedArea2D(polygons[MultiwireFrontier.selectOuterWire(polygons)]) >= 0) {
            return true
        }
    }
    const scale = Number(settings.lengthUnitScale) || 1
    const precision = Math.max(Number(settings.repairPrecision ?? settings.modelPrecision) || 0, 1e-7 / scale)
    return ![0, 1].some((axis) => resolveBsplineSurfaceClosure(surface, axis, precision, 1e-7 / scale).closed)
}

/**
 * Subtracts one occupied interval, retaining interval order for equal-size gaps.
 * @param {unknown[][]} intervals Input intervals supplying `flatMap`.
 * @param {number} first First scalar in the calculation.
 * @param {number} last Last scalar in the calculation.
 * @returns {unknown} Value produced by the current operation.
 */
function cutIntervals(intervals, first, last) {
    return intervals.flatMap(([lower, upper]) => {
        if (last <= lower || first >= upper) {
            return [[lower, upper]]
        }
        const result = []
        if (first > lower) {
            result.push([lower, first])
        }
        if (last < upper) {
            result.push([last, upper])
        }
        return result
    })
}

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
    const resolvedSamplingSettings = RuledEdgeSampling.shareFacePolygons(settings, {
        ...EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings),
        directTrimmedBsplineBoundarySampling: false
    })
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
    // Triangles fill the left side of the frontier. Where this side has no border, the search for them would run through the whole mesh.
    if (!composedWires && !encloseRegion(surface, preparedWires, resolvedSamplingSettings)) {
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

/**
 * Tessellates a trimmed support through consecutive UV sweep intervals.
 * @param {object} surface Parametric support.
 * @param {boolean} sameSense Face orientation.
 * @param {object[]} loop Oriented trim samples.
 * @param {object} settings Meshing settings.
 * @returns {object} Sampled mesh.
 */
export function sampleTrimmedSurfaceUvGrid(surface, sameSense, loop, settings) {
    const uColumns = SurfaceUvColumns.buildSurfaceUvColumns(loop, surface, settings)
    if (uColumns.length < 2) {
        return PlanarGeometry.createEmptySample()
    }

    const positions = []
    const normals = []
    const indices = []
    const vertexLookup = new Map()

    /**
     * Resolves a stable vertex index for one UV sample.
     *
     * @param {{uv: number[]}} sample UV sample.
     * @returns {number} Vertex index.
     */
    function resolveVertexIndex(sample) {
        const key = TriangleRefinement.trimmedUvKey(sample.uv)
        if (vertexLookup.has(key)) {
            return vertexLookup.get(key)
        }

        const evaluation = AnalyticGeometry.evaluateSurface(surface, sample.uv)
        const index = positions.length
        positions.push(evaluation.position)
        normals.push(sameSense ? evaluation.normal : evaluation.normal.map((value) => -value))
        vertexLookup.set(key, index)
        return index
    }

    for (let slabIndex = 0; slabIndex < uColumns.length - 1; slabIndex += 1) {
        const uMin = uColumns[slabIndex]
        const uMax = uColumns[slabIndex + 1]
        if (uMax - uMin < 1e-9) {
            continue
        }

        const uMid = (uMin + uMax) / 2
        const intersections = PlanarGeometry.collectSweepIntersections([loop], uMid)
        intersections.sort((left, right) => left.mid.uv[1] - right.mid.uv[1])
        for (let intervalIndex = 0; intervalIndex + 1 < intersections.length; intervalIndex += 2) {
            const lower = intersections[intervalIndex]
            const upper = intersections[intervalIndex + 1]
            const firstColumn = BsplineGridControls.buildTrimmedSurfaceIntervalColumn(surface, lower, upper, uMin, settings)
            const secondColumn = BsplineGridControls.buildTrimmedSurfaceIntervalColumn(surface, lower, upper, uMax, settings)
            if (firstColumn.length < 2 || secondColumn.length < 2) {
                continue
            }

            const firstColumnIndices = firstColumn.map((sample) => resolveVertexIndex(sample))
            const secondColumnIndices = secondColumn.map((sample) => resolveVertexIndex(sample))
            RingStitchingUtils.pushTriangles(indices, positions, normals, firstColumnIndices, secondColumnIndices)
        }
    }

    return {
        positions,
        normals,
        indices
    }
}

/** Resolves trimmed bounds from transferred B-spline wires and pcurves. */
export class BsplinePcurveBounds {
    /**
     * Unclamped surface point evaluation options shared by every evaluation in this class. The surface
     * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
     * @type {Readonly<{clampUv: false}>}
     */
    static #UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

    static #contexts = new WeakMap()
    static #singleFaceScopes = new WeakMap()
    /** @type {WeakMap<object[], Set<object>>} Faces of every model scope, for a fast membership test. */
    static #facesOfScope = new WeakMap()
    static #privateEndpointChains = BsplinePcurveBounds.#transferEndpointChains.bind(null)

    static {
        // UV bounding box expansion reads the healed 2D curve and its interval. These chains belong to
        // the copied wire, so topology repair can request its 3D edges only when a 2D intersection needs them.
        registerOwnedPcurveSampler(BsplinePcurveBounds.#privateEndpointChains)
    }

    /**
     * Applies UV bounding box expansion on retained, healed B-spline-face pcurves.
     * Shape transfer runs on private topology copies so bounding a shape does not
     * mutate the importer's original transfer intervals or endpoint-cache state.
     * @param {object} face Original face descriptor.
     * @param {object} surface B-spline support descriptor in source coordinates.
     * @param {object} [options={}] Transfer precision, working units, and complete face scope.
     * @returns {{uMin: number, uMax: number, vMin: number, vMax: number}|null} UV rectangle, or null when no edge
     * contributes a pcurve and the caller has to use the natural surface bounds.
     */
    static resolve(face, surface, options = {}) {
        if (!face?.bounds?.length || surface?.type !== 'bspline_surface') {
            return null
        }
        const scope = BsplinePcurveBounds.#resolveScope(face, options)
        const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
        const key = `${scale}|${options.modelPrecision}|${options.repairPrecision}|${options.workingRepairPrecision}`
        let cached = BsplinePcurveBounds.#contexts.get(scope)
        if (!cached) {
            BsplinePcurveBounds.#contexts.set(scope, (cached = new Map()))
        }
        let context = cached.get(key)
        if (!context) {
            const copies = scope.map(BsplinePcurveBounds.#cloneFace)
            context = {
                copies: new Map(scope.map((original, index) => [original, copies[index]])),
                bounds: new WeakMap(),
                settings: { ...options, lengthUnitScale: scale, edgeOwnerSamplingInputs: EdgePointAccess.buildEdgeOwnerSamplingInputs(copies) }
            }
            cached.set(key, context)
        }
        if (context.bounds.has(face)) {
            return context.bounds.get(face)
        }
        const copy = context.copies.get(face)
        if (!copy) {
            return null
        }
        const workingSurface =
            scale === 1
                ? surface
                : {
                      ...surface,
                      controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * scale)))
                  }
        const bounds = { uMin: Infinity, uMax: -Infinity, vMin: Infinity, vMax: -Infinity }
        const wires = []
        const composedWires = BsplineSeamComposition.compose(copy, surface, context.settings, { projectionOnly: true })
        // An observer can retain and edit the underlying geometry even though the topological occurrences are copied.
        const sampleChains = StepMeshingScope.getUnobservedGeometryState(surface)
            ? BsplinePcurveBounds.#privateEndpointChains
            : BsplinePcurveBounds.#transferEndpointChains
        for (const [index, bound] of copy.bounds.entries()) {
            const wire = composedWires
                ? index === 0
                    ? { chains: composedWires.flatMap((wire) => wire.healedEdgeSampleChains.map((chain) => chain.samples)) }
                    : { chains: [] }
                : (SharedBsplineWireHealing.prepareBsplineSharedWireHealing(bound.edges, context.settings, sampleChains, { uvBoundsOnly: true }) ??
                  BsplinePcurveBounds.#transferUnsharedWire(bound, copy, surface, context.settings))
            for (const chain of wire.chains) {
                const box = BsplinePcurveBounds.#boundPcurve(chain)
                if (!box) {
                    return null
                }
                for (let axis = 0; axis < 2; axis++) {
                    BsplinePcurveBounds.#clipEdgeRange(workingSurface, box.min, box.max, axis)
                }
                bounds.uMin = Math.min(bounds.uMin, box.min[0])
                bounds.uMax = Math.max(bounds.uMax, box.max[0])
                bounds.vMin = Math.min(bounds.vMin, box.min[1])
                bounds.vMax = Math.max(bounds.vMax, box.max[1])
            }
            wires.push({ chains: wire.chains, isReversed: (copy.sameSense !== false) !== (bound.sameSense !== false) })
        }
        if (!Object.values(bounds).every(Number.isFinite)) {
            return null
        }
        if (!composedWires) {
            // Wires that got a seam enclose the face. Other ones can leave a part of the surface without a border.
            const precision = (Number(options.repairPrecision ?? options.modelPrecision) || 1e-7) * scale
            const [u, v] = NaturalRange.resolve(
                [
                    [bounds.uMin, bounds.uMax],
                    [bounds.vMin, bounds.vMax]
                ],
                wires,
                workingSurface,
                Math.max(precision, 1e-7)
            )
            Object.assign(bounds, { uMin: u[0], uMax: u[1], vMin: v[0], vMax: v[1] })
        }
        context.bounds.set(face, bounds)
        return { ...bounds }
    }

    /**
     * Transfers the pcurves of a wire omitted by shared healing, for example on a face with a single-edge boundary.
     *
     * Edge curve repair projects each edge and periodic wire shift correction moves the whole pcurve to the branch of its
     * predecessor. UV bounding box expansion returns early for an edge without a 2D curve, so an edge whose transfer
     * fails drops out and its neighbours still count.
     * @param {object} bound Input bound supplying `edges`, `sameSense`.
     * @param {object} face Transferred face or face occurrence being processed with `sameSense`.
     * @param {object} surface B-spline support in source coordinates.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @returns {{chains: object[][]}} Pcurve endpoint chains of the transferable edges; empty when no edge has a pcurve.
     */
    static #transferUnsharedWire(bound, face, surface, settings) {
        let chains = BsplinePcurveBounds.#transferEndpointChains(bound.edges, surface, settings)
        if (chains.length !== bound.edges.length) {
            chains = bound.edges.flatMap((edge) => BsplinePcurveBounds.#transferEndpointChains([edge], surface, settings))
            return { chains }
        }
        const reversed = (face.sameSense !== false) !== (bound.sameSense !== false)
        for (let pass = 0; pass < 2; pass += 1) {
            chains = BsplineWireShifts.fix(bound.edges, chains, surface, settings, reversed)
        }
        return { chains }
    }

    /**
     * Resolves a stable bounding scope even for a standalone face query.
     * @param {object} face Transferred face or face occurrence being processed.
     * @param {{pcurveBoundingFaces?: object[]}} options Faces of the whole model. The list does not change while bounds are computed.
     * @returns {object[]} All faces of the model when the face belongs to them, otherwise a list of this face alone.
     */
    static #resolveScope(face, options) {
        const faces = options.pcurveBoundingFaces
        if (faces) {
            let members = BsplinePcurveBounds.#facesOfScope.get(faces)
            if (!members) {
                BsplinePcurveBounds.#facesOfScope.set(faces, (members = new Set(faces)))
            }
            if (members.has(face)) {
                return faces
            }
        }
        let scope = BsplinePcurveBounds.#singleFaceScopes.get(face)
        if (!scope) {
            BsplinePcurveBounds.#singleFaceScopes.set(face, (scope = [face]))
        }
        return scope
    }

    /**
     * Copies mutable topological occurrences while retaining immutable STEP geometry.
     * @param {object} face Transferred face or face occurrence being processed with `pcurveTransferBounds`, `bounds`.
     * @returns {object} Face.
     */
    static #cloneFace(face) {
        const edges = new Map()
        /**
         * Clones the bounds.
         * @param {unknown[]} bounds Bounds used by the operation.
         * @returns {unknown} Value produced by the current bounds.
         */
        const cloneBounds = (bounds) =>
            bounds.map((bound) => ({
                ...bound,
                edges: bound.edges.map((edge) => {
                    if (!edges.has(edge)) {
                        edges.set(edge, { ...edge })
                    }
                    return edges.get(edge)
                })
            }))
        return {
            ...face,
            bounds: cloneBounds(face.bounds ?? []),
            ...(face.pcurveTransferBounds ? { pcurveTransferBounds: cloneBounds(face.pcurveTransferBounds) } : {})
        }
    }

    /**
     * Supplies exact stored endpoints to the same shared-wire healing pipeline used by meshing.
     * @param {object[]} edges Copied oriented edge occurrences in wire order.
     * @param {object} surface B-spline support in source coordinates.
     * @param {object} settings Working units, transfer precision and shared owner data.
     * @param {{retainedPcurves?: Map<object, object>}} [options={}] Stored curves to reevaluate after a shared edge range changes.
     * @returns {{position: number[], uv: number[], parameter: number, pcurve: object}[][]} Two endpoints per edge, or an empty array if transfer failed.
     */
    static #transferEndpointChains(edges, surface, settings, options = {}) {
        return transferBsplineFaceWires({ bounds: [{ edges }] }, surface, settings, options)?.[0]?.chains ?? []
    }

    /**
     * Bounds a retained raw pcurve on its final boundary representation edge interval with zero enlargement.
     * @param {unknown[]} chain Ordered samples and parameter range for one edge occurrence.
     * @returns {{ min: number[], max: number[] }|null} Value, or null when unavailable.
     */
    static #boundPcurve(chain) {
        const pcurve = chain[0]?.pcurve
        const range = [chain[0]?.parameter, chain.at(-1)?.parameter].sort((a, b) => a - b)
        if (!range.every(Number.isFinite)) {
            return null
        }
        if (pcurve?.type === 'bspline_curve') {
            return resolvePlanarBsplineBounds(pcurve, range[0], range[1], 0)
        }
        if (pcurve?.type !== 'line') {
            return null
        }
        const points = range.map((parameter) => StraightPcurve.evaluateSurfaceCurve(pcurve, parameter))
        return {
            min: [0, 1].map((axis) => LongLists.minimum(points.map((point) => point[axis]))),
            max: [0, 1].map((axis) => LongLists.maximum(points.map((point) => point[axis])))
        }
    }

    /**
     * Clips one edge's rectangle only when it straddles a nonperiodic natural bound.
     * @param {object} surface Support surface descriptor for this operation with `uPeriodic`, `vPeriodic`, `uDomain`.
     * @param {number[]} minimum Minimum used by the operation.
     * @param {number[]} maximum Maximum used by the operation.
     * @param {number} axis Axis used by the operation.
     * @returns {void}
     */
    static #clipEdgeRange(surface, minimum, maximum, axis) {
        if ((axis === 0 ? surface.uPeriodic : surface.vPeriodic) || BsplinePcurveBounds.#isPeriodicAcrossEdge(surface, minimum, maximum, axis)) {
            return
        }
        const domain = axis === 0 ? surface.uDomain : surface.vDomain
        if (minimum[axis] < domain[0] && domain[0] < maximum[axis]) {
            minimum[axis] = domain[0]
        }
        if (minimum[axis] < domain[1] && domain[1] < maximum[axis]) {
            maximum[axis] = domain[1]
        }
    }

    /**
     * Applies boundary analysis' closed-surface and continuation probes before clipping an edge.
     * @param {object} surface Support surface descriptor for this operation with `uDomain`, `vDomain`.
     * @param {unknown[]} minimum Minimum used by the operation.
     * @param {unknown[]} maximum Maximum used by the operation.
     * @param {unknown} axis Axis used by the operation.
     * @returns {boolean} Whether the input meets the periodic across edge condition.
     */
    static #isPeriodicAcrossEdge(surface, minimum, maximum, axis) {
        const domain = axis === 0 ? surface.uDomain : surface.vDomain
        if (minimum[axis] >= domain[0] && maximum[axis] <= domain[1]) {
            return false
        }
        const other = axis === 0 ? surface.vDomain : surface.uDomain
        const squareTolerance = 100 * 1e-7 * 1e-7
        /**
         * Evaluates the point at the requested parameter.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @param {number} cross Cross used by the operation.
         * @returns {number[]} Value.
         */
        const point = (parameter, cross) =>
            AnalyticGeometry.evaluateSurface(surface, axis === 0 ? [parameter, cross] : [cross, parameter], BsplinePcurveBounds.#UNCLAMPED_SURFACE_VALUE).position
        /**
         * Tests whether two values are equivalent for this operation.
         * @param {number[]} a First sequence in the calculation.
         * @param {number[]} b Second sequence in the calculation.
         * @returns {boolean} Whether the operation succeeds.
         */
        const same = (a, b) => a.reduce((sum, value, index) => sum + (value - b[index]) ** 2, 0) <= squareTolerance
        for (const cross of other) {
            if (!same(point(domain[0], cross), point(domain[1], cross))) {
                return false
            }
        }
        const cross = (other[0] + other[1]) * 0.5
        const period = domain[1] - domain[0]
        if (minimum[axis] < domain[0]) {
            for (const parameter of [minimum[axis], (minimum[axis] + domain[0]) * 0.5, domain[0]]) {
                if (!same(point(parameter, cross), point(parameter + period, cross))) {
                    return false
                }
            }
        }
        if (maximum[axis] > domain[1]) {
            for (const parameter of [domain[1], (maximum[axis] + domain[1]) * 0.5, maximum[axis]]) {
                if (!same(point(parameter, cross), point(parameter - period, cross))) {
                    return false
                }
            }
        }
        return true
    }
}
