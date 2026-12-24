import { InverseTrigonometry, Trigonometry } from '../../surfaces/analytic/numeric/elementary-functions.mjs'
import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { createPolygonClassifier, classifyLineFace, classifyCurvedFace } from '../../topology/faces/face-classifiers.mjs'
import { wireSampleCount } from '../../topology/wires/wire-vertices.mjs'
import { resolvePlanarBsplineBounds } from '../geometry/bspline-bounds.mjs'

/** Walks planar wire connectivity using angle and parameter ordering. */
export class PlanarWireExplorer {
    static #RESOLUTION = 2.2250738585072014e-308

    /**
     * Applies connected wire traversal on a plane, retaining an incomplete traversal.
     * Vertex identities, rather than endpoint proximity, define the outgoing lists.
     * @param {object[]} edges Topological edge occurrences with oriented vertex identities.
     * @returns {{edges:object[],complete:boolean,available:boolean}} Visited occurrences and count status.
     */
    static exploreWire(edges) {
        if (
            !edges.length ||
            edges.some(
                (edge) =>
                    edge.startVertexId == null ||
                    edge.endVertexId == null ||
                    !['line', 'bspline_curve'].includes((edge.pcurve ?? edge.curve)?.type)
            )
        ) {
            return { edges, complete: true, available: false }
        }
        const outgoing = new Map()
        const unmatched = []
        let vertexTolerance = 0
        /**
         * Applies indexed map add/remove, including its last-element relocation.
         * @param {object} vertex Vertex used by the operation.
         * @param {number} orientation Orientation used by the operation.
         * @returns {void}
         */
        function toggle(vertex, orientation) {
            const index = unmatched.findIndex((entry) => entry.vertex === vertex)
            if (index < 0) {
                unmatched.push({ vertex, orientation })
            } else {
                const last = unmatched.pop()
                if (index < unmatched.length) {
                    unmatched[index] = last
                }
            }
        }
        for (const edge of edges) {
            let list = outgoing.get(edge.startVertexId)
            if (!list) {
                outgoing.set(edge.startVertexId, (list = []))
            }
            list.push(edge)
            toggle(edge.startVertexId, 0)
            toggle(edge.endVertexId, 1)
            vertexTolerance = Math.max(vertexTolerance, edge.vertexTolerance ?? 0)
        }
        if (vertexTolerance < COINCIDENCE_TOLERANCE) {
            for (const edge of edges) {
                vertexTolerance = Math.max(vertexTolerance, edge.edgeTolerance ?? COINCIDENCE_TOLERANCE)
            }
        }
        if (vertexTolerance < COINCIDENCE_TOLERANCE) {
            return { edges: [], complete: false, available: true }
        }
        const tolerance = 2 * vertexTolerance
        const start = unmatched.length ? unmatched.find((entry) => entry.orientation === 0)?.vertex : edges[0].startVertexId
        const first = outgoing.get(start)
        if (!first?.length) {
            return { edges: [], complete: false, available: true }
        }
        // A wire can return to its first vertex and leave it by another edge, so only the first edge is taken from the list.
        let current = first.shift()
        const visited = []
        while (current) {
            visited.push(current)
            const list = outgoing.get(current.endVertexId)
            if (!list?.length) {
                break
            }
            if (list.length === 1) {
                const next = list[0]
                if (next.startVertexId !== current.endVertexId) {
                    break
                }
                if (next.startVertexId === next.endVertexId) {
                    const previous = PlanarWireExplorer.#value(current, current.range[current.reversed ? 0 : 1])
                    const firstPoint = PlanarWireExplorer.#value(next, next.range[next.reversed ? 1 : 0])
                    const lastPoint = PlanarWireExplorer.#value(next, next.range[next.reversed ? 0 : 1])
                    if (PlanarWireExplorer.#squareDistance(previous, firstPoint) > PlanarWireExplorer.#squareDistance(previous, lastPoint)) {
                        break
                    }
                }
                current = next
                list.length = 0
            } else {
                const selected = PlanarWireExplorer.#selectNext(current, list, tolerance)
                if (selected === null) {
                    return { edges: visited, complete: false, available: false }
                }
                if (selected < 0) {
                    break
                }
                current = list.splice(selected, 1)[0]
            }
        }
        return { edges: visited, complete: visited.length === edges.length, available: true }
    }

    /**
     * Computes the length and signed angle of the 2D vectors.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static wireVectorAngle(first, second) {
        const denominator = Math.sqrt(PlanarWireExplorer.#squaredMagnitude(first)) * Math.sqrt(PlanarWireExplorer.#squaredMagnitude(second))
        const cosine = (first[0] * second[0] + first[1] * second[1]) / denominator
        const sine = (first[0] * second[1] - first[1] * second[0]) / denominator
        if (cosine > -Math.SQRT1_2 && cosine < Math.SQRT1_2) {
            return sine > 0 ? InverseTrigonometry.acos(cosine) : -InverseTrigonometry.acos(cosine)
        }
        if (cosine > 0) {
            return InverseTrigonometry.asin(sine)
        }
        return sine > 0 ? Math.PI - InverseTrigonometry.asin(sine) : -Math.PI - InverseTrigonometry.asin(sine)
    }

    /**
     * Selects the degenerate-first, nearest and smallest-angle continuation.
     * @param {object} current Input current supplying reversed, `range`, `id`.
     * @param {object[]} edges Edges used by the operation.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @returns {number|null} Next, or null when unavailable.
     */
    static #selectNext(current, edges, tolerance) {
        const reference = PlanarWireExplorer.#value(current, current.range[current.reversed ? 0 : 1])
        const middleParameter = PlanarWireExplorer.#nextParameter(current, reference, tolerance, current.reversed)
        if (middleParameter === null) {
            return null
        }
        const middle = PlanarWireExplorer.#value(current, middleParameter)
        const referenceDirection = [middle[0] - reference[0], middle[1] - reference[1]]
        if (PlanarWireExplorer.#squaredMagnitude(referenceDirection) < PlanarWireExplorer.#RESOLUTION) {
            return -1
        }
        let selected = -1
        let minimumAngle = 3 * Math.PI
        let angle = 3 * Math.PI
        for (const degenerate of [true, false]) {
            let minimumDistance = Number.MAX_VALUE
            for (let index = 0; index < edges.length; index += 1) {
                const edge = edges[index]
                if (edge.id === current.id || (edge.startVertexId === edge.endVertexId) !== degenerate) {
                    continue
                }
                const beginning = PlanarWireExplorer.#value(edge, edge.range[edge.reversed ? 1 : 0])
                if (Math.abs(edge.range[1] - edge.range[0]) > PARAMETRIC_COINCIDENCE_TOLERANCE) {
                    const parameter = PlanarWireExplorer.#nextParameter(edge, beginning, tolerance, !edge.reversed)
                    if (parameter === null) {
                        return null
                    }
                    let near = PlanarWireExplorer.#value(edge, parameter)
                    if (PlanarWireExplorer.#squareDistance(beginning, near) <= PlanarWireExplorer.#RESOLUTION) {
                        const derivative = PlanarWireExplorer.#firstDerivative(edge, parameter)
                        if (!derivative) {
                            return null
                        }
                        near = beginning.map((coordinate, axis) => coordinate + (edge.reversed ? -derivative[axis] : derivative[axis]))
                        if (PlanarWireExplorer.#squareDistance(beginning, near) <= PlanarWireExplorer.#RESOLUTION) {
                            continue
                        }
                    }
                    angle = Math.abs(PlanarWireExplorer.wireVectorAngle([near[0] - beginning[0], near[1] - beginning[1]], referenceDirection))
                }
                if (angle <= minimumAngle) {
                    let distance = PlanarWireExplorer.#squareDistance(reference, beginning)
                    // This condition compares a squared distance with parameter tolerance.
                    if (distance <= PARAMETRIC_COINCIDENCE_TOLERANCE) {
                        distance = 0
                    }
                    if (
                        Math.abs(beginning[0] - reference[0]) < tolerance &&
                        Math.abs(beginning[1] - reference[1]) < tolerance &&
                        distance <= minimumDistance
                    ) {
                        minimumAngle = angle
                        selected = index
                        minimumDistance = distance
                    }
                }
            }
            if (selected >= 0) {
                break
            }
        }
        return selected
    }

    /**
     * Advances by one thousandth of the pcurve range and clips at its endpoints.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `range`.
     * @param {unknown[]} reference Reference used by the operation.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @param {boolean} reverse Whether to reverse.
     * @returns {number|null} Value, or null when unavailable.
     */
    static #nextParameter(edge, reference, tolerance, reverse) {
        const [first, last] = edge.range
        const step = Math.abs(last - first) / 1000
        let parameter = reverse ? first : last
        while (reverse ? parameter < last : parameter > first) {
            const next = parameter + (reverse ? step : -step)
            if (next === parameter) {
                return null
            }
            parameter = next
            const point = PlanarWireExplorer.#value(edge, parameter)
            if (Math.abs(reference[0] - point[0]) >= tolerance || Math.abs(reference[1] - point[1]) >= tolerance) {
                break
            }
        }
        return reverse ? Math.min(parameter, last) : Math.max(parameter, first)
    }

    /**
     * Evaluates the underlying 2D curve, independently of adaptor endpoints.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with pcurve, `curve`, `value2d`.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {unknown} Value produced by the current operation.
     */
    static #value(edge, parameter) {
        const curve = edge.pcurve ?? edge.curve
        return curve.type === 'bspline_curve'
            ? BsplineCurve.evaluateParametricPosition(curve, parameter, { clampParameter: false }).slice(0, 2)
            : edge.value2d(parameter)
    }

    /**
     * Evaluates the direct curve tangent used when a probe chord vanishes.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with pcurve, `curve`.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {unknown} Value produced by the current operation.
     */
    static #firstDerivative(edge, parameter) {
        const curve = edge.pcurve ?? edge.curve
        if (curve.type === 'line') {
            return curve.direction
        }
        if (curve.type === 'bspline_curve') {
            return BsplineCurve.evaluateLocalDerivatives(curve, parameter, 1, { clampParameter: false })?.[1]
        }
        if (curve.type === 'circle' || curve.type === 'ellipse') {
            const sine = Trigonometry.sin(parameter),
                cosine = Trigonometry.cos(parameter)
            return [0, 1].map((axis) => -curve.majorRadius * sine * curve.xAxis[axis] + curve.minorRadius * cosine * curve.yAxis[axis])
        }
        return null
    }

    /**
     * Computes squared 2D vector length in traversal order.
     * @param {number[]} vector Direction or displacement components used by the computation.
     * @returns {number} Value.
     */
    static #squaredMagnitude(vector) {
        return vector[0] * vector[0] + vector[1] * vector[1]
    }

    /**
     * Computes squared 2D distance in traversal order.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squareDistance(first, second) {
        const x = first[0] - second[0],
            y = first[1] - second[1]
        return x * x + y * y
    }
}

const COINCIDENCE_TOLERANCE = 1e-7
const PARAMETRIC_COINCIDENCE_TOLERANCE = COINCIDENCE_TOLERANCE * 0.01

/**
 * Samples a wire in the parameter plane and classifies points relative to its boundary.
 * The infinity point uses the zero-initialized UV bounds. A single-line
 * wire uses an analytic probe against the oriented line instead.
 *
 * @param {object[]} edges All transferred planar edge occurrences.
 * @param {{traversalEdges?: object[], retainPolygon?: boolean}} [options={}] Traversal and ownership of sampled classifier data.
 * @returns {{points: number[][], min: number[], max: number[], bounds: {min: number[], max: number[]}, infiniteState: number, classify: (point: number[]) => number}} Classifier with topology state values.
 */
export function createPlanarWireClassifier(edges, options = {}) {
    let traversalEdges = options?.traversalEdges ?? null
    if (traversalEdges === null) {
        const traversal = PlanarWireExplorer.exploreWire(edges)
        traversalEdges = traversal.available ? traversal.edges : edges
    }
    const points = []
    let maxDeviationU = 0,
        maxDeviationV = 0
    const min = [0, 0]
    const max = [0, 0]
    const bounds = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] }
    for (const edge of traversalEdges) {
        const splineBounds =
            edge.curveType === 'bspline_curve' ? resolvePlanarBsplineBounds(edge.curve, edge.range[0], edge.range[1]) : null
        if (splineBounds) {
            for (let axis = 0; axis < 2; axis += 1) {
                bounds.min[axis] = Math.min(bounds.min[axis], splineBounds.min[axis])
                bounds.max[axis] = Math.max(bounds.max[axis], splineBounds.max[axis])
            }
        }
        const count = wireSampleCount(edge)
        const before = points.length
        const range = edge.reversed ? edge.range.toReversed() : edge.range
        const step = (range[1] - range[0]) / (count - 1)
        let parameter = range[0]
        if (points.length) {
            parameter += step
        }
        for (let index = points.length ? 1 : 0; index < count; index += 1) {
            const point = edge.value2d(parameter)
            points.push(point)
            if (points.length > before + 4) {
                const a = points.at(-3),
                    b = points.at(-2),
                    c = points.at(-1)
                const x = c[0] - a[0],
                    y = c[1] - a[1],
                    length = Math.sqrt(x * x + y * y)
                if (length > 0) {
                    const dx = x / length,
                        dy = y / length,
                        t = (b[0] - a[0]) * dx + (b[1] - a[1]) * dy
                    maxDeviationU = Math.max(maxDeviationU, Math.abs(a[0] + t * dx - b[0]))
                    maxDeviationV = Math.max(maxDeviationV, Math.abs(a[1] + t * dy - b[1]))
                }
            }
            for (let axis = 0; axis < 2; axis += 1) {
                min[axis] = Math.min(min[axis], point[axis])
                max[axis] = Math.max(max[axis], point[axis])
                if (!splineBounds) {
                    bounds.min[axis] = Math.min(bounds.min[axis], point[axis] - 1e-7)
                    bounds.max[axis] = Math.max(bounds.max[axis], point[axis] + 1e-7)
                }
            }
            parameter += step
        }
    }
    // Compare the complete edge count with the traversal of connected edges.
    // If the walk misses an edge, fall back to checking every edge in the wire.
    const incompleteTraversal = traversalEdges.length !== edges.length
    if (incompleteTraversal) {
        const visited = new Set(traversalEdges)
        for (const edge of edges) {
            if (visited.has(edge)) {
                continue
            }
            const support = edge.curveType === 'bspline_curve' ? resolvePlanarBsplineBounds(edge.curve, ...edge.range) : null
            const points = support ? [support.min, support.max] : edge.range.map(edge.value2d)
            for (const point of points) {
                for (let axis = 0; axis < 2; axis += 1) {
                    bounds.min[axis] = Math.min(bounds.min[axis], point[axis] - (support ? 0 : 1e-7))
                    bounds.max[axis] = Math.max(bounds.max[axis], point[axis] + (support ? 0 : 1e-7))
                }
            }
        }
    }
    const infinity = min.map((value, axis) => value - (max[axis] - value))
    // Polygons with at most three samples require analytic boundary
    // classification. A split straight line must retain the same
    // directed half-plane test as its unsplit support, rather than becoming a
    // zero-area closed polygon.
    if (points.length <= 3 && isDirectedLinearWire(edges)) {
        const edge = edges[0]
        const start = edge.value2d(edge.range[edge.reversed ? 1 : 0])
        const end = edge.value2d(edge.range[edge.reversed ? 0 : 1])
        /**
         * Classifies the directed analytic line through interior-point probing.
         * @param {number[]} point Point used for this evaluation or geometric test.
         * @returns {number} Value.
         */
        function classify(point) {
            const cross = (end[0] - start[0]) * (point[1] - start[1]) - (end[1] - start[1]) * (point[0] - start[0])
            // A collinear query cannot form a valid probing segment. The face classifier
            // consequently retains its initial no-wires state, which is inside.
            return cross >= -1e-9 * Math.hypot(end[0] - start[0], end[1] - start[1]) ? 0 : 1
        }
        return { points, min, max, bounds, classify, infiniteState: classify(infinity), resolveReach: () => null }
    }
    let square = 0
    for (let index = 0; index < points.length - 1; index += 1) {
        const previous = points[(index + points.length - 2) % (points.length - 1)]
        const current = points[index]
        square += (current[0] - previous[0]) * (current[1] + previous[1]) * 0.5
    }
    const materialInside = square < 0
    const curvedTolerance = [Math.max(maxDeviationU, 1e-9), Math.max(maxDeviationV, 1e-9)]
    /**
     * Copies the current polygon just as polygon classifier initialization does in 2D face classifier.
     * @param {boolean} linear Whether to linear.
     * @returns {(point: number[]) => number} Polygon.
     */
    function buildPolygon(linear) {
        if (!(max[0] - min[0] > 0 && max[1] - min[1] > 0)) {
            return () => 0
        }
        return createPolygonClassifier(points, linear ? [1e-9, 1e-9] : curvedTolerance, [min[0], max[0]], [min[1], max[1]])
    }
    // Wire orientation correction owns its sampled polygon for the whole wire comparison.
    // Standalone callers can edit the returned points and bounds between queries.
    const retainedLinear = options?.retainPolygon === true ? edges.every(hasLinearPcurve) : null
    const retained = retainedLinear === null ? null : buildPolygon(retainedLinear)
    /**
     * Classifies the polygon with the material side selected by signed area.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {number} Value.
     */
    function classify(point) {
        const linear = retainedLinear ?? edges.every(hasLinearPcurve)
        if (incompleteTraversal) {
            const state = linear ? classifyLineFace(point, edges) : classifyCurvedFace(point, edges)
            if (state !== null) {
                return state
            }
        }
        const state = (retained ?? buildPolygon(linear))(point)
        if (state !== 0) {
            return (state === 1) === materialInside ? 0 : 1
        }
        if (linear) {
            return classifyLineFace(point, edges)
        }
        const analytic = classifyCurvedFace(point, edges)
        if (analytic !== null) {
            return analytic
        }
        return polygonContains(point, points) === materialInside ? 0 : 1
    }
    /**
     * Encloses the polygon with its tolerance. A point beyond this box is outside of the polygon: every ray from it crosses
     * the closed polygon an even number of times.
     * @returns {{min: number[], max: number[], outside: number}|null} Box and the state of all points beyond it, or null when
     *     the polygon does not decide.
     */
    function resolveReach() {
        if (incompleteTraversal || points.length < 3 || !(max[0] - min[0] > 0 && max[1] - min[1] > 0)) {
            return null
        }
        const reach = { min: [Infinity, Infinity], max: [-Infinity, -Infinity], outside: materialInside ? 1 : 0 }
        for (const point of points) {
            for (let axis = 0; axis < 2; axis += 1) {
                reach.min[axis] = Math.min(reach.min[axis], point[axis])
                reach.max[axis] = Math.max(reach.max[axis], point[axis])
            }
        }
        for (let axis = 0; axis < 2; axis += 1) {
            // Twice the tolerance, and far more than the rounding of the normalized coordinates.
            const margin = 2 * curvedTolerance[axis] + 1e-12 * Math.max(Math.abs(min[axis]), Math.abs(max[axis]))
            reach.min[axis] -= margin
            reach.max[axis] += margin
        }
        return reach
    }
    return { points, min, max, bounds, classify, infiniteState: classify(infinity), resolveReach }
}

/**
 * Checks whether every trimmed line continues along the same oriented support.
 * @param {object[]} edges Edges used by the operation.
 * @returns {boolean} Whether the input meets the directed linear wire condition.
 */
function isDirectedLinearWire(edges) {
    if (!edges.length || edges.some((edge) => edge.curveType !== 'line')) {
        return false
    }
    const first = edges[0]
    const start = first.value2d(first.range[first.reversed ? 1 : 0])
    const end = first.value2d(first.range[first.reversed ? 0 : 1])
    const direction = end.map((value, axis) => value - start[axis])
    const length = Math.hypot(...direction)
    if (!(length > 0)) {
        return false
    }
    return edges.every((edge) => {
        const a = edge.value2d(edge.range[edge.reversed ? 1 : 0])
        const b = edge.value2d(edge.range[edge.reversed ? 0 : 1])
        const offset = a.map((value, axis) => value - start[axis])
        const delta = b.map((value, axis) => value - a[axis])
        return (
            Math.abs(direction[0] * offset[1] - direction[1] * offset[0]) <= 1e-9 * length &&
            Math.abs(direction[0] * delta[1] - direction[1] * delta[0]) <= 1e-9 * length &&
            direction[0] * delta[0] + direction[1] * delta[1] > 0
        )
    })
}

/**
 * Computes horizontal-ray parity in the original affine coordinates.
 * @param {number[]} point Point used for this evaluation or geometric test.
 * @param {number[][]} points Points used by the operation.
 * @returns {boolean} Whether the operation succeeds.
 */
function polygonContains(point, points) {
    let crossings = 0
    let previousX = points[0][0] - point[0]
    let previousY = points[0][1] - point[1]
    for (let index = 1; index <= points.length; index += 1) {
        const currentX = points[index % points.length][0] - point[0]
        const currentY = points[index % points.length][1] - point[1]
        if (currentY < 0 !== previousY < 0) {
            if (
                (previousX > 0 && currentX > 0) ||
                ((previousX > 0 || currentX > 0) && previousX - (previousY * (currentX - previousX)) / (currentY - previousY) > 0)
            ) {
                crossings += 1
            }
        }
        previousX = currentX
        previousY = currentY
    }
    return (crossings & 1) !== 0
}

/**
 * Checks whether the transferred or split adaptor retains its line pcurve.
 * @param {object} edge Transferred or split pcurve adaptor.
 * @returns {boolean} Whether the bounded line replay supports the adaptor.
 */
function hasLinearPcurve(edge) {
    const pcurve = edge.pcurve ?? edge.curve
    return edge.curveType === 'line' && pcurve?.type === 'line' && Array.isArray(pcurve.origin) && Array.isArray(pcurve.direction)
}
