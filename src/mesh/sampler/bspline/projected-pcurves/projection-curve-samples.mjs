import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'

/**
 * Shared options for evaluating source samples without clamping their parameters.
 * @type {Readonly<{clampParameter: false}>}
 */
const UNCLAMPED_POINT = Object.freeze({ clampParameter: false })

/** Computes surface projection sample counts and evaluates the corresponding curve points. */
export class ProjectionCurveSamples {
    /**
     * Samples the intervals between principal B-spline knots. Auxiliary knots used
     * for periodic evaluation do not count. Trimming leaves the principal knots intact.
     * @param {object} curve Source B-spline descriptor.
     * @param {number} firstParameter Increasing lower source parameter.
     * @param {number} lastParameter Increasing upper source parameter.
     * @returns {{parameter:number, point:number[]}[]} 3D curve point lattice.
     */
    static sampleBoundary(curve, firstParameter, lastParameter) {
        const count = ProjectionCurveSamples.resolveOrderedSampleCount(curve, firstParameter, lastParameter)
        const step = (lastParameter - firstParameter) / (count - 1)
        const samples = []
        for (let index = 0; index < count; index += 1) {
            const parameter = index === 0 ? firstParameter : index === count - 1 ? lastParameter : firstParameter + index * step
            samples.push({ parameter, point: ProjectionCurveSamples.evaluateParametricPosition(curve, parameter, UNCLAMPED_POINT) })
        }
        return samples
    }

    /**
     * Builds a 3D sample lattice for reuse throughout a single projection.
     *
     * The chord probes, distance test, boundary isoline search and interpolation
     * all need the same 3D positions.
     * Those consumers call {@link BsplineCurve.evaluateParametricPosition} with its default clamp to the
     * curve domain. On a nonperiodic curve without a parameter period every station already lies in
     * `[domain[0], domain[1]]`, the first and last exactly at the bounds, so the clamp returns each
     * parameter unchanged and the unclamped lattice holds bitwise the same points. Periodic
     * parameterizations normalize before clamping and keep their own evaluations.
     *
     * @param {object|null|undefined} curve Working B-spline curve whose domain is the projected interval.
     * @returns {{parameter: number, point: number[]}[]|null} The lattice of {@link ProjectionCurveSamples.sampleBoundary}
     * over the full domain, or null when the consumers' clamped evaluations are not provably identical. Consumers
     * only read the returned records.
     */
    static sampleSharedBoundary(curve) {
        const domain = curve?.domain
        if (curve?.type !== 'bspline_curve' || curve.periodic === true || curve.parameterPeriodic === true || !Array.isArray(domain)) {
            return null
        }
        const first = domain[0]
        const last = domain[1]
        if (typeof first !== 'number' || typeof last !== 'number' || !(last - first >= 1e-9)) {
            return null
        }
        return ProjectionCurveSamples.sampleBoundary(curve, first, last)
    }

    /**
     * Counts strict intersections of the trim interval with the principal knot spans.
     * Curve point sampling applies no tolerance to this count.
     * @param {object} curve Transferred source curve.
     * @param {number} [firstParameter] First trim parameter in curve order.
     * @param {number} [lastParameter] Last trim parameter in curve order.
     * @returns {number} Number of ordered source stations.
     */
    static resolveOrderedSampleCount(curve, firstParameter = curve?.domain?.[0] ?? 0, lastParameter = curve?.domain?.[1] ?? 0) {
        let knots = curve?.knots
        if (!knots) {
            knots = [...new Set((curve?.knotVector ?? []).filter(Number.isFinite))]
            if (curve?.periodic === true && curve?.knotVector?.length) {
                const first = curve.knotVector[curve.degree]
                const last = curve.knotVector.at(-curve.degree - 1)
                knots = knots.filter((value) => value >= first && value <= last)
            }
        }
        let usedKnots = 0
        for (let index = 0; index + 1 < knots.length; index += 1) {
            if (knots[index + 1] > firstParameter && knots[index] < lastParameter) {
                usedKnots += 1
            }
        }
        // Start with 23 points. Each additional group shares one endpoint and adds 22 points.
        let count = 23
        const degree = Math.max(Number(curve?.degree) || 1, 1)
        while (count < usedKnots * (degree + 1)) {
            count += 22
        }
        return count
    }

    /**
     * Evaluates the source curve at a projection sample.
     * @param {object} curve Transferred analytic or B-spline curve.
     * @param {number} parameter Edge parameter.
     * @param {object} [options] B-spline point evaluation options.
     * @returns {number[]} Point on the curve.
     */
    static evaluateParametricPosition(curve, parameter, options) {
        return curve.type === 'bspline_curve' ? BsplineCurve.evaluateParametricPosition(curve, parameter, options) : CurveGeometry.evaluatePoint(curve, parameter)
    }
}
