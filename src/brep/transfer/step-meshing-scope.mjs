import { encodeDataTuple, hasDiagnosticFlag } from '../../runtime/data-utils.mjs'
import { StepGeometryScope } from '../surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'

/** Retains the identity and lifetime of private STEP meshing input. */
export class StepMeshingScope {
    static #privateInputDepth = 0
    static #activePrivateInput = null
    // Result of the latest getPrivateStepGeometryState() call that found or created a state.
    // Consecutive queries mostly repeat one descriptor, so this record skips the WeakMap lookup.
    static #lastStateSource = null
    static #lastStateInput = null
    static #lastStateOwner = null
    static #lastState = null

    /**
     * Marks freshly parsed serial STEP topology until synchronous meshing finishes.
     * Progress events expose counts and identifiers, not these geometry objects.
     * @template T
     * @param {function(): T} operation Synchronous private serial mesh construction.
     * @returns {T} Mesh result.
     */
    static withPrivateStepMeshingInputs(operation) {
        if (StepMeshingScope.#privateInputDepth === 0) {
            StepMeshingScope.#activePrivateInput = {
                token: {},
                geometry: new WeakMap(),
                locations: new WeakMap(),
                budget: null,
                topologyComplete: false,
                // Identity records that end with this input, see MeshingScopeTable.
                tables: []
            }
        }
        StepMeshingScope.#privateInputDepth++
        try {
            StepMeshingScope.observeDiagnosticEnvironment()
            return operation()
        } finally {
            StepMeshingScope.#privateInputDepth--
            if (StepMeshingScope.#privateInputDepth === 0) {
                for (const table of StepMeshingScope.#activePrivateInput.tables) {
                    table.release()
                }
                StepMeshingScope.#activePrivateInput = null
                // Release the last descriptor; a later import never matches the ended input anyway.
                StepMeshingScope.#forgetLastState()
            }
        }
    }

    /**
     * Returns the identity of the private serial input being meshed, for comparison only.
     * @returns {object|null} Opaque identity, or null outside private meshing and while it is suspended.
     */
    static get activePrivateInput() {
        return StepMeshingScope.#activePrivateInput
    }

    /**
     * Marks the end of topology repair. From here on, the importer only reads the wires, edges and vertices of the shape.
     * An edge that was compared with its earlier state once still agrees with it for the rest of the import.
     * @returns {void}
     */
    static completeTopology() {
        if (StepMeshingScope.#activePrivateInput) {
            StepMeshingScope.#activePrivateInput.topologyComplete = true
        }
    }

    /**
     * Reports whether nothing changes the topology of the current private import any more.
     * @returns {boolean} False during transfer and repair, outside private meshing, and once a diagnostic can edit the shape.
     */
    static hasCompleteTopology() {
        const input = StepMeshingScope.#activePrivateInput
        return input !== null && input.topologyComplete && input.locations !== null
    }

    /**
     * Ties per-construction records to the end of the active private serial input.
     * @param {{release: function(): void}} table Owner of the records, released once when the outermost operation ends.
     * @returns {void}
     */
    static releaseAtEnd(table) {
        StepMeshingScope.#activePrivateInput.tables.push(table)
    }

    /**
     * Registers a completed, importer-owned occurrence location for read-only use during serial meshing.
     * Shape placement shares a finished transform across all incident edges. The JS equivalent includes
     * the working-unit coefficients and any similarity transform metadata in its exact value key.
     * @param {number[][]} matrix Freshly composed placement owned by this transfer until meshing completes.
     * @returns {void}
     */
    static registerLocation(matrix) {
        const active = StepMeshingScope.#activePrivateInput
        if (active?.locations) {
            active.locations.set(matrix, null)
            active.budget = null
        }
    }

    /**
     * Tests whether two importer-owned placements apply the same arithmetic to a 3D point.
     * AffineTransform.point reads the first three rows and four columns, including signed zeros.
     * @param {number[][]|null} first Document-unit placement, or null for unplaced geometry.
     * @param {number[][]|null} second Working-unit placement, or null for unplaced geometry.
     * @returns {boolean} True only for two registered, unobserved placements with identical point coefficients.
     */
    static hasSamePointPlacement(first, second) {
        const locations = StepMeshingScope.#activePrivateInput?.locations
        if (!locations?.has(first) || !locations.has(second)) {
            return false
        }
        for (let row = 0; row < 3; row++) {
            for (let column = 0; column < 4; column++) {
                if (!Object.is(first[row][column], second[row][column])) {
                    return false
                }
            }
        }
        return true
    }

    /**
     * A diagnostic can publish the live topology and settings to a writable observer. Once enabled
     * in this import, its placements and curve coefficients can change even after tracing stops.
     * Recheck when an user progress callback returns, before resuming the geometric computation.
     * @returns {void}
     */
    static observeDiagnosticEnvironment() {
        if (!StepMeshingScope.#activePrivateInput?.locations) {
            return
        }
        try {
            const environment = globalThis.process?.env
            if (!environment) {
                return
            }
            // Samplers read individual trace properties directly, including inherited
            // or non-enumerable properties supplied by a browser process shim. An accessor
            // may enable publication. Preserve its normal read timing in the sampler.
            const visited = new Set()
            for (let flags = environment; flags && !visited.has(flags); flags = Object.getPrototypeOf(flags)) {
                visited.add(flags)
                for (const name of Object.getOwnPropertyNames(flags)) {
                    if (name.startsWith('TRACE_') || name.startsWith('DEBUG_')) {
                        const flag = Object.getOwnPropertyDescriptor(flags, name)
                        // An explicitly empty selector matches String(entity.id ?? '') for geometry without an identifier.
                        if (flag && (Object.hasOwn(flag, 'value') ? flag.value || flag.value === '' : flag.get)) {
                            StepMeshingScope.exposeGeometry()
                            return
                        }
                    }
                }
            }
        } catch {
            // A browser environment shim can deny inspection of its property descriptors.
            // Keep the import observable without letting that inspection interrupt meshing.
            StepMeshingScope.exposeGeometry()
        }
    }

    /**
     * Revokes cached placements and curve intervals before a diagnostic publishes
     * live geometry. An observer can retain and mutate that geometry until meshing ends.
     * @returns {void}
     */
    static exposeGeometry() {
        if (StepMeshingScope.#activePrivateInput) {
            StepMeshingScope.#activePrivateInput.locations = null
            StepMeshingScope.#activePrivateInput.budget = null
        }
    }

    /**
     * Records a newly produced surface net under its original STEP descriptor lifetime.
     * Each caller keeps its own adaptor identity and independent span history.
     * @param {object} source Original converted STEP surface.
     * @param {object} derived Newly created wrapper with a separately scaled pole array.
     * @returns {object} The same working-unit descriptor.
     */
    static recordWorkingSurface(source, derived) {
        const input = StepMeshingScope.#activePrivateInput
        const owner = input?.locations && StepGeometryScope.descriptorOwner(source)
        if (owner) {
            input.geometry.set(derived, { source, owner })
            // This entry may replace the state remembered for the same object.
            StepMeshingScope.#forgetLastState()
        }
        return derived
    }

    /**
     * Reads numerical storage for an unobserved input or a registered working copy.
     * @param {object} source Exact source or scaled control net.
     * @returns {object|null} Private per-net data, or null outside the producing scope.
     */
    static surfacePolynomialState(source) {
        const input = StepMeshingScope.#activePrivateInput
        if (!input?.locations) {
            return null
        }
        const derived = input.geometry.get(source)
        if (derived?.source && StepGeometryScope.descriptorOwner(derived.source) === derived.owner) {
            return derived
        }
        return StepMeshingScope.getPrivateStepGeometryState(source)
    }

    /**
     * Gets geometry scratch for numerical results that require an unobserved curve descriptor.
     * @param {object} source Converted curve owned by STEP transfer.
     * @returns {object|null} Private scratch, or null when diagnostic or caller code can edit the curve.
     */
    static getUnobservedGeometryState(source) {
        return StepMeshingScope.#activePrivateInput?.locations ? StepMeshingScope.getPrivateStepGeometryState(source) : null
    }

    /**
     * Encodes the mesh repair discretization budget and both placements. A suspended or foreign
     * job reads its matrices afresh, including any changed coefficients and own properties.
     * @param {...unknown} values All scalar budget fields and the geometric and working locations.
     * @returns {string|null} Exact tuple key, or null if a field cannot be cached.
     */
    static meshingBudgetKey(...values) {
        const active = StepMeshingScope.#activePrivateInput
        const locations = active?.locations
        if (!locations) {
            return encodeDataTuple(values)
        }
        const previous = active.budget
        if (previous && previous.values.length === values.length && values.every((value, index) => Object.is(value, previous.values[index]))) {
            return previous.key
        }
        // Curve sampling/mesh repair can revisit the same discretization budget for every incident edge.
        // Only a previously inspected location or a scalar can be carried into the next lookup.
        const stable = values.every((value) => value === null || typeof value !== 'object' || typeof locations.get(value) === 'string')
        const key = encodeDataTuple(values, locations)
        if (stable && key !== null) {
            active.budget = { values, key }
        }
        return key
    }

    /**
     * Prevents a custom mesh runner from borrowing a reentrant import's private scope.
     * The capability is restored before an asynchronous runner promise can settle.
     * @template T
     * @param {function(): T} operation Runner preparation and initial dispatch.
     * @returns {T} Runner result or promise, without retaining the capability over await.
     */
    static withoutPrivateStepMeshingInputs(operation) {
        const previousDepth = StepMeshingScope.#privateInputDepth
        const previousInput = StepMeshingScope.#activePrivateInput
        StepMeshingScope.#privateInputDepth = 0
        StepMeshingScope.#activePrivateInput = null
        try {
            return operation()
        } finally {
            StepMeshingScope.#privateInputDepth = previousDepth
            StepMeshingScope.#activePrivateInput = previousInput
        }
    }

    /**
     * Proves that an internal producer is operating on freshly parsed serial inputs.
     * The source descriptor is read-only for this scope; transformed or projected
     * data derived by that producer is private until synchronous meshing completes.
     * @param {object} source Read-only converted source descriptor.
     * @returns {boolean} Whether private producer optimizations may be requested.
     */
    static hasPrivateStepGeometryInput(source) {
        return StepMeshingScope.#privateInputDepth > 0 && StepGeometryScope.descriptorOwner(source) !== null
    }

    /**
     * Reports whether a synchronous private STEP transfer can keep newly built meshing workspaces unobserved.
     * @returns {boolean} Whether serial meshing is active and geometry diagnostics have not exposed the transfer.
     */
    static hasUnobservedMeshingInput() {
        return StepMeshingScope.#activePrivateInput?.locations != null
    }

    /**
     * Tells whether a diagnostic flag asks for a trace. Node reads the whole environment for each look at its names. An import that
     * has found no flag at its start therefore does not look again.
     * @param {string} prefix Beginning of the names of the relevant flags.
     * @returns {boolean} Whether such a flag or a debugging flag is set.
     */
    static isTracing(prefix) {
        return !StepMeshingScope.hasUnobservedMeshingInput() && hasDiagnosticFlag(prefix)
    }

    /**
     * Captures this private import lifetime for a producer deriving fresh point data.
     * An escaped evaluator must fall back after this lifetime ends or is suspended.
     * @param {object} source Read-only converted source descriptor.
     * @returns {object|null} Opaque synchronous input lifetime.
     */
    static capturePrivateStepGeometryInput(source) {
        return StepMeshingScope.hasPrivateStepGeometryInput(source) ? StepMeshingScope.#activePrivateInput.token : null
    }

    /**
     * Checks provenance by identity without reading caller-supplied token properties.
     * @param {object|null} input Captured producer lifetime.
     * @param {boolean} [unobserved=false] Whether geometry must also remain inaccessible to diagnostics.
     * @returns {boolean} Whether the original private import is active and satisfies the observation requirement.
     */
    static isPrivateStepGeometryInputActive(input, unobserved = false) {
        const active = StepMeshingScope.#activePrivateInput
        return active !== null && input === active.token && (!unobserved || active.locations !== null)
    }

    /**
     * Retains transfer facts for one read-only descriptor during the current private import.
     * A new descriptor scope can reuse an object after its poles or knots have changed.
     * The data belongs to both lifetimes and is released when meshing ends.
     * @param {object|null} source Source descriptor owned by STEP transfer.
     * @returns {object|null} Private per-curve data, or null in a foreign or suspended operation.
     */
    static getPrivateStepGeometryState(source) {
        const input = StepMeshingScope.#activePrivateInput
        const owner = input && StepGeometryScope.descriptorOwner(source)
        if (!owner) {
            return null
        }
        // After the previous call, input.geometry held that state for that source and owner.
        // Only this method and recordWorkingSurface() write the map, and the latter forgets the
        // record, so an identical source, input and owner still finds the same state object.
        if (
            source === StepMeshingScope.#lastStateSource &&
            input === StepMeshingScope.#lastStateInput &&
            owner === StepMeshingScope.#lastStateOwner
        ) {
            return StepMeshingScope.#lastState
        }
        let state = input.geometry.get(source)
        if (state?.owner !== owner) {
            state = { owner }
            input.geometry.set(source, state)
        }
        StepMeshingScope.#lastStateSource = source
        StepMeshingScope.#lastStateInput = input
        StepMeshingScope.#lastStateOwner = owner
        StepMeshingScope.#lastState = state
        return state
    }

    /**
     * Clears the remembered getPrivateStepGeometryState() result.
     * @returns {void}
     */
    static #forgetLastState() {
        StepMeshingScope.#lastStateSource = null
        StepMeshingScope.#lastStateInput = null
        StepMeshingScope.#lastStateOwner = null
        StepMeshingScope.#lastState = null
    }
}

/**
 * Passes the progress of a synchronous mesh construction from its loops to the builder that owns the import.
 *
 * More than half of an import is over before the first face gets its triangles, and a model with a single shell passes all of
 * these steps at once. The loops over faces and edges in which the time passes therefore count their work here. The listener
 * stays out of the options, because options are copied, compared and sent to mesh workers.
 */
export class MeshingProgress {
    static #listener = null

    /**
     * Hears about the work of one synchronous operation. Nested operations report to their own listener.
     * @template T
     * @param {(function(number): void)|null} listener Receives the completed work units. Without a listener nothing is counted.
     * @param {function(): T} operation Synchronous steps of a mesh construction.
     * @returns {T} Result of the operation.
     */
    static observe(listener, operation) {
        const previous = MeshingProgress.#listener
        MeshingProgress.#listener = listener
        try {
            return operation()
        } finally {
            MeshingProgress.#listener = previous
        }
    }

    /**
     * Counts the work on one face or edge. Loops call this before the work, so they can leave an iteration early.
     * @param {number} [units=1] Work units. All loops of a phase together count one unit for each face.
     * @returns {void}
     */
    static advance(units = 1) {
        MeshingProgress.#listener?.(units)
    }
}

/**
 * Resolves the unit direction retained by a transferred STEP line.
 *
 * Normalize the STEP direction ratios before constructing the vector.
 * Extracting the vector direction can require another normalization.
 * Multiply by the STEP vector magnitude and active length factor before
 * a final unit direction normalization in the 3D line constructor. These normalization stages are
 * observably distinct at floating-point precision. The fallback keeps compatibility with
 * synthetic descriptors that only provide the combined direction vector.
 *
 * @param {object} curve Line descriptor.
 * @param {number} scale Active STEP length factor.
 * @returns {number[]|null} Transferred line direction.
 * @private
 */
export function resolveTransferredLineDirection(curve, scale = 1) {
    if (curve?.displacedLineTransfer?.scale === scale && curve.displacedLineTransfer.workingDirection) {
        return curve.displacedLineTransfer.workingDirection.slice()
    }
    const stepDirection = curve?.stepDirection
    if (Array.isArray(stepDirection) && stepDirection.length === 3 && hasFiniteComponents(stepDirection)) {
        // Scalar locals replay the former per-component map() stages in the same binary64 order.
        const stepX = stepDirection[0]
        const stepY = stepDirection[1]
        const stepZ = stepDirection[2]
        const stepSquaredLength = stepX * stepX + stepY * stepY + stepZ * stepZ
        if (!(stepSquaredLength > 0)) {
            return null
        }
        // Unit direction divides the STEP ratios by their direct square-root norm.
        const stepLength = Math.sqrt(stepSquaredLength)
        let directionX = stepX / stepLength
        let directionY = stepY / stepLength
        let directionZ = stepZ / stepLength
        // Keep the coordinates only when their squared modulus is exactly one.
        const geomSquaredLength = directionX * directionX + directionY * directionY + directionZ * directionZ
        if (geomSquaredLength !== 1) {
            const geomLength = Math.sqrt(geomSquaredLength)
            directionX /= geomLength
            directionY /= geomLength
            directionZ /= geomLength
        }
        const magnitude = Number.isFinite(curve.vectorMagnitude) ? curve.vectorMagnitude : 1
        // The STEP magnitude multiplies first, then the active length factor.
        const vectorX = directionX * magnitude * scale
        const vectorY = directionY * magnitude * scale
        const vectorZ = directionZ * magnitude * scale
        const transferredSquaredLength = vectorX * vectorX + vectorY * vectorY + vectorZ * vectorZ
        if (!(transferredSquaredLength > 0)) {
            return null
        }
        // The threshold is the smallest positive normal double, so the fast path applies only when the
        // computed squared modulus rounds to exactly one in binary64 arithmetic.
        if (transferredSquaredLength === 1) {
            return [vectorX, vectorY, vectorZ]
        }
        const transferredLength = Math.sqrt(transferredSquaredLength)
        return [vectorX / transferredLength, vectorY / transferredLength, vectorZ / transferredLength]
    }

    const direction = curve?.direction
    if (!Array.isArray(direction) || direction.length !== 3) {
        return null
    }
    const squaredLength = direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2]
    if (!(squaredLength > 0)) {
        return null
    }
    const length = Math.sqrt(squaredLength)
    return [direction[0] / length, direction[1] / length, direction[2] / length]
}

/**
 * Checks STEP line construction's transferred VECTOR before unit direction normalization.
 * Unlike a topological edge's length, this vector magnitude participates in the
 * linear tolerance test even though 3D line subsequently discards its length.
 * @param {object} curve STEP line descriptor.
 * @param {number} scale STEP length factor in working units.
 * @returns {boolean} Whether the solver can construct the three-dimensional line.
 */
export function isStepLineTransferValid(curve, scale = 1) {
    const ratios = curve?.stepDirection
    if (Array.isArray(ratios) && ratios.length === 3) {
        // Scalar replay of the general branch below for the three STEP direction ratios.
        const length = Math.sqrt(ratios[0] * ratios[0] + ratios[1] * ratios[1] + ratios[2] * ratios[2])
        if (!(length > 0)) {
            return false
        }
        let directionX = ratios[0] / length
        let directionY = ratios[1] / length
        let directionZ = ratios[2] / length
        const square = directionX * directionX + directionY * directionY + directionZ * directionZ
        if (square !== 1) {
            const squareRoot = Math.sqrt(square)
            directionX /= squareRoot
            directionY /= squareRoot
            directionZ /= squareRoot
        }
        const magnitude = curve.vectorMagnitude
        const vectorX = directionX * magnitude
        const vectorY = directionY * magnitude
        const vectorZ = directionZ * magnitude
        if (!Number.isFinite(vectorX) || !Number.isFinite(vectorY) || !Number.isFinite(vectorZ)) {
            return false
        }
        const x = vectorX * scale
        const y = vectorY * scale
        const z = vectorZ * scale
        return x * x + y * y + z * z >= 1e-7 * 1e-7
    }
    let vector = curve?.direction
    if (Array.isArray(ratios)) {
        const length = Math.sqrt(ratios[0] * ratios[0] + ratios[1] * ratios[1] + ratios[2] * ratios[2])
        if (!(length > 0)) {
            return false
        }
        let direction = ratios.map((value) => value / length)
        const square = direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2]
        if (square !== 1) {
            direction = direction.map((value) => value / Math.sqrt(square))
        }
        vector = direction.map((value) => value * curve.vectorMagnitude)
    }
    if (!Array.isArray(vector) || !vector.every(Number.isFinite)) {
        return false
    }
    const [x, y, z] = vector.map((value) => value * scale)
    return x * x + y * y + z * z >= 1e-7 * 1e-7
}

/**
 * Reports whether every element of a three-element coordinate array is finite.
 * The direct index test decides packed arrays without a callback; any non-finite or absent index
 * defers to `Array.prototype.every`, which skips holes exactly as the original check did.
 * @param {number[]} values Three-element coordinate or direction-ratio array.
 * @returns {boolean} Whether `values.every(Number.isFinite)` holds.
 */
function hasFiniteComponents(values) {
    return (Number.isFinite(values[0]) && Number.isFinite(values[1]) && Number.isFinite(values[2])) || values.every(Number.isFinite)
}

/**
 * @template {object} V
 * @typedef {import('./types.mjs').MeshingScopeEntries<V>} MeshingScopeEntries
 */

/**
 * Records facts about sampled objects by identity for as long as the objects can be used.
 *
 * Private serial meshing is synchronous and drops all its samples at its end, so its records live in an ordinary
 * Map that ends with it. A WeakMap would add no lifetime there, yet the collector has to revisit every weak entry
 * until no further key is found reachable: with one entry per polygon node this was the largest part of each major
 * collection pause, and records of dead nodes stayed until such a collection. All other callers, such as parallel
 * mesh jobs and standalone samplers, have no common end of use and keep weakly held records.
 * @template {object} V
 */
export class MeshingScopeTable {
    /** @type {WeakMap<object, V>} */
    #weak = new WeakMap()
    /** Whether #weak was ever written, so that purely serial use needs no second lookup for absent records. */
    #hasWeakEntries = false
    /** @type {MeshingScopeEntries<V>|null} */
    #scope = null

    /**
     * Reads the latest record of an object.
     * @param {object} key Object compared by identity.
     * @returns {V|undefined} Record, or undefined when the object has none.
     */
    get(key) {
        for (let scope = this.#scope; scope !== null; scope = scope.outer) {
            const value = scope.entries.get(key)
            if (value !== undefined) {
                return value
            }
        }
        return this.#hasWeakEntries ? this.#weak.get(key) : undefined
    }

    /**
     * Replaces the record of an object.
     * @param {object} key Object compared by identity.
     * @param {V} value New record; undefined is not a valid record.
     * @returns {void}
     */
    set(key, value) {
        const input = StepMeshingScope.activePrivateInput
        if (input !== null) {
            const scope = this.#scope
            const entries = scope !== null && scope.input === input ? scope.entries : this.#open(input)
            entries.set(key, value)
            return
        }
        // A suspended construction can own an older record, which get() would find first.
        for (let scope = this.#scope; scope !== null; scope = scope.outer) {
            scope.entries.delete(key)
        }
        this.#weak.set(key, value)
        this.#hasWeakEntries = true
    }

    /**
     * Drops the records of the construction that is ending. Called once by its scope.
     * @returns {void}
     */
    release() {
        this.#scope = this.#scope.outer
    }

    /**
     * Starts the records of the active private construction and ties them to its end.
     * @param {object} input Active private input.
     * @returns {Map<object, V>} New empty entries.
     */
    #open(input) {
        const entries = new Map()
        this.#scope = { input, entries, outer: this.#scope }
        StepMeshingScope.releaseAtEnd(this)
        return entries
    }
}
