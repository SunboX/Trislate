import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'

/** Tracks healing tolerance state across wire and shape transfer. */
export class WireHealingTolerances {
    // A tolerance map retained by a diagnostic must not retain its source boundary representation model.
    static #privateMapsByOwner = new WeakMap()
    static #publicationByOwners = new WeakMap()
    static #fields = ['edgeToleranceById', 'vertexToleranceById', 'faceShapeToleranceById']

    /**
     * Creates numeric topology maps for one model. Private serial shapes can also
     * supply a stable snapshot generation to mesh repair. A caller-owned topology uses
     * ordinary Maps, including when a custom runner reenters a separate STEP import.
     * @param {Map} owners The model's edge/face incidence records.
     * @param {boolean} [meshingIncidences=false] Whether the importer owns the completed face-edge incidence list.
     * @returns {object} Tolerance maps to populate during boundary representation transfer.
     */
    static createShapeToleranceStorage(owners, meshingIncidences = false) {
        const face = owners instanceof Map ? owners.values().next().value?.[0] : null
        let privateMaps = null
        if (StepMeshingScope.capturePrivateStepGeometryInput(face?.surface)) {
            privateMaps = WireHealingTolerances.#privateMapsByOwner.get(owners)
            if (!privateMaps) {
                WireHealingTolerances.#privateMapsByOwner.set(owners, (privateMaps = new WeakSet()))
            }
        }
        const result = {}
        for (const field of WireHealingTolerances.#fields) {
            result[field] = privateMaps ? new ShapeToleranceMap() : new Map()
            privateMaps?.add(result[field])
        }
        if (privateMaps && meshingIncidences) {
            const group = WireHealingTolerances.#createTolerancePublication(result, StepMeshingScope.capturePrivateStepGeometryInput(face.surface))
            WireHealingTolerances.#publicationByOwners.set(owners, group)
        }
        return result
    }

    /**
     * Identifies the unmodified shape inputs of a maximum face tolerance pass.
     * The serial importer owns the incidence list during this synchronous lifetime. A checker
     * owns a separate list and independent maps. Standalone calls retain their ordinary reads.
     * @param {Map} owners Original or private checker incidence table.
     * @param {object} settings Current output tolerances.
     * @returns {object|null} Stable marker until one of the three Maps is mutated.
     */
    static observeFaceTolerancePublication(owners, settings) {
        const group = WireHealingTolerances.#publicationByOwners.get(owners)
        if (
            !group ||
            !StepMeshingScope.isPrivateStepGeometryInputActive(group.lifetime) ||
            Object.getPrototypeOf(owners) !== Map.prototype ||
            Object.hasOwn(owners, 'values') ||
            Map.prototype.values !== ownerValues ||
            !WireHealingTolerances.#usesPublicationMaps(group, settings)
        ) {
            return null
        }
        return (group.generation ??= {})
    }

    /**
     * Admits the internal checker's completed incidence list, independently of the original model's list.
     * @param {unknown} owners Owners used by the operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `faceShapeToleranceById`.
     * @returns {void} Updates the supplied settings.
     */
    static recognizePrivateCheckerToleranceOwners(owners, settings) {
        const group = publicationByMap.get(settings.faceShapeToleranceById)
        if (group?.checker && StepMeshingScope.isPrivateStepGeometryInputActive(group.lifetime) && WireHealingTolerances.#usesPublicationMaps(group, settings)) {
            WireHealingTolerances.#publicationByOwners.set(owners, group)
        }
    }

    /**
     * Identifies the current checker's independent incidence graph and its original private maps.
     * @param {Map} owners Potentially private topology incidences.
     * @param {object} settings Checker sampling settings with the three shape tolerance maps.
     * @returns {object|null} Serial operation owning the three independent checker maps, or null.
     */
    static independentCheckerInput(owners, settings) {
        const group = WireHealingTolerances.#publicationByOwners.get(owners)
        if (group?.checker !== true || !StepMeshingScope.isPrivateStepGeometryInputActive(group.lifetime, true)) {
            return null
        }
        return WireHealingTolerances.observeFaceTolerancePublication(owners, settings) !== null ? group.lifetime : null
    }

    /**
     * Recognizes the shape's own numeric Map for a reader that consumes individual vertex tolerances.
     * Unlike checker copies, these maps retain the ordinary Map.prototype.get operation throughout transfer.
     * @param {Map|undefined} owners The physical incidence table of this operation.
     * @param {Map} map Possible shape-owned numeric map.
     * @returns {boolean} Whether this shape supplies Map's intrinsic lookup, without per-instance or inherited accessors.
     */
    static hasShapeToleranceReader(owners, map) {
        return (
            WireHealingTolerances.#privateMapsByOwner.get(owners)?.has(map) === true &&
            Object.getPrototypeOf(map) === ShapeToleranceMap.prototype &&
            !Object.hasOwn(map, 'get') &&
            !Object.hasOwn(ShapeToleranceMap.prototype, 'get') &&
            Object.getPrototypeOf(ShapeToleranceMap.prototype) === Map.prototype
        )
    }

    /**
     * Initializes copies for a private, synchronous mesh repair check. Its source maps
     * belong to the serial shape and are inaccessible outside that operation. All
     * aliases inside the checker obtain the same private identity before any wire runs.
     * @param {object} settings Mesh settings holding the current tolerance maps.
     * @param {Map} owners Edge incidences owned by the same physical model.
     * @returns {Map<object, object>} Initial entries in the component's graph-copy table, which lives only for one copy pass.
     */
    static createHealerToleranceCopies(settings, owners) {
        const copies = new Map()
        const privateMaps = WireHealingTolerances.#privateMapsByOwner.get(owners)
        if (!privateMaps) {
            return copies
        }
        for (const field of WireHealingTolerances.#fields) {
            const map = settings[field]
            if (privateMaps.has(map) && !copies.has(map)) {
                const fork = map.fork()
                if (fork) {
                    copies.set(map, fork)
                }
            }
        }
        const group = WireHealingTolerances.#publicationByOwners.get(owners)
        if (group && StepMeshingScope.isPrivateStepGeometryInputActive(group.lifetime) && WireHealingTolerances.#usesPublicationMaps(group, settings)) {
            const edgeToleranceById = copies.get(settings.edgeToleranceById)
            const vertexToleranceById = copies.get(settings.vertexToleranceById)
            const faceShapeToleranceById = copies.get(settings.faceShapeToleranceById)
            if (edgeToleranceById && vertexToleranceById && faceShapeToleranceById) {
                WireHealingTolerances.#createTolerancePublication({ edgeToleranceById, vertexToleranceById, faceShapeToleranceById }, group.lifetime, true)
            }
        }
        return copies
    }

    /**
     * Registers a private model's separate edge, vertex and face tolerance Maps as a single read generation.
     * @param {{ edgeToleranceById: unknown, vertexToleranceById: unknown, faceShapeToleranceById: unknown }} settings Meshing settings for the current face or occurrence.
     * @param {unknown} lifetime Lifetime used by the operation.
     * @param {boolean} [checker=false] Whether to checker.
     * @returns {unknown} Value produced by the current tolerance publication.
     */
    static #createTolerancePublication(settings, lifetime, checker = false) {
        const group = { ...settings, lifetime, checker, generation: null }
        for (const field of WireHealingTolerances.#fields) {
            publicationByMap.set(group[field], group)
        }
        return group
    }

    /**
     * Confirms that all three ordinary data fields still refer to the same unchanged reader implementations.
     * @param {unknown[]} group Input group supplying `checker`.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #usesPublicationMaps(group, settings) {
        if (Map.prototype.get !== mapReader || Map.prototype.set !== mapWriter) {
            return false
        }
        const prototype = group.checker ? CheckerToleranceMap.prototype : ShapeToleranceMap.prototype
        const get = group.checker ? checkerReader : mapReader
        for (const field of WireHealingTolerances.#fields) {
            const map = Object.getOwnPropertyDescriptor(settings, field)?.value
            if (group.checker && map === group[field] && !originalBorrowedReader.call(map)) {
                return false
            }
            if (map !== group[field] || Object.getPrototypeOf(map) !== prototype || Object.hasOwn(map, 'get') || Object.hasOwn(map, 'set')) {
                return false
            }
        }
        const reader =
            Object.getOwnPropertyDescriptor(prototype, 'get') ??
            (Object.getPrototypeOf(prototype) === Map.prototype && Object.getOwnPropertyDescriptor(Map.prototype, 'get'))
        return (
            reader?.value === get && Object.getOwnPropertyDescriptor(prototype, 'set')?.value === (group.checker ? checkerWriter : shapeWriter)
        )
    }
}

const publicationByMap = new WeakMap()
/**
 * A later physical tolerance edit invalidates this completed face maximum, including a deletion or a clear.
 * @param {this} map Map used by the operation.
 * @returns {void} Updates the supplied map.
 */
function invalidateTolerancePublication(map) {
    const group = publicationByMap.get(map)
    if (group) {
        group.generation = null
    }
}

/**
 * Provides a stable generation of one private model's numeric shape tolerances.
 * A later shape update saves the old entries once for all outstanding readers. The
 * shape keeps its original Map contents so already-open iterators stay live.
 */
class ShapeToleranceMap extends Map {
    #generation = null
    #scalar = true

    /**
     * Forks this shape's current values into one independently mutable checker.
     * @returns {CheckerToleranceMap|null} Value, or null when unavailable.
     */
    fork() {
        if (!this.#scalar) {
            return null
        }
        this.#generation ??= { map: this }
        return new CheckerToleranceMap(this.#generation)
    }

    /**
     * Pins the old values before a later topology repair update can reach them.
     * @returns {void}
     */
    #retainGeneration() {
        if (!this.#generation) {
            return
        }
        this.#generation.map = new Map(super.entries())
        this.#generation = null
    }

    /**
     * Preserves an existing snapshot if this topological tolerance changes.
     * @param {unknown} id Identity used to look up or register this item.
     * @param {unknown} value Input value to evaluate or validate.
     * @returns {this} Value.
     */
    set(id, value) {
        invalidateTolerancePublication(this)
        if (typeof id !== 'number' || typeof value !== 'number') {
            this.#scalar = false
        }
        if (this.#generation && (!super.has(id) || !Object.is(super.get(id), value))) {
            this.#retainGeneration()
        }
        return super.set(id, value)
    }

    /**
     * Drops a live value while retaining its preceding generation.
     * @param {unknown} id Identity used to look up or register this item.
     * @returns {boolean} Whether the operation succeeds.
     */
    delete(id) {
        invalidateTolerancePublication(this)
        if (this.#generation && super.has(id)) {
            this.#retainGeneration()
        }
        return super.delete(id)
    }

    /**
     * Disconnects all preceding snapshots before clearing the original shape.
     * @returns {void}
     */
    clear() {
        invalidateTolerancePublication(this)
        if (super.size) {
            this.#retainGeneration()
        }
        super.clear()
    }
}

/**
 * Mesh repair consults tolerances on the transferred topological shape handles. It
 * changes mesh polygons, while the JS lazy topology repair pass can also enlarge tolerances.
 * Get and has use the current private operation's scalar inputs directly. A write
 * or live iterator materializes a complete, independently mutable Map in traversal order.
 */
class CheckerToleranceMap extends Map {
    #source

    /**
     * Retains the read-only shape inputs until this checker first needs its own complete state.
     * @param {unknown} source Source used by the operation.
     */
    constructor(source) {
        super()
        this.#source = source
    }

    /**
     * Verifies that a still-borrowed shape lookup cannot invoke a replaced reader.
     * @returns {boolean} Whether the input meets the original borrowed reader condition.
     */
    hasOriginalBorrowedReader() {
        const source = this.#source?.map
        if (!source) {
            return true
        }
        const prototype = Object.getPrototypeOf(source)
        return (
            !Object.hasOwn(source, 'get') &&
            (prototype === Map.prototype ||
                (prototype === ShapeToleranceMap.prototype &&
                    !Object.hasOwn(prototype, 'get') &&
                    Object.getPrototypeOf(prototype) === Map.prototype))
        )
    }

    /**
     * Looks up a topological tolerance without enumerating unrelated faces.
     * @param {unknown} id Identity used to look up or register this item.
     * @returns {unknown} Value produced by the current operation.
     */
    get(id) {
        return this.#source ? this.#source.map.get(id) : super.get(id)
    }

    /**
     * Tests an identity, including an entry that explicitly stores zero.
     * @param {unknown} id Identity used to look up or register this item.
     * @returns {boolean} Whether the operation succeeds.
     */
    has(id) {
        return this.#source ? this.#source.map.has(id) : super.has(id)
    }

    /**
     * Reports the current logical size before or after materialization.
     * @returns {unknown} Value produced by the current operation.
     */
    get size() {
        return this.#source ? this.#source.map.size : super.size
    }

    /**
     * Applies the source's complete insertion order before a checker mutation or a live enumeration.
     * @returns {void}
     */
    #materialize() {
        if (!this.#source) {
            return
        }
        for (const [id, tolerance] of this.#source.map) {
            super.set(id, tolerance)
        }
        this.#source = null
    }

    /**
     * Stores a private topology repair tolerance update.
     * @param {unknown} id Identity used to look up or register this item.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @returns {this} Value.
     */
    set(id, tolerance) {
        invalidateTolerancePublication(this)
        this.#materialize()
        return super.set(id, tolerance)
    }

    /**
     * Removes only this checker's entry.
     * @param {unknown} id Identity used to look up or register this item.
     * @returns {boolean} Whether the operation succeeds.
     */
    delete(id) {
        invalidateTolerancePublication(this)
        this.#materialize()
        return super.delete(id)
    }

    /**
     * Clears this checker without consulting the old scalar inputs.
     * @returns {void}
     */
    clear() {
        invalidateTolerancePublication(this)
        this.#source = null
        super.clear()
    }

    /**
     * Returns a live iterator over local entries.
     * @returns {MapIterator<[unknown, unknown]>} Value.
     */
    entries() {
        this.#materialize()
        return super.entries()
    }

    /**
     * Returns a live iterator over local physical IDs.
     * @returns {MapIterator<unknown>} Value.
     */
    keys() {
        this.#materialize()
        return super.keys()
    }

    /**
     * Returns a live iterator over local tolerances.
     * @returns {MapIterator<unknown>} Value.
     */
    values() {
        this.#materialize()
        return super.values()
    }

    /**
     * Map iteration uses the same ordered private entries.
     * @returns {MapIterator<[unknown, unknown]>} Value.
     */
    [Symbol.iterator]() {
        return this.entries()
    }

    /**
     * Preserves callback self identity, thisArg and live mutations during enumeration.
     * @param {unknown} callback Callback invoked by this operation.
     * @param {unknown} thisArg This arg used by the operation.
     * @returns {void}
     */
    forEach(callback, thisArg) {
        this.#materialize()
        super.forEach(callback, thisArg)
    }
}

const mapReader = Map.prototype.get
const mapWriter = Map.prototype.set
const ownerValues = Map.prototype.values
const checkerReader = CheckerToleranceMap.prototype.get
const originalBorrowedReader = CheckerToleranceMap.prototype.hasOriginalBorrowedReader
const checkerWriter = CheckerToleranceMap.prototype.set
const shapeWriter = ShapeToleranceMap.prototype.set
