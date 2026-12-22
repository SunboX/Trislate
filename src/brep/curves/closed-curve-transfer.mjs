import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { BsplineCurve } from '../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepEdgeParameters } from '../transfer/edge-parameter.mjs'
import { retainOpenBsplineCurveReversals } from './open-bspline-curve-transfer.mjs'
import { segmentNonperiodicBspline } from './bspline-segment.mjs'
import { adjustPeriodicParameterRange } from './periodic-parameter-range.mjs'

/**
 * Retains STEP trims on geometrically closed B-splines before face healing.
 * Each shared EDGE_CURVE keeps its directed vertex pair on the supporting curve.
 *
 * @param {object[]} faces Faces whose edge occurrences receive transferred parameter ranges in place.
 * @param {{lengthUnitScale?: number, modelPrecision?: number}} [options={}] STEP length scaling and model precision.
 * @returns {void}
 */
export function retainClosedCurveTransferRanges(faces, options = {}) {
    retainOpenBsplineCurveReversals(faces, options)
    const transfers = new Map()
    const projectionOptions = { ...options, stepEdgeParameterCache: new Map() }
    for (const face of faces) {
        for (const bound of face.bounds ?? []) {
            for (const edge of bound.edges ?? []) {
                if (edge.transferredParameterRange || !edge.curve) {
                    continue
                }
                if (!transfers.has(edge.id)) {
                    const curve = AnalyticGeometry.describeCurve(edge.curve)
                    const vertices = edge.curveMatchesEdgeOrientation === false ? [edge.end, edge.start] : [edge.start, edge.end]
                    transfers.set(edge.id, resolveClosedCurveTransfer(curve, vertices, projectionOptions))
                }
                const transfer = transfers.get(edge.id)
                if (transfer) {
                    const { range } = transfer
                    if (transfer.curve) {
                        edge.curve = { ...edge.curve, repairedBsplineCurve: transfer.curve }
                    }
                    edge.transferredParameterRange = range.slice()
                    const curve = AnalyticGeometry.describeCurve(edge.curve)
                    const parameters = edge.curveMatchesEdgeOrientation === false ? range.toReversed() : range
                    edge.transferredVertexTolerances = [edge.start, edge.end].map(
                        (point, index) => Math.sqrt(squaredDistance(point, BsplineCurve.evaluatePoint(curve, parameters[index]))) * 1.000001
                    )
                }
            }
        }
    }
}

/**
 * Resolves the increasing interval traversed in the STEP basis-curve direction.
 * For a clamped curve crossing the seam, sorting the two endpoint parameters would
 * associate each topological vertex with the opposite end of the edge.
 *
 * @param {object|null} curve Supporting curve in document coordinates.
 * @param {number[][]} vertices Vertex pair in the STEP basis-curve orientation.
 * @param {object} options Projection settings, including unit conversion and model precision.
 * @returns {{range: number[], curve?: object}|null} Directed interval and its basis when the seam lies inside the edge.
 * @private
 */
function resolveClosedCurveTransfer(curve, vertices, options) {
    if (curve?.type !== 'bspline_curve' || !vertices.every((point) => Array.isArray(point) && point.every(Number.isFinite))) {
        return null
    }
    const scale = Math.max(Number(options.lengthUnitScale) || 1, 1e-18)
    const precision = Number(options.modelPrecision) || 1e-3 / scale
    const [lower, upper] = curve.domain ?? []
    if (!Number.isFinite(lower) || !Number.isFinite(upper) || !(upper > lower)) {
        return null
    }
    const firstPoint = BsplineCurve.evaluatePoint(curve, lower)
    const lastPoint = BsplineCurve.evaluatePoint(curve, upper)
    const gapSquared = squaredDistance(firstPoint, lastPoint)
    const closed = gapSquared * scale * scale <= Number.EPSILON
    if (!curve.periodic && !closed && gapSquared > precision * precision) {
        return null
    }
    let [first, last] = vertices.map((point) => StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, options))
    if (![first, last].every(Number.isFinite)) {
        return null
    }
    if (!closed) {
        first = Math.min(Math.max(first, lower), upper)
        last = Math.min(Math.max(last, lower), upper)
    }
    // Even an already increasing interval is authoritative. Later closest-point
    // projection can choose the other endpoint of a tolerance-closed curve.
    if (first < last) {
        return { range: [first, last] }
    }
    if (curve.periodic) {
        return { range: adjustPeriodicParameterRange([first, last], curve.domain) }
    }
    return resolveClosedBsplineSeam(curve, [first, last], vertices, precision, firstPoint, lastPoint)
}

/**
 * Continues a decreasing trim across the seam of a geometrically closed nonperiodic basis.
 * @param {object} curve B-spline in source coordinates.
 * @param {number[]} range Projected trims clamped to the natural domain.
 * @param {number[][]} vertices Source vertices in basis orientation.
 * @param {number} precision STEP uncertainty in the same length units as the vertices.
 * @param {number[]} firstPoint First natural curve point.
 * @param {number[]} lastPoint Last natural curve point.
 * @returns {{range: number[], curve?: object}} Increasing trim and its continuous basis if it spans the seam.
 */
export function resolveClosedBsplineSeam(curve, [first, last], vertices, precision, firstPoint, lastPoint) {
    const [lower, upper] = curve.domain
    // A nonperiodic basis can still close within the STEP model uncertainty. Either
    // end knot is then a representative of the seam in 3D, independent of parameter units.
    if (first === upper && last === lower) {
        return { range: [lower, upper] }
    }
    if (first === upper) {
        return { range: [lower, last] }
    }
    if (last === lower) {
        return { range: [first, upper] }
    }
    const startAtSeam = squaredDistance(vertices[0], firstPoint) <= precision * precision
    const endAtSeam = squaredDistance(vertices[1], lastPoint) <= precision * precision
    if (startAtSeam && endAtSeam && first === last) {
        return { range: [lower, upper] }
    }
    if (startAtSeam && !endAtSeam) {
        return { range: [lower, last] }
    }
    if (endAtSeam && !startAtSeam) {
        return { range: [first, upper] }
    }

    // Both trims lie inside the basis. Split at the actual trims, and join the
    // tail and head at the seam without reversing either authored knot sequence.
    const knots = []
    const multiplicities = []
    for (const knot of curve.knotVector) {
        if (knot === knots.at(-1)) {
            multiplicities[multiplicities.length - 1] += 1
        } else {
            knots.push(knot)
            multiplicities.push(1)
        }
    }
    const basis = { ...curve, knots, multiplicities }
    const tail = segmentNonperiodicBspline(basis, first, upper)
    const head = segmentNonperiodicBspline(basis, lower, last)
    const continuedKnots = [...tail.knots, ...head.knots.slice(1).map((knot) => upper + (knot - lower))]
    const continuedMults = [...tail.multiplicities.slice(0, -1), curve.degree, ...head.multiplicities.slice(1)]
    const range = [continuedKnots[0], continuedKnots.at(-1)]
    // A shared pole makes the seam C0. Homogeneous weights can be scaled together
    // on either piece without changing its geometry, including rational conics.
    const weightScale = tail.weights ? tail.weights.at(-1) / head.weights[0] : 1
    return {
        range,
        curve: {
            ...curve,
            controlPoints: [...tail.controlPoints, ...head.controlPoints.slice(1)],
            weights: tail.weights ? [...tail.weights, ...head.weights.slice(1).map((weight) => weight * weightScale)] : null,
            knotVector: continuedKnots.flatMap((knot, index) => Array(continuedMults[index]).fill(knot)),
            domain: range
        }
    }
}

/**
 * Measures squared Cartesian distance between two points in the same frame.
 * @param {number[]} first First point in document coordinates.
 * @param {number[]} last Second point in document coordinates.
 * @returns {number} Squared distance in document units.
 */
function squaredDistance(first, last) {
    const delta = first.map((value, axis) => value - last[axis])
    return delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]
}
