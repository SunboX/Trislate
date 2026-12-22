import { StepMeshingScope } from '../../../../../brep/transfer/private-step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { CylinderProjectionRecords } from '../../../cylinder/projection-records.mjs'
import { WorkingUv } from '../../../geometry/working-uv.mjs'
import { hasCallbackSetting } from '../../../sampling/callback-settings.mjs'
import { PcurveCache } from './pcurve.mjs'

/** Retains completed pcurve approximation fits for repeated private mesh-owner projections. */
export class CylinderSplineFits {
    static #curves = new WeakMap()

    /**
     * Matches the original edge and support before trimming clones the curve. A face's evaluator and
     * its editable spline poles remain independent, including the working-space representation.
     * @param {object} curve Original transferred B-spline.
     * @param {object} surface Cylindrical support of the owner.
     * @param {number[]} domain Actual evaluation interval after trimming.
     * @param {import('./types.mjs').CylinderFitOptions} options Owner-local topology repair inputs.
     * @param {function((import('./types.mjs').CylinderFitCapture|null)): (object|null)} generate Tests the chord before fitting a cubic.
     *     Only a completed fit sets spline.
     * @returns {object|null} Fresh pcurve or the original projection's failure result.
     */
    static resolve(curve, surface, domain, options, generate) {
        const owner = StepMeshingScope.getUnobservedGeometryState(curve)
        // Separate evaluators project onto the same converted cylindrical surface.
        const support = owner && StepMeshingScope.getUnobservedGeometryState(StepGeometryScope.keySource(surface))
        const storage = support && PcurveCache.getPreparedTransferStorage()
        if (!storage || options.surfaceProjectionResult || options.workingCurveDomain ||
            hasCallbackSetting(options)) {
            return generate(null)
        }
        // The wire owner resolves replacements and trims first. Both the chord test
        // and cubic interpolation use the resulting curve, range and endpoint hints.
        const scale = options.lengthUnitScale ?? 1
        const precision = options.repairPrecision ?? options.modelPrecision
        if (!CylinderSplineFits.#hasPlainInputs(domain, scale, precision, options)) {
            return generate(null)
        }
        const alreadyTransferred = options.workingCurveAlreadyTransferred === true
        const workingPrecision = (precision || 1e-7) * scale
        let supports = CylinderSplineFits.#curves.get(owner)
        let intervals = supports?.get(support)
        let interval = null
        for (let index = 0; intervals && index < intervals.length; index += 1) {
            const candidate = intervals[index]
            if (
                Object.is(candidate.first, domain[0]) &&
                Object.is(candidate.last, domain[1]) &&
                candidate.scale === scale &&
                candidate.alreadyTransferred === alreadyTransferred
            ) {
                interval = candidate
                break
            }
        }
        const stored = interval?.records.find(workingPrecision, options, storage)
        if (stored) {
            return stored()
        }

        const capture = { spline: null, projection: null, lattice: null, readsPrecision: true }
        const result = generate(capture)
        if (!result || result !== capture.spline || !capture.lattice || owner !== StepMeshingScope.getUnobservedGeometryState(curve)) {
            return result
        }
        if (!supports) {
            supports = new WeakMap()
            CylinderSplineFits.#curves.set(owner, supports)
        }
        if (!intervals) {
            intervals = []
            supports.set(support, intervals)
        }
        if (!interval) {
            interval = { first: domain[0], last: domain[1], scale, alreadyTransferred, records: new CylinderProjectionRecords(capture.lattice, scale) }
            intervals.push(interval)
        }
        // Charge a conservative upper bound for the numeric coefficient snapshot, endpoints and lookup records.
        const bytes = 8192 + 1024 * result.controlPoints.length + 64 * result.knotVector.length
        interval.records.retain(
            capture.projection, workingPrecision, capture.readsPrecision ? workingPrecision : null,
            CylinderSplineFits.#snapshot(result), bytes, storage
        )
        return result
    }

    /**
     * Admits the settings that this import's own wire owners produce.
     * @param {number[]} domain Effective trim, in curve parameters.
     * @param {number} scale Working units per source unit.
     * @param {number|null|undefined} precision Repair precision, falling back to transfer precision.
     * @param {import('./types.mjs').CylinderFitOptions} options Resolved private owner projection options.
     * @returns {boolean} Whether line fitting reads only plain numbers and ordered endpoint lists.
     */
    static #hasPlainInputs(domain, scale, precision, options) {
        const seeds = options.endpointProjectionSeeds
        const cache = options.endpointProjectionCache
        return (
            Number.isFinite(scale) &&
            scale >= 1e-12 &&
            Array.isArray(domain) &&
            domain.length === 2 &&
            Number.isFinite(domain[0]) &&
            Number.isFinite(domain[1]) &&
            (precision == null || Number.isFinite(precision)) &&
            (seeds == null || (Array.isArray(seeds) && seeds.length === 2)) &&
            (cache == null || Array.isArray(cache))
        )
    }

    /**
     * Stores private interpolation numbers. The original miss can go to its caller immediately.
     * @param {object} spline Completed cylinder interpolation in source and working coordinates.
     * @returns {function(): object} Materializes independent arrays around the same numerical fit on a hit.
     */
    static #snapshot(spline) {
        const working = spline.workingUnitPcurve
        const knots = working.knotVector.slice()
        const domain = working.domain.slice()
        const scale = spline.parameterScaleFactor[1]
        const degree = working.degree
        const poles = new Float64Array(working.controlPoints.length * 3)
        for (let index = 0; index < working.controlPoints.length; index++) {
            poles.set(working.controlPoints[index], index * 3)
        }
        const endpoints = working.projectionEndpointUvs.map((uv) => uv.slice())
        return () => {
            const knotVector = knots.slice()
            const parameterRange = domain.slice()
            const count = poles.length / 3
            const sourcePoles = new Array(count)
            const workingPoles = new Array(count)
            for (let index = 0, offset = 0; index < count; index++, offset += 3) {
                const u = poles[offset]
                const v = poles[offset + 1]
                const z = poles[offset + 2]
                workingPoles[index] = [u, v, z]
                sourcePoles[index] = [u, v / scale, z]
            }
            const workingUnitPcurve = { type: 'bspline_curve', degree, controlPoints: workingPoles, knotVector, weights: null, domain: parameterRange }
            Object.defineProperty(workingUnitPcurve, 'projectionEndpointUvs', {
                value: Object.freeze(endpoints.map((uv) => Object.freeze(uv.slice())))
            })
            return {
                type: 'bspline_curve', degree, controlPoints: sourcePoles, knotVector, weights: null, domain: parameterRange,
                workingUnitPcurve, parameterScaleFactor: [1, scale],
                projectionEndpointUvs: endpoints.map(([u, v]) => WorkingUv.create(u, v / scale, u, v, 1, scale))
            }
        }
    }
}
