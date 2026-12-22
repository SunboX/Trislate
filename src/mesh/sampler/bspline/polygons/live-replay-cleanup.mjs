import { ElementDomain } from './element-domain.mjs'
import { IndexedLinkMap } from './indexed-link-map.mjs'

/** @import { ReplayCleanupTracker, ReplayLink } from './types.mjs' */

/** Tracks live replay link allocations and maintains consistent cleanup state. */
export class LiveReplayCleanup {
    /** @type {WeakMap<object, ReplayCleanupTracker>} */
    static #trackers = new WeakMap()

    /**
     * Tracks incidence changes during an exclusively owned registered-node batch.
     * Triangle insertion and removal maintain the incident triangle lists,
     * and mesh link removal refuses links with live elements. Validate that invariant once;
     * those same mutation paths then identify every possible empty free link.
     * Link allocation order is retained separately because the deleted-ID queue must
     * match the former insertion-ordered Map sweep, even when IDs are reused.
     * @param {object} state Exclusively owned replay graph.
     * @returns {boolean} Whether incidence supports incremental cleanup.
     */
    static beginCleanup(state) {
        LiveReplayCleanup.#trackers.delete(state)
        if (!LiveReplayCleanup.#hasConsistentIncidence(state)) {
            return false
        }
        // Indexed storage numbers its registrations itself; other link maps need their own record of it.
        const indexed = state.links instanceof IndexedLinkMap
        const tracker = {
            links: state.links,
            triangles: state.triangles,
            orders: indexed ? null : new Map(),
            nextOrder: 0,
            pending: new Set()
        }
        for (const link of state.links.values()) {
            tracker.orders?.set(link.id, tracker.nextOrder++)
            if (!link.frontier && link.triangleIds.length === 0) {
                tracker.pending.add(link.id)
            }
        }
        LiveReplayCleanup.#trackers.set(state, tracker)
        return true
    }

    /**
     * Reports whether the graph's empty free links are being collected for an incremental cleanup.
     * @param {object} state Replay graph.
     * @returns {boolean} Whether links left without elements must be reported through `recordReplayEmptyLink`.
     */
    static isTracking(state) {
        return LiveReplayCleanup.#trackers.has(state)
    }

    /**
     * Checks that every live element is listed by each of its three links.
     *
     * The check is a pure predicate, so its traversal order is free. Element domain pages are read in
     * place, which keeps a private domain from handing out a record per element.
     * @param {object} state Replay graph with links and elements.
     * @returns {boolean} Whether all element-to-link incidences are mirrored on the links.
     */
    static #hasConsistentIncidence(state) {
        /**
         * Tests whether one link lists an element.
         * @param {number} edgeId Link ID.
         * @param {number} id Element ID.
         * @returns {boolean} Whether the link exists and lists the element.
         */
        const lists = (edgeId, id) => state.links.get(edgeId)?.triangleIds.includes(id) === true
        const domain = state.triangles
        if (domain instanceof ElementDomain) {
            let consistent = true
            domain.forEachId((id, page, offset) => {
                if (!consistent) {
                    return
                }
                if (page) {
                    consistent =
                        lists(Math.abs(page[offset]), id) && lists(Math.abs(page[offset + 1]), id) && lists(Math.abs(page[offset + 2]), id)
                } else {
                    consistent = domain.get(id).edgeIds.every((edgeId) => lists(edgeId, id))
                }
            })
            return consistent
        }
        for (const [id, triangle] of domain) {
            if (!triangle.edgeIds.every((edgeId) => lists(edgeId, id))) {
                return false
            }
        }
        return true
    }

    /**
     * Registers a new link's actual allocation position, including reused IDs.
     *
     * A worklist entry left from the former life of a recycled ID then refers to the new link and its
     * position. It is dropped when that link is not a free candidate.
     * @param {object} state Working state shared by this operation.
     * @param {ReplayLink} link Newly registered live link.
     * @returns {void} Updates the supplied state.
     */
    static recordReplayLinkAllocation(state, link) {
        const tracker = LiveReplayCleanup.#trackers.get(state)
        if (!tracker) {
            return
        }
        tracker.orders?.set(link.id, tracker.nextOrder++)
        if (!link.frontier && link.triangleIds.length === 0) {
            tracker.pending.add(link.id)
        } else {
            tracker.pending.delete(link.id)
        }
    }

    /**
     * Marks the last element's detachment without scanning unrelated links.
     * @param {object} state Working state shared by this operation.
     * @param {ReplayLink} link Live link whose element list or frontier state changed.
     * @returns {void} Updates the supplied state.
     */
    static recordReplayEmptyLink(state, link) {
        const tracker = LiveReplayCleanup.#trackers.get(state)
        if (!tracker || link.frontier || link.triangleIds.length !== 0) {
            return
        }
        if (tracker.orders?.has(link.id) === false) {
            LiveReplayCleanup.#trackers.delete(state)
        } else {
            tracker.pending.add(link.id)
        }
    }

    /**
     * Falls back to complete validation if a caller constructs an incomplete element.
     * @param {object} state Working state shared by this operation.
     * @returns {void} Updates the supplied state.
     */
    static invalidateCleanup(state) {
        LiveReplayCleanup.#trackers.delete(state)
    }

    /**
     * Cleans changed free links in the same allocation order as the complete sweep.
     * A whole-map replacement falls back to ordinary synchronization. Only the
     * incidence-maintaining mutation functions run inside this owned session.
     * @param {object} state Owned replay graph.
     * @param {function(object,number):void} removeLink Ordinary guarded mesh link removal operation.
     * @returns {boolean} Whether incremental synchronization handled this graph.
     */
    static synchronizeTrackedReplay(state, removeLink) {
        const tracker = LiveReplayCleanup.#trackers.get(state)
        if (!tracker) {
            return false
        }
        if (tracker.links !== state.links || tracker.triangles !== state.triangles) {
            LiveReplayCleanup.#trackers.delete(state)
            return false
        }
        if (tracker.pending.size === 0) {
            return true
        }
        const { links, orders } = tracker
        const pending = []
        for (const id of tracker.pending) {
            const link = links.get(id)
            if (links.has(id) && !link.frontier && link.triangleIds.length === 0) {
                pending.push({ id, order: orders ? orders.get(id) : links.allocationOrder(id) })
            }
        }
        tracker.pending.clear()
        // Removing a link changes no other link's elements or frontier state.
        pending.sort((first, second) => first.order - second.order)
        for (const { id } of pending) {
            removeLink(state, id)
        }
        return true
    }

    /**
     * Releases the batch's worklist when its graph is exported or ordinary insertion resumes.
     * @param {object} state Working state shared by this operation.
     * @returns {void} Updates the supplied state.
     */
    static endCleanup(state) {
        LiveReplayCleanup.#trackers.delete(state)
    }
}
