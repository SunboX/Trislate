import { StepMeshingScope } from './private-step-meshing-scope.mjs'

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
