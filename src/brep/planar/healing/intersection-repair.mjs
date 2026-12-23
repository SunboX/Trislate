import { InverseTrigonometry } from '../../surfaces/analytic/numeric/elementary-functions.mjs'
import { resolvePlanarBsplineBounds } from '../geometry/bspline-bounds.mjs'

/** Bounds planar wire edges for intersection classification. */
export class WireIntersectionBounds {
    // UV bounding box construction uses linear tolerance on each working pcurve, independently of the source length unit.
    static #INTERSECTION_BOX_GAP = 1e-7

    /**
     * Builds the finite 2D curve bounds box for a physical edge on its plane.
     * @param {object} edge Stored working pcurve and its increasing edge interval.
     * @returns {{min:number[],max:number[]}|null} Unenlarged extrema, or no usable bound.
     */
    static boundPlanarIntersectionEdge(edge) {
        const { pcurve, range } = edge
        if (!pcurve) {
            return null
        }
        let [first, last] = range
        if (!Number.isFinite(first) || !Number.isFinite(last) || first > last) {
            return null
        }
        if (pcurve.type === 'bspline_curve') {
            const knots = pcurve.knotVector
            const lower = pcurve.periodic ? knots[0] : knots[pcurve.degree]
            const upper = pcurve.periodic ? knots.at(-1) : knots[pcurve.controlPoints.length]
            // UV bounding box construction loads the untrimmed spline adaptor if either end extrapolates.
            if (first < lower || last > upper) {
                [first, last] = [lower, upper]
            }
            return resolvePlanarBsplineBounds(pcurve, first, last, 0)
        }
        if (pcurve.type !== 'line' && pcurve.type !== 'circle' && pcurve.type !== 'ellipse') {
            return null
        }
        const start = pcurve.evaluateUv(first)
        const box = { min: start.slice(), max: start.slice() }
        if (first === last) {
            return box
        }
        WireIntersectionBounds.#includePoint(box, pcurve.evaluateUv(last))
        if (pcurve.type === 'line') {
            return box
        }

        let from = WireIntersectionBounds.#inPeriod(first)
        if (Math.abs(from) < 1e-12) {
            from = 0 // Snap angles within 1e-12 radians of the seam.
        }
        let to = from + (last - first)
        if (Math.abs(to - PERIOD) < 1e-12) {
            to = PERIOD
        }
        // 2D curve bounds calculation finds the two extrema of each coordinate, then places the stations in the arc's period.
        for (let axis = 0; axis < 2; axis++) {
            const bx = (axis === 0 ? 1 : -1) * pcurve.majorRadius * pcurve.xAxis[axis]
            const by = (axis === 0 ? -1 : 1) * pcurve.minorRadius * pcurve.yAxis[axis]
            const norm = Math.sqrt(bx * bx + by * by)
            let angle = InverseTrigonometry.acos(bx / norm)
            if (by / norm < 0) {
                angle = PERIOD - angle
            }
            for (let root of [WireIntersectionBounds.#inPeriod(PERIOD - angle), WireIntersectionBounds.#inPeriod(Math.PI - angle)]) {
                if (root < from) {
                    root += PERIOD
                }
                if (root <= to) {
                    WireIntersectionBounds.#includePoint(box, pcurve.evaluateUv(root))
                }
            }
        }
        return box
    }

    /**
     * Rebuilds one wire and its private edge boxes before intersection or following a modifying pair.
     * @param {object[]} wire Physical occurrences in the working traversal.
     * @returns {{min:number[],max:number[]}|null} Complete wire bounds, or no rejection when a bound is unavailable.
     */
    static boundPlanarIntersectionWire(wire) {
        const box = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] }
        let complete = true
        for (const edge of wire) {
            edge.intersectionBox = WireIntersectionBounds.boundPlanarIntersectionEdge(edge)
            if (!edge.intersectionBox) {
                complete = false
                continue
            }
            WireIntersectionBounds.#includePoint(box, edge.intersectionBox.min)
            WireIntersectionBounds.#includePoint(box, edge.intersectionBox.max)
        }
        return complete && box.min[0] <= box.max[0] ? box : null
    }

    /**
     * Applies finite 2D bounding box exclusion test in its original subtraction order before adding both working-unit gaps.
     * @param {object} first First operand with `min`, `max`.
     * @param {object} second Second operand with `max`, `min`.
     * @returns {boolean} Whether the operation succeeds.
     */
    static planarIntersectionBoxesDisjoint(first, second) {
        if (!first || !second) {
            return false
        }
        const gap = WireIntersectionBounds.#INTERSECTION_BOX_GAP + WireIntersectionBounds.#INTERSECTION_BOX_GAP
        return (
            first.min[0] - second.max[0] > gap ||
            second.min[0] - first.max[0] > gap ||
            first.min[1] - second.max[1] > gap ||
            second.min[1] - first.max[1] > gap
        )
    }

    /**
     * Updates the bounds with strict comparisons, retaining the first signed zero on equality.
     * @param {object} box Input box supplying `min`, `max`.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @returns {void}
     */
    static #includePoint(box, uv) {
        for (let axis = 0; axis < 2; axis++) {
            if (uv[axis] < box.min[axis]) {
                box.min[axis] = uv[axis]
            }
            if (uv[axis] > box.max[axis]) {
                box.max[axis] = uv[axis]
            }
        }
    }

    /**
     * Applies periodic curve range adjustment, including the canonical zero endpoint.
     * @param {number} value Input value to evaluate or validate.
     * @returns {number} Value.
     */
    static #inPeriod(value) {
        let adjusted = value
        if (value < 0) {
            adjusted = value + (1 + Math.trunc(-value / PERIOD)) * PERIOD
        } else if (value > PERIOD) {
            adjusted = value - Math.trunc(value / PERIOD) * PERIOD
        }
        return adjusted === PERIOD ? 0 : adjusted
    }
}

const PERIOD = 2 * Math.PI

/** Repairs overlapping planar intersection pieces. */
export class PlanarOverlapRepair {
    /**
     * Replaces a short overlap by subdividing both incident edges.
     * The solver constructs the new vertex at the first curve's midpoint, measures
     * all four segment-end distances, and retains the original projection ranges.
     * Edge trimming cannot trim a shared parameterization=false untrimmed B-spline, so its two
     * child intervals remain those published by edge splitting in this branch.
     * @param {number[]} segment First/last parameters on both curves.
     * @param {object} first First working edge.
     * @param {object} second Second working edge.
     * @param {object} context Point, split and tolerance operations.
     * @returns {object|null} Split outcomes, or another overlap branch.
     */
    static #repairPlanarShortOverlap(segment, first, second, context) {
        const [p11, p12, p21, p22] = segment
        if (
            Math.abs(p12 - p11) > Math.abs(first.range[1] - first.range[0]) / 2 ||
            Math.abs(p22 - p21) > Math.abs(second.range[1] - second.range[0]) / 2
        ) {
            return null
        }
        const firstPoints = [p11, p12].map((parameter) => context.pointOnEdge(first, parameter))
        const secondPoints = [p21, p22].map((parameter) => context.pointOnEdge(second, parameter))
        const average = firstPoints[0].map((value, axis) => (value + firstPoints[1][axis]) / 2)
        const firstParameter = (p11 + p12) / 2,
            secondParameter = (p21 + p22) / 2
        const firstMid = context.pointOnEdge(first, firstParameter),
            secondMid = context.pointOnEdge(second, secondParameter)
        const distance1 = Math.max(PlanarOverlapRepair.#distance(firstPoints[0], average), PlanarOverlapRepair.#distance(firstPoints[1], firstMid))
        const distance2 = Math.max(PlanarOverlapRepair.#distance(secondPoints[0], average), PlanarOverlapRepair.#distance(secondPoints[1], firstMid))
        const tolerance = Math.max(distance1, distance2, PlanarOverlapRepair.#distance(firstMid, secondMid)) * 1.00001
        const vertex = { id: context.allocateIdentity(), point: firstMid, tolerance }
        context.includeVertexTolerance(tolerance)
        const splitSecond = context.splitSecond(secondParameter, vertex)
        const splitFirst = context.splitFirst(firstParameter, vertex)
        return { splitFirst, splitSecond }
    }

    /**
     * Handles endpoint cuts and selects the repair for long or short overlaps.
     * @param {unknown[]} segment Segment used by the operation.
     * @param {object} first First operand with `range`, `vertices`.
     * @param {object} second Second operand with `vertices`, `range`.
     * @param {object} context Context retained across evaluations of this operation with `secondWire`, `maximumVertexTolerance`, `firstWire`.
     * @returns {object} Value.
     */
    static repairPlanarOverlap(segment, first, second, context) {
        const parameters = [
            [segment[0], segment[1]],
            [segment[2], segment[3]]
        ]
        const edges = [first, second]
        const points = edges.map((edge, index) => parameters[index].map((parameter) => context.pointOnEdge(edge, parameter)))
        let cut = false
        for (let index = 0; index < 2; index++) {
            const edge = edges[index],
                pair = parameters[index]
            let vertex = null,
                tolerance = 0
            for (let end = 0; end < 2; end++) {
                const candidate = edge.vertices[end]
                const maximum = Math.max(...points[index].map((point) => PlanarOverlapRepair.#distance(point, candidate.point)))
                const parameter = edge.range[edge.reversed ? 1 - end : end]
                const delta = Math.max(Math.abs(parameter - pair[0]), Math.abs(parameter - pair[1]))
                if (
                    (maximum < context.maximumVertexTolerance() || delta < Math.abs(edge.range[1] - edge.range[0]) * 0.01) &&
                    (!vertex || maximum < tolerance)
                ) {
                    vertex = candidate
                    tolerance = maximum
                }
            }
            if (!vertex) {
                continue
            }
            const firstDistance = Math.abs(edge.range[0] - pair[0]) + Math.abs(edge.range[0] - pair[1])
            const lastDistance = Math.abs(edge.range[1] - pair[0]) + Math.abs(edge.range[1] - pair[1])
            const keep = firstDistance > lastDistance ? edge.range[0] : edge.range[1]
            const limit = Math.abs(keep - pair[0]) > Math.abs(keep - pair[1]) ? pair[1] : pair[0]
            if (!context.cutEdge(edge, keep, limit)) {
                return { skipped: true }
            }
            if (tolerance > vertex.tolerance) {
                vertex.tolerance = tolerance * 1.00001
            }
            cut = true
        }
        if (cut) {
            return { retrySecond: true }
        }
        const large =
            Math.abs(segment[1] - segment[0]) > Math.abs(first.range[1] - first.range[0]) / 2 ||
            Math.abs(segment[3] - segment[2]) > Math.abs(second.range[1] - second.range[0]) / 2
        if (!large) {
            return PlanarOverlapRepair.#repairPlanarShortOverlap(segment, first, second, context)
        }
        const averages = [0, 1].map((end) => points[0][end].map((value, axis) => (value + points[1][end][axis]) / 2))
        const tolerances = averages.map(
            (average, end) => Math.max(PlanarOverlapRepair.#distance(points[0][end], average), PlanarOverlapRepair.#distance(points[1][end], average), 1e-7) * 1.00001
        )
        if (tolerances.some((value) => value > context.maximumVertexTolerance())) {
            return { skipped: true }
        }
        const matches = averages.map((point, end) =>
            first.vertices.filter((vertex) => PlanarOverlapRepair.#distance(point, vertex.point) < Math.max(tolerances[end], vertex.tolerance))
        )
        if (matches.some((vertices) => vertices.length > 1)) {
            return { skipped: true }
        }
        const vertices = matches.map((matched, end) => {
            if (matched.length) {
                matched[0].tolerance = Math.max(matched[0].tolerance, tolerances[end])
                return matched[0]
            }
            return { id: context.allocateIdentity(), point: averages[end], tolerance: tolerances[end] }
        })
        let modifications = 0
        const firstSegment = PlanarOverlapRepair.#isolateFirstSegment(
            context.firstWire,
            context.firstIndex,
            parameters[0],
            vertices,
            matches.map((x) => x.length),
            context
        )
        modifications += firstSegment.modifications
        const secondMatches = [0, 0]
        for (let end = 0; end < 2; end++) {
            for (let endpoint = 0; endpoint < 2; endpoint++) {
                const oldVertex = second.vertices[endpoint]
                const d = PlanarOverlapRepair.#distance(averages[end], oldVertex.point)
                if (!(d < tolerances[end])) {
                    continue
                }
                tolerances[end] += d
                vertices[end].tolerance = Math.max(vertices[end].tolerance, tolerances[end])
                second.vertices[endpoint] = vertices[end]
                context.replaceVertices(context.secondWire, context.secondIndex, second.vertices)
                secondMatches[end] = endpoint + 1
            }
        }
        const secondSegment = PlanarOverlapRepair.#isolateSecondSegment(context.secondWire, context.secondIndex, parameters[1], vertices, secondMatches, context)
        modifications += secondSegment.modifications
        const source = context.firstWire[firstSegment.index]
        const target = context.secondWire[secondSegment.index]
        context.shareEdge(context.secondWire, secondSegment.index, target, source)
        return { retryFirst: true, modifications }
    }

    /**
     * Isolates the first edge's segment while retaining split-child order.
     * @param {unknown[]} wire Wire with edge occurrences in traversal order.
     * @param {number} index Zero-based index in the current sequence.
     * @param {number[]} parameters Parameters used by the operation.
     * @param {object[]} vertices Vertices used by the operation.
     * @param {unknown[]} matches Matches used by the operation.
     * @param {object} context Context retained across evaluations of this operation with `splitAt`.
     * @returns {{ index: unknown, modifications: number }} Value.
     */
    static #isolateFirstSegment(wire, index, parameters, vertices, matches, context) {
        let segment = index,
            modifications = 0
        if (!matches[0] && matches[1]) {
            if (context.splitAt(wire, index, parameters[0], vertices[0])) {
                modifications++
                segment = index + 1
            }
        } else if (matches[0] && !matches[1]) {
            if (context.splitAt(wire, index, parameters[1], vertices[1])) {
                modifications++
            }
        } else if (!matches[0] && !matches[1]) {
            let next = index
            if (context.splitAt(wire, index, parameters[0], vertices[0])) {
                modifications++
                const [a, b] = wire[index].range
                if ((a - parameters[1]) * (b - parameters[1]) > 0) {
                    next++
                }
            }
            if (context.splitAt(wire, next, parameters[1], vertices[1])) {
                modifications++
                segment = index + 1
            }
        }
        return { index: segment, modifications }
    }

    /**
     * Isolates the second edge's segment, including its first-split index update.
     * @param {unknown[]} wire Wire with edge occurrences in traversal order.
     * @param {number} index Zero-based index in the current sequence.
     * @param {number[]} parameters Parameters used by the operation.
     * @param {object[]} vertices Vertices used by the operation.
     * @param {number[]} matches Matches used by the operation.
     * @param {object} context Context retained across evaluations of this operation with `splitAt`.
     * @returns {{ index: unknown, modifications: number }} Value.
     */
    static #isolateSecondSegment(wire, index, parameters, vertices, matches, context) {
        if (matches[0] || matches[1]) {
            return PlanarOverlapRepair.#isolateFirstSegment(wire, index, parameters, vertices, matches, context)
        }
        let segment = index,
            next = index,
            modifications = 0
        if (context.splitAt(wire, index, parameters[0], vertices[0])) {
            modifications++
            segment = index + 1
            const [a, b] = wire[index].range
            if ((a - parameters[1]) * (b - parameters[1]) > 0) {
                next++
            }
        }
        if (context.splitAt(wire, next, parameters[1], vertices[1])) {
            modifications++
            segment = index + 1
        }
        return { index: segment, modifications }
    }

    /**
     * Computes 3D point distance.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #distance(first, second) {
        const x = first[0] - second[0],
            y = first[1] - second[1],
            z = first[2] - second[2]
        return Math.sqrt(x * x + y * y + z * z)
    }
}

/**
 * Merges the closest pair of vertices using a strict distance comparison.
 * The first edge's vertex keeps its coordinates. Only the second edge and its
 * two wire neighbors receive copied edge handles with that vertex installed.
 * @param {object} first First oriented edge.
 * @param {object[]} wire Second wire's edge occurrences.
 * @param {number} index Intersected occurrence in the second wire.
 * @param {Function} replaceVertices Copies edges with replacement vertices and records the new topology.
 * @returns {boolean} Whether a pair was merged.
 */
export function unionPlanarIntersectionVertices(first, wire, index, replaceVertices) {
    const second = wire[index]
    const distances = first.vertices.flatMap((a) => second.vertices.map((b) => distance(a.point, b.point)))
    const [d11, d12, d21, d22] = distances
    const selected = d11 < d12 && d11 < d21 && d11 < d22 ? 0 : d12 < d21 && d12 < d22 ? 1 : d21 < d22 ? 2 : 3
    const source = first.vertices[Math.floor(selected / 2)],
        original = second.vertices[selected % 2]
    const tolerance = Math.max(source.tolerance, original.tolerance)
    if (source === original || !(distances[selected] < tolerance)) {
        return false
    }
    source.tolerance = Math.max(source.tolerance, tolerance)
    const currentVertices = second.vertices.slice()
    currentVertices[selected % 2] = source
    replaceVertices(wire, index, currentVertices)
    const previous = index > 0 ? index - 1 : wire.length - 1
    const next = index < wire.length - 1 ? index + 1 : 0
    const neighbors = [wire[previous], wire[next]]
    for (let neighbor = 0; neighbor < 2; neighbor++) {
        const old = neighbors[neighbor]
        for (let end = 0; end < 2; end++) {
            if (old.vertices[end] !== original) {
                continue
            }
            const vertices = old.vertices.slice()
            vertices[end] = source
            replaceVertices(wire, neighbor ? next : previous, vertices)
        }
    }
    return true
}

/**
 * Computes 3D point distance in coordinate order.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {unknown[]} second Second sequence in the calculation.
 * @returns {number} Value.
 */
function distance(first, second) {
    const x = first[0] - second[0],
        y = first[1] - second[1],
        z = first[2] - second[2]
    return Math.sqrt(x * x + y * y + z * z)
}
