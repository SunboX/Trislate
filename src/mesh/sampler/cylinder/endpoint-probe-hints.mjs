import { AnalyticSurfacePosition } from '../../../brep/surfaces/analytic/position.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'

/**
 * Applies the endpoint-cache lookups of projected line construction on a cylinder.
 *
 * line fitting projects the first, second, penultimate and last curve points. Each probe first searches the endpoints of
 * the preceding curve, within a tolerance that grows with the gaps of the probes before it. The last hit selects the
 * period in which the probes are repaired. On a cylinder the projected UVs themselves do not depend on a hit, so the
 * probe points and gaps of one curve interval are fixed, while precision, cache and hints belong to the visit.
 */
export class EndpointProbeHints {
    // line fitting visits both endpoints before their neighbours.
    static #PROBE_ORDER = [0, 3, 1, 2]
    static #SQUARE_COINCIDENCE_TOLERANCE = 1e-7 * 1e-7
    #points
    #precision
    #cache

    /**
     * Looks up all four probes in traversal order.
     * @param {number[][]} points First, second, penultimate and last curve points in working units.
     * @param {number[]|null} thresholds Result of `measureThresholds`, or null without preceding endpoints.
     * @param {number} precision pcurve construction working precision.
     * @param {{endpointProjectionCache?: {point: number[], uv: number[]}[], endpointProjectionSeeds?: (number[]|null)[]}} settings
     *     Preceding endpoints in traversal order, and the explicit hints that replace them when there are none.
     * @param {boolean} [recordsRange=false] Whether to collect the precision interval that keeps every lookup result.
     */
    constructor(points, thresholds, precision, settings, recordsRange = false) {
        const cache = settings.endpointProjectionCache
        this.#points = points
        this.#precision = precision
        this.#cache = cache?.length ? cache : null
        /** @type {number} Position of the last probe with a hint, or -1. */
        this.savedIndex = -1
        /** @type {number} U of that hint, or zero. */
        this.savedU = 0
        /** @type {(number[]|null)[]} Hints of the two curve endpoints. */
        this.endpointSeeds = [null, null]
        // A memoized chord may serve another precision only while every observed
        // strict cache comparison and the subsequent normal-line check still agree.
        /** @type {{exclusiveMinimum: number, inclusiveMaximum: number, approximation?: object}|null} Equivalent squared tolerances. */
        this.toleranceRange = recordsRange ? { exclusiveMinimum: -Infinity, inclusiveMaximum: Infinity } : null
        const precisionSquared = precision * precision > 1 ? EndpointProbeHints.#SQUARE_COINCIDENCE_TOLERANCE : precision * precision
        for (let step = 0; step < 4; step += 1) {
            const index = EndpointProbeHints.#PROBE_ORDER[step]
            const endpoint = index === 0 ? 0 : index === 3 ? 1 : -1
            const seed = this.#cache
                ? this.#findEntry(points[index], Math.max(precisionSquared, thresholds[step]), thresholds[step], this.toleranceRange)?.uv
                : settings.endpointProjectionSeeds?.[endpoint]
            if (seed) {
                this.savedIndex = index
                this.savedU = seed[0]
                if (endpoint >= 0) {
                    this.endpointSeeds[endpoint] = seed
                }
            }
        }
    }

    /**
     * Measures how line fitting enlarges its squared cache tolerance from one lookup to the next.
     * @param {object} surface Cylinder in working coordinates.
     * @param {number[][]} points First, second, penultimate and last curve points in working units.
     * @param {number[][]} probes Their canonical UVs before any periodic repair.
     * @returns {number[]} Least squared tolerance of each lookup in visiting order.
     */
    static measureThresholds(surface, points, probes) {
        const thresholds = [EndpointProbeHints.#SQUARE_COINCIDENCE_TOLERANCE, 0, 0, 0]
        for (let step = 0; step < 3; step += 1) {
            const index = EndpointProbeHints.#PROBE_ORDER[step]
            const projected = AnalyticSurfacePosition.evaluateCylinderPosition(surface, probes[index][0], probes[index][1])
            const gap = Math.sqrt(PlanarGeometry.squaredDistance3D(points[index], projected))
            thresholds[step + 1] = Math.max(thresholds[step], gap * gap)
        }
        return thresholds
    }

    /**
     * Applies the retained-probe and fresh endpoint-cache branches of pcurve fitting after line fitting rejects the chord.
     * The retained-point branch saves the repaired probe itself. Recomputed points search again at the squared working precision and
     * save the previous curve's UV.
     * @param {boolean} recompute Whether the periodic repair asked for new projections.
     * @param {number[][]} endpoints Repaired UVs of both endpoints.
     * @returns {(number[]|null)[]} Saved UVs of both endpoints.
     */
    resolveApproximationSeeds(recompute, endpoints) {
        const seeds = this.endpointSeeds
        if (!recompute) {
            return [seeds[0] ? endpoints[0] : null, seeds[1] ? endpoints[1] : null]
        }
        if (!this.#cache) {
            return seeds
        }
        const precisionSquared = this.#precision * this.#precision
        let range = null
        if (this.toleranceRange) {
            range = { exclusiveMinimum: -Infinity, inclusiveMaximum: Infinity }
            this.toleranceRange.approximation = range
        }
        return [
            this.#findEntry(this.#points[0], precisionSquared, -Infinity, range)?.uv ?? null,
            this.#findEntry(this.#points[3], precisionSquared, -Infinity, range)?.uv ?? null
        ]
    }

    /**
     * Compares the resolved lookups with those a later reader would make from the explicit hints alone. Wire validation can
     * then read an original ellipse without replaying the predecessor's full 3D/UV cache: line fitting must have saved the
     * same last matching probe, and the projection walk must start on the same periodic branch.
     * @param {(number[]|null)[]|undefined} hints Explicit endpoint hints of the visit.
     * @param {boolean} recompute Whether the periodic repair asked for new projections.
     * @param {(number[]|null)[]} approximationSeeds Result of `resolveApproximationSeeds`.
     * @param {number[][]} endpoints Repaired UVs passed to that method.
     * @returns {boolean} Whether the hints alone select the same continuation.
     */
    matchesHints(hints, recompute, approximationSeeds, endpoints) {
        const hintIndex = hints?.[1] ? 3 : hints?.[0] ? 0 : -1
        const hint = hintIndex === 3 ? hints[1] : hints?.[0]
        const initial = recompute ? hints?.[0] : hints?.[0] ? endpoints[0] : null
        return (
            this.savedIndex === hintIndex &&
            (hintIndex < 0 || Object.is(this.savedU, hint[0])) &&
            Array.isArray(approximationSeeds[0]) === Array.isArray(initial) &&
            Object.is(approximationSeeds[0]?.[0], initial?.[0])
        )
    }

    /**
     * Finds the first preceding endpoint within a strict squared tolerance.
     * @param {number[]} point Probe in working units.
     * @param {number} toleranceSquared Current squared tolerance.
     * @param {number} threshold Squared tolerance that applies at every precision, so smaller distances say nothing about it.
     * @param {{exclusiveMinimum: number, inclusiveMaximum: number}|null} range Receives each comparison that depends on the precision.
     * @returns {{point: number[], uv: number[]}|undefined} Matching entry in cache order.
     */
    #findEntry(point, toleranceSquared, threshold, range) {
        const cache = this.#cache
        for (let index = 0; index < cache.length; index += 1) {
            const distance = PlanarGeometry.squaredDistance3D(cache[index].point, point)
            const hit = distance < toleranceSquared
            if (range && distance >= threshold) {
                if (hit) {
                    range.exclusiveMinimum = Math.max(range.exclusiveMinimum, distance)
                } else {
                    range.inclusiveMaximum = Math.min(range.inclusiveMaximum, distance)
                }
            }
            if (hit) {
                return cache[index]
            }
        }
        return undefined
    }
}
