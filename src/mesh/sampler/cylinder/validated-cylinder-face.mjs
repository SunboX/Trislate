import { CylinderWirePcurveContext } from './wire-pcurve-context.mjs'
import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { hasCallbackSetting } from '../sampling/callback-settings.mjs'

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
            CylinderWirePcurveContext.isWireProjectionTracing() ||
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
            CylinderWirePcurveContext.isWireProjectionTracing() ||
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
        if (!state || surface.type !== 'cylinder' || CylinderWirePcurveContext.isWireProjectionTracing()) {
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
        if (!record || CylinderWirePcurveContext.isWireProjectionTracing() || hasCallbackSetting(settings)) {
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
