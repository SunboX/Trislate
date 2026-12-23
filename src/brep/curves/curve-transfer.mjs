import { PeriodicBsplineTransfer } from '../surfaces/bspline/surface-domain.mjs'
import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { BsplineCurve } from '../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepEdgeParameters } from '../transfer/edge-parameter.mjs'
import { segmentNonperiodicBspline } from './bspline-knots.mjs'
import { stepIntegerArguments } from '../../step/parser.mjs'
import { isStepLineTransferValid, resolveTransferredLineDirection } from '../transfer/step-meshing-scope.mjs'
import { Vector3 } from '../placement/vector3-utils.mjs'

/** @import { BsplineCurveSource } from './types.mjs' */

/**
 * Reverses the knots, multiplicities, control points and weights of a B-spline copy.
 * Periodic control points are reversed on each side of the index derived from its flat knots.
 * @param {object} curve Supporting B-spline in transferred orientation.
 * @returns {object} Reversed control-net and knot arrays for the resulting curve.
 */
export function reverseBsplineCurve(curve) {
    const { degree, knotVector: flatKnots } = curve
    const periodic = curve.periodic === true
    const first = flatKnots[degree]
    const last = flatKnots[flatKnots.length - degree - 1]
    const knots = []
    const multiplicities = []
    for (const value of flatKnots) {
        if (periodic && (value < first || value > last)) {
            continue
        }
        if (value === knots.at(-1)) {
            multiplicities[multiplicities.length - 1] += 1
        } else {
            knots.push(value)
            multiplicities.push(1)
        }
    }
    reverseKnots(knots)
    multiplicities.reverse()
    const knotVector = periodic
        ? PeriodicBsplineTransfer.buildPeriodicBsplineKnotVector(knots, multiplicities, degree)
        : knots.flatMap((value, index) => Array(multiplicities[index]).fill(value))
    const firstSegmentLength = periodic ? (flatKnots.length - degree - 2) % curve.controlPoints.length + 1 : curve.controlPoints.length
    /**
     * Reverse each side of the periodic seam separately so the seam stays at the same parameter.
     * @template T
     * @param {T[]} values Control points or matching rational weights in forward order.
     * @returns {T[]} Reordered copy with the same seam index.
     */
    const reverseControls = (values) => values.slice(0, firstSegmentLength).reverse().concat(values.slice(firstSegmentLength).reverse())
    return {
        ...curve,
        controlPoints: reverseControls(curve.controlPoints),
        weights: curve.weights ? reverseControls(curve.weights) : null,
        knotVector,
        ...(curve.knots ? { knots, multiplicities } : {}),
        domain: [knotVector[degree], knotVector[knotVector.length - degree - 1]]
    }
}

/**
 * Reflects interior knots by accumulating the opposite span widths from each end.
 * @param {number[]} knots Distinct knots in ascending order, updated in place.
 * @returns {void}
 */
function reverseKnots(knots) {
    let first = 1,
        last = knots.length - 2
    let firstKnot = knots[0],
        lastKnot = knots.at(-1)
    let firstValue = firstKnot,
        lastValue = lastKnot
    while (first <= last) {
        firstValue += lastKnot - knots[last]
        lastValue -= knots[first] - firstKnot
        firstKnot = knots[first]
        lastKnot = knots[last]
        knots[first++] = firstValue
        knots[last--] = lastValue
    }
}

/**
 * Wraps a periodic STEP trim before constructing its edge. Place the start in the basis
 * period and the end within one revolution of that start. Coincident parameters at
 * the seam delimit a full period.
 * @param {[number, number]} range Input first and last parameters.
 * @param {[number, number]} domain Natural periodic basis interval.
 * @param {number} [precision=1e-9] Seam tolerance in parameter units.
 * @returns {[number, number]} Increasing trim whose start lies in the basis period.
 */
export function adjustPeriodicParameterRange([first, last], [lower, upper], precision = 1e-9) {
    const period = upper - lower
    if (!Number.isFinite(lower) || !Number.isFinite(upper) || !(period > Number.EPSILON * Math.abs(upper))) {
        return [lower, upper]
    }
    // Choose the equivalent start at the lower seam when it falls within
    // tolerance of the upper seam. The end is adjusted relative to this start.
    first -= Math.floor((first - lower) / period) * period
    if (upper - first < precision) {
        first -= period
    }
    last -= Math.floor((last - first) / period) * period
    if (last - first < precision) {
        last += period
    }
    return [first, last]
}

/**
 * Reverses open B-splines with decreasing vertex parameters. Reflect each parameter
 * about the domain midpoint and reverse the supporting curve so projected 2D curves
 * retain the edge direction. Swapping only the bounds would reverse that direction.
 * @param {object[]} faces Faces whose edge supports and trim intervals are updated in place.
 * @param {object} options Transfer scale and source-coordinate precision.
 * @returns {void}
 */
function retainOpenBsplineCurveReversals(faces, options) {
    const replacements = new Map()
    const scale = Number(options.lengthUnitScale) || 1
    const precision = Number(options.modelPrecision) || 1e-3 / scale
    const projection = { ...options, stepEdgeParameterCache: new Map() }
    for (const face of faces) {
        for (const bound of face.bounds ?? []) {
            for (const edge of bound.edges ?? []) {
                if (edge.transferredParameterRange || !edge.curve) {
                    continue
                }
                if (!replacements.has(edge.id)) {
                    const curve = AnalyticGeometry.describeCurve(edge.curve)
                    let replacement = null
                    if (curve?.type === 'bspline_curve' && !curve.periodic && !curve.parameterPeriodic) {
                        const [lower, upper] = curve.domain
                        const working = { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
                        const endpoints = [lower, upper].map((parameter) => BsplineCurve.evaluateParametricPosition(working, parameter))
                        const delta = endpoints[0].map((value, axis) => value - endpoints[1][axis])
                        const gapSquared = delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]
                        // Test squared endpoint separation against machine epsilon in working coordinates,
                        // then compare the linear gap with the model's length tolerance.
                        if (gapSquared > Number.EPSILON && Math.sqrt(gapSquared) > precision * scale) {
                            const vertices = edge.curveMatchesEdgeOrientation === false ? [edge.end, edge.start] : [edge.start, edge.end]
                            const parameters = vertices.map((point) => StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, projection))
                            if (parameters.every(Number.isFinite) && parameters[0] > parameters[1]) {
                                const sum = lower + upper
                                replacement = {
                                    curve: reverseBsplineCurve(curve),
                                    range: parameters.map((value) => sum - value)
                                }
                            }
                        }
                    }
                    replacements.set(edge.id, replacement)
                }
                const replacement = replacements.get(edge.id)
                if (!replacement) {
                    continue
                }
                edge.curve = { ...edge.curve, reversedBsplineCurve: replacement.curve }
                edge.transferredParameterRange = replacement.range.slice()
            }
        }
    }
}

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

/** Validates the knot sequence, degree and control points of a STEP B-spline curve. */
export class BsplineCurveConstruction {
    /** Highest polynomial degree supported by the curve evaluator. */
    static #MAX_DEGREE = 25

    /** Smallest positive normal binary64 number. Rational weights must exceed it. */
    static #RESOLUTION = 2.2250738585072014e-308

    static #bits = new DataView(new ArrayBuffer(8))

    /**
     * Classifies construction failures for a three-dimensional STEP B-spline.
     *
     * Merge coincident knots and cap each multiplicity at degree + 1. A curve needs at least
     * two distinct knots and one remaining pole. The knot vector must predict the supplied pole
     * count. An interior multiplicity above the degree would split the curve into separate pieces.
     * @param {object|null} curve STEP curve entity.
     * @returns {'failure'|'null'|null} Thrown construction error, missing curve, or null when the spline is valid, its lists
     *     cannot be read as numbers, or the entity is another kind of curve.
     */
    static constructionError(curve) {
        const source = BsplineCurveConstruction.#readSource(curve)
        if (!source) {
            return null
        }
        const { degree, poles, implicitKnots, weights } = source
        if (!Number.isInteger(degree)) {
            return null
        }
        // Check the degree before generating a knot sequence for subtypes with implicit knots.
        if (implicitKnots && (degree < 1 || degree > BsplineCurveConstruction.#MAX_DEGREE)) {
            return 'null'
        }
        const merged = BsplineCurveConstruction.#mergeKnots(source)
        if (!merged) {
            return null
        }
        const { multiplicities, count } = merged
        if (count <= 1) {
            return 'null'
        }
        const last = count - 1
        const firstExcess = Math.max(multiplicities[0] - degree - 1, 0)
        const lastExcess = Math.max(multiplicities[last] - degree - 1, 0)
        const poleCount = poles.length - firstExcess - lastExcess
        if (poleCount <= 0) {
            return 'null'
        }
        for (let index = firstExcess; index < poles.length - lastExcess; index += 1) {
            if (!BsplineCurveConstruction.#isSpacePoint(poles[index])) {
                return 'null'
            }
        }
        let sum = 0
        for (let index = 0; index < count; index += 1) {
            multiplicities[index] = Math.min(multiplicities[index], degree + 1)
            sum += multiplicities[index]
        }
        // The periodic form is recognized with the pole count of the file, before the surplus end poles are dropped.
        const periodic =
            sum !== poles.length + degree + 1 && multiplicities[0] === multiplicities[last] && sum - multiplicities[0] === poles.length
        if (
            degree < 1 ||
            degree > BsplineCurveConstruction.#MAX_DEGREE ||
            poleCount < 2 ||
            poleCount !== BsplineCurveConstruction.#computedPoleCount(degree, periodic, multiplicities, count)
        ) {
            return 'failure'
        }
        if (Array.isArray(weights) && weights.length === poles.length) {
            for (let index = firstExcess; index < poles.length - lastExcess; index += 1) {
                if (Number(weights[index]) <= BsplineCurveConstruction.#RESOLUTION) {
                    return 'failure'
                }
            }
        }
        return null
    }

    /**
     * Reads the schema fields that decide the construction, from a plain or a complex instance.
     * @param {object|null} curve STEP curve entity.
     * @returns {BsplineCurveSource|null} Curve fields, or null for another entity or a missing pole list.
     */
    static #readSource(curve) {
        let values = null
        let knots = null
        let weights = null
        let kind = curve?.name
        if (curve?.type === 'complex_entity') {
            kind = null
            for (const part of curve.linkedArgs ?? []) {
                switch (part?.name) {
                    case 'B_SPLINE_CURVE':
                        values = part.linkedArgs
                        break
                    case 'B_SPLINE_CURVE_WITH_KNOTS':
                        kind = part.name
                        knots = part.linkedArgs
                        break
                    case 'UNIFORM_CURVE':
                    case 'QUASI_UNIFORM_CURVE':
                        kind = part.name
                        break
                    case 'RATIONAL_B_SPLINE_CURVE':
                        weights = part.linkedArgs?.[0] ?? null
                        break
                    default:
                        break
                }
            }
        } else if (['B_SPLINE_CURVE_WITH_KNOTS', 'BEZIER_CURVE', 'UNIFORM_CURVE', 'QUASI_UNIFORM_CURVE'].includes(kind)) {
            // A plain instance starts with the inherited name.
            values = stepIntegerArguments(curve.linkedArgs)?.slice(1)
            knots = values?.slice(5)
        }
        if (!kind || !Array.isArray(values?.[1])) {
            return null
        }
        return {
            degree: Number(stepIntegerArguments(values)[0]),
            poles: values[1],
            implicitKnots: kind === 'B_SPLINE_CURVE_WITH_KNOTS' ? null : kind,
            multiplicities: stepIntegerArguments(knots?.[0]),
            knots: knots?.[1],
            weights
        }
    }

    /**
     * Combines multiplicities of consecutive knots within one representable spacing of each other.
     * @param {BsplineCurveSource} source Curve fields, including the subtype used to generate implicit knots.
     * @returns {{multiplicities: number[], count: number}|null} Private multiplicities and their number, or null when the
     *     two lists do not pair up as numbers.
     */
    static #mergeKnots({ degree, poles, implicitKnots, multiplicities, knots }) {
        if (implicitKnots === 'BEZIER_CURVE') {
            return { multiplicities: [degree + 1, degree + 1], count: 2 }
        }
        if (implicitKnots) {
            const uniform = implicitKnots === 'UNIFORM_CURVE'
            const count = uniform ? poles.length + degree + 1 : poles.length - degree + 1
            const implicit = new Array(Math.max(count, 0)).fill(1)
            if (!uniform && count > 1) {
                implicit[0] = degree + 1
                implicit[count - 1] = degree + 1
            }
            return { multiplicities: implicit, count: implicit.length }
        }
        if (!Array.isArray(multiplicities) || !Array.isArray(knots) || multiplicities.length !== knots.length) {
            return null
        }
        const merged = []
        let lastKnot = 0
        for (let index = 0; index < knots.length; index += 1) {
            const knot = Number(knots[index])
            const multiplicity = Number(multiplicities[index])
            if (Number.isNaN(knot) || !Number.isInteger(multiplicity)) {
                return null
            }
            if (index === 0 || knot - lastKnot > BsplineCurveConstruction.#epsilon(lastKnot)) {
                merged.push(multiplicity)
                lastKnot = knot
            } else {
                merged[merged.length - 1] += multiplicity
            }
        }
        return { multiplicities: merged, count: merged.length }
    }

    /**
     * Counts the control points implied by a knot vector, accounting for shared poles at a periodic seam.
     * @param {number} degree Curve degree.
     * @param {boolean} periodic Whether the first and last knot are the same point of a period.
     * @param {number[]} multiplicities Multiplicities of the distinct knots.
     * @param {number} count Number of distinct knots, at least two.
     * @returns {number} Pole count of the knot vector, or zero for a multiplicity outside its limits.
     */
    static #computedPoleCount(degree, periodic, multiplicities, count) {
        const first = multiplicities[0]
        const last = multiplicities[count - 1]
        const endLimit = periodic ? degree : degree + 1
        if (first <= 0 || last <= 0 || first > endLimit || last > endLimit || (periodic && first !== last)) {
            return 0
        }
        let sum = periodic ? first : first + last - degree - 1
        for (let index = 1; index < count - 1; index += 1) {
            if (multiplicities[index] <= 0 || multiplicities[index] > degree) {
                return 0
            }
            sum += multiplicities[index]
        }
        return sum
    }

    /**
     * Checks that the linked Cartesian control point has three coordinates.
     * @param {object|null} point Linked control point.
     * @returns {boolean} Whether the point has space coordinates.
     */
    static #isSpacePoint(point) {
        return point?.name === 'CARTESIAN_POINT' && Array.isArray(point.linkedArgs?.[1]) && point.linkedArgs[1].length >= 3
    }

    /**
     * Measures the distance from the absolute knot value to the next larger binary64 number.
     * @param {number} value Knot value.
     * @returns {number} Positive spacing.
     */
    static #epsilon(value) {
        const magnitude = Math.abs(value)
        if (!Number.isFinite(magnitude)) {
            return Infinity
        }
        BsplineCurveConstruction.#bits.setFloat64(0, magnitude)
        BsplineCurveConstruction.#bits.setBigUint64(0, BsplineCurveConstruction.#bits.getBigUint64(0) + 1n)
        return BsplineCurveConstruction.#bits.getFloat64(0) - magnitude
    }
}

/** Checks how missing or invalid STEP geometry affects construction of a shape item. */
export class CircleConstruction {
    /**
     * Checks the 3D basis of a wrapped STEP curve for construction failures.
     * The associated geometry of a SURFACE_CURVE supplies parameter-space curves.
     * Those curves are built separately and can fail independently of the 3D basis.
     * @param {object|null} curve Linked STEP curve or a wrapper around its basis.
     * @param {number} scale Factor from STEP length units to working units.
     * @returns {'failure'|'null'|null} Failure of the whole item, missing geometry, or null when neither condition applies.
     */
    static curveConstructionError(curve, scale) {
        let seen
        while (curve && curve.name !== 'CIRCLE') {
            switch (curve.name) {
                case 'TRIMMED_CURVE':
                case 'OFFSET_CURVE_3D':
                case 'SURFACE_CURVE':
                case 'INTERSECTION_CURVE':
                case 'SEAM_CURVE':
                    break
                case 'CURVE_REPLICA': {
                    const transformation = curve.linkedArgs?.[2]
                    if (transformation?.name !== 'CARTESIAN_TRANSFORMATION_OPERATOR_3D' &&
                        !transformation?.parts?.some((part) => part.name === 'CARTESIAN_TRANSFORMATION_OPERATOR_3D')) {
                        return 'null'
                    }
                    break
                }
                default:
                    return BsplineCurveConstruction.constructionError(curve)
            }
            seen ??= new Set()
            if (seen.has(curve)) {
                return null
            }
            seen.add(curve)
            curve = curve.linkedArgs?.[1]
        }
        if (!curve) {
            return null
        }
        if (!CircleConstruction.#has3dPlacement(curve.linkedArgs?.[1])) {
            return 'null'
        }
        const radius = curve.linkedArgs?.[2]
        return typeof radius === 'number' && radius * scale < 0 ? 'failure' : null
    }

    /**
     * Checks the supporting surface before the edge loops. A missing placement, invalid directrix,
     * unusable extrusion axis or invalid rational weight can prevent the face from transferring.
     * @param {object|null} surface Linked STEP surface or its wrapper.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @param {Set<object>} [seen] Previously visited surface wrappers, extended in place to detect cycles.
     * @returns {boolean} Whether a construction failure requires omitting the face.
     */
    static hasUnconstructibleFaceSupport(surface, scale, seen) {
        if (!surface) {
            return false
        }
        switch (surface.name) {
            case 'PLANE':
            case 'CYLINDRICAL_SURFACE':
            case 'CONICAL_SURFACE':
            case 'SPHERICAL_SURFACE':
            case 'TOROIDAL_SURFACE':
                return !CircleConstruction.#has3dPlacement(surface.linkedArgs?.[1])
            case 'SURFACE_OF_LINEAR_EXTRUSION':
                return (
                    CircleConstruction.curveConstructionError(surface.linkedArgs?.[1], scale) !== null ||
                    CircleConstruction.#hasUnusableExtrusionAxis(surface, scale)
                )
            case 'SURFACE_OF_REVOLUTION':
                return CircleConstruction.curveConstructionError(surface.linkedArgs?.[1], scale) !== null
            case 'RECTANGULAR_TRIMMED_SURFACE':
            case 'SURFACE_REPLICA':
            case 'OFFSET_SURFACE':
                seen ??= new Set()
                if (seen.has(surface)) {
                    return false
                }
                seen.add(surface)
                return CircleConstruction.hasUnconstructibleFaceSupport(surface.linkedArgs?.[1], scale, seen)
            default:
                return surface.type === 'complex_entity' && CircleConstruction.#hasUnusableWeight(surface)
        }
    }

    /**
     * Rejects a zero extrusion vector or a straight line swept parallel to itself.
     * Neither case spans a two-dimensional surface.
     * @param {object} surface Linked SURFACE_OF_LINEAR_EXTRUSION.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {boolean} Whether the axis prevents the surface.
     */
    static #hasUnusableExtrusionAxis(surface, scale) {
        const vector = surface.linkedArgs?.[2]
        const ratios = vector?.linkedArgs?.[1]?.linkedArgs?.[1]
        const magnitude = vector?.linkedArgs?.[2]
        if (typeof magnitude !== 'number' || !Array.isArray(ratios) || ratios.length !== 3) {
            return false
        }
        const axis = resolveTransferredLineDirection({ stepDirection: ratios, vectorMagnitude: magnitude }, scale)
        if (!axis) {
            return true
        }
        // Only an untrimmed LINE enters the parallelism test. A trimmed line retains its own curve type.
        const line = CircleConstruction.#curve3d(surface.linkedArgs[1])
        const direction = line?.name === 'LINE' ? resolveTransferredLineDirection(AnalyticGeometry.describeCurve(line), scale) : null
        if (!direction) {
            return false
        }
        // For unit directions, arcsine of the cross-product magnitude measures deviation from parallel or antiparallel in radians.
        const sine = Math.hypot(
            direction[1] * axis[2] - direction[2] * axis[1],
            direction[2] * axis[0] - direction[0] * axis[2],
            direction[0] * axis[1] - direction[1] * axis[0]
        )
        return Math.asin(Math.min(sine, 1)) <= 1e-12
    }

    /**
     * Rejects rational weights at or below the smallest positive normal binary64 number.
     * @param {object} surface Linked complex surface instance.
     * @returns {boolean} Whether a rational weight prevents the surface.
     */
    static #hasUnusableWeight(surface) {
        const rows = surface.linkedArgs?.find((part) => part?.name === 'RATIONAL_B_SPLINE_SURFACE')?.linkedArgs?.[0]
        return (
            Array.isArray(rows) &&
            rows.some((row) => Array.isArray(row) && row.some((weight) => typeof weight === 'number' && weight <= 2.2250738585072014e-308))
        )
    }

    /**
     * Checks whether a geometry error prevents transfer of a complete STEP representation item.
     * The preliminary edge-loop scan tolerates failures while constructing 3D curves.
     * A failure repeated during ordered edge construction invalidates the item.
     * @param {object} item Linked STEP representation item, possibly an oriented face.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @param {number} planeAngleUnitScale Factor from the representation's angular unit to radians.
     * @returns {boolean} Whether the item must be skipped because one of its components cannot be constructed.
     */
    static hasShapeItemConstructionFailure(item, scale, planeAngleUnitScale) {
        const args = item?.linkedArgs ?? []
        switch (item?.name) {
            case 'FACETED_BREP':
                // A faceted boundary representation needs a closed outer shell.
                return (
                    !['CLOSED_SHELL', 'ORIENTED_CLOSED_SHELL'].includes(args[1]?.name) ||
                    CircleConstruction.#hasShellConstructionFailure(args[1], scale, planeAngleUnitScale)
                )
            case 'MANIFOLD_SOLID_BREP':
                return CircleConstruction.#hasShellConstructionFailure(args[1], scale, planeAngleUnitScale)
            case 'BREP_WITH_VOIDS':
                return CircleConstruction.#hasShellConstructionFailure(args[1], scale, planeAngleUnitScale) ||
                    (args[2] ?? []).some((shell) => shell?.name === 'ORIENTED_CLOSED_SHELL' && CircleConstruction.#hasShellConstructionFailure(shell, scale, planeAngleUnitScale))
            case 'SHELL_BASED_SURFACE_MODEL':
                return (args[1] ?? []).some((shell) => CircleConstruction.#hasShellConstructionFailure(shell, scale, planeAngleUnitScale))
            case 'FACE_BASED_SURFACE_MODEL':
                return (args[1] ?? []).some((shell) => CircleConstruction.#hasShellConstructionFailure(shell, scale, planeAngleUnitScale, true))
            case 'EDGE_BASED_WIREFRAME_MODEL':
                return (args[1] ?? []).some((set) => set?.name === 'CONNECTED_EDGE_SET' &&
                    (set.linkedArgs?.[1] ?? []).some((edge) => CircleConstruction.#hasEdgeConstructionFailure(edge, scale)))
            case 'ADVANCED_FACE':
            case 'FACE_SURFACE':
                return CircleConstruction.#hasFaceConstructionFailure(item, scale, planeAngleUnitScale)
            case 'ORIENTED_FACE': {
                const oriented = item.expandedOrientedFace
                return oriented != null && CircleConstruction.#hasFaceConstructionFailure(oriented.element, scale, planeAngleUnitScale)
            }
            default:
                return false
        }
    }

    /**
     * Checks that a spatial placement supplies a Cartesian origin.
     * @param {object|null} placement Linked STEP placement.
     * @returns {boolean} Whether the origin of the 3D placement has at least three coordinates.
     */
    static #has3dPlacement(placement) {
        const center = placement?.linkedArgs?.[1]
        return placement?.name === 'AXIS2_PLACEMENT_3D' && center?.name === 'CARTESIAN_POINT' &&
            Array.isArray(center.linkedArgs?.[1]) && center.linkedArgs[1].length >= 3
    }

    /**
     * Unwraps oriented shells and checks the faces admitted by the enclosing STEP model.
     * @param {object|null} shell Linked open or closed shell, oriented shell or face set.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @param {number} planeAngleUnitScale Conversion factor from source angles to radians.
     * @param {boolean} [acceptsFaceSet=false] Allow a CONNECTED_FACE_SET in a face-based surface model.
     * @returns {boolean} Whether a contained face causes the shell transfer to fail.
     */
    static #hasShellConstructionFailure(shell, scale, planeAngleUnitScale, acceptsFaceSet = false) {
        let seen
        while (shell?.name === 'ORIENTED_CLOSED_SHELL' || shell?.name === 'ORIENTED_OPEN_SHELL') {
            seen ??= new Set()
            if (seen.has(shell)) {
                return false
            }
            seen.add(shell)
            shell = shell.linkedArgs?.[2]
        }
        if (shell?.name !== 'OPEN_SHELL' && shell?.name !== 'CLOSED_SHELL' && !(acceptsFaceSet && shell?.name === 'CONNECTED_FACE_SET')) {
            return false
        }
        return (shell?.linkedArgs?.[1] ?? []).some((face) => {
            const element = face?.name === 'ORIENTED_FACE' ? face.expandedOrientedFace?.element : face
            return (element?.name === 'ADVANCED_FACE' || element?.name === 'FACE_SURFACE') &&
                CircleConstruction.#hasFaceConstructionFailure(element, scale, planeAngleUnitScale)
        })
    }

    /**
     * Unwraps an ORIENTED_EDGE before checking its EDGE_CURVE geometry and endpoints.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `name`, `linkedArgs`.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {boolean} Whether construction fails for the curve or leaves a usable curve without both vertices.
     */
    static #hasEdgeConstructionFailure(edge, scale) {
        if (edge?.name === 'ORIENTED_EDGE') {
            edge = edge.linkedArgs?.[3]
        }
        if (edge?.name !== 'EDGE_CURVE') {
            return false
        }
        const error = CircleConstruction.curveConstructionError(edge.linkedArgs?.[3], scale)
        return (
            error === 'failure' ||
            (error === null &&
                CircleConstruction.hasUntransferredVertex(edge) &&
                CircleConstruction.#isCurveTransferred(edge.linkedArgs?.[3], scale))
        )
    }

    /**
     * Checks that both endpoints of an EDGE_CURVE have a VERTEX_POINT backed by point geometry.
     * A missing endpoint leaves no position for constructing the edge on its supporting curve.
     * @param {object} edge Linked EDGE_CURVE.
     * @returns {boolean} Whether one of the two vertices is missing.
     */
    static hasUntransferredVertex(edge) {
        return (
            !CircleConstruction.#isVertexTransferred(edge.linkedArgs?.[1]) || !CircleConstruction.#isVertexTransferred(edge.linkedArgs?.[2])
        )
    }

    /**
     * Tests for a point-valued vertex without requiring an explicit Cartesian coordinate list.
     * @param {object|null} vertex Linked edge end.
     * @returns {boolean} Whether a vertex results.
     */
    static #isVertexTransferred(vertex) {
        const point = vertex?.name === 'VERTEX_POINT' ? vertex.linkedArgs?.[1] : null
        return ['CARTESIAN_POINT', 'POINT_ON_CURVE', 'POINT_ON_SURFACE', 'POINT_REPLICA', 'DEGENERATE_PCURVE'].includes(point?.name)
    }

    /**
     * Checks whether the curve supplies usable 3D geometry, including a valid direction for a line.
     * @param {object|null} curve STEP edge geometry without a construction error.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {boolean} Whether the 3D curve exists.
     */
    static #isCurveTransferred(curve, scale) {
        const descriptor = AnalyticGeometry.describeCurve(CircleConstruction.#curve3d(curve))
        return Boolean(descriptor) && (descriptor.type !== 'line' || isStepLineTransferValid(descriptor, scale))
    }

    /**
     * Follows SURFACE_CURVE, INTERSECTION_CURVE and SEAM_CURVE links to their three-dimensional basis.
     * @param {object|null} curve Linked STEP curve.
     * @returns {object|null} First curve of another kind.
     */
    static #curve3d(curve) {
        const seen = new Set()
        while (['SURFACE_CURVE', 'INTERSECTION_CURVE', 'SEAM_CURVE'].includes(curve?.name) && !seen.has(curve)) {
            seen.add(curve)
            curve = curve.linkedArgs?.[1]
        }
        return curve ?? null
    }

    /**
     * The preliminary edge-loop scan compares both vertices as soon as the curve end is present,
     * even if the 3D support is missing. Use the curve orientation to identify the start.
     * @param {object} edge Linked EDGE_CURVE of an edge loop.
     * @returns {boolean} Whether that pass reads a missing vertex at the curve's start.
     */
    static #readsMissingCurveStart(edge) {
        const sameSense = edge.linkedArgs?.[4] === '.T.' || edge.linkedArgs?.[4] === true
        const [start, end] = sameSense ? [edge.linkedArgs?.[1], edge.linkedArgs?.[2]] : [edge.linkedArgs?.[2], edge.linkedArgs?.[1]]
        return !CircleConstruction.#isVertexTransferred(start) && CircleConstruction.#isVertexTransferred(end)
    }

    /**
     * Tests only translated EDGE_LOOP occurrences on a successfully constructed support.
     * @param {object} face Transferred face or face occurrence being processed with `linkedArgs`.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @param {number} planeAngleUnitScale Conversion factor from source angles to radians.
     * @returns {boolean} Whether an edge error on a usable support prevents face construction.
     */
    static #hasFaceConstructionFailure(face, scale, planeAngleUnitScale) {
        const surface = face.linkedArgs?.[2]
        const bounds = face.linkedArgs?.[1]
        if (!Array.isArray(bounds)) {
            return false
        }
        for (const bound of bounds) {
            if (bound?.name !== 'FACE_BOUND' && bound?.name !== 'FACE_OUTER_BOUND') {
                continue
            }
            const loop = bound.linkedArgs?.[1]
            if (loop?.name !== 'EDGE_LOOP') {
                continue
            }
            for (const occurrence of loop.linkedArgs?.[1] ?? []) {
                if (occurrence?.name !== 'ORIENTED_EDGE') {
                    continue
                }
                let element = occurrence.linkedArgs?.[3]
                if (element?.name === 'ORIENTED_EDGE') {
                    element = element.linkedArgs?.[3]
                }
                if (
                    element?.name === 'EDGE_CURVE' &&
                    (CircleConstruction.#readsMissingCurveStart(element) || CircleConstruction.#hasEdgeConstructionFailure(element, scale))
                ) {
                    return !CircleConstruction.hasUnconstructibleFaceSupport(surface, scale) && Boolean(AnalyticGeometry.describeSurface(AnalyticGeometry.markSurfaceForFaceTransfer(surface, scale, planeAngleUnitScale)))
                }
            }
        }
        return false
    }
}

/**
 * Corrects displaced straight edges while retaining the vertex projection errors for tolerance estimates.
 * Shift the line when both errors agree within transfer precision and its parameter span matches the
 * vertex distance within 1e-7 working units. For coincident projections of distinct vertices, rebuild
 * the line through the vertices instead.
 * @param {object[]} faces Faces whose edge curves, parameter ranges and tolerances are updated in place.
 * @param {{lengthUnitScale?: number, modelPrecision?: number}} [options={}] STEP transfer units and precision.
 * @returns {void}
 */
export function retainDisplacedLineTransfers(faces, options = {}) {
    const scale = Number(options.lengthUnitScale) || 1
    const precision = (Number(options.modelPrecision) || 1e-3 / scale) * scale
    const corrections = new Map()
    for (const face of faces) {
        for (const edge of face.bounds.flatMap((bound) => bound.edges)) {
            if (!corrections.has(edge.id)) {
                const curve = AnalyticGeometry.describeCurve(edge.curve)
                let correction = null
                if (curve?.type === 'line') {
                    const origin = curve.origin.map((value) => value * scale)
                    let direction = resolveTransferredLineDirection(curve, scale)
                    const vertices = [edge.start, edge.end].map((point) => point.map((value) => value * scale))
                    if (edge.curveMatchesEdgeOrientation === false) {
                        vertices.reverse()
                    }
                    const parameters = vertices.map((point) =>
                        Vector3.dot(
                            point.map((value, axis) => value - origin[axis]),
                            direction
                        )
                    )
                    const errors = vertices.map((point, endpoint) =>
                        distance(
                            point,
                            origin.map((value, axis) => parameters[endpoint] * direction[axis] + value)
                        )
                    )
                    if (parameters[0] > parameters[1]) {
                        // Reverse the direction and negate both parameters to make the interval
                        // increasing while preserving the STEP occurrence orientation.
                        direction = direction.map((value) => -value)
                        parameters[0] = -parameters[0]
                        parameters[1] = -parameters[1]
                        correction = {
                            origin: curve.origin.slice(), workingOrigin: origin,
                            workingDirection: direction, scale, parameters, errors
                        }
                    }
                    const vertexDistance = distance(vertices[0], vertices[1])
                    if (Math.abs(parameters[1] - parameters[0]) <= 1e-7 && vertexDistance > 1e-7) {
                        // A tiny extension of a collapsed interval still leaves coincident curve points.
                        // Use the segment joining the distinct vertices as the support.
                        correction = {
                            origin: vertices[0].map((value) => value / scale),
                            workingOrigin: vertices[0].slice(),
                            workingDirection: vertices[1].map((value, axis) => (value - vertices[0][axis]) / vertexDistance),
                            scale,
                            parameters: [0, vertexDistance],
                            errors
                        }
                    } else if (
                        errors.some((error) => error > precision) &&
                        Math.abs(errors[0] - errors[1]) < precision &&
                        Math.abs(parameters[1] - parameters[0] - vertexDistance) < 1e-7
                    ) {
                        const workingOrigin = vertices[0].map((value, axis) => value - direction[axis] * parameters[0])
                        correction = { origin: workingOrigin.map((value) => value / scale), workingOrigin, scale, parameters, errors,
                            ...(correction?.workingDirection ? { workingDirection: direction } : {}) }
                    }
                }
                corrections.set(edge.id, correction)
            }
            const correction = corrections.get(edge.id)
            if (!correction) {
                continue
            }
            // Several physical edges can share the same STEP curve. Store the correction
            // on the edge so the other edges keep the original support.
            edge.curve = { ...edge.curve, displacedLineTransfer: correction }
            edge.transferredParameterRange = correction.parameters.map((value) => value / scale)
            edge.workingParameterRange = correction.parameters.slice()
            edge.workingParameterScale = scale
            const errors = edge.curveMatchesEdgeOrientation === false ? correction.errors.toReversed() : correction.errors
            edge.transferredVertexTolerances = errors.map((error) => (error * 1.000001) / scale)
        }
    }
}

/**
 * Measures the Euclidean separation of two points in one coordinate system.
 * @param {number[]} first First point in working units.
 * @param {number[]} last Second point in working units.
 * @returns {number} Distance in working units.
 */
function distance(first, last) {
    const delta = first.map((value, axis) => value - last[axis])
    return Math.sqrt(Vector3.dot(delta, delta))
}
