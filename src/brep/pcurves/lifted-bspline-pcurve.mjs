import { BsplineSurfaceResolution } from '../../mesh/sampler/bspline/grids/surface-resolution.mjs'
import { CachedSurfaceEvaluation } from '../surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { LiftedRuledPcurve } from './lifted-ruled-pcurve-projection.mjs'
import { CurveExtremaRoots } from '../curves/curve-extrema-roots.mjs'
import { BsplineCurve } from '../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { createBsplineOnSurfaceAdaptor } from '../../mesh/sampler/pcurves/parameter-alignment/bspline-on-surface-adaptor.mjs'
import { withBsplineSurfaceEvaluationContext } from '../surfaces/bspline/evaluation/surface-evaluation-context.mjs'

// Sample count for finding roots at surface continuity breaks.
const CONTINUITY_ROOT_SAMPLES = 20

/** Evaluates and projects a B-spline pcurve lifted onto a surface. */
export class LiftedBsplinePcurve {
    /**
     * Projects a physical endpoint using the distance extrema of the lifted curve.
     * @param {object} curve Stored pcurve in the solver coordinates with three-component poles.
     * @param {object} surface B-spline support in working units.
     * @param {number[]} target Evaluated 3D edge endpoint in the same units.
     * @param {number} [precision=1e-7] topology repair projection precision in working units.
     * @returns {{parameter: number, point: number[], distance: number}|null} Closest minimum.
     */
    static projectPcurve(curve, surface, target, precision = 1e-7) {
        return LiftedBsplinePcurve.createPcurveProjector(curve, surface, precision)?.(target) ?? null
    }

    /**
     * Creates a shared projector for both endpoints of one edge.
     * Its single curve-on-surface evaluator fixes the C2 intervals and the surface resolution, and neither depends on a
     * target. They are resolved once, and only for a target that does not coincide with an end of the lifted curve.
     * @param {object} curve Stored pcurve in the solver coordinates with three-component poles, unchanged while the projector is used.
     * @param {object} surface B-spline support in working units, unchanged while the projector is used.
     * @param {number} [precision=1e-7] topology repair projection precision in working units.
     * @returns {(function(number[]): {parameter: number, point: number[], distance: number}|null)|null} Closest minimum for an
     *     evaluated 3D endpoint in working units, or null for other geometry.
     */
    static createPcurveProjector(curve, surface, precision = 1e-7) {
        if (curve?.type !== 'bspline_curve' || surface?.type !== 'bspline_surface') {
            return null
        }
        let search = null
        /**
         * Initializes the target-independent part of the curve distance search on first use.
         * @returns {import('./types.mjs').LiftedSearchRange} Intervals and parametric resolution of the lifted curve.
         */
        const resolveSearch = () =>
            (search ??= {
                surfaceResolution: Math.min(...BsplineSurfaceResolution.resolveSurfaceResolutions(surface, 1e-7)),
                continuityIntervals: LiftedBsplinePcurve.#resolveOrderedIntervals(curve, surface)
            })
        /**
         * Evaluates the lifted curve at the order requested by the search.
         * @param {number} parameter Curve parameter.
         * @param {number} [order=2] Requested derivative order.
         * @returns {{point: number[], d1: number[]|null, d2: number[]|null}} Adaptor state.
         */
        const state = (parameter, order) => LiftedBsplinePcurve.#evaluateSurfaceCurve(curve, surface, parameter, order)
        // Surface evaluator retains its polynomial cache throughout the root search.
        return (target) =>
            withBsplineSurfaceEvaluationContext(surface, () =>
                LiftedRuledPcurve.projectLiftedPcurve(curve, state, target, resolveSearch, precision)
            )
    }

    /**
     * Counts C2 intervals, including crossings of surface knots.
     * @param {object} curve Stored pcurve with the solver parameters.
     * @param {object} surface Hosting B-spline surface.
     * @returns {number[]} Increasing C2 interval boundaries.
     */
    static #resolveOrderedIntervals(curve, surface) {
        const [first, last] = curve.domain
        const parameters = [first, ...LiftedBsplinePcurve.#continuityKnots(curve.knotVector, curve.degree), last]
        // Evaluate the same 41 parameters for every surface knot along either axis.
        let samples = null
        for (const [axis, knots, degree] of [
            [0, surface.uKnotVector, surface.uDegree],
            [1, surface.vKnotVector, surface.vDegree]
        ]) {
            for (const knot of LiftedBsplinePcurve.#continuityKnots(knots, degree)) {
                if (samples === null) {
                    samples = []
                    CurveExtremaRoots.visitRootSamples(first, last, 2 * CONTINUITY_ROOT_SAMPLES, (parameter) =>
                        samples.push(BsplineCurve.evaluateDerivatives(curve, parameter, 1)[0])
                    )
                }
                const values = samples.map((point) => point[axis] - knot)
                if (!CurveExtremaRoots.mayContainRoot(values)) {
                    continue
                }
                /**
                 * Measures the signed coordinate difference from this surface knot.
                 * @param {number} parameter Curve parameter.
                 * @returns {{value: number, derivative: number}} Offset of the crossed coordinate and its derivative.
                 */
                const offset = (parameter) => {
                    const [point, derivative] = BsplineCurve.evaluateDerivatives(curve, parameter, 1)
                    return { value: point[axis] - knot, derivative: derivative[axis] }
                }
                const roots = CurveExtremaRoots.findRoots(offset, first, last, CONTINUITY_ROOT_SAMPLES, 1e-10, undefined, values)
                for (const root of roots) {
                    if (root - first >= 1e-10 && last - root >= 1e-10 && parameters.every((value) => Math.abs(value - root) > 1e-10)) {
                        parameters.push(root)
                    }
                }
            }
        }
        return parameters.sort((left, right) => left - right)
    }

    /**
     * Creates a reusable line-on-B-spline-surface endpoint projector.
     * Edge projection keeps one curve-on-surface evaluator while projecting
     * both edge endpoints and, when necessary, its midpoint. Its C2 intervals
     * combine pcurve intervals with roots at every support continuity break.
     * @param {object} curve Stored 2D line and its finite search domain.
     * @param {object} surface Transferred B-spline support.
     * @param {number} [precision=1e-7] topology repair projection precision in working units.
     * @returns {(function(number[]): object|null)|null} Projector or unsupported geometry.
     */
    static createLiftedLinePcurveProjector(curve, surface, precision = 1e-7) {
        if (curve?.type !== 'line' || surface?.type !== 'bspline_surface') {
            return null
        }
        const [first, last] = curve.domain
        // Treat the lifted curve as a general parametric curve. Its generic
        // deflection walker needs endpoint metadata; evaluation remains the true line-on-surface adaptor.
        const proxy = {
            ...curve,
            type: 'other',
            controlPoints: [first, last].map((p) => [curve.origin[0] + curve.direction[0] * p, curve.origin[1] + curve.direction[1] * p, 0]),
            knotVector: [first, first, last, last],
            degree: 1
        }
        const parameters = [first, last]
        for (const [axis, knots, degree] of [
            [0, surface.uKnotVector, surface.uDegree],
            [1, surface.vKnotVector, surface.vDegree]
        ]) {
            for (const knot of LiftedBsplinePcurve.#continuityKnots(knots, degree)) {
                const roots = CurveExtremaRoots.findRoots(
                    (parameter) => ({
                        value: curve.origin[axis] + curve.direction[axis] * parameter - knot,
                        derivative: curve.direction[axis]
                    }),
                    first,
                    last,
                    20,
                    1e-10
                )
                for (const root of roots) {
                    if (root - first >= 1e-10 && last - root >= 1e-10 && parameters.every((value) => Math.abs(value - root) > 1e-10)) {
                        parameters.push(root)
                    }
                }
            }
        }
        parameters.sort((a, b) => a - b)
        const resolution = Math.min(...BsplineSurfaceResolution.resolveSurfaceResolutions(surface, 1e-7))
        const adaptor = createBsplineOnSurfaceAdaptor(surface, curve)
        if (!adaptor) {
            return null
        }
        const search = { surfaceResolution: resolution, continuityIntervals: parameters }
        return (target) =>
            withBsplineSurfaceEvaluationContext(surface, () =>
                LiftedRuledPcurve.projectLiftedPcurve(
                    proxy,
                    (parameter, order = 2) => {
                        if (order === 0) {
                            return { point: adaptor.point(parameter) }
                        }
                        return adaptor.state(parameter, order)
                    },
                    target,
                    () => search,
                    precision
                )
            )
    }

    /**
     * Evaluates the lifted curve using cached pcurve and B-spline surface adaptors.
     * @param {object} curve Stored pcurve with three-component poles.
     * @param {object} surface B-spline support descriptor.
     * @param {number} parameter Curve parameter.
     * @param {number} [order=2] Requested derivative order.
     * @returns {{point: number[], d1: number[]|null, d2: number[]|null}} Adaptor state with the requested derivatives.
     */
    static #evaluateSurfaceCurve(curve, surface, parameter, order = 2) {
        if (order === 0) {
            const point = CachedSurfaceEvaluation.evaluateCachedPoint(surface, BsplineCurve.evaluateDerivatives(curve, parameter, 0)[0])
            return { point, d1: null, d2: null }
        }
        const [uv, first = [0, 0], second = [0, 0]] = BsplineCurve.evaluateDerivatives(curve, parameter, order)
        const state = CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, uv, order)
        const d1 = state.tangentU.map((value, axis) => first[0] * value + first[1] * state.tangentV[axis])
        if (order === 1) {
            return { point: state.point, d1, d2: null }
        }
        // Form the mixed term first, then add the pure second derivatives.
        const mixed = state.tangentU.map(
            (value, axis) => second[0] * value + second[1] * state.tangentV[axis] + 2 * first[0] * first[1] * state.crossDerivative[axis]
        )
        const d2 = state.secondU.map((value, axis) => first[0] * first[0] * value + first[1] * first[1] * state.secondV[axis] + mixed[axis])
        return { point: state.point, d1, d2 }
    }

    /**
     * Returns inner B-spline knots at which continuity is lower than C2.
     * @param {unknown} knots Knots used by the operation.
     * @param {number} degree Degree used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #continuityKnots(knots, degree) {
        const counts = new Map()
        for (const knot of knots) {
            counts.set(knot, (counts.get(knot) ?? 0) + 1)
        }
        return [...counts]
            .slice(1, -1)
            .filter(([, count]) => count > degree - 2)
            .map(([knot]) => knot)
    }
}
