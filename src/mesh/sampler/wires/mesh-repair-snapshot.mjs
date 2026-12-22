import { RetainedOwnerPcurve } from '../../../brep/pcurves/retained-owner-pcurve.mjs'
import { WireHealingTolerances } from './mesh-repair-tolerance-map.mjs'
import { StepGeometryScope } from '../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { HealedWireHandoff } from '../bspline/wires/healed-wire-handoff.mjs'
import { hasLinkedStepArguments } from '../../../step/linked-entity-ownership.mjs'
import { NumberRows } from '../../../runtime/number-rows.mjs'

/** Incidence fields that list one scalar fact per wire of the face. The mesher writes them once and then only reads them. */
const SCALAR_WIRE_FACTS = new Set([
    'faceBoundFirstTransferWireShifted',
    'faceBoundLoopIds',
    'faceBoundTransferSenses',
    'faceBoundEdgeCounts',
    'faceBoundLocalWireOrientations',
    'faceBoundSameSenses'
])

/**
 * Checks one transferred component inside its synchronous meshing operation. Mesh repair changes
 * mesh polygons; the source topology tolerances remain readable while its private lazy topology repair replay runs.
 * The returned records contain polygons and failure flags. The temporary tolerance maps stay inside this pass.
 * Immutable geometric construction handles stay shared. Surface evaluator identities, topology fields, tolerance maps and pcurves
 * are private copies, so discovering wire intersections cannot change boundary representation edge ranges.
 * @param {Map} component Supported connected face records.
 * @param {Map} owners Face incidences of this shape.
 * @param {object} settings Working units, shape tolerance maps and sampling budget.
 * @param {object|null} privateInput Active serial import lifetime.
 * @param {Function} inspect Internal synchronous mesh repair replay.
 * @param {boolean} [ownedWires=false] Whether the mesher supplied its own finished incidence records.
 * @returns {Map} Retained polygons and failure status by original edge and face identity.
 */
export function inspectMeshRepairComponent(component, owners, settings, privateInput, inspect, ownedWires = false) {
    const copies = StepMeshingScope.isPrivateStepGeometryInputActive(privateInput)
        ? WireHealingTolerances.createHealerToleranceCopies(settings, owners)
        : new Map()
    const snapshot = copyMeshRepairSnapshot(component, owners, settings, privateInput, copies, ownedWires)
    const result = inspect(snapshot.faces, snapshot.owners, snapshot.settings)
    for (const [original, copied] of snapshot.failureIdentities) {
        result.set(original, result.get(copied))
    }
    return result
}

/**
 * Copies a component and its incident owners into one alias-preserving topology graph.
 * @param {Map<object[], object>} component Supported connected face records by first wire.
 * @param {Map<number, object[]>} owners Edge incidences of this shape in shape-processing order.
 * @param {object} settings Meshing settings with `edgeToleranceById`, `vertexToleranceById` and `faceShapeToleranceById`.
 * @param {object|null} privateInput Lifetime of the serial import owning the source geometry, or null.
 * @param {Map<object, object>} copies Snapshot identity table, possibly seeded with tolerance map forks; receives every copy.
 * @param {boolean} [ownedWires=false] Whether the mesher supplied its own finished incidence records, so that each face wire is seeded once.
 * @returns {{faces: Map<object[], object>, owners: Map<number, object[]>, failureIdentities: Array<[object[], object[]]>, settings: object}}
 * Private faces and incidences, original and private failure identity per face, and checker settings that read them.
 */
function copyMeshRepairSnapshot(component, owners, settings, privateInput, copies, ownedWires = false) {
    const related = collectTransferredOwners(component, owners)
    const privateGeometry = StepMeshingScope.isPrivateStepGeometryInputActive(privateInput)
    // Each mesh face owns its wires once. Every incident edge refers back to
    // those same arrays and their immutable STEP curves during the private check.
    const visitedWires =
        ownedWires && privateGeometry && WireHealingTolerances.observeFaceTolerancePublication(owners, settings)
            ? new WeakSet()
            : null
    seedSharedGeometry(related, copies, privateGeometry, visitedWires)
    const faces = visitedWires ? copyTransferredFaces(component, copies) : cloneTopology(component, copies)
    const privateOwners = visitedWires ? copyTransferredIncidences(related, copies) : cloneTopology(related, copies)
    if (privateGeometry) {
        HealedWireHandoff.registerCopy(privateOwners, owners, copies)
    }
    const copiedFaces = [...faces.values()]
    const failureIdentities = [...component.keys()].map((original, index) => [original, copiedFaces[index].faceBoundEdges[0]])
    return {
        faces,
        owners: privateOwners,
        failureIdentities,
        settings: {
            ...settings,
            edgeOwnerSamplingInputs: privateOwners,
            edgeToleranceById: cloneTopology(settings.edgeToleranceById, copies),
            vertexToleranceById: cloneTopology(settings.vertexToleranceById, copies),
            faceShapeToleranceById: cloneTopology(settings.faceShapeToleranceById, copies),
            skipEdgeAmplification: true
        }
    }
}

/**
 * Registers the geometry that the private check shares with the transferred shape, before any topology
 * is copied. Kept out of `copyMeshRepairSnapshot` so that its loops do not compile that function on
 * stack replacement, which deoptimizes at the result literal on every later snapshot.
 * @param {Map<number, object[]>} related Checker incidences by edge identity, from `collectTransferredOwners`.
 * @param {Map<object, object>} copies Snapshot identity table; receives surface evaluator copies and
 * identity entries for curves, supplied STEP pcurves and retained pcurve snapshots.
 * @param {boolean} privateGeometry Whether the serial import owning the source geometry is active.
 * @param {WeakSet<object[]>|null} visitedWires Face wires already visited, or null to visit every incidence.
 * @returns {void}
 */
function seedSharedGeometry(related, copies, privateGeometry, visitedWires) {
    for (const records of related.values()) {
        for (const owner of records) {
            if (owner.surface && !copies.has(owner.surface)) {
                copies.set(owner.surface, StepGeometryScope.copyForIndependentEvaluation(owner.surface))
            }
            for (const bound of owner.faceBoundEdges ?? [owner.boundEdges]) {
                if (visitedWires && Array.isArray(bound)) {
                    if (visitedWires.has(bound)) {
                        continue
                    }
                    visitedWires.add(bound)
                }
                seedEdgeGeometry(bound, copies, privateGeometry)
            }
        }
    }
}

/**
 * Registers the shared geometry of one wire.
 * @param {object[]|null|undefined} bound Edge occurrences of one face wire; absent wires register nothing.
 * @param {Map<object, object>} copies Snapshot identity table, see `seedSharedGeometry`.
 * @param {boolean} privateGeometry Whether the serial import owning the source geometry is active.
 * @returns {void}
 */
function seedEdgeGeometry(bound, copies, privateGeometry) {
    for (const edge of bound ?? []) {
        if (edge.curve) {
            copies.set(edge.curve, edge.curve)
        }
        const retainedCurve = edge.transferredOwnerPcurve?.sourceCurve
        if (retainedCurve) {
            copies.set(retainedCurve, retainedCurve)
        }
        if (privateGeometry) {
            // Mesh repair retessellates the same geometric representations. A supplied PCURVE
            // references its entire linked STEP support, just as the edge references its 3D curve.
            // Generated pcurves are stored as snapshots and copied when retrieved by an owner.
            const supplied = edge.pcurve
            if (hasLinkedStepArguments(supplied?.curve?.linkedArgs)) {
                copies.set(supplied.curve, supplied.curve)
            }
            if (hasLinkedStepArguments(supplied?.sourceEntity?.linkedArgs)) {
                copies.set(supplied.sourceEntity, supplied.sourceEntity)
            }
            const retained = edge.transferredOwnerPcurve
            if (RetainedOwnerPcurve.isTransferredOwnerPcurveSnapshot(retained)) {
                copies.set(retained, retained)
            }
        }
    }
}

/**
 * Includes the shape history used to reconstruct the physical edges of this checker.
 * Missing seam repair reads both periodic wires after topology replacement has applied
 * earlier owners' edge replacements. A cut on the opposite wire can change the seam
 * and therefore the child polygon shared with the checked face.
 * @param {Map} component Faces inspected by mesh repair, each with its transferred bound edges.
 * @param {Map} owners Edge occurrences in shape-processing order.
 * @returns {Map} Checker incidences and the earlier incidences needed for periodic wire projection.
 */
function collectTransferredOwners(component, owners) {
    const ids = new Set([...component.values()].flatMap((face) => face.faceBoundEdges.flat().map((edge) => edge.id)))
    const related = new Map([...ids].map((id) => [id, owners.get(id) ?? []]))
    const pending = [...related.values()].flat()
    const visited = new Set()
    for (const face of pending) {
        const bounds = face.faceBoundEdges
        if (!['cylinder', 'cone'].includes(face.surface?.type) || !(bounds?.length >= 2) || visited.has(bounds)) {
            continue
        }
        visited.add(bounds)
        for (const wire of bounds) {
            for (const edge of wire) {
                if (!['CIRCLE', 'ELLIPSE', 'B_SPLINE_CURVE_WITH_KNOTS'].includes(edge.curveType)) {
                    continue
                }
                const records = owners.get(edge.id) ?? []
                const current = records.findIndex((owner) => owner.faceBoundEdges === bounds)
                const retained = related.get(edge.id)?.length ?? 0
                if (current < 1 || retained > current) {
                    continue
                }
                related.set(edge.id, records.slice(0, current + 1))
                pending.push(...records.slice(retained, current))
            }
        }
    }
    return related
}

/**
 * Reports whether a record with the `Object.prototype` receiver can be copied by object spread plus
 * rewriting its own fields with the exact result of the descriptor-by-descriptor copy in `cloneTopology`:
 * every own key must be a writable, enumerable and configurable data property. Spread defines own data
 * properties (CreateDataProperty) and the later assignment only replaces such an existing own property, so
 * neither step reaches an inherited setter or `__proto__`. Reads descriptors only; no getter runs.
 * @param {object} value Source record whose prototype is `Object.prototype`.
 * @param {(string|symbol)[]} keys Result of `Reflect.ownKeys(value)`.
 * @returns {boolean} True when spread and assignment reproduce every own property descriptor of `value`.
 */
function isOrdinaryRecord(value, keys) {
    for (const key of keys) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key)
        if (!('value' in descriptor) || !descriptor.writable || !descriptor.configurable || !descriptor.enumerable) {
            return false
        }
    }
    return true
}

/**
 * Reports whether every element of a dense array with the `Array.prototype` receiver is a writable,
 * enumerable and configurable data property, and whether its `length` is writable. `slice()` and index
 * assignment then reproduce what the descriptor-by-descriptor copy defines. Reads descriptors only.
 * @param {unknown[]} value Source array whose own keys are its indices and `length`.
 * @returns {boolean} True when `cloneDenseArray` computes every own property of `value`.
 */
function isOrdinaryDenseArray(value) {
    for (let index = 0; index < value.length; index += 1) {
        // ToPropertyKey turns the index into the same key as String(index). A data descriptor
        // always has `writable`; an accessor descriptor never does, so it is rejected here.
        const descriptor = Object.getOwnPropertyDescriptor(value, index)
        if (descriptor === undefined || !descriptor.writable || !descriptor.enumerable || !descriptor.configurable) {
            return false
        }
    }
    return Object.getOwnPropertyDescriptor(value, 'length').writable
}

/**
 * Copies the checked faces of a component, whose records the mesher created from its own incidence table.
 * @param {Map<object[], object>} component Face records by first wire.
 * @param {Map<object, object>} copies Snapshot identity table, see `cloneTopology`.
 * @returns {Map<object[], object>} Private face records by private first wire, in the same order.
 */
function copyTransferredFaces(component, copies) {
    const faces = new Map()
    copies.set(component, faces)
    for (const [wire, face] of component) {
        faces.set(copyTransferredWire(wire, copies), copyTransferredOwner(face, copies))
    }
    return faces
}

/**
 * Copies the mesher's own edge incidences, in the same edge and owner order as `cloneTopology`.
 * @param {Map<number, object[]>} related Checker incidences by edge identity.
 * @param {Map<object, object>} copies Snapshot identity table, see `cloneTopology`.
 * @returns {Map<number, object[]>} Private incidences.
 */
function copyTransferredIncidences(related, copies) {
    const owners = new Map()
    copies.set(related, owners)
    for (const [edgeId, records] of related) {
        let copied = copies.get(records)
        if (copied === undefined) {
            copied = []
            copies.set(records, copied)
            for (const record of records) {
                copied.push(copyTransferredOwner(record, copies))
            }
        }
        owners.set(edgeId, copied)
    }
    return owners
}

/**
 * Copies one incidence record built by `EdgePointAccess.buildEdgeOwnerSamplingInputs`.
 * Such a record is an object literal, so spread computes every field without reading descriptors. Its
 * topology fields lead to wires and edges. The scalar facts per wire are shared: the mesher only reads
 * them, like mesh face's wire records. Any other object keeps the general copy.
 * @param {object} owner Incidence or component face record of the private import.
 * @param {Map<object, object>} copies Snapshot identity table, see `cloneTopology`.
 * @returns {object} Registered private record.
 */
function copyTransferredOwner(owner, copies) {
    const known = copies.get(owner)
    if (known !== undefined) {
        return known
    }
    const copy = { ...owner }
    copies.set(owner, copy)
    for (const field in copy) {
        const value = copy[field]
        if (value === null || typeof value !== 'object' || SCALAR_WIRE_FACTS.has(field)) {
            continue
        }
        if (field === 'edge') {
            copy.edge = copyTransferredEdge(value, copies)
        } else if (field === 'boundEdges') {
            copy.boundEdges = copyTransferredWire(value, copies)
        } else if (field === 'faceBoundEdges' || field === 'facePcurveTransferBoundEdges') {
            copy[field] = copyWireList(value, copies, copyTransferredWire)
        } else if (field === 'faceBoundLackingTolerances') {
            copy[field] = copyWireList(value, copies, copyLackingTolerances)
        } else if (field === 'faceBoundPeriodicConicalApices' || field === 'faceBoundVertices') {
            copy[field] = copyWireList(value, copies, cloneTopology)
        } else {
            copy[field] = cloneTopology(value, copies)
        }
    }
    return copy
}

/**
 * Copies the tolerances that one wire had before wire gap repair. The healer pass can replace the maps, while the
 * captured pcurve values are immutable and stay shared.
 * @param {object|null|undefined} state Wire-stage tolerance record with optional captured pcurves.
 * @param {Map<object, object>} copies Snapshot identity table, see `cloneTopology`.
 * @returns {object|null|undefined} Registered private record, or the missing value itself.
 */
function copyLackingTolerances(state, copies) {
    if (state?.pcurves) {
        copies.set(state.pcurves, state.pcurves)
    }
    return cloneTopology(state, copies)
}

/**
 * Copies one array with an entry per wire of the face, as the mesher's incidence table builds it.
 * @param {unknown[]} list Wires, tolerance states, apex repairs or singular vertices by wire index.
 * @param {Map<object, object>} copies Snapshot identity table, see `cloneTopology`.
 * @param {function(unknown, Map<object, object>): unknown} copyEntry Copies one entry through the same identity table.
 * @returns {unknown[]} Registered private array.
 */
function copyWireList(list, copies, copyEntry) {
    const known = copies.get(list)
    if (known !== undefined) {
        return known
    }
    const copy = []
    copies.set(list, copy)
    for (let index = 0; index < list.length; index += 1) {
        copy.push(copyEntry(list[index], copies))
    }
    return copy
}

/**
 * Copies one wire of transferred edge occurrences.
 * @param {object[]} wire Edge occurrences in wire order.
 * @param {Map<object, object>} copies Snapshot identity table, see `cloneTopology`.
 * @returns {object[]} Registered private wire.
 */
function copyTransferredWire(wire, copies) {
    const known = copies.get(wire)
    if (known !== undefined) {
        return known
    }
    const copy = []
    copies.set(wire, copy)
    for (let index = 0; index < wire.length; index += 1) {
        copy.push(copyTransferredEdge(wire[index], copies))
    }
    return copy
}

/**
 * Copies one edge occurrence of the private STEP transfer. Transfer creates these records from object
 * literals with ordinary fields. Topology repair publishes vertex tolerances by replacing their array, so the
 * array itself is shared. The vertex points carry provenance by identity and are copied; a vertex that
 * several occurrences share stays shared. Hidden pcurve data is reached only through the general copy.
 * @param {object} edge Edge occurrence of the private import.
 * @param {Map<object, object>} copies Snapshot identity table, see `cloneTopology`.
 * @returns {object} Registered private occurrence.
 */
function copyTransferredEdge(edge, copies) {
    const known = copies.get(edge)
    if (known !== undefined) {
        return known
    }
    const copy = { ...edge }
    copies.set(edge, copy)
    for (const field in copy) {
        const value = copy[field]
        if (value === null || typeof value !== 'object' || field === 'vertexTolerances') {
            continue
        }
        copy[field] = field === 'start' || field === 'end' ? copyVertexPoint(value, copies) : cloneTopology(value, copies)
    }
    return copy
}

/**
 * Copies the coordinates of one transferred vertex.
 * @param {number[]} point Document coordinates of the vertex.
 * @param {Map<object, object>} copies Snapshot identity table, see `cloneTopology`.
 * @returns {number[]} Registered private coordinates.
 */
function copyVertexPoint(point, copies) {
    let copy = copies.get(point)
    if (copy === undefined) {
        copy = point.slice()
        copies.set(point, copy)
    }
    return copy
}

/**
 * Copies mutable graph identities and hidden pcurve data without inspecting immutable STEP geometry.
 * One source object always resolves to one counterpart, so aliases and cycles of the source graph are
 * reproduced in the copy. A `Map` or `Set` becomes a new plain `Map` or `Set` with copied keys and entries
 * in iteration order. A dense array of ordinary elements is copied with `slice()` and its object elements
 * replaced by their copies, and a record accepted by `isOrdinaryRecord` by object spread followed by
 * rewriting the fields whose copy differs. Every other array becomes a plain array and every other object
 * a new object with the source prototype; both receive each own property with its source descriptor (an
 * array's `length` is assigned instead), data values copied recursively and accessor functions shared.
 * Accessor properties are recognized by their descriptors, so no accessor of a source object runs, and no
 * source object is written. Children are visited in own-key order in every case.
 * @param {unknown} value Source value of any type. A primitive or function is returned unchanged; an object
 * registered in `copies` yields its registered counterpart.
 * @param {Map<object, object>} copies Source-to-counterpart identities of one snapshot. The caller seeds
 * it with shared STEP geometry mapped to itself, surfaces mapped to independent evaluators and tolerance
 * maps mapped to their forks. This function registers each new copy before it visits the children, which
 * ends cycles, and never replaces an entry. Every registered counterpart is an object.
 * @returns {unknown} `value` itself for a primitive or function, otherwise its counterpart in `copies`:
 * the seeded object or the snapshot-owned copy created by this call.
 */
function cloneTopology(value, copies) {
    if (!value || typeof value !== 'object') {
        return value
    }
    // No registered counterpart is undefined, so one lookup replaces `has` followed by `get`.
    const known = copies.get(value)
    if (known !== undefined) {
        return known
    }
    if (value instanceof Map) {
        return cloneMap(value, copies)
    }
    if (value instanceof Set) {
        return cloneSet(value, copies)
    }
    const keys = Reflect.ownKeys(value)
    if (Array.isArray(value)) {
        // Coordinate, parameter and wire arrays are often large and contain only ordinary data
        // properties. Holes, extra properties and unusual descriptors use the descriptor copy.
        if (Object.getPrototypeOf(value) === Array.prototype && keys.length === value.length + 1 && isOrdinaryDenseArray(value)) {
            return cloneDenseArray(value, copies)
        }
        return cloneDescriptors(value, keys, copies, true, Array.prototype)
    }
    const receiver = Object.getPrototypeOf(value)
    if (receiver === Object.prototype && isOrdinaryRecord(value, keys)) {
        return cloneRecord(value, keys, copies)
    }
    return cloneDescriptors(value, keys, copies, false, receiver)
}

/**
 * Copies a `Map` (or subclass instance) into a new plain `Map`, keys and values in iteration order.
 * @param {Map<unknown, unknown>} value Unregistered source map.
 * @param {Map<object, object>} copies Snapshot identity table, see `cloneTopology`.
 * @returns {Map<unknown, unknown>} Registered private map.
 */
function cloneMap(value, copies) {
    const copy = new Map()
    copies.set(value, copy)
    for (const [key, entry] of value) {
        copy.set(cloneTopology(key, copies), cloneTopology(entry, copies))
    }
    return copy
}

/**
 * Copies a `Set` (or subclass instance) into a new plain `Set` in iteration order.
 * @param {Set<unknown>} value Unregistered source set.
 * @param {Map<object, object>} copies Snapshot identity table, see `cloneTopology`.
 * @returns {Set<unknown>} Registered private set.
 */
function cloneSet(value, copies) {
    const copy = new Set()
    copies.set(value, copy)
    for (const entry of value) {
        copy.add(cloneTopology(entry, copies))
    }
    return copy
}

/**
 * Copies an array accepted by `isOrdinaryDenseArray`. `slice()` creates the same own data elements and
 * length as defining each index; replacing an element of the copy assigns an existing own data property,
 * so an index accessor inherited from `Array.prototype` is never reached. Elements are visited in index
 * order, as in the descriptor copy; primitives and functions are their own copies and stay in place.
 * @param {unknown[]} value Unregistered dense source array.
 * @param {Map<object, object>} copies Snapshot identity table, see `cloneTopology`.
 * @returns {unknown[]} Registered private array.
 */
function cloneDenseArray(value, copies) {
    const copy = value.slice()
    copies.set(value, copy)
    if (NumberRows.isRow(copy)) {
        return copy
    }
    for (let index = 0; index < copy.length; index += 1) {
        const element = copy[index]
        if (element !== null && typeof element === 'object') {
            copy[index] = cloneTopology(element, copies)
        }
    }
    return copy
}

/**
 * Copies a record accepted by `isOrdinaryRecord`. Object spread defines the same ordinary own data
 * properties in the same order and lets the engine reuse the source record's shape. Adding more than a
 * dozen properties one by one through computed keys turns the copy into a hash-table object, which costs
 * memory and slows every later field read of the healer pass. Only object fields can have a different
 * copy, so only they are visited and, when their copy differs, rewritten in own-key order.
 * @param {object} value Unregistered source record.
 * @param {(string|symbol)[]} keys Result of `Reflect.ownKeys(value)`.
 * @param {Map<object, object>} copies Snapshot identity table, see `cloneTopology`.
 * @returns {object} Registered private record.
 */
function cloneRecord(value, keys, copies) {
    const copy = { ...value }
    copies.set(value, copy)
    for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index]
        // Every own property is an ordinary data property, so this read runs no accessor.
        const source = value[key]
        if (source !== null && typeof source === 'object') {
            const child = cloneTopology(source, copies)
            if (child !== source) {
                copy[key] = child
            }
        }
    }
    return copy
}

/**
 * Copies an object or array descriptor by descriptor. Data values are copied recursively and accessor
 * functions are shared; assignment creates the same ordinary own data property where neither the descriptor
 * nor an inherited property of the receiver could make it differ, and DefineProperty is used otherwise.
 * @param {object} value Unregistered source object or array.
 * @param {(string|symbol)[]} keys Result of `Reflect.ownKeys(value)`.
 * @param {Map<object, object>} copies Snapshot identity table, see `cloneTopology`.
 * @param {boolean} array Whether `value` is an array; its copy is then a plain array whose `length` is assigned.
 * @param {object|null} receiver Prototype of the copy: `Array.prototype` for arrays, otherwise the source prototype.
 * @returns {object} Registered private copy.
 */
function cloneDescriptors(value, keys, copies, array, receiver) {
    const copy = array ? [] : Object.create(receiver)
    const ordinary =
        receiver === null ||
        receiver === Object.prototype ||
        (receiver === Array.prototype && Object.getPrototypeOf(receiver) === Object.prototype)
    copies.set(value, copy)
    for (const key of keys) {
        if (array && key === 'length') {
            continue
        }
        const descriptor = Object.getOwnPropertyDescriptor(value, key)
        if ('value' in descriptor) {
            const child = cloneTopology(descriptor.value, copies)
            // Assignment creates the same ordinary own data property. An
            // inherited setter or a restricted descriptor must use DefineProperty.
            if (
                ordinary &&
                descriptor.writable &&
                descriptor.configurable &&
                descriptor.enumerable &&
                (receiver === null || !(key in receiver))
            ) {
                copy[key] = child
                continue
            }
            descriptor.value = child
        }
        Object.defineProperty(copy, key, descriptor)
    }
    if (array) {
        copy.length = value.length
    }
    return copy
}
