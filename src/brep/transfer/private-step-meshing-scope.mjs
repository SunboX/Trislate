import { encodeDataTuple } from '../../runtime/exact-data-key.mjs'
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
