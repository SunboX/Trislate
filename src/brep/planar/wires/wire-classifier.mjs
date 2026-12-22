import { PlanarWireExplorer } from './wire-explorer.mjs'
import { createPolygonClassifier } from '../../topology/faces/polygon-classifier.mjs'
import { wireSampleCount } from '../../topology/wires/wire-area.mjs'
import { classifyLineFace } from '../../topology/faces/line-face-classifier.mjs'
import { classifyCurvedFace } from '../../topology/faces/curved-face-classifier.mjs'
import { resolvePlanarBsplineBounds } from '../geometry/bspline-bounds.mjs'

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
        return { points, min, max, bounds, classify, infiniteState: classify(infinity) }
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
    return { points, min, max, bounds, classify, infiniteState: classify(infinity) }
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
