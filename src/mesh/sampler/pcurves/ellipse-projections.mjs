import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { InterpolatedPcurveCopy } from '../bspline/projected-pcurves/interpolated-pcurve-copy.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { CylinderProjectionRecords } from '../cylinder/projection-records.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'

/** Keeps the ellipse pcurves projected on cylinders during one private mesh operation. */
export class EllipseProjections {
    static #supports = new WeakMap()
    // Ellipse radii, origin, X and Y, then cylinder radius, origin, X, Y and Z of the pair being looked up.
    static #pair = new Float64Array(24)

    /**
     * Captures the inputs of one projection and finds the earlier projections over the same curve interval.
     * @param {object} ellipse Converted ellipse, or a working copy of it.
     * @param {object} surface Converted cylinder, an independent evaluator view of it, or a working copy.
     * @param {number} first Increasing interval start.
     * @param {number} last Increasing interval end.
     * @param {object} settings Projection settings of this visit.
     * @returns {import('./types.mjs').EllipseProjectionQuery|null} Query, or null when a diagnostic can observe the projection.
     */
    static find(ellipse, surface, first, last, settings) {
        const storage = StepMeshingScope.hasUnobservedMeshingInput() ? PcurveCache.getPreparedTransferStorage() : null
        if (!storage) {
            return null
        }
        const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
        const trim = settings.workingCurveDomain ?? null
        const intervals = EllipseProjections.#resolveIntervals(ellipse, surface, storage)
        let interval = null
        for (let index = 0; index < intervals.length; index += 1) {
            const candidate = intervals[index]
            if (
                Object.is(candidate.first, first) &&
                Object.is(candidate.last, last) &&
                candidate.scale === scale &&
                (trim
                    ? candidate.trim !== null && Object.is(candidate.trim[0], trim[0]) && Object.is(candidate.trim[1], trim[1])
                    : candidate.trim === null)
            ) {
                interval = candidate
                break
            }
        }
        const precision = (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7) * scale
        return { first, last, scale, trim, precision, settings, storage, intervals, interval }
    }

    /**
     * Copies the pcurve of an earlier projection that resolved its endpoint lookups and its chord test alike.
     * @param {import('./types.mjs').EllipseProjectionQuery} query Inputs of the current visit.
     * @param {{ input: unknown, sameContinuation: boolean }|null} transfer Receives line fitting's continuation evidence when requested.
     * @returns {object|null} Independently mutable pcurve, or null when this projection is new.
     */
    static repeat(query, transfer) {
        const pcurve = query.interval?.records.find(query.precision, query.settings, query.storage, transfer)
        return pcurve ? InterpolatedPcurveCopy.copy(pcurve) : null
    }

    /**
     * Retains a completed fit. Its caller keeps the original coefficients and may translate them.
     * @param {import('./types.mjs').EllipseProjectionQuery} query Inputs of this projection.
     * @param {import('../cylinder/types.mjs').CylinderProbeLattice} lattice Probes captured by the cylinder projector.
     * @param {{recompute: boolean, endpoints: number[][], endpointSeeds: (number[]|null)[], normalLineCheck: object}} projection
     *     Rejected endpoint chord of this visit.
     * @param {object} pcurve Fresh interpolated pcurve.
     * @returns {void}
     */
    static retain(query, lattice, projection, pcurve) {
        const { first, last, scale, trim, precision, storage } = query
        let records = query.interval?.records
        if (!records) {
            records = new CylinderProjectionRecords(lattice, scale)
            query.intervals.push({ first, last, scale, trim: trim ? trim.slice() : null, records })
        }
        const bytes = 768 + InterpolatedPcurveCopy.measure(pcurve)
        // The ellipse lattice goes to the interpolator as projected, without pcurve construction's precision-dependent cleanup.
        records.retain(projection, precision, null, InterpolatedPcurveCopy.copy(pcurve), bytes, storage)
    }

    /**
     * Finds the projected intervals of one geometric pair. Converted descriptors are read-only during the import, so
     * their identity finds the list again. Wire contexts scale both geometries into new objects on every visit. Those,
     * and converted duplicates, are matched by the numbers that analytic curve evaluation and analytic surface evaluation evaluate.
     * @param {object} ellipse Ellipse of the current projection.
     * @param {object} surface Cylinder of the current projection.
     * @param {import('../bspline/projected-pcurves/cache/pcurve-retention.mjs').PcurveRetentionCache} storage Bounded storage of the mesh operation.
     * @returns {import('./types.mjs').EllipseProjectionInterval[]} Shared list of this pair.
     */
    static #resolveIntervals(ellipse, surface, storage) {
        const owner = StepMeshingScope.getUnobservedGeometryState(ellipse)
        // Independent geometry evaluation views evaluate separately but project on the same converted cylindrical surface.
        const support = owner && StepMeshingScope.getUnobservedGeometryState(StepGeometryScope.keySource(surface))
        let supports = support ? EllipseProjections.#supports.get(owner) : null
        const known = supports?.get(support)
        if (known) {
            return known
        }
        const pair = EllipseProjections.#pair
        pair[0] = ellipse.majorRadius
        pair[1] = ellipse.minorRadius
        pair[11] = surface.radius
        for (let axis = 0; axis < 3; axis += 1) {
            pair[2 + axis] = ellipse.origin[axis]
            pair[5 + axis] = ellipse.xAxis[axis]
            pair[8 + axis] = ellipse.yAxis[axis]
            pair[12 + axis] = surface.origin[axis]
            pair[15 + axis] = surface.xAxis[axis]
            pair[18 + axis] = surface.yAxis[axis]
            pair[21 + axis] = surface.zAxis[axis]
        }
        // The weighted sum only selects a candidate. A collision starts a new list for the current pair. Distinct
        // weights keep mirrored and patterned placements apart, whose plain coordinate sums agree.
        let bucket = 0
        for (let index = 0; index < pair.length; index += 1) {
            bucket = bucket * 1.0625 + pair[index]
        }
        const key = 'ellipse-cylinder:' + bucket
        let entry = storage.get(key)
        if (!entry || !EllipseProjections.#isPair(entry.pair)) {
            entry = { pair: pair.slice(), intervals: [] }
            storage.set(key, entry, 512)
        }
        if (support) {
            if (!supports) {
                supports = new WeakMap()
                EllipseProjections.#supports.set(owner, supports)
            }
            supports.set(support, entry.intervals)
        }
        return entry.intervals
    }

    /**
     * Compares retained geometry with the pair being looked up, keeping signed zeros distinct.
     * @param {Float64Array} retained Numbers of an earlier pair.
     * @returns {boolean} Whether both pairs evaluate identically.
     */
    static #isPair(retained) {
        const pair = EllipseProjections.#pair
        for (let index = 0; index < pair.length; index += 1) {
            if (!Object.is(retained[index], pair[index])) {
                return false
            }
        }
        return true
    }
}
