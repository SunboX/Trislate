import { hasLinkedStepArguments } from '../../../../step/linked-entity-ownership.mjs'

/** Manages the lifetime and ownership of STEP geometry descriptors in a synchronous operation. */
export class StepGeometryScope {
    static #activeScope = null
    // Initial memo entry of a scope. It never escapes this class, so no caller can pass it to descriptorOwner().
    static #NO_DESCRIPTOR = Object.freeze({})

    /**
     * Owns read-only converted STEP geometry during one synchronous mesh operation.
     * Topology transfer context retains transferred edges; subsequent consumers reuse their
     * 3D curve rather than converting all STEP poles and knots again. Keep that
     * ownership here without retaining a document, projector or scratch array after
     * the operation. Linked source arguments and transfer wrappers are stable during
     * mesh construction; topology healing installs new wrappers for changed geometry.
     * Consumers changing geometry must copy it, as the topology repair paths do.
     * Standalone descriptor requests retain their ordinary independent ownership.
     * @template T
     * @param {function(): T} operation Synchronous topology preparation or mesh job.
     * @param {number} [lengthUnitScale=1] STEP transfer factor into working units.
     * @returns {T} Operation result.
     */
    static withScope(operation, lengthUnitScale = 1) {
        if (StepGeometryScope.#activeScope) {
            return operation()
        }
        StepGeometryScope.#activeScope = {
            lengthUnitScale,
            ownership: {},
            ownedDescriptors: new WeakSet(),
            // Most recent member of ownedDescriptors found by descriptorOwner(), or the private sentinel.
            lastOwnedDescriptor: StepGeometryScope.#NO_DESCRIPTOR,
            keySources: new WeakMap(),
            derived: new WeakMap(),
            curve: new WeakMap(),
            surface: new WeakMap(),
            pcurve: new WeakMap(),
            entities: { curve: new WeakMap(), surface: new WeakMap(), pcurve: new WeakMap() }
        }
        try {
            return operation()
        } finally {
            StepGeometryScope.#activeScope = null
        }
    }

    /**
     * Returns the length factor for this synchronous STEP transfer.
     * @returns {number} Length conversion factor.
     */
    static curveTransferScale() {
        return StepGeometryScope.#activeScope?.lengthUnitScale ?? 1
    }

    /**
     * Resolves operation-owned, read-only geometry for one linked STEP definition.
     * Shallow transfer wrappers share linked arguments, but every wrapper field is
     * compared exactly: face-transfer scale, angle units and edge corrections must
     * never borrow another representation's geometry. Foreign objects stay uncached.
     * This retains converted geometry only; generated pcurves still own independent
     * endpoint continuation, trim intervals, precision and seam representations.
     * @param {'curve'|'surface'|'pcurve'} kind Descriptor kind.
     * @param {object|null} entity Linked STEP entity or its transfer wrapper.
     * @param {function(object|null): (object|null|undefined)} build Ordinary descriptor construction, called with `entity`.
     * Passing the entity instead of capturing it lets callers hand over a shared function, so a
     * cached lookup allocates no closure.
     * @returns {object|null|undefined} Read-only operation geometry, an uncached descriptor, or the constructor's failure result.
     */
    static resolveDescriptor(kind, entity, build) {
        const scope = StepGeometryScope.#activeScope
        if (!scope) {
            return build(entity)
        }
        // STEP curve conversion in STEP edge transfer first queries the transfer process by identity.
        // Keep the frequent curve and surface lookups on fixed properties. New wrappers alone
        // need the linked-argument checks and exact field comparison below.
        const owners = kind === 'curve' ? scope.entities.curve : kind === 'surface' ? scope.entities.surface : scope.entities[kind]
        const hit = owners?.get(entity)
        if (hit !== undefined) {
            return hit
        }
        return StepGeometryScope.#resolveVariant(kind, entity, build, owners)
    }

    /**
     * Checks linked arguments and wrapper fields before converting an entity without a known descriptor.
     * @param {'curve'|'surface'|'pcurve'} kind Representation stored by this owner table.
     * @param {object|null} entity Requested STEP definition or transfer wrapper.
     * @param {function(object|null): (object|null|undefined)} build Constructor called only without a matching conversion.
     * @param {WeakMap<object, object|null|undefined>} owners Per-operation identity lookup for this representation.
     * @returns {object|null|undefined} Converted geometry or the constructor's original failure result.
     */
    static #resolveVariant(kind, entity, build, owners) {
        // A retained undefined and a missing conversion both gave undefined from get().
        if (owners?.has(entity)) {
            return undefined
        }
        if (!entity || (Object.getPrototypeOf(entity) !== Object.prototype && Object.getPrototypeOf(entity) !== null)) {
            return build(entity)
        }
        const args = Object.getOwnPropertyDescriptor(entity, 'linkedArgs')?.value
        if (!hasLinkedStepArguments(args)) {
            return build(entity)
        }
        const keys = Reflect.ownKeys(entity)
        const values = []
        for (const key of keys) {
            const property = Object.getOwnPropertyDescriptor(entity, key)
            if (!('value' in property) || typeof property.value === 'function') {
                return build(entity)
            }
            values.push(property.value)
        }
        let variants = StepGeometryScope.#activeScope[kind].get(args)
        if (variants) {
            for (const entry of variants) {
                if (
                    keys.length === entry.keys.length &&
                    keys.every((key, index) => key === entry.keys[index] && Object.is(values[index], entry.values[index]))
                ) {
                    owners.set(entity, entry.result)
                    return entry.result
                }
            }
        } else {
            variants = []
            StepGeometryScope.#activeScope[kind].set(args, variants)
        }
        const result = build(entity)
        if (result && typeof result === 'object') {
            StepGeometryScope.#activeScope.ownedDescriptors.add(result)
        }
        variants.push({ keys, values, result })
        owners.set(entity, result)
        return result
    }

    /**
     * Returns an opaque ownership lifetime without retaining the scope's STEP graph or converted descriptors.
     * @param {unknown} descriptor Descriptor used by the operation; primitives are never owned.
     * @returns {object|null} The active scope's ownership token when that scope owns the descriptor, otherwise null.
     */
    static descriptorOwner(descriptor) {
        const scope = StepGeometryScope.#activeScope
        if (scope === null) {
            return null
        }
        // Consecutive queries mostly repeat one descriptor. The owned set only grows while its
        // scope is active, so a descriptor found there once stays owned until the scope ends.
        // The memo lives on the scope record and therefore ends with it; only positive answers
        // are remembered because a later add() can still make an unowned object owned.
        if (descriptor === scope.lastOwnedDescriptor) {
            return scope.ownership
        }
        if (!scope.ownedDescriptors.has(descriptor)) {
            return null
        }
        scope.lastOwnedDescriptor = descriptor
        return scope.ownership
    }

    /**
     * Copies operation-owned read-only geometry for an independent evaluator identity.
     * Pcurve construction/geometric analysis and the mesher own separate adaptors over the same
     * surface. Preserve that separation while retaining a common exact-data witness.
     * Foreign values retain the ordinary spread-copy behavior and fresh key inspection.
     * @param {object} source Read-only converted geometry or an ordinary foreign descriptor.
     * @returns {object} Independent root; unchanged owned data stays read-only in this scope.
     */
    static copyForIndependentEvaluation(source) {
        const copy = { ...source }
        if (!StepGeometryScope.descriptorOwner(source) || Array.isArray(source)) {
            return copy
        }
        const prototype = Object.getPrototypeOf(source)
        if (prototype !== Object.prototype && prototype !== null) {
            return copy
        }
        const keys = Reflect.ownKeys(source)
        const copiedKeys = Reflect.ownKeys(copy)
        if (keys.length !== copiedKeys.length || !keys.every((key, index) => key === copiedKeys[index])) {
            return copy
        }
        for (const key of keys) {
            const original = Object.getOwnPropertyDescriptor(source, key)
            const cloned = Object.getOwnPropertyDescriptor(copy, key)
            if (
                typeof key !== 'string' ||
                !original ||
                !cloned ||
                !('value' in original) ||
                !('value' in cloned) ||
                !Object.is(original.value, cloned.value)
            ) {
                return copy
            }
        }
        StepGeometryScope.#activeScope.ownedDescriptors.add(copy)
        StepGeometryScope.#activeScope.keySources.set(copy, StepGeometryScope.#activeScope.keySources.get(source) ?? source)
        return copy
    }

    /**
     * Returns a scoped exact-data witness for validated independent read-only copies.
     * @param {object} descriptor Descriptor used by the operation.
     * @returns {unknown} Value produced by the current STEP geometry key source.
     */
    static keySource(descriptor) {
        return StepGeometryScope.#activeScope?.keySources.get(descriptor) ?? descriptor
    }

    /**
     * Retains immutable working geometry converted from one operation-owned support.
     * The solver adaptors share the converted surface while retaining independent
     * target/continuation state. Foreign descriptors still rebuild on every call.
     * @param {object} source Read-only converted support.
     * @param {string} variant Complete conversion identity, including length scale.
     * @param {function(): object} build Pure support conversion.
     * @returns {object} Operation-owned converted geometry, or an independent foreign result.
     */
    static resolveDerivedGeometry(source, variant, build) {
        if (!StepGeometryScope.descriptorOwner(source)) {
            return build()
        }
        const identity = StepGeometryScope.keySource(source)
        let variants = StepGeometryScope.#activeScope.derived.get(identity)
        if (!variants) {
            StepGeometryScope.#activeScope.derived.set(identity, (variants = new Map()))
        }
        if (variants.has(variant)) {
            return variants.get(variant)
        }
        const result = build()
        if (result && typeof result === 'object') {
            // Patch-local trim bounds belong to a separate wrapper, never this shared support.
            Object.freeze(result)
            StepGeometryScope.#activeScope.ownedDescriptors.add(result)
        }
        variants.set(variant, result)
        return result
    }
}
