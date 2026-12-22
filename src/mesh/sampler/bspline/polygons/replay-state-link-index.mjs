import { BoundaryConstraintEdges } from './boundary-constraint-edges.mjs'
import { NodeLinkIncidence } from './node-incidence.mjs'

/** @import { IndexedReplayLink, ReplayGraph } from './types.mjs' */

/**
 * Maps unordered node pairs to link IDs, with Map get/set/delete semantics and no per-update allocation.
 *
 * Pairs of int32-range node indices with an int32 link ID live in an open-addressing table on typed
 * arrays: linear probing over a power-of-two capacity, at most half full, with backward-shift deletion,
 * so links that are removed and recreated never leave tombstones or force a rehash. Every other key or
 * value goes to an ordinary Map under the former key. A key is stored in exactly one of the two places.
 */
class NodePairTable {
    // Low endpoint of an empty bucket; real low endpoints are never negative.
    static #EMPTY = -1

    #lows = new Int32Array(64).fill(NodePairTable.#EMPTY)
    #highs = new Int32Array(64)
    #ids = new Int32Array(64)
    #count = 0
    /** @type {Map<number|string, unknown>} */
    #other = new Map()

    /**
     * Reads the link stored for an unordered pair.
     * @param {number} first One endpoint.
     * @param {number} last Other endpoint.
     * @returns {unknown} Stored link ID, or undefined when the pair is absent.
     */
    get(first, last) {
        const low = Math.min(first, last)
        const high = Math.max(first, last)
        if (NodePairTable.#isTableKey(low, high)) {
            const slot = this.#find(low, high)
            if (slot >= 0) {
                return this.#ids[slot]
            }
            if (this.#other.size === 0) {
                return undefined
            }
        }
        return this.#other.get(NodePairTable.#otherKey(low, high))
    }

    /**
     * Stores the link of an unordered pair, replacing an earlier one.
     * @param {number} first One endpoint.
     * @param {number} last Other endpoint.
     * @param {unknown} id Link ID.
     * @returns {void}
     */
    set(first, last, id) {
        const low = Math.min(first, last)
        const high = Math.max(first, last)
        if (!NodePairTable.#isTableKey(low, high)) {
            this.#other.set(NodePairTable.#otherKey(low, high), id)
            return
        }
        // Only int32 IDs fit the table; -0 stays in the Map so that reads return it unchanged.
        if (id !== (id | 0) || Object.is(id, -0)) {
            this.#remove(low, high)
            this.#other.set(NodePairTable.#otherKey(low, high), id)
            return
        }
        if (this.#other.size !== 0) {
            this.#other.delete(NodePairTable.#otherKey(low, high))
        }
        const existing = this.#find(low, high)
        if (existing >= 0) {
            this.#ids[existing] = id
            return
        }
        if ((this.#count + 1) * 2 > this.#lows.length) {
            this.#grow()
        }
        const mask = this.#lows.length - 1
        let slot = NodePairTable.#hash(low, high) & mask
        while (this.#lows[slot] !== NodePairTable.#EMPTY) {
            slot = (slot + 1) & mask
        }
        this.#lows[slot] = low
        this.#highs[slot] = high
        this.#ids[slot] = id
        this.#count++
    }

    /**
     * Removes the link stored for an unordered pair.
     * @param {number} first One endpoint.
     * @param {number} last Other endpoint.
     * @returns {void}
     */
    delete(first, last) {
        const low = Math.min(first, last)
        const high = Math.max(first, last)
        if (NodePairTable.#isTableKey(low, high)) {
            this.#remove(low, high)
            if (this.#other.size === 0) {
                return
            }
        }
        this.#other.delete(NodePairTable.#otherKey(low, high))
    }

    /**
     * Removes a table entry and shifts later probes back so that no gap interrupts their sequence.
     * @param {number} low Smaller endpoint.
     * @param {number} high Larger endpoint.
     * @returns {void}
     */
    #remove(low, high) {
        let gap = this.#find(low, high)
        if (gap < 0) {
            return
        }
        const mask = this.#lows.length - 1
        let slot = gap
        for (;;) {
            slot = (slot + 1) & mask
            const entryLow = this.#lows[slot]
            if (entryLow === NodePairTable.#EMPTY) {
                break
            }
            const home = NodePairTable.#hash(entryLow, this.#highs[slot]) & mask
            // The entry may move into the gap only if its home bucket is not cyclically inside (gap, slot].
            const reachable = gap <= slot ? home <= gap || home > slot : home <= gap && home > slot
            if (reachable) {
                this.#lows[gap] = entryLow
                this.#highs[gap] = this.#highs[slot]
                this.#ids[gap] = this.#ids[slot]
                gap = slot
            }
        }
        this.#lows[gap] = NodePairTable.#EMPTY
        this.#count--
    }

    /**
     * Finds the bucket of a table pair.
     * @param {number} low Smaller endpoint, a nonnegative int32.
     * @param {number} high Larger endpoint, an int32.
     * @returns {number} Bucket index, or -1 when the pair is absent.
     */
    #find(low, high) {
        const lows = this.#lows
        const mask = lows.length - 1
        let slot = NodePairTable.#hash(low, high) & mask
        for (let entryLow = lows[slot]; entryLow !== NodePairTable.#EMPTY; entryLow = lows[slot]) {
            if (entryLow === low && this.#highs[slot] === high) {
                return slot
            }
            slot = (slot + 1) & mask
        }
        return -1
    }

    /**
     * Doubles the table and reinserts every entry.
     * @returns {void}
     */
    #grow() {
        const lows = this.#lows
        const highs = this.#highs
        const ids = this.#ids
        const capacity = lows.length * 2
        const mask = capacity - 1
        this.#lows = new Int32Array(capacity).fill(NodePairTable.#EMPTY)
        this.#highs = new Int32Array(capacity)
        this.#ids = new Int32Array(capacity)
        for (let index = 0; index < lows.length; index++) {
            if (lows[index] === NodePairTable.#EMPTY) {
                continue
            }
            let slot = NodePairTable.#hash(lows[index], highs[index]) & mask
            while (this.#lows[slot] !== NodePairTable.#EMPTY) {
                slot = (slot + 1) & mask
            }
            this.#lows[slot] = lows[index]
            this.#highs[slot] = highs[index]
            this.#ids[slot] = ids[index]
        }
    }

    /**
     * Reports whether a sorted pair belongs to the typed table: the former triangular-key domain.
     * @param {number} low Smaller endpoint.
     * @param {number} high Larger endpoint.
     * @returns {boolean} Whether both endpoints are integers in [0, 2^26].
     */
    static #isTableKey(low, high) {
        return low >= 0 && high <= 2 ** 26 && Number.isInteger(low) && Number.isInteger(high)
    }

    /**
     * Builds the Map key used outside the typed table, equal to the former `#pairKey` result.
     * @param {number} low Smaller endpoint.
     * @param {number} high Larger endpoint.
     * @returns {number|string} Triangular number for table-domain pairs, canonical string otherwise.
     */
    static #otherKey(low, high) {
        return NodePairTable.#isTableKey(low, high) ? (high * (high + 1)) / 2 + low : BoundaryConstraintEdges.edgeKey(low, high)
    }

    /**
     * Mixes two int32 endpoints into a bucket hash (multiplicative hashing with a final avalanche step).
     * @param {number} low Smaller endpoint.
     * @param {number} high Larger endpoint.
     * @returns {number} Unsigned 32-bit hash.
     */
    static #hash(low, high) {
        let hash = Math.imul(high, 0x9e3779b1) ^ Math.imul(low + 0x7f4a7c15, 0x85ebca77)
        hash ^= hash >>> 15
        hash = Math.imul(hash, 0x2c1b3c6d)
        return (hash ^ (hash >>> 12)) >>> 0
    }
}

/**
 * Owns the derived endpoint lookup of one replay graph and publishes its compatibility links.
 *
 * An owned graph with private endpoint chains needs no pair table: both vertices of a link list it, so the
 * lookup follows their chains. Every other graph keeps a pair table in step with its links.
 */
export class ReplayLinkIndex {
    static #indexes = new WeakMap()

    // Null while the graph's own endpoint chains answer every lookup.
    /** @type {NodePairTable|null} */
    #pairs
    #owned

    /**
     * Creates an endpoint lookup in the graph's physical link order.
     * @param {ReplayGraph} state Replay graph with current live links in allocation order.
     * @param {boolean} owned Whether the graph is exclusively owned by the triangulation builder.
     */
    constructor(state, owned) {
        this.#owned = owned
        this.#pairs = owned && state.nodeLinks instanceof NodeLinkIncidence ? null : ReplayLinkIndex.#buildPairs(state)
    }

    /**
     * Builds a derived index for separately mutable or externally supplied replay maps.
     * @param {ReplayGraph} state Replay graph whose current live links supply the index.
     * @param {boolean} [owned=false] Whether the builder exclusively owns the graph. The private endpoint chains of an
     * owned graph must already list its live links.
     * @returns {void} Updates the supplied state.
     */
    static rebuild(state, owned = false) {
        ReplayLinkIndex.#indexes.set(state, new ReplayLinkIndex(state, owned))
    }

    /**
     * Collects the live links of a graph in a new pair table.
     * @param {ReplayGraph} state Replay graph whose links are read in allocation order.
     * @returns {NodePairTable} Table holding the last link of every endpoint pair.
     */
    static #buildPairs(state) {
        const pairs = new NodePairTable()
        for (const link of state?.links?.values?.() ?? []) {
            pairs.set(link.firstNode, link.lastNode, link.id)
        }
        return pairs
    }

    /**
     * Looks up an endpoint pair in this graph's current representation.
     * @param {ReplayGraph} state Graph this index belongs to.
     * @param {number} first First endpoint index.
     * @param {number} last Second endpoint index.
     * @returns {unknown} Stored link ID, or undefined when the pair is absent.
     */
    #find(state, first, last) {
        if (this.#pairs === null) {
            if (state.nodeLinks instanceof NodeLinkIncidence) {
                return state.nodeLinks.findLink(first, last, state.links)
            }
            // The endpoint chains were handed out; the links themselves still supply the lookup.
            this.#pairs = ReplayLinkIndex.#buildPairs(state)
        }
        return this.#pairs.get(first, last)
    }

    /**
     * Reports whether the triangulation builder still owns the graph's endpoint lookup exclusively.
     * An owned graph has not published its string endpoint keys: `linkIdsByKey` is not maintained and the
     * typed pair table answers every lookup. A graph without an index, or with a published one, is not owned.
     * @param {ReplayGraph} state Graph whose endpoint index is queried; it is not modified.
     * @returns {boolean} Whether an owned endpoint index is registered for the graph.
     */
    static isOwned(state) {
        return ReplayLinkIndex.#indexes.get(state)?.#owned === true
    }

    /**
     * Drops a completed triangle-only operation or publishes writable maps before returning a live graph.
     * Like the preexisting map, Map.values() retains physical allocation/deletion order.
     * Both diagnostic maps can then change independently.
     * @param {ReplayGraph} state Graph with live links and a compatibility map.
     * @param {boolean} [retainState=true] Whether callers will continue to use the graph.
     * @returns {ReplayGraph|undefined} Published graph, or undefined after releasing a completed graph.
     */
    static release(state, retainState = true) {
        if (!retainState) {
            ReplayLinkIndex.#indexes.delete(state)
            return undefined
        }
        const index = ReplayLinkIndex.#forState(state)
        if (index.#owned) {
            for (const link of state.links.values()) {
                state.linkIdsByKey.set(BoundaryConstraintEdges.edgeKey(link.firstNode, link.lastNode), link.id)
            }
            index.#owned = false
            // The caller may now replace the links or the endpoint lists independently.
            index.#pairs ??= ReplayLinkIndex.#buildPairs(state)
        }
        return state
    }

    /**
     * Copies the endpoint map for a writable replay branch. A private source has yet to publish its
     * endpoint keys. Its physical link allocation order supplies the initial Map for the new branch.
     * @param {ReplayGraph} state Source graph, private or independently writable.
     * @returns {Map<string, number>} Independent compatibility map with the source's insertion order.
     */
    static copyStoredIds(state) {
        const keys = new Map(state?.linkIdsByKey ?? [])
        if (ReplayLinkIndex.#indexes.get(state)?.#owned) {
            for (const link of state.links.values()) {
                keys.set(BoundaryConstraintEdges.edgeKey(link.firstNode, link.lastNode), link.id)
            }
        }
        return keys
    }

    /**
     * Registers a link and, for a normal insertion into an exposed graph, its external string key.
     * @param {ReplayGraph} state Graph whose compatibility map may be published.
     * @param {IndexedReplayLink} link Live link whose endpoints and ID are registered.
     * @param {boolean} [recordCompatibility=false] Whether to write the public string key for an exposed graph.
     * @returns {void} Updates the supplied state.
     */
    static register(state, link, recordCompatibility = false) {
        const index = ReplayLinkIndex.#forState(state)
        if (recordCompatibility && !index.#owned) {
            state.linkIdsByKey.set(BoundaryConstraintEdges.edgeKey(link.firstNode, link.lastNode), link.id)
        }
        index.#pairs?.set(link.firstNode, link.lastNode, link.id)
    }

    /**
     * Forgets the current link, retaining a newer substitution at its former endpoints.
     * @param {ReplayGraph} state Graph whose endpoint index is being queried or updated.
     * @param {IndexedReplayLink} link Live or recently removed link.
     * @returns {void} Updates the supplied state.
     */
    static unregister(state, link) {
        const index = ReplayLinkIndex.#forState(state)
        if (index.#owned || index.#pairs.get(link.firstNode, link.lastNode) === link.id) {
            index.#pairs?.delete(link.firstNode, link.lastNode)
        }
    }

    /**
     * Keeps externally writable endpoint maps synchronized after the link's physical removal.
     * @param {ReplayGraph} state Graph whose compatibility map may be published.
     * @param {IndexedReplayLink} link Removed link whose endpoint key may be exposed.
     * @returns {void} Updates the supplied state.
     */
    static forgetStoredKey(state, link) {
        if (!ReplayLinkIndex.#forState(state).#owned) {
            state.linkIdsByKey.delete(BoundaryConstraintEdges.edgeKey(link.firstNode, link.lastNode))
        }
    }

    /**
     * Reads an exact stored frontier occurrence, including externally replaced map entries.
     * @param {ReplayGraph} state Graph whose compatibility map may be published.
     * @param {number} first First endpoint index.
     * @param {number} last Second endpoint index.
     * @returns {number|undefined} Stored link ID, or undefined when the pair is absent.
     */
    static findStoredId(state, first, last) {
        const index = ReplayLinkIndex.#indexes.get(state)
        return index && index.#owned
            ? index.#find(state, first, last)
            : state.linkIdsByKey.get(BoundaryConstraintEdges.edgeKey(first, last))
    }

    /**
     * Finds one live link. Private builders have a single authoritative endpoint lookup.
     * Caller-provided and previously published states retain the original slot validation and
     * fallback against their independently mutable compatibility map.
     * @param {ReplayGraph} state Graph with live links and a compatibility map.
     * @param {number} first First endpoint index.
     * @param {number} last Second endpoint index.
     * @returns {unknown} Value produced by the current replay state link ID.
     */
    static resolveId(state, first, last) {
        const index = ReplayLinkIndex.#forState(state)
        const id = index.#find(state, first, last)
        if (index.#owned) {
            return id
        }
        const link = id === undefined ? undefined : state.links.get(id)
        const low = Math.min(first, last)
        const high = Math.max(first, last)
        if (link && Math.min(link.firstNode, link.lastNode) === low && Math.max(link.firstNode, link.lastNode) === high) {
            return id
        }
        if (id !== undefined) {
            index.#pairs.delete(first, last)
        }
        const recordedId = state.linkIdsByKey.get(BoundaryConstraintEdges.edgeKey(low, high))
        const recorded = recordedId === undefined ? undefined : state.links.get(recordedId)
        if (!recorded) {
            return undefined
        }
        index.#pairs.set(recorded.firstNode, recorded.lastNode, recorded.id)
        return recordedId
    }

    /**
     * Returns the existing endpoint index, or reconstructs it from a caller's live links.
     * @param {ReplayGraph} state Graph whose endpoint index is being queried or updated.
     * @returns {ReplayLinkIndex} Current derived endpoint index.
     */
    static #forState(state) {
        let index = ReplayLinkIndex.#indexes.get(state)
        if (!index) {
            ReplayLinkIndex.rebuild(state)
            index = ReplayLinkIndex.#indexes.get(state)
        }
        return index
    }
}
