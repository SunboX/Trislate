import { BsplineRailSampling } from '../rails/sampling-core.mjs'
import { RetainedOwnerPcurve } from '../../../../brep/pcurves/retained-owner-pcurve.mjs'
import { resolveBsplineSurfaceEvaluationContext } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { resolveBsplineSurfaceClosure } from '../../../../brep/surfaces/bspline/domain/surface-closure.mjs'
import { BsplineProjectionResolution } from '../../../../brep/surfaces/bspline/projection/surface-projection-resolution.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { WorkingUv } from '../../geometry/working-uv.mjs'
import {
    getRetainedRepairPrecision,
    agreesWithRetainedRepairPrecision,
    resolveFaceRepairSettings
} from '../../wires/face-topology-repair-precision.mjs'

/**
 * Carries the healed faces of one B-spline component from mesh repair's private topology copy to the original shape.
 *
 * Transfer runs wire repair once, before mesh boundary repair and the discretizer read the same
 * wires. Here both readers prepare their wires lazily: the checker on its private copy, the mesher on the
 * original. This class records the first run and hands its faces to the second one.
 *
 * Only components whose pcurves all come from shape transfer and whose wires need no intersection cut are recorded.
 * Their healing projects no curve and changes no shared edge range, so it depends neither on the projection walk
 * of a face nor on incidences that the private copy leaves out. The second run uses the record only after it has
 * compared every remaining input: the component, all owner and edge fields, the settings, the supplied edge
 * polygons, the transferred and the accumulated tolerances, the repair precision and the working provenance of
 * the vertices. Any difference leaves the ordinary replay in place.
 *
 * A surface adaptor keeps its last knot spans, so every evaluation inside an active evaluation context can change
 * the next one. A face that is being meshed is therefore never handed over. It is healed again on its own adaptor,
 * and the faces after it are handed over only if it cut no edge and left the tolerances of the recorded run. The
 * other faces have no active adaptor in either run: their evaluations locate each span afresh and leave nothing behind.
 */
export class HealedWireHandoff {
    /** @type {WeakMap<Map<number, object[]>, {owners: Map<number, object[]>, copies: {get: function(object): object|undefined}}>} */
    static #copies = new WeakMap()
    /** @type {WeakMap<Map<number, object[]>, Map<object, HealedWireHandoff>>} */
    static #records = new WeakMap()
    /**
     * Settings that name the two contexts. The healing reads the owner map through the compared component, and the
     * tolerances through the values compared per edge and vertex. It never reads the face tolerances, it always
     * disables amplification, and the parameter cache returns the same value that it would compute. Supplied edge
     * polygons are compared per edge.
     */
    static #CONTEXT_SETTINGS = new Set([
        'edgeOwnerSamplingInputs',
        'edgeToleranceById',
        'vertexToleranceById',
        'faceShapeToleranceById',
        'skipEdgeAmplification',
        'stepEdgeParameterCache',
        'directTrimmedBsplineBoundarySampling',
        'edgePointOverrides'
    ])
    /** Settings keyed by edge occurrences or wires. They cannot agree between a copy and its original. */
    static #OCCURRENCE_SETTINGS = ['computedDeferredLackingWires', 'retainedPcurveEvaluations']

    /** @type {import('./types.mjs').HandoffFace[]} */
    #faces
    #owners
    #privateOwners
    #settings
    #sampler
    /** @type {{transferred: import('./types.mjs').HandoffTolerances, initial: import('./types.mjs').HandoffTolerances}} */
    #edgeTolerances
    /** @type {{transferred: import('./types.mjs').HandoffTolerances, initial: import('./types.mjs').HandoffTolerances}} */
    #vertexTolerances

    /**
     * Starts a recording with the verified inputs of one healing run.
     * @param {import('./types.mjs').HandoffFace[]} faces Captured faces in shell transfer order.
     * @param {Map<number, object[]>} owners Incidences of the original shape.
     * @param {object} settings Settings of the recorded run.
     * @param {Function} sampler Pcurve sampler of the recorded run.
     * @param {{edgeToleranceById: Map<number, number>, vertexToleranceById: Map<number, number>}} state Initial tolerance state.
     */
    constructor(faces, owners, settings, sampler, state) {
        this.#faces = faces
        this.#owners = owners
        this.#privateOwners = settings.edgeOwnerSamplingInputs
        // The record outlives the private copy and must not keep its topology.
        this.#settings = {
            ...settings,
            edgeOwnerSamplingInputs: null,
            edgeToleranceById: null,
            vertexToleranceById: null,
            faceShapeToleranceById: null
        }
        this.#sampler = sampler
        const edgeIds = new Set()
        const vertexIds = new Set()
        for (const face of faces) {
            for (const { original } of face.occurrences) {
                edgeIds.add(original.id)
                vertexIds.add(original.startVertexId).add(original.endVertexId)
            }
        }
        this.#edgeTolerances = {
            transferred: HealedWireHandoff.#readTolerances(edgeIds, settings.edgeToleranceById),
            initial: HealedWireHandoff.#readTolerances(edgeIds, state.edgeToleranceById)
        }
        this.#vertexTolerances = {
            transferred: HealedWireHandoff.#readTolerances(vertexIds, settings.vertexToleranceById),
            initial: HealedWireHandoff.#readTolerances(vertexIds, state.vertexToleranceById)
        }
    }

    /**
     * Registers the private incidences that mesh repair made from an original shape.
     * @param {Map<number, object[]>} privateOwners Copied incidences, index for index with the originals.
     * @param {Map<number, object[]>} owners Incidences of the original shape.
     * @param {{get: function(object): object|undefined}} copies Copy of every original object that has one.
     * @returns {void}
     */
    static registerCopy(privateOwners, owners, copies) {
        HealedWireHandoff.#copies.set(privateOwners, { owners, copies })
    }

    /**
     * Starts recording when the component belongs to a registered private copy that still equals its original.
     * The mesher heals a component when it samples one of its faces, and heals that face itself, so a component
     * of one face has nothing to hand over.
     * @param {object[]} component Private owner records in shell transfer order.
     * @param {object} settings Settings of the healing run.
     * @param {Function} sampler The solver-owned pcurve sampler of the healing run.
     * @param {object} state Tolerance state after the transferred values were read.
     * @returns {HealedWireHandoff|null} Recording, or null when its result could not serve the original shape.
     */
    static open(component, settings, sampler, state) {
        const privateOwners = settings.edgeOwnerSamplingInputs
        const source = HealedWireHandoff.#copies.get(privateOwners)
        if (!source || component.length < 2 || HealedWireHandoff.#readsOccurrences(settings)) {
            return null
        }
        const faces = []
        for (const owner of component) {
            const face = HealedWireHandoff.#captureFace(owner, privateOwners, source, settings)
            if (!face) {
                return null
            }
            faces.push(face)
        }
        return new HealedWireHandoff(faces, source.owners, settings, sampler, state)
    }

    /**
     * Takes the recording of this original component when all inputs of its healing still agree.
     * Each recording serves one run, because a shape heals every component once.
     * @param {object[]} component Original owner records in shell transfer order.
     * @param {object} settings Settings of the healing run.
     * @param {Function} sampler The solver-owned pcurve sampler of the healing run.
     * @param {object} state Tolerance state after the transferred values were read.
     * @returns {HealedWireHandoff|null} Verified recording, or null when the component must be healed.
     */
    static take(component, settings, sampler, state) {
        const records = HealedWireHandoff.#records.get(settings.edgeOwnerSamplingInputs)
        const record = records?.get(component[0])
        if (!record) {
            return null
        }
        records.delete(component[0])
        return record.#agrees(component, settings, sampler, state) ? record : null
    }

    /**
     * Tests whether evaluations of a support leave no state behind in the current operation.
     * @param {object} owner Face owner record.
     * @returns {boolean} Whether no evaluation context of its surface is active.
     */
    static isUnobserved(owner) {
        return resolveBsplineSurfaceEvaluationContext(owner.surface) === null
    }

    /**
     * Checks the next face of the recorded run before it is healed.
     * @param {object} owner Private owner record.
     * @param {object} settings Settings of the face, which tell whether an earlier cut invalidated its transferred pcurves.
     * @returns {boolean} Whether its support has no active adaptor and every edge keeps its transferred 2D curve.
     */
    static canRecord(owner, settings) {
        return (
            HealedWireHandoff.isUnobserved(owner) &&
            HealedWireHandoff.#faceWires(owner).every((wire) =>
                wire.every((edge) => !edge.pcurve && RetainedOwnerPcurve.retainsOwnerPcurve(edge, settings, owner.surface))
            )
        )
    }

    /**
     * Records one healed face.
     * @param {number} faceIndex Index of the face in the component.
     * @param {{boundIndex: number, edges: object[]}[]} records Healed private wires of the face in processing order.
     * @param {Map<object[], object>} wires Healed wire by private edge array.
     * @param {{ranges: Map<number, number[]>}[]} repairs Intersection repairs of those wires.
     * @param {object} state Tolerance state after this face.
     * @returns {boolean} Whether the recording is still complete. A rejected wire, a shared cut, an edge without 2D curve
     * or a vertex with working provenance ends it.
     */
    record(faceIndex, records, wires, repairs, state) {
        const face = this.#faces[faceIndex]
        if (records.length !== face.copy.faceBoundEdges.length || HealedWireHandoff.#hasCut(repairs)) {
            return false
        }
        const edges = new Map()
        const points = new Map()
        const privateWires = HealedWireHandoff.#faceWires(face.copy)
        for (let wire = 0; wire < privateWires.length; wire += 1) {
            for (let index = 0; index < privateWires[wire].length; index += 1) {
                const copy = privateWires[wire][index]
                const original = face.wires[wire].edges[index]
                if (WorkingPoint.isRetained(copy.start) || WorkingPoint.isRetained(copy.end)) {
                    return false
                }
                edges.set(copy, original)
                points.set(copy.start, original.start)
                points.set(copy.end, original.end)
                const uvs = BsplineRailSampling.readProjectionContinuation(copy, this.#privateOwners)
                if (uvs) {
                    face.projections.push({ edge: original, uvs })
                }
            }
        }
        for (const { boundIndex, edges: source } of records) {
            const wire = HealedWireHandoff.#transferWire(wires.get(source), face.original, edges, points)
            if (!wire) {
                return false
            }
            face.healed.push({ source: face.wires[boundIndex].array, wire })
        }
        face.precision = getRetainedRepairPrecision(face.copy)
        face.copy = null
        face.outcome = HealedWireHandoff.#readOutcome(face, state)
        return true
    }

    /**
     * Offers the complete recording to the original shape.
     * @returns {void}
     */
    close() {
        this.#privateOwners = null
        let records = HealedWireHandoff.#records.get(this.#owners)
        if (!records) {
            HealedWireHandoff.#records.set(this.#owners, (records = new Map()))
        }
        records.set(this.#faces[0].original, this)
    }

    /**
     * Applies the recorded side effects of one face to the original shape, in the order of the healing run.
     * @param {number} faceIndex Index of the face in the component.
     * @param {object} settings Settings of the original shape.
     * @param {object} state Tolerance state of the original shape.
     * @returns {{source: object[], wire: object}[]} Healed wires in processing order, owned by the caller.
     */
    deliver(faceIndex, settings, state) {
        const face = this.#faces[faceIndex]
        const faceSettings = resolveFaceRepairSettings(face.original, settings)
        for (const { edge, uvs } of face.projections) {
            BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, faceSettings, uvs, face.original.surface)
        }
        HealedWireHandoff.#writeTolerances(face.outcome.edges, state.edgeToleranceById)
        HealedWireHandoff.#writeTolerances(face.outcome.vertices, state.vertexToleranceById)
        return face.healed
    }

    /**
     * Tests whether healing a face on the original shape changed the shared topology like the recorded run.
     * The following faces read nothing else of it.
     * @param {number} faceIndex Index of the face in the component.
     * @param {{ranges: Map<number, number[]>}[]} repairs Intersection repairs of its wires.
     * @param {object} state Tolerance state after this face.
     * @returns {boolean} Whether the recorded result of the following faces still holds.
     */
    confirms(faceIndex, repairs, state) {
        const recorded = this.#faces[faceIndex].outcome
        return (
            !HealedWireHandoff.#hasCut(repairs) &&
            HealedWireHandoff.#sameTolerances(recorded.edges, state.edgeToleranceById) &&
            HealedWireHandoff.#sameTolerances(recorded.vertices, state.vertexToleranceById)
        )
    }

    /**
     * Compares every input of the healing with the recorded run.
     * @param {object[]} component Original owner records in shell transfer order.
     * @param {object} settings Settings of the current run.
     * @param {Function} sampler Pcurve sampler of the current run.
     * @param {object} state Tolerance state of the current run.
     * @returns {boolean} Whether the recorded result is the result of this run.
     */
    #agrees(component, settings, sampler, state) {
        return (
            sampler === this.#sampler &&
            component.length === this.#faces.length &&
            !HealedWireHandoff.#readsOccurrences(settings) &&
            HealedWireHandoff.#sameSettings(this.#settings, settings) &&
            HealedWireHandoff.#sameTolerances(this.#edgeTolerances.transferred, settings.edgeToleranceById) &&
            HealedWireHandoff.#sameTolerances(this.#edgeTolerances.initial, state.edgeToleranceById) &&
            HealedWireHandoff.#sameTolerances(this.#vertexTolerances.transferred, settings.vertexToleranceById) &&
            HealedWireHandoff.#sameTolerances(this.#vertexTolerances.initial, state.vertexToleranceById) &&
            this.#faces.every((face, index) => face.original === component[index] && HealedWireHandoff.#isUnchanged(face, settings))
        )
    }

    /**
     * Pairs one private owner record with its original and captures the original's fields.
     * @param {object} copy Private owner record.
     * @param {Map<number, object[]>} privateOwners Copied incidences.
     * @param {{owners: Map<number, object[]>, copies: {get: function(object): object|undefined}}} source Original incidences and copies.
     * @param {object} settings Settings of the healing run.
     * @returns {import('./types.mjs').HandoffFace|null} Captured face, or null when the copy differs from its original.
     */
    static #captureFace(copy, privateOwners, { owners, copies }, settings) {
        const shared = copy.faceBoundEdges.flat().find((edge) => privateOwners.get(edge.id)?.includes(copy))?.id
        const original = owners.get(shared)?.[privateOwners.get(shared)?.indexOf(copy)]
        if (!original || !HealedWireHandoff.#isCopy(original, copy, copies)) {
            return null
        }
        const originalWires = HealedWireHandoff.#faceWires(original)
        const privateWires = HealedWireHandoff.#faceWires(copy)
        if (originalWires.length !== privateWires.length) {
            return null
        }
        const occurrences = []
        for (let wire = 0; wire < privateWires.length; wire += 1) {
            if (originalWires[wire].length !== privateWires[wire].length) {
                return null
            }
            for (let index = 0; index < privateWires[wire].length; index += 1) {
                const edge = originalWires[wire][index]
                const privateEdge = privateWires[wire][index]
                if (
                    !HealedWireHandoff.#isCopy(edge, privateEdge, copies) ||
                    HealedWireHandoff.#hasSeamCandidate(owners.get(edge.id), settings) ||
                    WorkingPoint.isRetained(privateEdge.start) ||
                    WorkingPoint.isRetained(privateEdge.end)
                ) {
                    return null
                }
                occurrences.push({ original: edge, fields: { ...edge }, polygon: settings.edgePointOverrides?.get(edge.id) })
            }
        }
        return {
            original,
            fields: { ...original },
            copy,
            wires: originalWires.map((array) => ({ array, edges: array.slice() })),
            occurrences,
            precision: undefined,
            outcome: null,
            projections: [],
            healed: []
        }
    }

    /**
     * Tests whether sampling an edge could compose the missing seam of an incident two-wire B-spline face, or could
     * change the adaptor of that face while looking for the seam. Such an edge stays outside the recorded components.
     * The closure test of missing seam repair probes the adaptor of a rational support only. A polynomial
     * support is tested on its own descriptor and must not be closed. Closure only becomes less likely with a smaller
     * precision, and the automatic correction never enlarges it, so a loose bound excludes the repair safely.
     * @param {object[]|undefined} incidences Original owner records of the edge.
     * @param {object} settings Settings of the healing run.
     * @returns {boolean} Whether `resolveBsplineSharedSeamCuts` could find a cut or leave a trace.
     */
    static #hasSeamCandidate(incidences, settings) {
        return (incidences ?? []).some((owner) => {
            if (owner.surface?.type !== 'bspline_surface' || owner.faceBoundCount !== 2) {
                return false
            }
            const { surface } = owner
            if ([0, 1].some((axis) => BsplineProjectionResolution.isSurfaceAxisRational(surface, axis))) {
                return true
            }
            const scale = Number(settings.lengthUnitScale) || 1
            const precision =
                2 *
                Math.max(
                    Number(owner.representationPrecision) || 1e-3 / scale,
                    Number(settings.modelPrecision) || 0,
                    Number(settings.repairPrecision) || 0,
                    (Number(settings.workingRepairPrecision) || 0) / scale,
                    (Number(settings.workingBaseRepairPrecision) || 0) / scale
                )
            return [0, 1].some((axis) => resolveBsplineSurfaceClosure(surface, axis, precision, 1e-7 / scale).closed)
        })
    }

    /**
     * Lists the edge arrays that the healing of one face reads.
     * @param {object} owner Face owner record with `faceBoundEdges` and optional `facePcurveTransferBoundEdges`.
     * @returns {object[][]} Healed wires in wire order, followed by the differing wires that only supply pcurves.
     */
    static #faceWires(owner) {
        const healed = owner.faceBoundEdges
        const transfer = owner.facePcurveTransferBoundEdges
        return transfer ? [...healed, ...transfer.filter((wire, index) => wire && wire !== healed[index])] : healed
    }

    /**
     * Tests whether a record still holds exactly the copied fields of its original.
     * @param {object} original Owner or edge record of the original shape.
     * @param {object} copy Private counterpart.
     * @param {{get: function(object): object|undefined}} copies Copy of every original object that has one.
     * @returns {boolean} Whether each field is the same value or the registered copy of it.
     */
    static #isCopy(original, copy, copies) {
        for (const key in original) {
            const value = original[key]
            const copied = copy[key]
            if (!Object.is(value, copied) && (value === null || typeof value !== 'object' || copies.get(value) !== copied)) {
                return false
            }
        }
        return HealedWireHandoff.#countFields(original) === HealedWireHandoff.#countFields(copy)
    }

    /**
     * Tests whether an original face still has its captured fields, wires, edges and derived state.
     * @param {import('./types.mjs').HandoffFace} face Captured face.
     * @param {object} settings Settings of the current run.
     * @returns {boolean} Whether healing this face would read the recorded inputs.
     */
    static #isUnchanged(face, settings) {
        const wires = HealedWireHandoff.#faceWires(face.original)
        return (
            HealedWireHandoff.#hasFields(face.original, face.fields) &&
            agreesWithRetainedRepairPrecision(face.original, face.precision) &&
            wires.length === face.wires.length &&
            face.wires.every(
                ({ array, edges }, index) =>
                    wires[index] === array && array.length === edges.length && edges.every((edge, member) => array[member] === edge)
            ) &&
            face.occurrences.every(
                ({ original, fields, polygon }) =>
                    HealedWireHandoff.#hasFields(original, fields) &&
                    settings.edgePointOverrides?.get(original.id) === polygon &&
                    // The private arrays carry no working provenance. Readers then scale the source coordinates.
                    WorkingPoint.readsAsScaled(original.start) &&
                    WorkingPoint.readsAsScaled(original.end)
            )
        )
    }

    /**
     * Compares the current fields of a record with an earlier shallow copy.
     * @param {object} record Current record.
     * @param {object} fields Captured fields.
     * @returns {boolean} Whether both have the same keys and identical values.
     */
    static #hasFields(record, fields) {
        for (const key in fields) {
            if (!Object.is(record[key], fields[key])) {
                return false
            }
        }
        return HealedWireHandoff.#countFields(record) === HealedWireHandoff.#countFields(fields)
    }

    /**
     * Counts the enumerable fields of a transferred record without building a key list.
     * @param {object} record Owner or edge record.
     * @returns {number} Field count.
     */
    static #countFields(record) {
        let count = 0
        for (const key in record) {
            count += key === undefined ? 0 : 1
        }
        return count
    }

    /**
     * Tests for settings whose entries are keyed by edge occurrences or wires.
     * @param {object} settings Settings of a healing run.
     * @returns {boolean} Whether such a table is present.
     */
    static #readsOccurrences(settings) {
        return HealedWireHandoff.#OCCURRENCE_SETTINGS.some((key) => settings[key] !== undefined && settings[key] !== null)
    }

    /**
     * Compares the settings of two runs apart from those that only name their context.
     * @param {object} recorded Settings captured from the recorded run.
     * @param {object} current Settings of the current run.
     * @returns {boolean} Whether every other setting is identical.
     */
    static #sameSettings(recorded, current) {
        for (const record of [recorded, current]) {
            for (const key in record) {
                if (!Object.is(recorded[key], current[key]) && !HealedWireHandoff.#CONTEXT_SETTINGS.has(key)) {
                    return false
                }
            }
        }
        // The line sampler only tests this switch for truth.
        return Boolean(recorded.directTrimmedBsplineBoundarySampling) === Boolean(current.directTrimmedBsplineBoundarySampling)
    }

    /**
     * Tests whether the intersection repairs of a face changed a shared edge range.
     * @param {{ranges: Map<number, number[]>}[]} repairs Intersection repairs of its wires.
     * @returns {boolean} Whether an edge was cut.
     */
    static #hasCut(repairs) {
        return repairs.some((repair) => repair.ranges.size > 0)
    }

    /**
     * Reads the shared topology values that healing one face can change.
     * Healing raises only tolerances of the face's own edges and vertices, of the degenerated edges that it inserts
     * and of the identities in the wire's retained wire gap repair tolerances.
     * @param {import('./types.mjs').HandoffFace} face Face with its healed wires.
     * @param {object} state Tolerance state after this face.
     * @returns {import('./types.mjs').HandoffOutcome} Tolerances of those identities.
     */
    static #readOutcome(face, state) {
        const edgeIds = new Set()
        const vertexIds = new Set()
        for (const { wire } of face.healed) {
            for (const edge of wire.edges) {
                edgeIds.add(edge.id)
                vertexIds.add(edge.startVertexId).add(edge.endVertexId)
            }
        }
        for (const lacking of face.original.faceBoundLackingTolerances ?? []) {
            for (const id of lacking?.edgeToleranceById?.keys() ?? []) {
                edgeIds.add(id)
            }
            for (const id of lacking?.vertexToleranceById?.keys() ?? []) {
                vertexIds.add(id)
            }
        }
        return {
            edges: HealedWireHandoff.#readTolerances(edgeIds, state.edgeToleranceById),
            vertices: HealedWireHandoff.#readTolerances(vertexIds, state.vertexToleranceById)
        }
    }

    /**
     * Reads the tolerances of a set of identities.
     * @param {Set<number>} ids Edge or vertex identities.
     * @param {Map<number, number>|undefined} tolerances Tolerance by identity.
     * @returns {import('./types.mjs').HandoffTolerances} Independent values.
     */
    static #readTolerances(ids, tolerances) {
        const list = [...ids]
        return { ids: list, values: list.map((id) => tolerances?.get(id)) }
    }

    /**
     * Compares current tolerances with recorded ones.
     * @param {import('./types.mjs').HandoffTolerances} recorded Recorded values.
     * @param {Map<number, number>|undefined} tolerances Current tolerance by identity.
     * @returns {boolean} Whether every recorded identity has the same value.
     */
    static #sameTolerances({ ids, values }, tolerances) {
        for (let index = 0; index < ids.length; index += 1) {
            if (!Object.is(tolerances?.get(ids[index]), values[index])) {
                return false
            }
        }
        return true
    }

    /**
     * Replaces tolerances with recorded ones. Healing only raises them, so no value can decrease.
     * @param {import('./types.mjs').HandoffTolerances} recorded Recorded values.
     * @param {Map<number, number>} tolerances Receives each recorded value.
     * @returns {void}
     */
    static #writeTolerances({ ids, values }, tolerances) {
        for (let index = 0; index < ids.length; index += 1) {
            if (values[index] !== undefined) {
                tolerances.set(ids[index], values[index])
            }
        }
    }

    /**
     * Rewrites one healed wire with the original occurrences and independent samples.
     * Both shapes can share the pcurves because healing leaves them complete and immutable.
     * @param {object} wire Healed private wire.
     * @param {object} owner Original face owner record.
     * @param {Map<object, object>} edges Original occurrence by private occurrence.
     * @param {Map<number[], number[]>} points Original vertex array by private vertex array; receives the copies of other points.
     * @returns {object|null} Wire with its own records, or null when an edge has no 2D curve.
     */
    static #transferWire(wire, owner, edges, points) {
        /**
         * Resolves the counterpart of one private position and keeps aliases between samples and edges.
         * @param {number[]} point Private position.
         * @returns {number[]} Original vertex array, or one independent copy per private array.
         */
        const transferPoint = (point) => {
            let copy = points.get(point)
            if (!copy) {
                copy = WorkingPoint.copy(point, point.slice())
                points.set(point, copy)
            }
            return copy
        }
        const finalEdges = []
        const chains = []
        for (let index = 0; index < wire.edges.length; index += 1) {
            const edge = wire.edges[index]
            const chain = wire.chains[index]
            const original = edges.get(edge)
            if (!chain || !(edge.degenerated || (original && chain[0].pcurve))) {
                return null
            }
            finalEdges.push(original ?? { ...edge, start: transferPoint(edge.start), end: transferPoint(edge.end) })
            // The original shape evaluates every 2D curve again at the nodes of its own polygon. Only the samples of
            // degenerated edges stay, so those get private coordinates.
            chains.push(
                chain.map((sample) =>
                    edge.degenerated
                        ? { ...sample, position: transferPoint(sample.position), uv: WorkingUv.clone(sample.uv) }
                        : { ...sample, position: points.get(sample.position) ?? sample.position }
                )
            )
        }
        // Amplification is disabled while wires are healed, so the copied polygon states of the edges are all empty.
        return { ...wire, owner, edges: finalEdges, chains, meshEdgePolygonStates: undefined }
    }
}
