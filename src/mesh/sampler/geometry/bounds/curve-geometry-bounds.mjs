import { TransferredEdgeRange } from '../../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { Hyperbola } from '../../../../brep/surfaces/analytic/conics/hyperbola.mjs'
import { Parabola } from '../../../../brep/surfaces/analytic/conics/parabola.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BoundsMath } from './bounds-utils.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { resolveStepLineEdgeEndpoints } from '../../../../brep/transfer/line-edge-endpoints.mjs'
import { resolveStepNonperiodicConicRange } from '../../../../brep/transfer/nonperiodic-conic-range.mjs'
import { sampleBsplineBounds } from './segmented-bspline-bounds.mjs'

/** Accumulates curve and surface bounds for curves and auxiliary support. */
export class CurveBounds {
    /**
     * Expands one bounding box with additional curve support points.
     *
     * The mesher computes global deflection from the full boundary representation shape bounds, not just edge
     * endpoints. Including analytic circular arc extrema and B-spline curve boxes keeps the JavaScript
     * estimate aligned with that shape box without introducing fixture-specific constants.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {number[]} min Bounding-box minimum updated in place.
     * @param {number[]} max Bounding-box maximum updated in place.
     * @param {{workingLengthScale?: number}} [options={}] STEP transfer length factor.
     * @returns {void}
     * @internal
     */
    static accumulateBoundsCurvePoints(edge, min, max, options = {}) {
        const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
        if (curve?.type === 'line') {
            // The importer bounds a topological line through 3D curve bounds, which evaluates the
            // trimmed curve parameters instead of inserting the STEP vertices verbatim. The evaluated
            // endpoints can differ by a few ULPs and those extrema feed the global deflection budget.
            for (const point of resolveStepLineEdgeEndpoints(edge, curve, options) ?? []) {
                BoundsMath.accumulatePoint(point, min, max)
            }
            return
        }
        if (curve?.type === 'circle') {
            CurveBounds.#accumulateCircularEdgeBounds(edge, curve, min, max)
            return
        }

        if (curve?.type === 'ellipse') {
            CurveBounds.#accumulateEllipticalEdgeBounds(edge, curve, min, max)
            return
        }

        if (curve?.type === 'hyperbola') {
            const [first, last] = resolveStepNonperiodicConicRange(edge, curve, Number(options.workingLengthScale) || 1)
            for (const point of Hyperbola.boundingPoints(curve, first, last)) {
                BoundsMath.accumulatePoint(point, min, max)
            }
            return
        }

        if (curve?.type === 'parabola') {
            const [first, last] = resolveStepNonperiodicConicRange(edge, curve, Number(options.workingLengthScale) || 1)
            for (const point of Parabola.boundingPoints(curve, first, last)) {
                BoundsMath.accumulatePoint(point, min, max)
            }
            return
        }

        if (curve?.type !== 'bspline_curve') {
            return
        }

        const boundingBox = CurveBounds.resolveBsplineEdgeBounds(edge, curve)
        if (!boundingBox) {
            for (const controlPoint of curve.controlPoints ?? []) {
                BoundsMath.accumulatePoint(controlPoint, min, max)
            }
            return
        }

        BoundsMath.accumulatePoint(boundingBox.min, min, max)
        BoundsMath.accumulatePoint(boundingBox.max, min, max)
    }

    /**
     * Expands one bounding box with the world-coordinate extrema of a trimmed circular edge.
     *
     * shape bounding box expansion delegates circular edges to the curve-box builder, which considers
     * extrema inside the retained parameter interval. Endpoint-only boxes miss half-circle shoulders
     * whose high or low point lies between the STEP vertices.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} circle Analytic circle descriptor.
     * @param {number[]} min Bounding-box minimum updated in place.
     * @param {number[]} max Bounding-box maximum updated in place.
     * @returns {void}
     * @private
     */
    static #accumulateCircularEdgeBounds(edge, circle, min, max) {
        if (!edge?.start || !edge?.end || !Number.isFinite(circle?.radius) || circle.radius <= 0) {
            return
        }

        const startAngle = CurveGeometry.findClosestParameter(circle, edge.start)
        const endAngle = CurveGeometry.findClosestParameter(circle, edge.end)
        const closed = CircularRailSampling.pointDistance(edge.start, edge.end) < 1e-9
        const sweep = closed ? Math.PI * 2 : Number.isFinite(edge.trimmedSweep) ? edge.trimmedSweep : CircularRailSampling.normalizeSweep(startAngle, endAngle)
        const candidateAngles = [startAngle, endAngle]

        for (let axis = 0; axis < 3; axis += 1) {
            const xCoefficient = circle.xAxis?.[axis] ?? 0
            const yCoefficient = circle.yAxis?.[axis] ?? 0
            if (Math.hypot(xCoefficient, yCoefficient) < 1e-12) {
                continue
            }

            const maximumAngle = Math.atan2(yCoefficient, xCoefficient)
            candidateAngles.push(maximumAngle, maximumAngle + Math.PI)
        }

        for (const angle of candidateAngles) {
            if (closed || CurveBounds.#angleWithinSweep(startAngle, sweep, angle)) {
                BoundsMath.accumulatePoint(CurveGeometry.evaluatePoint(circle, angle), min, max)
            }
        }
    }

    /**
     * Expands one bounding box with the world-coordinate extrema of a trimmed elliptical edge.
     *
     * The curve-box builder treats conics analytically, so ellipse-trimmed cylinders must contribute
     * interior major/minor extrema to the model box just like circular arcs do.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} ellipse Analytic ellipse descriptor.
     * @param {number[]} min Bounding-box minimum updated in place.
     * @param {number[]} max Bounding-box maximum updated in place.
     * @returns {void}
     * @private
     */
    static #accumulateEllipticalEdgeBounds(edge, ellipse, min, max) {
        if (
            !edge?.start ||
            !edge?.end ||
            !Number.isFinite(ellipse?.majorRadius) ||
            !Number.isFinite(ellipse?.minorRadius) ||
            ellipse.majorRadius <= 0 ||
            ellipse.minorRadius <= 0
        ) {
            return
        }

        const startAngle = CurveGeometry.findClosestParameter(ellipse, edge.start)
        const endAngle = CurveGeometry.findClosestParameter(ellipse, edge.end)
        const closed = CircularRailSampling.pointDistance(edge.start, edge.end) < 1e-9
        const sweep = closed ? Math.PI * 2 : Number.isFinite(edge.trimmedSweep) ? edge.trimmedSweep : CircularRailSampling.normalizeSweep(startAngle, endAngle)
        const candidateAngles = [startAngle, startAngle + sweep]

        for (let axis = 0; axis < 3; axis += 1) {
            const xCoefficient = ellipse.majorRadius * (ellipse.xAxis?.[axis] ?? 0)
            const yCoefficient = ellipse.minorRadius * (ellipse.yAxis?.[axis] ?? 0)
            if (Math.hypot(xCoefficient, yCoefficient) < 1e-12) {
                continue
            }

            const maximumAngle = Math.atan2(yCoefficient, xCoefficient)
            candidateAngles.push(maximumAngle, maximumAngle + Math.PI)
        }

        for (const angle of candidateAngles) {
            if (closed || CurveBounds.#angleWithinSweep(startAngle, sweep, angle)) {
                BoundsMath.accumulatePoint(CurveGeometry.evaluatePoint(ellipse, angle), min, max)
            }
        }
    }

    /**
     * Reports whether one circle parameter lies inside a signed angular sweep.
     *
     * @param {number} startAngle Sweep start angle.
     * @param {number} sweep Signed sweep length.
     * @param {number} angle Candidate angle.
     * @returns {boolean} `true` when the candidate lies inside the swept interval.
     * @private
     */
    static #angleWithinSweep(startAngle, sweep, angle) {
        const fullTurn = Math.PI * 2
        const tolerance = 1e-10
        if (Math.abs(sweep) >= fullTurn - tolerance) {
            return true
        }

        if (sweep >= 0) {
            const offset = CurveBounds.normalizePositiveAngle(angle - startAngle)
            return offset <= sweep + tolerance || Math.abs(offset - fullTurn) <= tolerance
        }

        const offset = CurveBounds.normalizePositiveAngle(startAngle - angle)
        return offset <= -sweep + tolerance || Math.abs(offset - fullTurn) <= tolerance
    }

    /**
     * Normalizes one angular offset into `[0, 2 * PI)`.
     *
     * @param {number} angle Angular offset.
     * @returns {number} Positive normalized angle.
     * @internal
     */
    static normalizePositiveAngle(angle) {
        const fullTurn = Math.PI * 2
        let normalized = angle % fullTurn
        if (normalized < 0) {
            normalized += fullTurn
        }
        return normalized
    }

    /**
     * Applies the 3D curve bounds box build for one trimmed B-spline edge without the
     * topological tolerance enlargement.
     *
     * To bound a B-spline edge, the algorithm samples each knot span, tracks the
     * midpoint sag on that span, enlarges the provisional box by `1.5 * sag`, and only then clips the
     * result against the spline poles. Taking these bounds before adding tolerance keeps the global
     * meshing deflection much closer to the shape bounding box expansion result on the remaining
     * donor rails.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object|null} [resolvedCurve=null] Optional pre-resolved B-spline curve descriptor.
     * @returns {{min: number[], max: number[]}|null} Ordered pre-tolerance curve box or `null`.
     */
    static resolveBsplineEdgeBounds(edge, resolvedCurve = null) {
        const curve = resolvedCurve ?? AnalyticGeometry.describeCurve(edge?.curve ?? null)
        if (curve?.type !== 'bspline_curve') {
            return null
        }

        const spanParameters = CurveBounds.#resolveBsplineEdgeBoundsSpanParameters(edge, curve)
        if (spanParameters.length < 2) {
            return null
        }

        const sampled = sampleBsplineBounds(spanParameters, curve.degree, (u) => BsplineCurve.evaluatePoint(curve, u))
        if (!sampled) {
            return null
        }

        const enlargedBoundingBox = {
            min: sampled.min.map((value) => value - 1.5 * sampled.sag),
            max: sampled.max.map((value) => value + 1.5 * sampled.sag)
        }
        return CurveBounds.#reduceBsplineBoundsToControlPoints(curve, enlargedBoundingBox)
    }

    /**
     * Resolves the trimmed B-spline knot breakpoints used by the curve-box builder.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} curve B-spline curve descriptor.
     * @returns {number[]} Ordered unique knot breakpoints inside the trimmed edge domain.
     * @private
     */
    static #resolveBsplineEdgeBoundsSpanParameters(edge, curve) {
        const domain = curve?.domain ?? [0, 1]
        // Edge curve adaptor bounds the retained edge interval, independently of the
        // vertex's closest geometric branch on a closed supporting spline.
        const retained = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
        const startParameter = retained?.[0] ?? CurveGeometry.findClosestParameter(curve, edge?.start ?? BsplineCurve.evaluatePoint(curve, domain[0]))
        const endParameter = retained?.[1] ?? CurveGeometry.findClosestParameter(curve, edge?.end ?? BsplineCurve.evaluatePoint(curve, domain[1]))
        const firstParameter = Math.max(Math.min(startParameter, endParameter), domain[0])
        const lastParameter = Math.min(Math.max(startParameter, endParameter), domain[1])
        const parameters = [firstParameter]

        for (const knotValue of curve.knotVector ?? []) {
            if (knotValue > firstParameter + 1e-12 && knotValue < lastParameter - 1e-12) {
                if (Math.abs(knotValue - parameters[parameters.length - 1]) > 1e-12) {
                    parameters.push(knotValue)
                }
            }
        }

        if (Math.abs(lastParameter - parameters[parameters.length - 1]) > 1e-12) {
            parameters.push(lastParameter)
        }

        return parameters
    }

    /**
     * Clips a provisional B-spline bounding box to the hull of the control points
     * before adding tolerance.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {{min: number[], max: number[]}} boundingBox Provisional enlarged box.
     * @returns {{min: number[], max: number[]}} Control-hull-clipped box.
     * @private
     */
    static #reduceBsplineBoundsToControlPoints(curve, boundingBox) {
        const controlPointMin = [Infinity, Infinity, Infinity]
        const controlPointMax = [-Infinity, -Infinity, -Infinity]

        for (const controlPoint of curve.controlPoints ?? []) {
            for (let axis = 0; axis < 3; axis += 1) {
                controlPointMin[axis] = Math.min(controlPointMin[axis], controlPoint[axis])
                controlPointMax[axis] = Math.max(controlPointMax[axis], controlPoint[axis])
            }
        }

        if (!Number.isFinite(controlPointMin[0])) {
            return {
                min: boundingBox.min.slice(),
                max: boundingBox.max.slice()
            }
        }

        const reducedBoundingBox = {
            min: boundingBox.min.map((value, axis) => Math.max(value, controlPointMin[axis])),
            max: boundingBox.max.map((value, axis) => Math.min(value, controlPointMax[axis]))
        }

        for (let axis = 0; axis < 3; axis += 1) {
            if (reducedBoundingBox.min[axis] > reducedBoundingBox.max[axis]) {
                return {
                    min: boundingBox.min.slice(),
                    max: boundingBox.max.slice()
                }
            }
        }

        return reducedBoundingBox
    }

    /**
     * Resolves one parameter chain suitable for bounding-box trim sampling.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} curve Curve descriptor.
     * @returns {number[]} Ordered unique parameters along the trimmed edge range.
     * @internal
     */
    static resolveCurveBoundingSampleParameters(edge, curve) {
        const domain = CurveGeometry.domain(curve)
        const startParameter = CurveGeometry.findClosestParameter(curve, edge?.start ?? CurveGeometry.evaluatePoint(curve, domain[0]))
        const endParameter = CurveGeometry.findClosestParameter(curve, edge?.end ?? CurveGeometry.evaluatePoint(curve, domain[1]))
        if (curve?.type === 'circle' && CircularRailSampling.pointDistance(edge?.start ?? [], edge?.end ?? []) <= 1e-7 && domain[1] > domain[0] + 1e-12) {
            const range = CircularRailSampling.resolveTransferredEdgeRange(edge, curve)
            return Array.from({ length: 5 }, (unusedValue, index) => range.startParameter + (Math.abs(range.sweep) * index) / 4)
        }

        const firstParameter = Math.max(Math.min(startParameter, endParameter), domain[0])
        const lastParameter = Math.min(Math.max(startParameter, endParameter), domain[1])
        const parameters = [firstParameter, lastParameter]

        if (curve?.type === 'bspline_curve') {
            const uniqueKnots = [
                ...new Set((curve.knotVector ?? []).filter((value) => value > firstParameter + 1e-12 && value < lastParameter - 1e-12))
            ].sort((left, right) => left - right)
            for (const knot of uniqueKnots) {
                parameters.push(knot)
            }
        } else if (curve?.type === 'circle' && lastParameter - firstParameter > 1e-12) {
            parameters.push((firstParameter + lastParameter) * 0.5)
        }

        const ordered = [...new Set(parameters.map((value) => Number(value.toFixed(15))))].sort((left, right) => left - right)
        const denseParameters = []
        for (let index = 0; index < ordered.length; index += 1) {
            denseParameters.push(ordered[index])
            if (index === 0) {
                continue
            }

            const midpoint = (ordered[index - 1] + ordered[index]) * 0.5
            if (midpoint > ordered[index - 1] + 1e-12 && midpoint < ordered[index] - 1e-12) {
                denseParameters.push(midpoint)
            }
        }

        return denseParameters.sort((left, right) => left - right)
    }
}
