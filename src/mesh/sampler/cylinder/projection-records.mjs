import { resolveSavedPeriodStart } from '../bspline/projected-pcurves/endpoints/saved-period.mjs'
import { BsplinePcurveWalk } from '../bspline/projected-pcurves/projection-walk.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'
import { EndpointProbeHints } from './endpoint-probe-hints.mjs'

/**
 * Holds the pcurves that curve projection onto a surface fitted for one curve interval on one cylinder.
 *
 * Topology repair projects an edge once for each owner and every later algorithm reads the stored curve. The importer asks
 * for the same projection from the periodic replay, the wire checks, the bounds and the mesher. Those visits differ in
 * precision and in the endpoints of the preceding curve, which pcurve construction uses only to select a period, to reject
 * the endpoint chord and, for a collapsed lattice, to separate its last two points. This class repeats the inexpensive
 * endpoint lookups and the period repair of line fitting on the retained probes. A fit applies where they end alike.
 */
export class CylinderProjectionRecords {
    #lattice
    #scale
    /** @type {import('./types.mjs').CylinderProjectionRecord[]} */
    #records = []

    /**
     * Starts the records of one interval with the probes of its first projection.
     * @param {import('./types.mjs').CylinderProbeLattice} lattice Probes captured by the cylinder projector. They stay unmodified.
     * @param {number} scale Working units per source unit.
     */
    constructor(lattice, scale) {
        this.#lattice = lattice
        this.#scale = scale
    }

    /**
     * Finds an earlier fit whose period, starting point and rejected chord repeat for the current visit.
     * @param {number} precision pcurve construction working precision.
     * @param {import('./types.mjs').EndpointHintSettings} settings Endpoint hints of this visit.
     * @param {import('../bspline/projected-pcurves/cache/pcurve-retention.mjs').PcurveRetentionCache} storage Bounded storage of the mesh operation.
     * @param {{sameContinuation: boolean}|null} [transfer=null] Receives on a match whether the explicit hints alone continue alike.
     * @returns {unknown} The value retained with that fit, or null when this projection is new.
     */
    find(precision, settings, storage, transfer = null) {
        const { points, probes, thresholds } = this.#lattice
        const hints = new EndpointProbeHints(points, thresholds, precision, settings)
        const repaired = [probes[0].slice(), probes[1].slice(), probes[2].slice(), probes[3].slice()]
        const recompute = BsplinePcurveWalk.unwrapEndpointProbes(
            repaired,
            0,
            Math.PI * 2,
            hints.savedIndex,
            hints.savedU
        )
        const endpoints = [repaired[0], repaired[3]]
        const seeds = hints.resolveApproximationSeeds(recompute, endpoints)
        const start = CylinderProjectionRecords.#start(seeds[0])
        const workingStart = CylinderProjectionRecords.#workingStart(seeds[0], this.#scale)
        const tolerance = CylinderProjectionRecords.#chordTolerance(precision)
        for (let index = 0; index < this.#records.length; index += 1) {
            const record = this.#records[index]
            if (
                record.recompute !== recompute ||
                !Object.is(record.firstU, repaired[0][0]) ||
                !Object.is(record.lastU, repaired[3][0]) ||
                !Object.is(record.start, start) ||
                !Object.is(record.workingStart, workingStart) ||
                !(tolerance < record.chordDistance || tolerance === record.tolerance) ||
                (record.fitPrecision !== null && record.fitPrecision !== precision)
            ) {
                continue
            }
            const retained = storage.get(record)
            if (retained === undefined) {
                continue
            }
            if (transfer) {
                transfer.sameContinuation = hints.matchesHints(settings.endpointProjectionSeeds, recompute, seeds, endpoints)
            }
            return retained
        }
        return null
    }

    /**
     * Retains a completed fit together with everything it derived from its precision and hints.
     * @param {{recompute: boolean, endpoints: number[][], endpointSeeds: (number[]|null)[], normalLineCheck: object}} projection
     *     Rejected endpoint chord of this visit.
     * @param {number} precision pcurve construction working precision.
     * @param {number|null} fitPrecision The same precision if the interpolation read it, otherwise null.
     * @param {object|function(): object} value Private snapshot returned to later visits.
     * @param {number} bytes Estimated storage of the snapshot.
     * @param {import('../bspline/projected-pcurves/cache/pcurve-retention.mjs').PcurveRetentionCache} storage Bounded storage of the mesh operation.
     * @returns {void}
     */
    retain(projection, precision, fitPrecision, value, bytes, storage) {
        const { recompute, endpoints, endpointSeeds, normalLineCheck } = projection
        const record = {
            recompute,
            firstU: endpoints[0][0],
            lastU: endpoints[1][0],
            start: CylinderProjectionRecords.#start(endpointSeeds[0]),
            workingStart: CylinderProjectionRecords.#workingStart(endpointSeeds[0], this.#scale),
            tolerance: CylinderProjectionRecords.#chordTolerance(precision),
            // line fitting stops at its first station outside the tolerance, so every smaller tolerance rejects the chord too.
            // A singular normal selects another test, which is only known to repeat at the same precision.
            chordDistance: normalLineCheck.isRegular ? normalLineCheck.maximumNormalLineDistance : -Infinity,
            fitPrecision
        }
        const records = this.#records
        if (storage.set(record, value, bytes + 256, () => records.splice(records.indexOf(record), 1))) {
            records.push(record)
        }
    }

    /**
     * Reduces the saved starting endpoint to what pcurve fitting reads of it, its presence and its period.
     * @param {number[]|null} seed Saved starting endpoint after line fitting.
     * @returns {number|null} Lower limit of its period, or null without a saved start.
     */
    static #start(seed) {
        return seed ? resolveSavedPeriodStart(seed[0]) : null
    }

    /**
     * Reads the same starting coordinate as the spline walk, which prefers unrounded transferred coordinates.
     * @param {number[]|null} seed Saved starting endpoint after line fitting.
     * @param {number} scale Working units per source unit.
     * @returns {number|null} Lower limit of its period, or null without a saved start.
     */
    static #workingStart(seed, scale) {
        return seed ? resolveSavedPeriodStart((WorkingUv.read(seed, [1, scale]) ?? seed)[0]) : null
    }

    /**
     * Limits the working precision as line fitting does before its normal-line test.
     * @param {number} precision pcurve construction working precision.
     * @returns {number} Distance tolerance of the chord test.
     */
    static #chordTolerance(precision) {
        return precision * precision > 1 ? 1e-7 : precision
    }
}
