import { resolveSavedPeriodStart } from '../bspline/projected-pcurves/endpoints/saved-period.mjs'
import { BsplinePcurveWalk } from '../bspline/projected-pcurves/projection-walk.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { InterpolatedPcurveCopy } from '../bspline/projected-pcurves/interpolated-pcurve-copy.mjs'
import { PcurveCopyFactory } from '../bspline/projected-pcurves/pcurve-copy-factory.mjs'

const PERIOD = Math.PI * 2

/**
 * Holds the pcurves that curve projection onto a surface produced for one curve interval on one cone.
 *
 * All visits have the same geometry, trim and units. They can differ in precision and in the two endpoints of the neighbouring
 * curves, which line fitting and pcurve fitting read only to select a period. This class repeats the period repair on the
 * retained probes, so hints that select the same period share one projection.
 */
export class ConicalProjectionRecords {
    /** @type {number[][]|null} */
    #probes = null
    /** @type {import('./types.mjs').ConicalProjectionRecord[]} */
    #records = []

    /**
     * Serves as the copy plan of the shared records in the projection cache. Their pcurves are copied individually.
     * @param {ConicalProjectionRecords} records Records of one projection key.
     * @returns {function(): ConicalProjectionRecords} Reader that returns the same records.
     */
    static share(records) {
        return () => records
    }

    /**
     * Finds the projection for a pair of endpoint hints, or builds and retains it.
     * @param {(number[]|null)[]|undefined} seeds Starting and ending UV of the neighbouring curves.
     * @param {function(import('./types.mjs').ConicalProjectionCapture): (object|null)} build Runs line fitting and, if needed, pcurve fitting.
     *     Receives a fresh record for the original probes and the measured chord distance.
     * @param {number|null} [precision=null] Source-unit precision, or null when included in the projection key.
     * @param {number|null} [tolerance=null] Effective working-unit line fitting tolerance, or null to require an exact precision match.
     * @returns {object|null} Independently mutable pcurve, or null if the projection fails.
     */
    resolve(seeds, build, precision = null, tolerance = null) {
        const storage = PcurveCache.getPreparedTransferStorage()
        if (!storage) {
            return build({ probes: null })
        }
        const start = seeds?.[0] ? resolveSavedPeriodStart(seeds[0][0]) : null
        let branch = this.#probes && ConicalProjectionRecords.#selectBranch(this.#probes, seeds)
        if (branch) {
            const copy = this.#find(branch, start, storage, precision, tolerance)
            if (copy) {
                return copy()
            }
        }
        const capture = { probes: null }
        const pcurve = build(capture)
        this.#probes ??= capture.probes
        if (pcurve && this.#probes) {
            branch ??= ConicalProjectionRecords.#selectBranch(this.#probes, seeds)
            this.#retain(pcurve, branch, start, storage, precision, capture.chordDistance)
        }
        return pcurve
    }

    /**
     * Finds a projection that started in the same period and kept the same repaired endpoints.
     * @param {{firstU: number, lastU: number, recompute: boolean}} branch Repaired endpoints of this visit.
     * @param {number|null} start Period of the starting hint.
     * @param {import('../bspline/projected-pcurves/cache/pcurve-retention.mjs').PcurveRetentionCache} storage Bounded storage of the mesh operation.
     * @param {number|null} precision Source-unit precision, or null if already part of the outer key.
     * @param {number|null} tolerance Effective working tolerance for a regular chord, or null to require the same precision.
     * @returns {(function(): object)|null} Factory of independent copies, or null for a new projection.
     */
    #find(branch, start, storage, precision, tolerance) {
        for (let index = 0; index < this.#records.length; index += 1) {
            const record = this.#records[index]
            // On a regular chord only the point-to-line distance comparisons depend on
            // precision. A singular or failed chord must replay at any new precision,
            // since pcurve fitting can use it again to repair its endpoint samples.
            if (
                record.recompute === branch.recompute &&
                Object.is(record.firstU, branch.firstU) &&
                Object.is(record.lastU, branch.lastU) &&
                Object.is(record.start, start) &&
                (Object.is(record.precision, precision) ||
                    (tolerance !== null && record.chordDistance != null && record.chordDistance <= tolerance))
            ) {
                return storage.get(record) ?? null
            }
        }
        return null
    }

    /**
     * Retains a completed projection. Its first reader keeps the original coefficients and may translate them.
     * @param {object} pcurve Fresh chord or interpolated spline.
     * @param {{firstU: number, lastU: number, recompute: boolean}} branch Repaired endpoints of this visit.
     * @param {number|null} start Period of the starting hint.
     * @param {import('../bspline/projected-pcurves/cache/pcurve-retention.mjs').PcurveRetentionCache} storage Bounded storage of the mesh operation.
     * @param {number|null} precision Source-unit precision, or null when included in the outer key.
     * @param {number|undefined} chordDistance Maximum working distance for an accepted regular chord, otherwise undefined.
     * @returns {void}
     */
    #retain(pcurve, branch, start, storage, precision, chordDistance) {
        const size = { bytes: 288 }
        const copy = InterpolatedPcurveCopy.create(pcurve, size) ?? PcurveCopyFactory.create(pcurve, size)
        const record = { recompute: branch.recompute, firstU: branch.firstU, lastU: branch.lastU, start, precision, chordDistance }
        const records = this.#records
        if (storage.set(record, copy, size.bytes, () => records.splice(records.indexOf(record), 1))) {
            records.push(record)
        }
    }

    /**
     * Repeats line fitting's periodic repair for the hints of this visit. The last probe with a hint selects the period.
     * @param {number[][]} probes Canonical UVs of the first, second, penultimate and last curve point. They stay unmodified.
     * @param {(number[]|null)[]|undefined} seeds Starting and ending UV hints.
     * @returns {{firstU: number, lastU: number, recompute: boolean}} Repaired endpoints and whether pcurve fitting projects them again.
     */
    static #selectBranch(probes, seeds) {
        const repaired = [probes[0].slice(), probes[1].slice(), probes[2].slice(), probes[3].slice()]
        const savedIndex = Array.isArray(seeds?.[1]) ? 3 : Array.isArray(seeds?.[0]) ? 0 : -1
        const savedU = savedIndex < 0 ? 0 : seeds[savedIndex === 3 ? 1 : 0][0]
        const recompute = BsplinePcurveWalk.unwrapEndpointProbes(repaired, 0, PERIOD, savedIndex, savedU)
        return { firstU: repaired[0][0], lastU: repaired[3][0], recompute }
    }
}
