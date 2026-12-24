import { CylinderWirePcurveContext } from './wire-pcurve-context.mjs'
import { StepMeshingScope } from '../../../brep/transfer/step-meshing-scope.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { hasCallbackSetting } from '../sampling/edge-settings.mjs'
import { StoredPcurveOwner } from '../bspline/rails/rail-pcurves.mjs'
import { PcurveApproximation } from '../bspline/projected-pcurves/approximation.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { resolveTrimmedCurveParameterRange } from '../geometry/bounds/meshing-geometry-bounding-gap.mjs'
import { measureSharedParameterPcurveTolerance } from '../pcurves/shared-parameters.mjs'
import { InverseTrigonometry } from '../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { AdjacentPlanarWireHealing } from '../../../brep/planar/healing/adjacent-wire-healing.mjs'
import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { resolveFaceRepairSettings } from '../wires/shape-tolerances.mjs'

/** Maintains retained cylinder face validation and edge checks. */
export class ValidatedCylinderFace {
    /**
     * Keeps the curve on a surface representations used by vertex tolerance check
     * for the next private wire repair pass. Only a complete, classified wire outside
     * Shell assembly has this transfer path. A composed patch owns fresh projections.
     * @param {object} face Transferred face before topology replacement publishes its copies.
     * @param {object} surface Original cylinder in document coordinates.
     * @param {object} settings Transfer units and corrected repair precision.
     * @param {{entries: {edge:object, workingCurve:object, domain:number[], pcurve:object}[], workingSurface:object, workingUnitScale:number}} context Ordered working curve pairs.
     *     Their coefficients and intervals must remain private and unmodified until validation.
     * @returns {void}
     */
    static retainTransferredWire(face, surface, settings, context) {
        const state = StepMeshingScope.getUnobservedGeometryState(surface)
        if (
            !state ||
            surface.type !== 'cylinder' ||
            face.bounds.length !== 1 ||
            context.entries.length !== face.bounds[0].edges.length ||
            settings.stepEdgeParameterCache ||
            settings.storedPcurveProjectionCache ||
            PcurveCache.isProjectionTracing() ||
            ValidatedCylinderFace.hasIndependentProjection(settings) ||
            hasCallbackSetting(settings)
        ) {
            return
        }
        const entries = []
        for (const { edge, workingCurve, domain, pcurve } of context.entries) {
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            if (!StepMeshingScope.hasPrivateStepGeometryInput(curve) || ValidatedCylinderFace.#hasSeparateProjection(edge)) {
                return
            }
            // Store just the geometry required for validation. Topology replacement can replace the
            // occurrence and its vertex objects, and samples belong to the earlier check.
            entries.push({ occurrence: ValidatedCylinderFace.#snapshot(edge, curve, pcurve, domain), workingCurve })
        }
        state.transferredCylinderWires ??= new Map()
        state.transferredCylinderWires.set(face.id, {
            entries,
            sense: face.sameSense,
            boundSense: face.bounds[0].sameSense,
            workingSurface: context.workingSurface,
            scale: context.workingUnitScale,
            modelPrecision: settings.modelPrecision,
            repairPrecision: settings.repairPrecision,
            workingPrecision: settings.workingRepairPrecision
        })
    }

    /**
     * Rebinds the private working curves once to the published wire after checking every interval.
     * Curve projection onto a surface uses the preceding edge's endpoints as projection
     * seeds. Any changed occurrence invalidates the entire wire, including unchanged later edges.
     * @param {object} face Published face and oriented bounds.
     * @param {object} surface Transferred cylinder in source coordinates.
     * @param {object} settings Validation settings with the corrected face precision and working scale.
     * @returns {{entries: {edge:object, workingCurve:object, domain:number[], pcurve:object}[], workingSurface:object, workingUnitScale:number}|null} Working curves
     *     assigned to current edge occurrences, or null when the validation pass must project them.
     */
    static takeTransferredWire(face, surface, settings) {
        const wires = StepMeshingScope.getUnobservedGeometryState(surface)?.transferredCylinderWires
        const record = wires?.get(face.id)
        if (!record) {
            return null
        }
        wires.delete(face.id)
        if (
            !face.wireOrientationHealed ||
            face.bounds.length !== 1 ||
            face.sameSense !== record.sense ||
            face.bounds[0].sameSense !== record.boundSense ||
            face.bounds[0].edges.length !== record.entries.length ||
            !Object.is(record.scale, Number(settings.workingLengthScale ?? settings.lengthUnitScale) || 1) ||
            !Object.is(record.modelPrecision, settings.modelPrecision) ||
            !Object.is(record.repairPrecision, settings.repairPrecision) ||
            !Object.is(record.workingPrecision, settings.workingRepairPrecision) ||
            settings.stepEdgeParameterCache ||
            settings.storedPcurveProjectionCache ||
            PcurveCache.isProjectionTracing() ||
            ValidatedCylinderFace.hasIndependentProjection(settings) ||
            hasCallbackSetting(settings)
        ) {
            return null
        }
        const entries = []
        for (const edge of face.bounds[0].edges) {
            const { occurrence, workingCurve } = record.entries[entries.length]
            if (ValidatedCylinderFace.#hasSeparateProjection(edge) || !ValidatedCylinderFace.#matchesOccurrence(occurrence, edge)) {
                return null
            }
            entries.push({ edge, workingCurve, domain: occurrence.domain, pcurve: occurrence.pcurve, occurrence })
        }
        return { entries, workingSurface: record.workingSurface, workingUnitScale: record.scale }
    }

    /**
     * Captures each input to the working curve interval independently of mutable topology.
     * @param {object} edge Edge occurrence before any subsequent topology repair copies.
     * @param {object} curve Immutable transferred source geometry.
     * @param {object} pcurve Shifted 2D curve in working units.
     * @param {number[]} domain Immutable interval used for that 2D curve.
     * @returns {object} Working pcurve and signed copies of both vertex and range inputs.
     */
    static #snapshot(edge, curve, pcurve, domain) {
        return {
            pcurve,
            domain,
            curve,
            source: edge.curve,
            id: edge.id,
            sense: edge.curveMatchesEdgeOrientation,
            start: edge.start.slice(),
            end: edge.end.slice(),
            scale: edge.workingParameterScale,
            range: edge.transferredParameterRange?.slice(),
            workingRange: edge.workingParameterRange?.slice()
        }
    }

    /**
     * Checks every input to edge parameter range on the immutable supporting curve.
     * @param {object|undefined} saved Snapshot of a transferred occurrence, if available.
     * @param {object} edge Current topological edge, which may be a topology replacement copy.
     * @returns {boolean} Whether the same projection still describes this occurrence.
     */
    static #matchesOccurrence(saved, edge) {
        return Boolean(
            saved &&
            saved.source === edge.curve &&
            saved.id === edge.id &&
            saved.sense === edge.curveMatchesEdgeOrientation &&
            Object.is(saved.scale, edge.workingParameterScale) &&
            ValidatedCylinderFace.#sameCoordinates(saved.start, edge.start) &&
            ValidatedCylinderFace.#sameCoordinates(saved.end, edge.end) &&
            ValidatedCylinderFace.#sameCoordinates(saved.range, edge.transferredParameterRange) &&
            ValidatedCylinderFace.#sameCoordinates(saved.workingRange, edge.workingParameterRange)
        )
    }

    /**
     * Retains the pcurves read by wire repair's final cylinder tolerance pass.
     * Curve tessellator and edge discretization obtain stored pcurve lookup
     * handles. The freshly transferred serial STEP support owns these coefficients until
     * this mesh build ends. Exposed jobs and later descriptor lifetimes have separate data.
     * @param {object} face Published working face and oriented bounds.
     * @param {object} surface Transferred cylinder in source coordinates.
     * @param {object} settings Working unit and transfer tolerances.
     * @param {{entries: {edge:object, domain:number[], pcurve:object}[], workingSurface:object, workingUnitScale:number}} context
     *     Complete working pcurves in their periodic wire shift correction placement.
     * @param {Map<object,number>|null} [workingTolerances=null] edge validation results filled by this same transfer pass.
     * @returns {void}
     */
    static retainFace(face, surface, settings, context, workingTolerances = null) {
        const state = StepMeshingScope.getUnobservedGeometryState(surface)
        if (!state || surface.type !== 'cylinder' || PcurveCache.isProjectionTracing()) {
            return
        }
        const byOccurrence = new Map()
        const edgesById = new Map()
        for (const { edge, pcurve, domain, occurrence: transferred } of context.entries) {
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            if (
                !StepMeshingScope.capturePrivateStepGeometryInput(curve) ||
                ValidatedCylinderFace.#hasSeparateProjection(edge) ||
                byOccurrence.has(edge)
            ) {
                return
            }
            const occurrence = transferred ?? ValidatedCylinderFace.#snapshot(edge, curve, pcurve, domain)
            byOccurrence.set(edge, occurrence)
            // Shape traversal retains one incidence per face and physical edge. Distinct
            // seam occurrences still keep their own pcurves when edge discretization walks the discrete wire.
            if (!edgesById.has(edge.id)) {
                edgesById.set(edge.id, occurrence)
            }
        }
        const wires = face.bounds.map((bound) => ({ sense: bound.sameSense !== false, edges: bound.edges.slice() }))
        state.validatedCylinderFaces ??= new WeakMap()
        state.validatedCylinderFaces.set(face, {
            surface,
            faceId: face.id,
            sense: face.sameSense,
            wires,
            byOccurrence,
            edgesById,
            workingSurface: context.workingSurface,
            scale: context.workingUnitScale,
            workingTolerances,
            modelPrecision: settings.modelPrecision,
            repairPrecision: settings.repairPrecision,
            workingPrecision: settings.workingRepairPrecision
        })
    }

    /**
     * Reads a face representation only while this private import still owns the unexposed geometry.
     * @param {object} face Transferred face or face occurrence being processed.
     * @param {object} surface Support surface descriptor for this operation.
     * @returns {object|null|undefined} Validation record, or no record if absent, exposed or outside its scope.
     */
    static readFace(face, surface) {
        return face && StepMeshingScope.getUnobservedGeometryState(surface)?.validatedCylinderFaces?.get(face)
    }

    /**
     * Checks the current wire before borrowing its pcurves. Topology replacement can alter an earlier
     * vertex, sense or interval without replacing the edge object. A preceding occurrence
     * affects the projector's two-endpoint continuation, so the complete wire matters.
     * @param {object} record Validated face representations.
     * @param {number} faceId Current physical face identity.
     * @param {boolean} sense Face orientation.
     * @param {object[][]} bounds Source-order occurrence arrays.
     * @param {boolean[]} boundSenses Oriented wire senses.
     * @param {object} settings Units, projection options and current STEP parameter state.
     * @returns {boolean} Whether the physical pcurves still belong to this wire traversal.
     */
    static faceStillMatches(record, faceId, sense, bounds, boundSenses, settings) {
        if (
            record.faceId !== faceId ||
            record.sense !== sense ||
            record.wires.length !== bounds.length ||
            !Object.is(record.scale, Number(settings.workingLengthScale ?? settings.lengthUnitScale) || 1) ||
            !Object.is(record.modelPrecision, settings.modelPrecision) ||
            !Object.is(record.repairPrecision, settings.repairPrecision) ||
            (settings.workingRepairPrecision != null &&
                !Object.is(record.workingPrecision, settings.workingRepairPrecision)) ||
            // Projection surface selection clears continuation state.
            // A neighboring owner's projector is never consulted for this cylinder.
            (settings.storedPcurveProjectionCache &&
                (!settings.storedPcurveProjectionSurface || settings.storedPcurveProjectionSurface === record.surface)) ||
            ValidatedCylinderFace.hasIndependentProjection(settings)
        ) {
            return false
        }
        // Every edge of the face asks this question. Once the topology is complete, its wires have to be compared only once.
        const isFinal = StepMeshingScope.hasCompleteTopology() && !settings.stepEdgeParameterCache
        if (isFinal && record.compared && ValidatedCylinderFace.#sameWires(record.compared, bounds, boundSenses)) {
            return record.compared.matches
        }
        const matches = ValidatedCylinderFace.#boundsStillMatch(record, bounds, boundSenses, settings)
        record.compared = isFinal ? { bounds, boundSenses, matches } : null
        return matches
    }

    /**
     * Tests whether the last comparison of a face had the same wires.
     * @param {{bounds: object[][], boundSenses: boolean[]}} compared Wires of the last comparison, as many as now.
     * @param {object[][]} bounds Source-order occurrence arrays.
     * @param {boolean[]} boundSenses Oriented wire senses.
     * @returns {boolean} Whether every wire has the same list of occurrences and the same direction.
     */
    static #sameWires(compared, bounds, boundSenses) {
        return bounds.every((edges, index) => edges === compared.bounds[index] && boundSenses[index] === compared.boundSenses[index])
    }

    /**
     * Compares every edge occurrence of a face with the state in which its pcurves were validated.
     * @param {object} record Validated face representations.
     * @param {object[][]} bounds Source-order occurrence arrays.
     * @param {boolean[]} boundSenses Oriented wire senses.
     * @param {object} settings Units, projection options and current STEP parameter state.
     * @returns {boolean} Whether the wires still consist of the same unchanged occurrences.
     */
    static #boundsStillMatch(record, bounds, boundSenses, settings) {
        for (let index = 0; index < bounds.length; index++) {
            const wire = record.wires[index]
            const edges = bounds[index]
            if (wire.sense !== boundSenses[index] || wire.edges.length !== edges.length) {
                return false
            }
            for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex++) {
                const edge = edges[edgeIndex]
                if (wire.edges[edgeIndex] !== edge || ValidatedCylinderFace.#hasSeparateProjection(edge)) {
                    return false
                }
                const saved = record.byOccurrence.get(edge)
                if (!ValidatedCylinderFace.#matchesOccurrence(saved, edge)) {
                    return false
                }
                // Without a stored range, a caller's preloaded vertex parameters have
                // priority over the ordinary STEP projection onto this B-spline.
                if (
                    saved.curve.type === 'bspline_curve' &&
                    !saved.range &&
                    settings.stepEdgeParameterCache &&
                    !ValidatedCylinderFace.#sameCoordinates(
                        saved.domain,
                        CylinderWirePcurveContext.resolveCylinderOwnerDomain(edge, saved.curve, settings)
                    )
                ) {
                    return false
                }
            }
        }
        return true
    }

    /**
     * Reads working coefficients before registering a face's actual polygon samples.
     * A subsequent shell assembly patch has copied or shifted its own occurrences.
     * @param {object} face Physical face.
     * @param {object} surface Current support descriptor.
     * @param {object} settings Working transfer and mesh settings.
     * @param {object} bound Actual published occurrence of the wire on this face.
     * @returns {Map<object, object>|null} Private read-only occurrence records.
     */
    static readValidatedWire(face, surface, settings, bound) {
        if (!face.wireOrientationHealed || !face.bounds.includes(bound)) {
            return null
        }
        return ValidatedCylinderFace.#readMatchingCylinderFace(face, surface, settings)?.byOccurrence ?? null
    }

    /**
     * Reads the raw working tolerance measured on the very same physical occurrence before bounds.
     * Shape bounding box calculation uses topological tolerance without regenerating the stored curve or running edge validation again.
     * @param {object} face Owner presented to shape bounding box calculation.
     * @param {object} surface Current support descriptor.
     * @param {object} settings Current transfer precision and units.
     * @param {object} edge Oriented occurrence being measured.
     * @returns {number|null} Stored working distance when the whole oriented wire still matches.
     */
    static readValidatedOwnerTolerance(face, surface, settings, edge) {
        return ValidatedCylinderFace.#readMatchingCylinderFace(face, surface, settings)?.workingTolerances?.get(edge) ?? null
    }

    /**
     * Checks all transferred inputs that can change the pcurve of any edge in this oriented face.
     * @param {object} face Transferred face or face occurrence being processed with `bounds`, `id`, `sameSense`.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @returns {null|{}|null} Value produced by the current matching cylinder face.
     */
    static #readMatchingCylinderFace(face, surface, settings) {
        const record = ValidatedCylinderFace.readFace(face, surface)
        if (!record || PcurveCache.isProjectionTracing() || hasCallbackSetting(settings)) {
            return null
        }
        const bounds = face.bounds.map((wire) => wire.edges)
        const senses = face.bounds.map((wire) => wire.sameSense !== false)
        return ValidatedCylinderFace.faceStillMatches(record, face.id, face.sameSense, bounds, senses, settings) ? record : null
    }

    /**
     * Distinguishes independently supplied and replacement pcurves from the generated face representation.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with pcurve, `transferredOwnerPcurve`, `composedCylinderPcurve`.
     * @returns {boolean} Whether the input meets the separate projection condition.
     */
    static #hasSeparateProjection(edge) {
        return Boolean(
            edge.pcurve || edge.transferredOwnerPcurve || edge.composedCylinderPcurve || edge.pcurveProjectionWorkingRange
        )
    }

    /**
     * Identifies projection overrides that require the caller's own pcurve construction.
     * A validated cylinder additionally checks the external wire cache. A generated cone's
     * meshing context always starts its own ordered endpoint list inside buildContext.
     * @param {object} settings Current transfer state, including projection intervals, endpoint hints and tolerances.
     * @returns {boolean} Whether the transfer supplies an independent representation or projection policy.
     */
    static hasIndependentProjection(settings) {
        return Boolean(
            settings.retainedPcurveEvaluations ||
            settings.transferredPcurveContextInvalidated ||
            settings.replaySharedEdgeReplacements ||
            settings.workingCurveDomain != null ||
            settings.endpointProjectionSeeds ||
            settings.endpointProjectionCache ||
            settings.surfaceProjectionResult ||
            settings.endpointProjectionUvs ||
            settings.endpointProjectionRecompute ||
            settings.projectionEndpointSamples ||
            settings.computedProjectionEndpointTolerances ||
            settings.workingParameterRange ||
            settings.workingModelPrecision != null ||
            settings.previousProjectionGap != null ||
            settings.trimmedDomain ||
            settings.startDerivative ||
            settings.endDerivative ||
            settings.reverseProjectionWalk ||
            settings.normalizeParameters ||
            settings.maxPrecision != null ||
            settings.forceProjectedCurveOnSurface
        )
    }

    /**
     * Compares working/source intervals and vertex coordinates, including signed zero.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {boolean} Whether the input meets the coordinates condition.
     */
    static #sameCoordinates(first, second) {
        if (!first || !second) {
            return first == null && second == null
        }
        if (first.length !== second.length) {
            return false
        }
        for (let index = 0; index < first.length; index++) {
            if (!Object.is(first[index], second[index])) {
                return false
            }
        }
        return true
    }
}

/**
 * Last pcurves of a cylinder face by the options of its request.
 * @type {WeakMap<object, {face: object, surface: object, context: object|null}>}
 */
const ownerContexts = new WeakMap()

/**
 * Builds the pcurves of all edges of a cylinder. The edges of one face ask for them one after the other with the same options.
 * @param {object} face Face whose wires determine the periods and the start of every projection.
 * @param {object} surface Source cylindrical support.
 * @param {object} options Transfer units and projection precision of the face.
 * @returns {object|null} Context of the face. It is kept only while nothing can change the wires any more: before that, a caller can
 *     replace a support, an edge or a pcurve between two edges.
 */
function resolveOwnerContext(face, surface, options) {
    if (!StepMeshingScope.hasCompleteTopology() || CylinderWirePcurveContext.isWireProjectionTracing()) {
        return CylinderWirePcurveContext.buildContext(face, surface, options)
    }
    let retained = ownerContexts.get(options)
    if (retained?.face !== face || retained.surface !== surface) {
        retained = { face, surface, context: CylinderWirePcurveContext.buildContext(face, surface, options) }
        ownerContexts.set(options, retained)
    }
    return retained.context
}

/**
 * Measures a cylinder's actual generated spline pcurve instead of a fresh nearest projection.
 * Edge validation retains the deviation of that stored representation. Evaluating a
 * newly projected point can differ by several ULPs and changes the shape-box gap.
 * @param {object} edge Source B-spline edge owner.
 * @param {object} surface Source cylindrical support.
 * @param {object} options Transfer units and projection precision.
 * @returns {number|null} Owner tolerance in document units, or another transfer path.
 */
export function resolveCylinderOwnerTolerance(edge, surface, options = {}) {
    const curve = AnalyticGeometry.describeCurve(edge?.curve)
    if (surface?.type !== 'cylinder' || curve?.type !== 'bspline_curve') {
        return null
    }
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const face = options.owningFace
    if (face) {
        const workingTolerance = ValidatedCylinderFace.readValidatedOwnerTolerance(face, surface, options, edge)
        if (workingTolerance !== null) {
            return workingTolerance / scale
        }
        const context = resolveOwnerContext(face, surface, options)
        const entry = context?.entries.find((candidate) =>
            candidate.edge === edge || StoredPcurveOwner.orientedEdgeOccurrencesMatch(candidate.edge, edge))
        if (entry) {
            const tolerance = measureSharedParameterPcurveTolerance(entry.workingCurve, context.workingSurface, entry.pcurve, {
                domain: entry.domain
            })
            return tolerance === null ? null : tolerance / scale
        }
    }
    const domain = resolveTrimmedCurveParameterRange(edge, curve, { ...options, lengthUnitScale: scale })
    const workingCurve = { ...curve, domain, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    const workingOptions = {
        ...options,
        lengthUnitScale: 1,
        modelPrecision: options.modelPrecision === undefined ? undefined : options.modelPrecision * scale,
        repairPrecision: options.repairPrecision === undefined ? undefined : options.repairPrecision * scale
    }
    const pcurve = PcurveApproximation.build(workingCurve, workingSurface, workingOptions)
    const tolerance = pcurve ? measureSharedParameterPcurveTolerance(workingCurve, workingSurface, pcurve, { domain }) : null
    return tolerance === null ? null : tolerance / scale
}

/**
 * Retains cylindrical wire repairs that change only the tolerance at an intersection.
 * Intersections take place in the stored 2D pcurves, while their error radii and
 * local chord deviations use the original 3D curves. These edge tolerances are
 * subsequently visible to planar owners in shape bounding box expansion, before meshing.
 * @param {object[]} faces Complete shared topology in transfer order. Updates the edge and vertex tolerances in place.
 * @param {object} settings Transfer length factor and model precision.
 * @param {((face: object, surface: object, options: object, context: object, tolerances: Map<object, number>|null) => void)|null} [retainFace=null]
 *     Receives the complete pcurve context and optional working tolerance map before measurement. The loop fills that map in place.
 * @returns {void}
 */
export function prepareCylinderAdjacentWireTolerances(faces, settings, retainFace = null) {
    const scale = Number(settings.lengthUnitScale) || 1
    const state = { scale, edgeToleranceById: new Map(), vertexToleranceById: new Map() }
    const vertices = new Map()
    const contexts = []
    for (const face of faces) {
        const surface = AnalyticGeometry.describeSurface(face.surface?.entity)
        if (surface?.type !== 'cylinder') {
            continue
        }
        const options = resolveFaceRepairSettings(face, settings)
        // An external observer can retain or mutate the supplied context. Only the private
        // validation pass takes ownership of the original projection coefficients.
        const transferred =
            retainFace === ValidatedCylinderFace.retainFace ? ValidatedCylinderFace.takeTransferredWire(face, surface, options) : null
        const context = transferred ?? CylinderWirePcurveContext.buildContext(face, surface, options)
        if (!context) {
            continue
        }
        // Shape bounding box calculation's later spline-owner query reads the physical shared edge topology tolerance from this pass.
        const workingTolerances = retainFace && context.entries.some((entry) => entry.workingCurve.type === 'bspline_curve') ? new Map() : null
        retainFace?.(face, surface, options, context, workingTolerances)
        contexts.push({ face, context, options })
        for (const entry of context.entries) {
            const edge = entry.edge
            const previousTolerance = state.edgeToleranceById.get(edge.id) ?? 1e-7 / scale
            const healedTolerance = edge.healedEdgeTolerance ?? 0
            const workingTolerance = measureSharedParameterPcurveTolerance(entry.workingCurve, context.workingSurface, entry.pcurve, {
                domain: entry.domain
            })
            if (workingTolerances && entry.workingCurve.type === 'bspline_curve' && workingTolerance !== null) {
                workingTolerances.set(edge, workingTolerance)
            }
            state.edgeToleranceById.set(edge.id, Math.max(previousTolerance, healedTolerance, (workingTolerance ?? 0) / scale))
            const ids = [edge.startVertexId, edge.endVertexId]
            const points = [edge.start, edge.end]
            const parameters = edge.curveMatchesEdgeOrientation === false ? entry.domain.toReversed() : entry.domain
            for (let endpoint = 0; endpoint < 2; endpoint++) {
                const id = ids[endpoint]
                if (!Number.isFinite(id)) {
                    continue
                }
                if (!vertices.has(id)) {
                    vertices.set(id, { id, point: points[endpoint].map((value) => value * scale), tolerance: 1e-7 })
                }
                const vertex = vertices.get(id)
                const parameter = parameters[endpoint]
                const point = CurveGeometry.evaluatePoint(entry.workingCurve, parameter)
                const uv = value2d(entry.pcurve, parameter)
                const projected = AnalyticGeometry.evaluateSurface(context.workingSurface, uv).position
                vertex.tolerance = Math.max(
                    vertex.tolerance,
                    1.000001 * distance(vertex.point, point),
                    1.000001 * distance(vertex.point, projected),
                    (edge.vertexTolerances?.[endpoint] ?? 0) * scale
                )
                if (globalThis.process?.env?.TRACE_CAD_WIRE_TOLERANCE_VERTEX === String(id)) {
                    console.error(
                        'TRACE_CYLINDER_VERTEX_TOLERANCE',
                        JSON.stringify({
                            faceId: face.id,
                            edgeId: edge.id,
                            vertexId: id,
                            point,
                            uv,
                            projected,
                            vertex: vertex.point,
                            tolerance: vertex.tolerance
                        })
                    )
                }
                state.vertexToleranceById.set(id, vertex.tolerance / scale)
            }
        }
    }
    for (const { face, context, options } of contexts) {
        const wires = face.bounds.map((bound) => {
            const entries = context.entries.filter((entry) => bound.edges.includes(entry.edge))
            const wire = entries.map((entry) => {
                const edge = entry.edge
                const pcurve = entry.pcurve
                const adaptor =
                    pcurve.type === 'bspline_curve'
                        ? {
                              ...pcurve,
                              /**
                               * Evaluates the retained pcurve adaptor.
                               * @param {number} parameter Parameter on the input curve, in its own parameterization.
                               * @returns {number[]} Value.
                               */
                              value(parameter) {
                                  return BsplineCurve.evaluateAdaptorPoint(pcurve, parameter, entry.domain).slice(0, 2)
                              },
                              /**
                               * Evaluates the intersector's first two UV derivatives.
                               * @param {number} parameter Parameter on the input curve, in its own parameterization.
                               * @returns {{ point: number[], d1: number[], d2: number[] }} Value.
                               */
                              derivatives(parameter) {
                                  const [point, d1, d2] = BsplineCurve.evaluateDerivatives(pcurve, parameter, 2, {
                                      adaptorBounds: entry.domain
                                  })
                                  return { point: point.slice(0, 2), d1: d1.slice(0, 2), d2: d2.slice(0, 2) }
                              }
                          }
                        : null
                return {
                    id: edge.id,
                    pcurve,
                    curve: adaptor,
                    range: entry.domain,
                    vertices: [vertices.get(edge.startVertexId), vertices.get(edge.endVertexId)],
                    reversed: edge.curveMatchesEdgeOrientation === false,
                    sharedParameter: edge.sharedParameter !== false,
                    /**
                     * Computes value2d for adjacent wire tolerances.
                     * @param {number} parameter Parameter on the input curve, in its own parameterization.
                     * @returns {number[]} UV coordinates at the requested curve parameter.
                     */
                    value2d: (parameter) => value2d(pcurve, parameter),
                    // Wire analysis and local deviation calculation read curve point evaluation,
                    // independently of the cached geometry evaluation used by intersections.
                    /**
                     * Computes value3d for adjacent wire tolerances.
                     * @param {number} parameter Parameter on the input curve, in its own parameterization.
                     * @returns {number[]} XYZ coordinates at the requested curve parameter.
                     */
                    value3d: (parameter) =>
                        entry.workingCurve.type === 'bspline_curve'
                            ? BsplineCurve.evaluateParametricPosition(entry.workingCurve, parameter)
                            : CurveGeometry.evaluatePoint(entry.workingCurve, parameter)
                }
            })
            return (face.sameSense !== false) !== (bound.sameSense !== false)
                ? wire.toReversed().map((edge) => ({ ...edge, reversed: !edge.reversed, vertices: edge.vertices.toReversed() }))
                : wire
        })
        if (wires.some((wire) => wire.some((edge) => edge.vertices.some((vertex) => !vertex)))) {
            continue
        }
        // Wire analysis compares twice the larger U/V surface resolution.
        const radius = context.workingSurface.radius
        AdjacentPlanarWireHealing.healPlanarAdjacentWireTolerances(wires, options, state, (tolerance) => {
            const ratio = radius > 1e-7 ? tolerance / (2 * radius) : 0
            const uResolution = ratio <= 1 ? 2 * InverseTrigonometry.asin(ratio) : 2 * Math.PI
            return 2 * Math.max(uResolution, tolerance)
        })
    }
    for (const face of faces) {
        for (const bound of face.bounds ?? []) {
            for (const edge of bound.edges ?? []) {
                const tolerance = state.edgeToleranceById.get(edge.id)
                if (tolerance > (edge.healedEdgeTolerance ?? 0)) {
                    edge.healedEdgeTolerance = tolerance
                }
                edge.vertexTolerances = [edge.startVertexId, edge.endVertexId].map((id, index) =>
                    Math.max(edge.vertexTolerances?.[index] ?? 0, state.vertexToleranceById.get(id) ?? 0)
                )
            }
        }
    }
}

/**
 * Evaluates a stored direct pcurve, independently of its polygon samples.
 * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @returns {number[]} UV coordinates at the requested curve parameter.
 */
function value2d(pcurve, parameter) {
    return pcurve.type === 'line'
        ? StraightPcurve.evaluateSurfaceCurve(pcurve, parameter, false)
        : BsplineCurve.evaluatePoint(pcurve, parameter).slice(0, 2)
}

/**
 * Computes 3D point's component-ordered distance.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {number[]} last Last sequence in the calculation.
 * @returns {number} Value.
 */
function distance(first, last) {
    const delta = first.map((value, axis) => value - last[axis])
    return Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2])
}
