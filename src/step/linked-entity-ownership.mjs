/** Supplies the existing linked argument object as the receiver for a private field. */
class ArgumentStorage {
    /**
     * Adopts the original linked list, retaining its Array prototype and identity.
     * @param {object} args Storage whose ownership is being registered.
     */
    constructor(args) {
        return args
    }
}

/** Marks the storage itself without adding an own property visible to reflection or serialization. */
class LinkedArguments extends ArgumentStorage {
    #linked

    /**
     * Checks the private field on the actual receiver. Copies, including structured clones, start unmarked.
     * @param {object} args Candidate linked argument storage.
     * @returns {boolean} Whether the linker retained this exact object.
     */
    static owns(args) {
        return #linked in args
    }
}

// Existing direct callers can also use non-object weak keys supported by their runtime.
const otherWeakKeys = new WeakSet()

/**
 * Records the ownership of a resolved argument list, retaining its original identity.
 * Each record can carry its own private marker after STEP record numbering.
 * This avoids a global weak-table insertion per record in a large exchange.
 * @template T
 * @param {T} args Linked argument storage or another valid weak key.
 * @returns {T} The same storage, marked as linker-owned.
 * @throws {TypeError} If the supplied value cannot be a weak key.
 */
export function retainLinkedStepArguments(args) {
    if (args === null || typeof args !== 'object') {
        otherWeakKeys.add(args)
        return args
    }
    if (!LinkedArguments.owns(args)) {
        new LinkedArguments(args)
    }
    return args
}

/**
 * Identifies linker-owned arguments, including those shared with shallow topology and transfer wrappers.
 * @param {unknown} args Candidate argument storage.
 * @returns {boolean} Whether the linker registered the supplied identity.
 */
export function hasLinkedStepArguments(args) {
    if (args === null || typeof args !== 'object') {
        return otherWeakKeys.has(args)
    }
    return LinkedArguments.owns(args)
}
