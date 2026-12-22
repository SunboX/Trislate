import { WirePcurveSupport } from '../wire-support.mjs'
import { ParameterCorrespondence } from './correspondence-distribution.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { checkSharedParameterMap, increaseParameterCorrespondences } from './map-validation.mjs'
import { evaluateSharedParameterMap, interpolateSharedParameterMap } from './parameter-map.mjs'
import { approximateSharedParameterCurve } from './adaptive-approximation.mjs'
import { sharedParameterSurfacePoint, sharedParameterSurfaceAdaptor } from './working-surface.mjs'

/** Reconciles B-spline edge and pcurve parameterization. */
export class ParameterAlignment {
    /**
     * Applies pcurve parameter alignment for a retained C1 B-spline pcurve on a cylinder or B-spline support.
     * Both descriptors must carry their physical adaptor ranges and working
     * coordinates. Unsupported global extrema or C0 approximation returns null.
     * @param {object} curve Working-unit 3D curve adaptor.
     * @param {object} surface Working-unit surface.
     * @param {object} pcurve Retained pcurve with its physical edge range.
     * @param {number} tolerance Shape-healing precision.
     * @param {{onStage?: (record:object)=>void}} [options={}] Optional diagnostic observer.
     * @param {object|null} [evaluationContext=null] Surface adaptor owned by this private repair.
     * @returns {object|null} Repair state, or an unsupported repair branch.
     */
    static alignBsplineParameters(curve, surface, pcurve, tolerance, options = {}, evaluationContext = null) {
        if (!['bspline_curve', 'circle'].includes(curve?.type) || pcurve?.type !== 'bspline_curve' || !['bspline_surface', 'cylinder'].includes(surface?.type)) {
            return null
        }
        // Pcurve reparameterization reuses the surface evaluator for the original curve and
        // for each replacement 2D curve loaded into the same curve-on-surface evaluator.
        const evaluation = evaluationContext ? { clampUv: false, evaluationContext } : { clampUv: false }
        const originalPoint = ParameterAlignment.#liftedPoint(surface, pcurve, evaluation)
        const c1Intervals = ParameterAlignment.#continuityIntervals(pcurve)
        const distribution = ParameterCorrespondence.collectCorrespondences(curve, pcurve.domain, originalPoint, tolerance, { c1Intervals })
        if (!distribution) {
            return null
        }
        if (distribution.sharedParameter) {
            return { curve: pcurve, sharedParameter: true, done: true, toleranceReached: ParameterAlignment.#computeTolerance(curve, originalPoint) }
        }
        // Adaptive approximation's C0 polynomial basis is a separate algorithm.
        if (c1Intervals || pcurve.degree < 2) {
            return null
        }
        const adaptor = sharedParameterSurfaceAdaptor(surface, pcurve)
        if (!adaptor) {
            return null
        }
        const tangents = ParameterCorrespondence.computeTangents(curve, adaptor.derivative)
        if (!tangents) {
            return null
        }
        let samples = distribution.samples
        let bestSquaredTolerance = tolerance * tolerance
        let previousTolerance = 2e100 // Finite sentinel above every acceptable tolerance.
        let map
        while (true) {
            map = interpolateSharedParameterMap(samples, tangents)
            if (!map) {
                return null
            }
            const checked = checkSharedParameterMap(
                curve, pcurve.domain, originalPoint, samples, map, Math.sqrt(bestSquaredTolerance), previousTolerance
            )
            previousTolerance = checked.tolerance
            options.onStage?.({ stage: 'map', samples, tangents, map, checked, bestSquaredTolerance })
            if (checked.accepted) {
                const approximation = ParameterAlignment.#approximateMappedCurve(surface, pcurve, map, Math.sqrt(bestSquaredTolerance), 1000)
                if (!approximation) {
                    return null
                }
                const measured = ParameterAlignment.#computeTolerance(curve, ParameterAlignment.#liftedPoint(surface, approximation, evaluation))
                options.onStage?.({ stage: 'approximation', mode: 'checked', curve: approximation, toleranceReached: measured })
                // Pcurve parameter alignment tolerates a 250-fold discrete-error excess.
                if (measured < 250 * Math.sqrt(bestSquaredTolerance)) {
                    return { curve: approximation, sharedParameter: false, done: true, toleranceReached: measured }
                }
                if (samples.length - 1 >= 999) {
                    break
                }
            }
            const increased = increaseParameterCorrespondences(
                curve, originalPoint, samples, map, tolerance, bestSquaredTolerance
            )
            if (!increased.changed) {
                break
            }
            samples = increased.samples
            bestSquaredTolerance = increased.bestSquaredTolerance
        }
        const originalTolerance = ParameterAlignment.#computeTolerance(curve, originalPoint)
        const approximation = ParameterAlignment.#approximateMappedCurve(surface, pcurve, map, Math.sqrt(bestSquaredTolerance), 40)
        if (!approximation) {
            return null
        }
        const measured = ParameterAlignment.#computeTolerance(curve, ParameterAlignment.#liftedPoint(surface, approximation, evaluation))
        options.onStage?.({ stage: 'approximation', mode: 'fallback', curve: approximation, toleranceReached: measured })
        return {
            curve: measured < originalTolerance ? approximation : pcurve,
            sharedParameter: false,
            done: true,
            toleranceReached: Math.min(originalTolerance, measured)
        }
    }

    /**
     * Composes the scalar map with the original pcurve and applies U/V resolutions.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates with `domain`.
     * @param {object} map Input map supplying `domain`.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @param {number} maximumSegments Maximum segments used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #approximateMappedCurve(surface, pcurve, map, tolerance, maximumSegments) {
        /**
         * Evaluates reparameterized curve evaluator's actual point evaluation or first derivative.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @param {unknown} derivative Derivative used by the operation.
         * @returns {number[]} Value.
         */
        const evaluate = (parameter, derivative) => {
            const values = evaluateSharedParameterMap(map, parameter, derivative)
            if (!derivative) {
                return ParameterCorrespondence.evaluateAdaptorCurvePoint(pcurve, values[0]).slice(0, 2)
            }
            return BsplineCurve.evaluateDerivatives(pcurve, values[0], 1, { clampParameter: false, adaptorBounds: pcurve.domain })[1]
                .slice(0, 2)
                .map((value) => value * values[1])
        }
        return approximateSharedParameterCurve(map.domain, evaluate, [
            WirePcurveSupport.resolvePcurveResolution(surface, 0, tolerance),
            WirePcurveSupport.resolvePcurveResolution(surface, 1, tolerance)
        ], 11, maximumSegments)
    }

    /**
     * Creates the point evaluation callback for a newly built approximation.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates.
     * @param {{ clampUv: boolean, evaluationContext: unknown }|{ clampUv: boolean, evaluationContext?: undefined }} evaluation Evaluation used by the operation.
     * @returns {(parameter: unknown) => number[]|null} Value, or null when unavailable.
     */
    static #liftedPoint(surface, pcurve, evaluation) {
        return (parameter) => sharedParameterSurfacePoint(surface, ParameterCorrespondence.evaluateAdaptorCurvePoint(pcurve, parameter), evaluation)
    }

    /**
     * Applies achieved tolerance calculation's 44 weighted stations and 5 percent geometric margin.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`.
     * @param {(parameter: unknown) => number[]|null} pointOnSurface Point on surface used by the operation.
     * @returns {number} Tolerance.
     */
    static #computeTolerance(curve, pointOnSurface) {
        let maximumSquaredDistance = 0
        for (let i = 0; i <= 44; i += 1) {
            const fraction = i / 44
            const parameter = curve.domain[0] * (1 - fraction) + curve.domain[1] * fraction
            const point = ParameterCorrespondence.evaluateAdaptorCurvePoint(curve, parameter)
            const lifted = pointOnSurface(parameter)
            const delta = point.map((value, axis) => value - lifted[axis])
            maximumSquaredDistance = Math.max(maximumSquaredDistance, delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2])
        }
        return Math.max(1.05 * Math.sqrt(maximumSquaredDistance), 1e-7)
    }

    /**
     * Reads adaptor C1 breaks when the retained pcurve has a C0 internal knot.
     * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates with `domain`, `knotVector`, `degree`.
     * @returns {unknown[]|undefined} Value, or undefined when unavailable.
     */
    static #continuityIntervals(pcurve) {
        const counts = new Map()
        for (const knot of pcurve.knotVector) {
            counts.set(knot, (counts.get(knot) ?? 0) + 1)
        }
        // Natural end knots bound B-spline continuity intervals even if a
        // reparameterized adaptor endpoint differs from one by a rounded ULP.
        const firstKnot = pcurve.knotVector[pcurve.degree]
        const lastKnot = pcurve.knotVector[pcurve.controlPoints.length]
        const breaks = [...counts].filter(([knot, count]) =>
            knot > pcurve.domain[0] && knot < pcurve.domain[1] && count >= pcurve.degree &&
            (pcurve.periodic || (knot > firstKnot && knot < lastKnot))
        ).map(([knot]) => knot)
        return breaks.length ? [pcurve.domain[0], ...breaks, pcurve.domain[1]] : undefined
    }
}
