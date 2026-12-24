import { BsplineSurfaceResolution } from './grids/surface-resolution.mjs'
import { BsplineRangeScale } from './refinement/range-scale.mjs'
import { createUvNodeRegistry } from '../triangulation/mutable-triangle-edge-index.mjs'
import { PcurveRailSampling } from './rails/curve-on-surface-sampling.mjs'
import { PlanarEdgeAmplification } from '../planar/edge-amplification.mjs'
import { RuledEdgeSampling } from '../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { BsplineWireShifts, fixBsplineWireIntersections, alignBsplineWireParameters } from './wires/shifts.mjs'
import { PcurveWireHealing } from '../pcurves/wire-healing.mjs'
import { RetainedOwnerPcurve } from '../../../brep/pcurves/retained-owner-pcurve.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/edge-ranges.mjs'
import { BsplineWireOrientation } from './owner-seams.mjs'
import { BsplineWireTolerances } from './wires/tolerances.mjs'
import { WireHealingTolerances } from '../wires/mesh-repair-tolerance-map.mjs'
import { StepMeshingScope } from '../../../brep/transfer/step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { publishRaisedIncidentTolerances, insertDegeneratedSurfaceWireEdges } from '../wires/degenerated-surface-wire-edges.mjs'
import { isOwnedPcurveSampler, withLackingPcurveTolerances } from '../pcurves/wire-pcurves.mjs'
import { buildRetainedPcurveEvaluation } from '../pcurves/owner-pcurves.mjs'
import { resolveFaceRepairSettings } from '../wires/shape-tolerances.mjs'
import { HealedWireHandoff } from './wires/healed-wire-handoff.mjs'
import { CachedSurfaceEvaluation } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { BsplineSurfaceBasisCache } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-basis-cache.mjs'
import {
    BsplineSurfaceEvaluationContext,
    resolveBsplineSurfaceEvaluationContext,
    resolveSurfaceCacheSpans
} from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { resolveOrderedWorkingBsplineSurface } from '../../../brep/surfaces/bspline/adaptors/surface-adaptor.mjs'

/** Creates the B-spline node registry in the range and resolves its coordinate context. */
export class BsplineNodeRegistry {
    /**
     * Creates the face-wide NURBS frontier registry in normalized UV coordinates.
     * Surface parameter subdivision measures every classifier wire before mesh generation registers
     * pcurve samples. Its tolerance uses the stored face tolerance, not incident vertex
     * or edge maxima; those independently raise the face's deflection threshold.
     * @param {object} surface Source-unit B-spline support.
     * @param {number[][]} classifierUvs All healed classifier wires before UV-node merging.
     * @param {object} [settings={}] Working-unit and occurrence settings.
     * @returns {{register: function(number[]): number}|null} Node allocator, or invalid surface range.
     */
    static createNodeRegistry(surface, classifierUvs, settings = {}) {
        const context = BsplineNodeRegistry.resolveRangeContext(surface, classifierUvs, settings)
        return context && BsplineNodeRegistry.createNodeRegistryFromRange(context)
    }

    /**
     * Allocates a face-wide vertex index using the adjusted range that also
     * supplies classification and deflection control on this face.
     * @param {{range: object, tolerances: number[]}} context Adjusted range.
     * @returns {{register: function(number[]): number}} UV vertex registry.
     */
    static createNodeRegistryFromRange(context) {
        const { range, tolerances } = context
        const ranges = [range.rangeU, range.rangeV]
        const deltas = [range.gridStepU, range.gridStepV]
        // Multiply before dividing by the range delta to preserve rounding.
        const registry = createUvNodeRegistry(tolerances[0] / deltas[0], tolerances[1] / deltas[1], {
            cellSizeU: (14 * tolerances[0]) / deltas[0],
            cellSizeV: (14 * tolerances[1]) / deltas[1]
        })
        return {
            /**
             * Retains the first node's UV and XYZ coordinates when a nearby vertex matches.
             * @param {number[]} uv Point in the support surface’s UV parameter space.
             * @returns {number} Value.
             */
            register(uv) {
                return registry.register(uv.map((value, axis) => (value - ranges[axis][0]) / deltas[axis]))
            }
        }
    }

    /**
     * Resolves the shared surface parameter subdivision context for node allocation and classification.
     * @param {object} surface Source-unit B-spline support.
     * @param {number[][]} classifierUvs Oriented pcurve samples before node merging.
     * @param {object} [settings={}] Working-unit meshing settings.
     * @returns {{range: object, tolerances: number[]}|null} Adjusted range and UV tolerances.
     */
    static resolveRangeContext(surface, classifierUvs, settings = {}) {
        const range = BsplineRangeScale.buildSurfaceRangeScale(surface, classifierUvs, settings)
        if (!range) {
            return null
        }
        // Parameter range adjustment requires both measured working-space
        // lengths to exceed parameter tolerance, independently of raw UV widths.
        if (!(range.gridLengthU > 1e-9 && range.gridLengthV > 1e-9)) {
            return null
        }
        const faceTolerance = Number(settings.faceTolerance) > 0 ? Number(settings.faceTolerance) : 1e-7
        const scale = Number(settings.lengthUnitScale) > 0 ? Number(settings.lengthUnitScale) : 1
        // Compute the surface resolution before scaling the parameter range.
        // The vertex index and face classifier use the same pair of U/V tolerances.
        if (surface.type === 'bspline_surface' && scale === range.workingUnitScale) {
            return { range, tolerances: range.computedTolerances }
        }
        const workingSurface =
            scale === 1
                ? surface
                : {
                      ...surface,
                      controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * scale)))
                  }
        const ranges = [range.rangeU, range.rangeV]
        const tolerances = BsplineSurfaceResolution.resolveRangeTolerances(workingSurface, ranges, faceTolerance)
        return { range, tolerances }
    }
}

/** Heals shared B-spline wires and publishes their transferred tolerances. */
export class SharedBsplineWireHealing {
    static #contextsByOwners = new WeakMap()
    static #boundsContextsByOwners = new WeakMap()
    // Edge curve types whose final healed 2D curve endpoints do not depend on interior sampling.
    static #ENDPOINT_EXACT_CURVE_TYPES = new Set(['B_SPLINE_CURVE_WITH_KNOTS', 'CIRCLE', 'ELLIPSE'])

    /**
     * Repairs shared curve ranges before any owner emits a B-spline boundary polygon.
     *
     * STEP transfer creates the pcurves first. Topology repair then mutates shared ranges
     * while retaining those pcurves and previously inserted singularity edges. Prepare the
     * connected owner component in shell transfer order before its first tessellation.
     *
     * @param {object[]} sourceEdges Current source boundary.
     * @param {object} settings Transfer precision and shared edge-owner map.
     * @param {function(object[], object, object, object=): object[][]} sampleChains Samples one chain per edge on the support using the supplied
     * settings and any retained pcurves from a previous transfer.
     * @param {{projectionOnly?: boolean, uvBoundsOnly?: boolean, endpointsOnly?: boolean}} [options={}] Projection requests return healed
     * chains before polygon sampling. UV bounds requests use a copied topology and consume only the pcurves and their intervals.
     * Endpoint requests return the final pcurves evaluated only at their final edge intervals, for a consumer that never reads
     * the interior nodes from curve tessellation.
     * @returns {{edges: object[], chains: object[][], computedOrientationReversed?: boolean, computedNaturalBoundaryRequired?: boolean}|null}
     * Prepared wire on its final shared intervals, or null if its topology or pcurves could not be transferred.
     */
    static prepareBsplineSharedWireHealing(sourceEdges, settings, sampleChains, options = {}) {
        const owners = settings?.edgeOwnerSamplingInputs
        if (!(owners instanceof Map)) {
            return null
        }
        const contexts = options.uvBoundsOnly
            ? SharedBsplineWireHealing.#boundsContextsByOwners
            : SharedBsplineWireHealing.#contextsByOwners
        let context = contexts.get(owners)
        if (!context) {
            context = {
                faces: new Set(),
                wires: new Map(),
                preparing: false,
                revision: 0,
                publishedMaps: new WeakMap(),
                pcurveEvaluations: new WeakMap(),
                dirtyEvaluationWires: new Set(),
                evaluationEdgeOwners: new WeakMap(),
                evaluationPcurveOwners: new WeakMap(),
                evaluationSampleOwners: new WeakMap(),
                incrementalEvaluationSafe: true,
                evaluationScopeOwner: null,
                evaluationScopeSurface: null,
                ambiguousEvaluationOwnership: false
            }
            contexts.set(owners, context)
        }
        if (context.preparing) {
            return null
        }
        const component = SharedBsplineWireHealing.#collectComponent(sourceEdges, owners, context.faces)
        if (context.incrementalEvaluationSafe) {
            if (!isOwnedPcurveSampler(sampleChains)) {
                context.incrementalEvaluationSafe = false
            } else {
                if (!context.evaluationScopeSurface && component.length > 0) {
                    context.evaluationScopeSurface = component[0].surface
                    context.evaluationScopeOwner = StepGeometryScope.descriptorOwner(component[0].surface)
                }
                const owner = StepGeometryScope.descriptorOwner(context.evaluationScopeSurface)
                if (
                    !owner ||
                    owner !== context.evaluationScopeOwner ||
                    component.some((entry) => StepGeometryScope.descriptorOwner(entry.surface) !== owner)
                ) {
                    context.incrementalEvaluationSafe = false
                }
            }
        }
        if (!context.incrementalEvaluationSafe) {
            PcurveRailSampling.beginOwnerSampling(context.pcurveEvaluations, null)
        }
        // Topology repair operates on the continuous pcurves and their oriented endpoints.
        // Curve tessellation builds the polygon after these repairs and shared range cuts.
        const sampleHealingChains =
            component.length > 0 &&
            context.incrementalEvaluationSafe &&
            StepMeshingScope.capturePrivateStepGeometryInput(component[0].surface)
                ? SharedBsplineWireHealing.#endpointSampler(sampleChains)
                : sampleChains
        if (component.length > 0) {
            context.revision += 1
        }
        const toleranceState = BsplineWireTolerances.createWireToleranceState(component, settings, context.tolerances)
        context.tolerances = toleranceState
        // Topology repair runs once per shape. Mesh repair usually heals a private copy first, and
        // the original shape takes those faces when all inputs of both runs agree.
        const reusable = !options.uvBoundsOnly && sampleHealingChains !== sampleChains
        let handoff = reusable ? HealedWireHandoff.take(component, settings, sampleChains, toleranceState) : null
        let recording = reusable && !handoff ? HealedWireHandoff.open(component, settings, sampleChains, toleranceState) : null
        context.preparing = true
        try {
            const pending = []
            // Topology repair visits faces in transfer order. Each face receives
            // its missing pcurves after earlier faces have updated the shared
            // edge ranges. Those earlier faces retain their original pcurves.
            for (const [faceIndex, owner] of component.entries()) {
                const faceRecords = []
                const repairs = []
                context.faces.add(owner.faceId)
                if (handoff && HealedWireHandoff.isUnobserved(owner)) {
                    SharedBsplineWireHealing.#retainHealedFace(context, owner, faceIndex, handoff, settings, pending)
                    continue
                }
                const ownerSettings = {
                    ...resolveFaceRepairSettings(owner, settings),
                    // Topology repair precedes meshing: geometry repair cannot consume amplified polygons.
                    skipEdgeAmplification: true,
                    // Edge curve repair sees ranges already cut by earlier owners.
                    // Recreate this face's endpoint-cache walk when the transfer-stage
                    // snapshot predates a shared cut; subsequent unchanged edges
                    // also consume that changed projector continuation.
                    transferredPcurveContextInvalidated: owner.faceBoundEdges.some((bound) =>
                        bound.some(RetainedOwnerPcurve.hasChangedOwnerProjectionRange)
                    )
                }
                if (recording && !HealedWireHandoff.canRecord(owner, ownerSettings)) {
                    recording = null
                }
                for (let boundIndex = 0; boundIndex < owner.faceBoundEdges.length; boundIndex += 1) {
                    const edges = owner.faceBoundEdges[boundIndex]
                    const transferEdges = owner.facePcurveTransferBoundEdges?.[boundIndex] ?? edges
                    const transferChains = sampleHealingChains(transferEdges, owner.surface, ownerSettings)
                    // Shared planar replacements retain the original owner's
                    // pcurve. Project the transfer wire once in its original cache order,
                    // then evaluate each replacement against that same representation.
                    const retainedPcurves = new Map()
                    if (transferEdges !== edges) {
                        const bySourceId = new Map(transferEdges.map((edge, index) => [edge.id, transferChains[index]?.[0]?.pcurve]))
                        for (const edge of edges) {
                            const pcurve = bySourceId.get(edge.sourceEdgeId ?? edge.id)
                            if (pcurve) {
                                retainedPcurves.set(edge, pcurve)
                            }
                        }
                    }
                    const chains =
                        transferEdges === edges
                            ? transferChains
                            : sampleHealingChains(edges, owner.surface, ownerSettings, { retainedPcurves })
                    // Endpoint transfer can reject a pcurve before mesh-time
                    // projection regenerates it. An empty transfer is not a wire
                    // containing every source edge, even though Array.some is false.
                    if (
                        chains.length !== edges.length ||
                        chains.some((chain) => chain.length < 2 || !chain.every((sample) => Array.isArray(sample.uv)))
                    ) {
                        continue
                    }
                    const record = {
                        owner,
                        boundIndex,
                        edges,
                        chains,
                        samplingBudget: SharedBsplineWireHealing.#samplingBudgetKey(settings)
                    }
                    pending.push(record)
                    faceRecords.push(record)
                }
                // Both vertex-tolerance passes of every bound evaluate this owner's read-only support
                // in the same working units; one private copy serves them all.
                let vertexToleranceSurface = null
                for (const original of faceRecords) {
                    const { boundIndex } = original
                    const ownerSettings = {
                        ...resolveFaceRepairSettings(owner, settings),
                        skipEdgeAmplification: true,
                        edgeToleranceById: toleranceState.edgeToleranceById,
                        vertexToleranceById: toleranceState.vertexToleranceById
                    }
                    const record = SharedBsplineWireHealing.#resampleChangedRanges(original, ownerSettings, sampleHealingChains)
                    const reverseWire = (owner.faceSameSense !== false) !== (owner.faceBoundSameSenses?.[boundIndex] !== false)
                    const shifted = BsplineWireShifts.fix(record.edges, record.chains, owner.surface, ownerSettings, reverseWire)
                    vertexToleranceSurface ??= BsplineWireTolerances.resolveVertexToleranceSurface(owner.surface, toleranceState.scale)
                    BsplineWireTolerances.updateWireVertexTolerances(
                        record.edges,
                        shifted,
                        owner.surface,
                        ownerSettings,
                        toleranceState,
                        vertexToleranceSurface
                    )
                    const degenerated = insertDegeneratedSurfaceWireEdges(
                        record.edges,
                        shifted,
                        owner.surface,
                        ownerSettings,
                        reverseWire
                    )
                    const repaired = fixBsplineWireIntersections(
                        degenerated.edges,
                        degenerated.chains,
                        ownerSettings,
                        reverseWire,
                        StepMeshingScope.capturePrivateStepGeometryInput(owner.surface),
                        isOwnedPcurveSampler(sampleChains)
                    )
                    SharedBsplineWireHealing.#traceSharedWireHealing(owner, boundIndex, record, shifted, degenerated, repaired)
                    SharedBsplineWireHealing.#applySharedRanges(owners, repaired)
                    repairs.push(repaired)
                    const resampled = SharedBsplineWireHealing.#resampleChangedRanges(
                        { ...record, ...degenerated },
                        ownerSettings,
                        sampleHealingChains
                    )
                    // Topology repair already visited this wire before later owners enlarged the
                    // shared tolerances. Replay that same accepted pcurve bend.
                    const lackingSettings = withLackingPcurveTolerances(
                        ownerSettings,
                        owner.faceBoundLackingTolerances?.[boundIndex],
                        resampled.edges,
                        resampled.chains,
                        isOwnedPcurveSampler(sampleChains) ? StepMeshingScope.capturePrivateStepGeometryInput(owner.surface) : null
                    )
                    const lacking = settings.computedDeferredLackingWires?.has(original.edges)
                        ? { edges: resampled.edges, chains: resampled.chains, fixedJunctionCount: 0, insertedJunctionCount: 0 }
                        : PcurveWireHealing.fixOrderedLackingPcurveJunctions(
                              resampled.chains,
                              resampled.edges,
                              owner.surface,
                              lackingSettings
                          )
                    if (lackingSettings !== ownerSettings) {
                        for (const name of ['edgeToleranceById', 'vertexToleranceById']) {
                            for (const [id, tolerance] of lackingSettings[name]) {
                                SharedBsplineWireHealing.#increaseMeshingTolerance(toleranceState[name], id, tolerance)
                            }
                        }
                    }
                    vertexToleranceSurface ??= BsplineWireTolerances.resolveVertexToleranceSurface(owner.surface, toleranceState.scale)
                    BsplineWireTolerances.updateWireVertexTolerances(
                        lacking.edges,
                        lacking.chains,
                        owner.surface,
                        ownerSettings,
                        toleranceState,
                        vertexToleranceSurface
                    )
                    context.wires.set(original.edges, { ...resampled, ...lacking, edges: lacking.edges ?? resampled.edges })
                    context.dirtyEvaluationWires.add(original.edges)
                }
                // UV bounding box expansion unions the final edge ranges on the forward face. Wire orientation
                // affects that union only if face repair can introduce a natural outer boundary.
                const doublyPeriodic = owner.surface.uPeriodic === true && owner.surface.vPeriodic === true
                if (options.uvBoundsOnly && !doublyPeriodic && StepMeshingScope.getUnobservedGeometryState(owner.surface)) {
                    continue
                }
                const faceWires = faceRecords.map((record) => ({
                    ...context.wires.get(record.edges),
                    owner,
                    boundIndex: record.boundIndex
                }))
                const reversals = BsplineWireOrientation.resolveMultiwireOrientations(
                    faceWires,
                    context.incrementalEvaluationSafe ? owner : null
                )
                // Face repair adds a natural outer wire on a doubly periodic
                // support whose existing wires enclose holes. Seams and singular
                // edges already supply a natural frontier and exclude this repair.
                const naturalBoundaryRequired =
                    doublyPeriodic &&
                    faceWires.length === 1 &&
                    reversals?.[0] === true &&
                    faceWires.every((wire) =>
                        wire.edges.every(
                            (edge, index, edges) =>
                                !edge.degenerated && edges.every((other, otherIndex) => index === otherIndex || edge.id !== other.id)
                        )
                    )
                if (reversals) {
                    faceRecords.forEach((record, index) => {
                        context.wires.get(record.edges).computedOrientationReversed = !naturalBoundaryRequired && reversals[index]
                        context.wires.get(record.edges).computedNaturalBoundaryRequired = naturalBoundaryRequired
                    })
                }
                if (recording && !recording.record(faceIndex, faceRecords, context.wires, repairs, toleranceState)) {
                    recording = null
                }
                if (handoff && !handoff.confirms(faceIndex, repairs, toleranceState)) {
                    handoff = null
                }
            }
            recording?.close()
            // During wire repair, defer alignment of the 3D curve and pcurve parameters
            // until all faces have finished intersection and gap repairs. Raising the
            // tolerances earlier could suppress a valid repair on a later face that
            // shares the same edge.
            for (const original of pending) {
                const wire = context.wires.get(original.edges)
                const ownerSettings = {
                    ...resolveFaceRepairSettings(original.owner, settings),
                    skipEdgeAmplification: true,
                    edgeToleranceById: toleranceState.edgeToleranceById,
                    vertexToleranceById: toleranceState.vertexToleranceById
                }
                wire.chains = alignBsplineWireParameters(
                    wire.edges,
                    wire.chains,
                    original.owner.surface,
                    ownerSettings,
                    sampleHealingChains
                )
                BsplineWireTolerances.updateWireTolerances(
                    wire.edges,
                    wire.chains,
                    original.owner.surface,
                    ownerSettings,
                    toleranceState
                )
                if (globalThis.process?.env?.TRACE_CAD_SHARED_WIRE_FINAL_TOLERANCES === String(original.owner.faceId)) {
                    console.error(
                        'TRACE_SHARED_WIRE_FINAL_TOLERANCES',
                        JSON.stringify({
                            faceId: original.owner.faceId,
                            scale: toleranceState.scale,
                            meshingFaceTolerance: settings.faceShapeToleranceById?.get(original.owner.faceId),
                            edges: wire.edges.map((edge) => ({
                                id: edge.id,
                                tolerance: toleranceState.edgeToleranceById.get(edge.id),
                                vertices: [edge.startVertexId, edge.endVertexId].map((id) => ({
                                    id,
                                    tolerance: toleranceState.vertexToleranceById.get(id)
                                }))
                            }))
                        })
                    )
                }
            }
        } finally {
            context.preparing = false
        }
        const faceMap = settings.faceShapeToleranceById
        const published = faceMap instanceof Map ? context.publishedMaps.get(faceMap) : null
        if (
            published?.revision !== context.revision ||
            published?.edges !== settings.edgeToleranceById ||
            published?.vertices !== settings.vertexToleranceById
        ) {
            const generation = context.incrementalEvaluationSafe
                ? WireHealingTolerances.observeFaceTolerancePublication(owners, settings)
                : null
            const unchanged =
                generation !== null && generation === published?.generation && Object.is(context.tolerances.scale, published.scale)
            const incidences = SharedBsplineWireHealing.#publishHealedMeshingTolerances(
                owners,
                context.tolerances,
                settings,
                unchanged ? published : null
            )
            if (faceMap instanceof Map) {
                context.publishedMaps.set(faceMap, {
                    revision: context.revision,
                    generation: generation && WireHealingTolerances.observeFaceTolerancePublication(owners, settings),
                    scale: context.tolerances.scale,
                    edgeChanges: context.tolerances.edgeToleranceById.changeCount,
                    vertexChanges: context.tolerances.vertexToleranceById.changeCount,
                    incidences,
                    edges: settings.edgeToleranceById,
                    vertices: settings.vertexToleranceById
                })
            }
        }
        const wire = context.wires.get(sourceEdges)
        if (!wire) {
            return null
        }
        if (options.projectionOnly || options.uvBoundsOnly) {
            return wire
        }
        // Curve tessellation runs after all shape healing, using the retained pcurves
        // rather than regenerating their original projection branches.
        if (context.pcurveEvaluationRevision !== context.revision) {
            // A pcurve belongs to its topological edge and keeps its identity
            // when another independent wire is healed. Update only changed wire entries;
            // ambiguous shared object identities conservatively replay the full order.
            if (context.incrementalEvaluationSafe) {
                for (const key of context.dirtyEvaluationWires) {
                    const retainedWire = context.wires.get(key)
                    retainedWire.edges.forEach((edge, index) => {
                        const sample = retainedWire.chains[index][0]
                        const pcurve = sample?.pcurve
                        if (sample && typeof sample === 'object') {
                            const oldSampleOwner = context.evaluationSampleOwners.get(sample)
                            if (oldSampleOwner && oldSampleOwner !== key) {
                                context.ambiguousEvaluationOwnership = true
                            } else {
                                context.evaluationSampleOwners.set(sample, key)
                            }
                        }
                        const oldOwner = context.evaluationEdgeOwners.get(edge)
                        if (oldOwner && oldOwner !== key) {
                            context.ambiguousEvaluationOwnership = true
                        } else {
                            context.evaluationEdgeOwners.set(edge, key)
                        }
                        if (pcurve && typeof pcurve === 'object') {
                            const oldPcurveOwner = context.evaluationPcurveOwners.get(pcurve)
                            if (oldPcurveOwner && oldPcurveOwner !== key) {
                                context.ambiguousEvaluationOwnership = true
                            } else {
                                context.evaluationPcurveOwners.set(pcurve, key)
                            }
                        }
                    })
                }
            }
            const wireKeys =
                !context.incrementalEvaluationSafe || context.ambiguousEvaluationOwnership
                    ? context.wires.keys()
                    : context.dirtyEvaluationWires
            for (const key of wireKeys) {
                const retainedWire = context.wires.get(key)
                retainedWire.edges.forEach((edge, index) => {
                    const evaluation = buildRetainedPcurveEvaluation(retainedWire.chains[index][0]?.pcurve)
                    if (evaluation) {
                        context.pcurveEvaluations.set(edge, evaluation)
                    }
                })
            }
            context.dirtyEvaluationWires.clear()
            context.pcurveEvaluationRevision = context.revision
            if (context.incrementalEvaluationSafe) {
                PcurveRailSampling.beginOwnerSampling(context.pcurveEvaluations, wire.owner.surface)
            }
        }
        // Mesh repair reads only each healed 2D curve and the wire order of its interval endpoints
        // (wire registration runs wire ordering on 2D curve end points).
        // For edge kinds whose endpoint parameters are fixed by construction, the solver-owned
        // sampler evaluates those endpoints, parameters and retained pcurves identically with or
        // without its interior curve sampling/curve tessellation nodes, so such a consumer skips the
        // interior polygon. Endpoint chains never serve a later polygon request, which
        // resamples every changed interval; a retained polygon serves both.
        const endpointsOnly =
            options.endpointsOnly === true &&
            context.incrementalEvaluationSafe &&
            isOwnedPcurveSampler(sampleChains) &&
            StepMeshingScope.capturePrivateStepGeometryInput(wire.owner.surface) !== null
        const retained =
            wire.retainedPcurveRevision === context.revision || (endpointsOnly && wire.retainedEndpointRevision === context.revision)
        const result = SharedBsplineWireHealing.#resampleChangedRanges(
            retained ? wire : { ...wire, samplingBudget: null },
            RuledEdgeSampling.shareFacePolygons(settings, { ...settings, retainedPcurveEvaluations: context.pcurveEvaluations }),
            endpointsOnly ? SharedBsplineWireHealing.#healedEndpointSampler(sampleChains) : sampleChains
        )
        if (!endpointsOnly) {
            result.retainedPcurveRevision = context.revision
        } else {
            if (result !== wire) {
                result.retainedPcurveRevision = null
            }
            result.retainedEndpointRevision = context.revision
        }
        context.wires.set(sourceEdges, result)
        context.dirtyEvaluationWires.add(sourceEdges)
        return result
    }

    /**
     * Installs the wires of one face that mesh repair's private copy already healed.
     * @param {object} context Healing context of the original owner map; receives wires and tolerances.
     * @param {object} owner Original owner record.
     * @param {number} faceIndex Index of the face in its component.
     * @param {HealedWireHandoff} handoff Verified recording of the component.
     * @param {object} settings Settings of the original shape.
     * @param {object[]} pending Receives the wires for the final shared parameterization pass.
     * @returns {void}
     */
    static #retainHealedFace(context, owner, faceIndex, handoff, settings, pending) {
        for (const { source, wire } of handoff.deliver(faceIndex, settings, context.tolerances)) {
            pending.push({ owner, edges: source })
            context.wires.set(source, wire)
            context.dirtyEvaluationWires.add(source)
        }
    }

    /**
     * Publishes completed topology repair tolerances before meshing resolves face deflection.
     * A later owner can raise the tolerance of a shared edge. Each owner's maximum
     * face tolerance includes that edge and every incident vertex.
     * @param {Map<number, object[]>} owners Shared topology owner records.
     * @param {object} state Completed transfer/healing tolerance state.
     * @param {object} settings Meshing tolerance maps shared by the occurrence.
     * @param {{edgeChanges: number, vertexChanges: number, incidences: object|null}|null} previous Physical publication whose shape,
     *     scale and tolerance inputs still match, with the number of healing changes that it contains.
     * @returns {object|null} Reverse topological incidences for the current publication.
     */
    static #publishHealedMeshingTolerances(owners, state, settings, previous) {
        // The state accumulates every component healed in this context. The meshing maps already contain
        // everything that preceded an unchanged publication, so only the later changes have to be compared.
        const raisedEdges = SharedBsplineWireHealing.#raiseMeshingTolerances(
            settings.edgeToleranceById,
            state.edgeToleranceById,
            previous?.edgeChanges ?? 0
        )
        const raisedVertices = SharedBsplineWireHealing.#raiseMeshingTolerances(
            settings.vertexToleranceById,
            state.vertexToleranceById,
            previous?.vertexChanges ?? 0
        )
        // Maximum face tolerance depends only on this physical face and
        // its incident edge and vertex tolerances. A disjoint completed component may
        // have advanced the wire revision without raising any value on this model.
        if (!(settings.faceShapeToleranceById instanceof Map)) {
            return null
        }
        if (previous) {
            return publishRaisedIncidentTolerances(
                owners,
                raisedEdges,
                raisedVertices,
                (owner) => SharedBsplineWireHealing.#publishOriginalFaceMaximum(owner, state, settings),
                previous.incidences
            )
        }
        const visited = new Set()
        for (const adjacent of owners.values()) {
            for (const owner of adjacent) {
                if (visited.has(owner.faceId)) {
                    continue
                }
                visited.add(owner.faceId)
                SharedBsplineWireHealing.#publishOriginalFaceMaximum(owner, state, settings)
            }
        }
        return null
    }

    /**
     * Traverses each original occurrence once in its receiving physical face to compute maximum face tolerance.
     * @param {object} owner Input owner supplying `faceBoundEdges`, `boundEdges`, `faceId`.
     * @param {object} state Working state shared by this operation with `scale`.
     * @param {object} settings Meshing settings for the current face or occurrence with `vertexToleranceById`, `edgeToleranceById`, `faceShapeToleranceById`.
     * @returns {void} Updates the supplied state.
     */
    static #publishOriginalFaceMaximum(owner, state, settings) {
        let tolerance = 1e-7 / state.scale
        for (const bound of owner.faceBoundEdges ?? [owner.boundEdges ?? []]) {
            for (const edge of bound) {
                tolerance = Math.max(
                    tolerance,
                    settings.edgeToleranceById?.get(edge.id) ?? 0,
                    settings.vertexToleranceById?.get(edge.startVertexId) ?? 0,
                    settings.vertexToleranceById?.get(edge.endVertexId) ?? 0
                )
            }
        }
        SharedBsplineWireHealing.#increaseMeshingTolerance(settings.faceShapeToleranceById, owner.faceId, tolerance)
    }

    /**
     * Raises the meshing tolerances that are below their completed healing values, in the order in which healing changed them.
     * @param {Map<number, number>|undefined} target Meshing edge or vertex tolerance map receiving the raised values.
     * @param {object} source Completed healing tolerances of the same kind (`HealingTolerances`), only read.
     * @param {number} published Number of changes in `source` that `target` already contains.
     * @returns {number[]} Identities of the raised tolerances.
     */
    static #raiseMeshingTolerances(target, source, published) {
        return target instanceof Map
            ? source.changedSince(published).filter((id) => SharedBsplineWireHealing.#increaseMeshingTolerance(target, id, source.get(id)))
            : []
    }

    /**
     * Retains monotone topological tolerance growth in a meshing map when available.
     * @param {Map<unknown, unknown>} map Map used by the operation.
     * @param {unknown} id Identity used to look up or register this item.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #increaseMeshingTolerance(map, id, tolerance) {
        if (!(map instanceof Map) || !Number.isFinite(id) || !Number.isFinite(tolerance) || !(tolerance > (map.get(id) ?? 0))) {
            return false
        }
        map.set(id, tolerance)
        return true
    }

    /**
     * Records opt-in shared-wire stages without changing the sampled curves or owner order.
     * @param {object} owner Input owner supplying `faceId`.
     * @param {number} boundIndex Index or identity for bound.
     * @param {object} record Input record supplying `edges`, `chains`.
     * @param {unknown[][]} shifted Shifted used by the operation.
     * @param {{ edges: object[], chains: object[][], insertedCount: number }} degenerated Input degenerated supplying `edges`.
     * @param {{ ranges: Map<number, number[]>, workingRanges: Map<number, number[]>|null, workingScale: number, transferred: object|null }} repaired Input repaired supplying `ranges`.
     * @returns {void}
     */
    static #traceSharedWireHealing(owner, boundIndex, record, shifted, degenerated, repaired) {
        if (globalThis.process?.env?.TRACE_CAD_BSPLINE_SHARED_WIRE_FACE_ID !== String(owner.faceId)) {
            return
        }
        console.error(
            'TRACE_BSPLINE_SHARED_WIRE',
            JSON.stringify({
                faceId: owner.faceId,
                boundIndex,
                edges: record.edges.map((edge) => ({ id: edge.id, range: edge.transferredParameterRange })),
                projectedEndpoints: record.chains.map((chain) => [chain[0].uv, chain.at(-1).uv]),
                shiftedEndpoints: shifted.map((chain) => [chain[0].uv, chain.at(-1).uv]),
                degeneratedEdges: degenerated.edges.map((edge) => ({ id: edge.id, degenerated: edge.degenerated === true })),
                intersectionRanges: [...repaired.ranges]
            })
        )
    }

    /**
     * Retessellates cut intervals against the same stored pcurve and preserves generated edge endpoints.
     * @param {{ owner: unknown, boundIndex: number, edges: unknown, chains: unknown, samplingBudget: string }} wire Wire with edge occurrences in traversal order.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`.
     * @param {Function} sampleChains Sample chains used by the operation.
     * @returns {object} Value.
     */
    static #resampleChangedRanges(wire, settings, sampleChains) {
        const changed = []
        // A retained pcurve survives mesh repair, but its shared 3D curve polygon can change.
        const meshEdgePolygonStates = new Map()
        const retainedPcurves = new Map()
        // The key reads four plain data fields of this call's settings, which nothing in the loop
        // writes, so one join serves every edge comparison and the returned wire.
        const samplingBudget = SharedBsplineWireHealing.#samplingBudgetKey(settings)
        for (let index = 0; index < wire.edges.length; index += 1) {
            const edge = wire.edges[index]
            const chain = wire.chains[index]
            const range = TransferredEdgeRange.resolveEdgeParameterRange(edge)
            const amplification = PlanarEdgeAmplification.resolveSharedEdgeAmplification(edge, settings)
            meshEdgePolygonStates.set(edge, amplification)
            const scale =
                edge.curveType === 'LINE' || edge.curveType === 'PARABOLA' ? Math.max(Number(settings.lengthUnitScale) || 1, 1e-18) : 1
            if (
                !edge.degenerated &&
                chain[0]?.pcurve &&
                (wire.samplingBudget !== samplingBudget ||
                    amplification !== (wire.meshEdgePolygonStates?.get(edge) ?? null) ||
                    (range && (range[0] * scale !== chain[0].parameter || range[1] * scale !== chain.at(-1).parameter)))
            ) {
                changed.push(index)
                retainedPcurves.set(edge, chain[0].pcurve)
            }
        }
        if (changed.length === 0) {
            return wire
        }
        const resampled = sampleChains(
            changed.map((index) => wire.edges[index]),
            wire.owner.surface,
            settings,
            { retainedPcurves }
        )
        const chains = wire.chains.slice()
        changed.forEach((index, sampleIndex) => {
            chains[index] = resampled[sampleIndex]
        })
        return { ...wire, chains, meshEdgePolygonStates, samplingBudget }
    }

    /**
     * Restricts the pcurve sampler to the two endpoints inspected during topology repair.
     * With retained pcurves, both samplers evaluate the same endpoint parameters, UVs and pcurve objects.
     * @param {function(object[], object, object, object=): object[][]} sampleChains The solver-owned sampler of retained pcurve chains.
     * @returns {function(object[], object, object, object=): object[][]} Sampler forwarding every call with `repairOnly` set.
     */
    static #endpointSampler(sampleChains) {
        return (edges, surface, settings, options) => sampleChains(edges, surface, settings, { ...options, repairOnly: true })
    }

    /**
     * Samples the final healed pcurves of an endpoint-only consumer, edge by edge in wire order.
     * Only edges whose endpoint parameters are fixed by construction skip their interior nodes:
     * a B-spline uses its trimmed first and last parameters (curve sampling and owner splits only insert
     * interior parameters), and a circle or ellipse uses its edge domain by sample index. A line's
     * endpoint parameter can come from point provenance written by its full curve tessellation pass,
     * and a nonperiodic conic is rare, so both keep the full sampler and its side effects.
     * The solver-owned sampler maps each edge independently, so consecutive runs preserve its order.
     * @param {function(object[], object, object, object=): object[][]} sampleChains The solver-owned sampler of retained pcurve chains.
     * @returns {function(object[], object, object, object=): object[][]} Sampler returning one chain per edge in input order.
     */
    static #healedEndpointSampler(sampleChains) {
        return (edges, surface, settings, options) => {
            const chains = []
            let start = 0
            while (start < edges.length) {
                const endpoints = SharedBsplineWireHealing.#ENDPOINT_EXACT_CURVE_TYPES.has(edges[start].curveType)
                let end = start + 1
                while (end < edges.length && SharedBsplineWireHealing.#ENDPOINT_EXACT_CURVE_TYPES.has(edges[end].curveType) === endpoints) {
                    end += 1
                }
                const runOptions = endpoints ? { ...options, repairOnly: true } : options
                for (const chain of sampleChains(edges.slice(start, end), surface, settings, runOptions)) {
                    chains.push(chain)
                }
                start = end
            }
            return chains
        }
    }

    /**
     * Separates topological pcurve retention from the requested tessellation budget.
     * @param {object} settings Meshing settings for the current face or occurrence with `linearDeflection`, `angularDeflection`, `minimumCurveLength`.
     * @returns {string} Value.
     */
    static #samplingBudgetKey(settings) {
        return [settings.linearDeflection, settings.angularDeflection, settings.minimumCurveLength, settings.lengthUnitScale].join('|')
    }

    /**
     * Publishes each new edge range on every occurrence of the intersected edge.
     * Edge trimming supplies the interval directly, replacing any prior edge range copy value.
     * @param {Map<number, object[]>} owners Face owners indexed by physical edge.
     * @param {object} repaired Intersection results in document and working units.
     * @returns {void}
     */
    static #applySharedRanges(owners, repaired) {
        for (const [edgeId, range] of repaired.ranges) {
            const workingRange = repaired.workingRanges.get(edgeId)
            for (const candidate of owners.get(edgeId) ?? []) {
                for (const bound of candidate.faceBoundEdges) {
                    for (const edge of bound) {
                        if (edge.id !== edgeId) {
                            continue
                        }
                        edge.transferredParameterRange = range.slice()
                        edge.workingParameterRange = workingRange.slice()
                        edge.workingParameterScale = repaired.workingScale
                    }
                }
            }
        }
    }

    /**
     * Collects adjacent supported B-spline faces, preserving the shell transfer order.
     * @param {object[]} edges Input edges supplying `flatMap`.
     * @param {Map<unknown, unknown>} owners Owners used by the operation.
     * @param {Set<unknown>} prepared Prepared used by the operation.
     * @returns {unknown} Value produced by the current component.
     */
    static #collectComponent(edges, owners, prepared) {
        const faces = new Map()
        const pending = edges.flatMap((edge) => owners.get(edge.id) ?? [])
        for (let index = 0; index < pending.length; index += 1) {
            const owner = pending[index]
            if (owner.surface?.type !== 'bspline_surface' || faces.has(owner.faceId) || prepared.has(owner.faceId)) {
                continue
            }
            const bounds = owner.faceBoundEdges
            if (
                !bounds?.length ||
                bounds.some(
                    (bound) =>
                        bound.length < 2 ||
                        bound.some(
                            (edge) =>
                                !['B_SPLINE_CURVE_WITH_KNOTS', 'LINE', 'CIRCLE', 'ELLIPSE', 'HYPERBOLA', 'PARABOLA'].includes(
                                    edge.curveType
                                )
                        )
                )
            ) {
                continue
            }
            faces.set(owner.faceId, owner)
            for (const edge of bounds.flat()) {
                pending.push(...(owners.get(edge.id) ?? []))
            }
        }
        return [...faces.values()].sort((first, last) => (first.faceTransferOrder ?? 0) - (last.faceTransferOrder ?? 0))
    }
}

/**
 * Owns the first XYZ associated with every registered surface node.
 * Evaluate the surface before every insertion, including repeated registrations.
 * Store only the first position of each node. Triangle collection can reorder
 * the serialized coordinates without reevaluating them.
 * @param {object} surface B-spline support in source coordinates.
 * @param {number} scale Source-to-working length scale.
 * @param {object[]} boundaryLoop Already allocated frontier UV/position samples.
 * @returns {{register: function(number[], number[]=): void, read: function(number[]): number[]|undefined, readWorking: function(number[]): number[]|undefined}} Operation-owned node positions.
 */
export function createBsplineNodePositions(surface, scale, boundaryLoop) {
    const workingSurface = resolveOrderedWorkingBsplineSurface(surface, scale)
    // Retain polynomial coefficients independently of the adaptor's last span.
    // Surface grid evaluation and transferred coordinates must not alter scalar point evaluation history.
    const workingOptions = { evaluationContext: new BsplineSurfaceEvaluationContext() }
    const positions = new Map()
    /**
     * Stores one point without replacing its first registered XYZ.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @param {number[]|null} position Position used by the operation.
     * @param {number[]|null} workingPoint Working point used by the operation.
     * @returns {void}
     */
    function retain(uv, position, workingPoint) {
        let row = positions.get(uv[0])
        if (!row) {
            positions.set(uv[0], (row = new Map()))
        }
        if (!row.has(uv[1])) {
            row.set(uv[1], { position, workingPoint })
        }
    }
    for (const sample of boundaryLoop) {
        retain(sample.uv, sample.position, WorkingPoint.read(sample.position, scale) ?? sample.position.map((value) => value * scale))
    }
    return {
        /**
         * Evaluates every registration before the UV inspector resolves/reuses its ID.
         * @param {number[]} uv Point in the support surface’s UV parameter space.
         * @param {number[]|undefined} [registeredUv] Registered UV used by the operation.
         * @returns {void}
         */
        register(uv, registeredUv = uv) {
            const [u, v] = BsplineSurfaceBasisCache.resolveEvaluationUv(surface, uv, false)
            const entry = resolveBsplineSurfaceEvaluationContext(surface)?.resolveSurface(surface)
            const [uSpan, vSpan] = entry?.resolveAdaptorSpans(u, v) ?? resolveSurfaceCacheSpans(surface, u, v, null)
            const position = CachedSurfaceEvaluation.evaluateCachedPointAtSpans(surface, u, v, uSpan, vSpan)
            const workingPoint =
                workingSurface === surface
                    ? position
                    : CachedSurfaceEvaluation.evaluateCachedPointAtSpans(workingSurface, u, v, uSpan, vSpan, workingOptions)
            retain(registeredUv, position, workingPoint)
        },
        /**
         * Reads the retained first registration; no surface evaluation occurs here.
         * @param {number[]} uv Point in the support surface’s UV parameter space.
         * @returns {unknown} Value produced by the current operation.
         */
        read(uv) {
            return positions.get(uv[0])?.get(uv[1])?.position
        },
        /**
         * Reads the stored working XYZ in registration order, without reconstructing it.
         * @param {number[]} uv Point in the support surface’s UV parameter space.
         * @returns {unknown} Value produced by the current working.
         */
        readWorking(uv) {
            return positions.get(uv[0])?.get(uv[1])?.workingPoint
        }
    }
}
