import { StepGeometryScope } from './descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../transfer/private-step-meshing-scope.mjs'
import { createExactDataKey } from '../../../runtime/exact-data-key.mjs'

/**
 * Interns exact geometry encodings during a geometry cache operation.
 * Topology transfer context retains converted geometry. Only descriptors covered by that
 * read-only ownership contract may skip repeated encoding; foreign descriptors
 * and working copies are inspected afresh, including every field and signed zero.
 */
export class ExactOperationGeometryKeys {
    // Preserve the cache key and its byte charge for ['generated-pcurve-geometry', descriptor].
    static #tuplePrefix = 'a2:' + createExactDataKey('generated-pcurve-geometry')
    #owned = new WeakMap()
    #nextId = 1
    #cache

    /**
     * Shares the operation scratch budget, including its canonical geometry encodings.
     * @param {{get: function(string): unknown, set: function(string, number, number): unknown}} cache Bounded scratch storage for this operation.
     */
    constructor(cache) {
        this.#cache = cache
    }

    /**
     * Encodes a transferred face support once across pcurve projection, extrema
     * and curve on a surface retention. All three adapt the same surface while
     * maintaining their own evaluator state. The encoding is stored on the support's
     * private per-import geometry state, so faces that alternate between supports reuse
     * it. That state is replaced when the descriptor scope changes and released when the
     * private import ends, so neither a changed descriptor nor a later import sees it.
     * @param {unknown} surface Support descriptor, possibly a separately owned evaluator copy.
     * @returns {string|null} Complete canonical encoding, or null for uncacheable data.
     */
    static supportKey(surface) {
        const input = StepMeshingScope.capturePrivateStepGeometryInput(surface)
        const source = StepGeometryScope.keySource(surface)
        const state = input && StepMeshingScope.getUnobservedGeometryState(source)
        if (!state) {
            return createExactDataKey(surface)
        }
        // A null encoding is retained as well; only an absent field means not yet encoded.
        if (state.exactSupportKey === undefined) {
            state.exactSupportKey = createExactDataKey(source)
        }
        return state.exactSupportKey
    }

    /**
     * Returns a collision-free operation token, or uncacheable data for the ordinary key validator.
     * @param {unknown} value Complete curve or support descriptor.
     * @param {boolean} [faceSupport=false] Whether this is the geometric support of the face being processed.
     * @returns {number|unknown[]} Positive operation-local token, or flagged input when it cannot be encoded.
     */
    resolve(value, faceSupport = false) {
        const identity = StepGeometryScope.keySource(value)
        const state = StepMeshingScope.getUnobservedGeometryState(identity)
        const retained = state && this.#owned.get(state)
        if (retained) {
            return retained
        }
        const raw = faceSupport ? ExactOperationGeometryKeys.supportKey(value) : createExactDataKey(state ? identity : value)
        if (raw === null) {
            return ['data', value]
        }
        const key = ExactOperationGeometryKeys.#tuplePrefix + raw + 'p0:'
        let token = this.#cache.get(key)
        if (token === undefined) {
            token = this.#nextId++
            this.#cache.set(key, token, key.length * 2 + 128)
        }
        if (state) {
            this.#owned.set(state, token)
        }
        // Eviction never recycles IDs into still-live keys. Successful tokens and
        // the tagged fallback remain disjoint even for an uncacheable scalar.
        return token
    }
}
