import { boundedLineResults, BoundedLineCircleIntersection } from '../../intersections/bounded-lines.mjs'
import { PlanarClassifierGeometry, PlanarCircleGeometry, planarCircularExtrema } from '../../planar/geometry/conic-geometry.mjs'
import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { intersectPlanarLineBspline } from '../../planar/healing/edge-intersections.mjs'
import { tracePlanarBsplineExtrema } from '../../planar/geometry/bspline-bounds.mjs'
import { StepEdgeParameters } from '../../transfer/edge-parameter.mjs'

const groupSize = 16

/**
 * Parity bits of classifyToleranceBox toggled by a run of edges to the right of the whole box, indexed by the
 * belowLevels bits that differ between its ends: every ray whose level is crossed an odd number of times toggles.
 * @type {Uint8Array}
 */
const LEVEL_PARITY = Uint8Array.from({ length: 8 }, (unused, changed) => {
    return (changed & 1 ? 2 | 4 : 0) | (changed & 2 ? 1 : 0) | (changed & 4 ? 8 | 16 : 0)
})

/**
 * Constructs 2D polygon classifier's two normalized coordinate arrays and closing vertex once.
 * Both trim classifier and UV face classifier retain this polygon across point-in-polygon test queries.
 * @param {number[][]} wire Sampled wire in its original traversal order.
 * @param {number[]} tolerance Original U/V tolerances.
 * @param {number[]} rangeU Lower and upper U bounds.
 * @param {number[]} rangeV Lower and upper V bounds.
 * @returns {(point: number[]) => number} Inside (1), outside (-1), or uncertain (0).
 */
export function createPolygonClassifier(wire, tolerance, rangeU, rangeV) {
    const [minU, maxU] = rangeU
    const [minV, maxV] = rangeV
    if (maxU <= minU || maxV <= minV || wire.length < 3) {
        return () => 0
    }
    const du = maxU - minU
    const dv = maxV - minV
    const xs = new Float64Array(wire.length + 1)
    const ys = new Float64Array(wire.length + 1)
    for (let index = 0; index < wire.length; index += 1) {
        xs[index] = normalize(wire[index][0], minU, du)
        ys[index] = normalize(wire[index][1], minV, dv)
    }
    xs[wire.length] = xs[0]
    ys[wire.length] = ys[0]
    // The normalized coordinates belong to the classifier. Retain the index only
    // when a query reaches the polygon after the ordinary bounding-box rejection.
    let tree = wire.length > groupSize ? undefined : null
    const tu = du > 1e-10 ? tolerance[0] / du : tolerance[0]
    const tv = dv > 1e-10 ? tolerance[1] / dv : tolerance[1]
    const lowU = minU - tu * du
    const highU = maxU + tu * du
    const lowV = minV - tv * dv
    const highV = maxV + tv * dv
    return (point) => {
        if (point[0] < lowU || point[0] > highU || point[1] < lowV || point[1] > highV) {
            return -1
        }
        const x = normalize(point[0], minU, du)
        const y = normalize(point[1], minV, dv)
        if (tree === undefined) {
            tree = buildPolygonTree(xs, ys)
        }
        return tu > 0 || tv > 0 ? classifyToleranceBox(xs, ys, tree, x, y, tu, tv) : classifyNormalized(xs, ys, tree, x, y, tu, tv)
    }
}

/**
 * Matches polygon coordinate normalization's division and small-domain branch.
 * @param {number} value Input value to evaluate or validate.
 * @param {number} lower Lower used by the operation.
 * @param {number} span Span used by the operation.
 * @returns {number} Value produced by the current operation.
 */
function normalize(value, lower, span) {
    return span > 1e-10 ? (value - lower) / span : value
}

/**
 * Applies polygon interior and boundary test: the horizontal ray with vertex/edge ON detection in normalized space.
 * @param {Float64Array} xs Normalized U of every vertex, closing vertex included.
 * @param {Float64Array} ys Normalized V of every vertex, closing vertex included.
 * @param {{nodes: number, spans: Uint32Array, bounds: Float64Array}|null} tree Edge-group index, or null to walk every edge.
 * @param {number} x Normalized query U.
 * @param {number} y Normalized query V.
 * @param {number} tu Normalized U tolerance.
 * @param {number} tv Normalized V tolerance.
 * @returns {-1|0|1} Inside (1), outside (-1), or on a vertex or edge (0).
 */
function classifyNormalized(xs, ys, tree, x, y, tu, tv) {
    let crossings = 0
    const count = xs.length - 1
    let node = 0
    // Nodes are stored in traversal order, with a direct jump past every subtree.
    do {
        const entry = node * 3
        const first = tree ? tree.spans[entry] : 0
        const last = tree ? tree.spans[entry + 1] : count
        if (tree) {
            const next = tree.spans[entry + 2]
            const bound = node * 4
            // A group to the left cannot cross the ray. To the right, the parity of
            // all crossings is the change of sign between its first and last vertex.
            const rightmost = tree.bounds[bound + 1] - x
            if (rightmost <= 0 && rightmost <= -tu) {
                node = next
                continue
            }
            const leftmost = tree.bounds[bound] - x
            if (leftmost > 0 && leftmost >= tu) {
                if (ys[first] - y < 0 !== ys[last] - y < 0) {
                    crossings += 1
                }
                node = next
                continue
            }
            node += 1
            if (node < next) {
                continue
            }
        }
        let previousX = xs[first] - x
        let previousY = ys[first] - y
        for (let index = first + 1; index <= last; index += 1) {
            const currentX = xs[index] - x
            const currentY = ys[index] - y
            if (
                (currentX < tu && currentX > -tu && currentY < tv && currentY > -tv) ||
                (previousX * currentX < 0 && edgeHoldsPoint(xs, ys, index, currentX, y, tv))
            ) {
                return 0
            }
            if (currentY < 0 !== previousY < 0 && crossesRay(previousX, previousY, currentX, currentY)) {
                crossings += 1
            }
            previousX = currentX
            previousY = currentY
        }
    } while (tree && node < tree.nodes)
    return (crossings & 1) !== 0 ? 1 : -1
}

/**
 * Test the query against the polygon interior and boundary, then test the four
 * corners of its tolerance box, where any other state makes the query uncertain. The solver walks the polygon once per
 * point. The five walks read the same edges and only their crossing parities are used, so this function visits each
 * edge once and keeps one parity bit per point. Each bit toggles on exactly the edges where the separate walk counts
 * a crossing: `v - level < 0` is `v < level` for every binary64 pair, and the crossing test itself is unchanged.
 * @param {Float64Array} xs Normalized U of every vertex, closing vertex included.
 * @param {Float64Array} ys Normalized V of every vertex, closing vertex included.
 * @param {{nodes: number, spans: Uint32Array, bounds: Float64Array}|null} tree Edge-group index, or null to walk every edge.
 * @param {number} x Normalized query U.
 * @param {number} y Normalized query V.
 * @param {number} tu Normalized U tolerance.
 * @param {number} tv Normalized V tolerance.
 * @returns {-1|0|1} Inside (1), outside (-1), or uncertain (0).
 */
function classifyToleranceBox(xs, ys, tree, x, y, tu, tv) {
    const lowX = x - tu
    const highX = x + tu
    const lowY = y - tv
    const highY = y + tv
    const bottom = Math.min(lowY, highY)
    const top = Math.max(lowY, highY)
    // Parity bits: 1 the query, 2 (lowX, lowY), 4 (highX, lowY), 8 (lowX, highY), 16 (highX, highY).
    let parity = 0
    let node = 0
    do {
        let first = 0
        let last = xs.length - 1
        if (tree) {
            const entry = node * 3
            const bound = node * 4
            first = tree.spans[entry]
            last = tree.spans[entry + 1]
            const next = tree.spans[entry + 2]
            const minY = tree.bounds[bound + 2]
            const maxY = tree.bounds[bound + 3]
            // Every vertex on one side of all three rays changes no parity. ON detection interpolates between two
            // vertices; its rounding error is a few units in the last place of these ordinates, far below the guard.
            const guard = 1e-12 * (Math.abs(minY) + Math.abs(maxY) + Math.abs(y) + Math.abs(tv))
            if (maxY < bottom - guard || minY > top + guard) {
                node = next
                continue
            }
            // A group to the left of the box cannot cross any ray or hold the query.
            const maxX = tree.bounds[bound + 1]
            if (maxX - x <= 0 && maxX - x <= -tu && maxX - lowX <= 0 && maxX - highX <= 0) {
                node = next
                continue
            }
            // To the right, the parity of all crossings is the change of sign between its first and last vertex.
            const minX = tree.bounds[bound]
            if (minX - x > 0 && minX - x >= tu && minX - lowX > 0 && minX - highX > 0) {
                parity ^= LEVEL_PARITY[belowLevels(ys[first], lowY, y, highY) ^ belowLevels(ys[last], lowY, y, highY)]
                node = next
                continue
            }
            node += 1
            if (node < next) {
                continue
            }
        }
        let previousX = xs[first] - x
        let previousBelow = belowLevels(ys[first], lowY, y, highY)
        for (let index = first + 1; index <= last; index += 1) {
            const vertexY = ys[index]
            const currentX = xs[index] - x
            if (
                (currentX < tu && currentX > -tu && vertexY - y < tv && vertexY - y > -tv) ||
                (previousX * currentX < 0 && edgeHoldsPoint(xs, ys, index, currentX, y, tv))
            ) {
                return 0
            }
            const below = belowLevels(vertexY, lowY, y, highY)
            if (below !== previousBelow) {
                const changed = below ^ previousBelow
                if ((changed & 2) !== 0 && crossesRay(previousX, ys[index - 1] - y, currentX, vertexY - y)) {
                    parity ^= 1
                }
                if ((changed & 1) !== 0) {
                    parity ^= cornerCrossings(xs, ys, index, lowX, highX, lowY) << 1
                }
                if ((changed & 4) !== 0) {
                    parity ^= cornerCrossings(xs, ys, index, lowX, highX, highY) << 3
                }
            }
            previousX = currentX
            previousBelow = below
        }
    } while (tree && node < tree.nodes)
    return parity === 31 ? 1 : parity === 0 ? -1 : 0
}

/**
 * Reports on which of the three ray levels of a tolerance box a vertex lies below.
 * @param {number} value Normalized vertex V.
 * @param {number} lowY Level of the two lower corners.
 * @param {number} y Level of the query.
 * @param {number} highY Level of the two upper corners.
 * @returns {number} Bit 1 below the lower corners, bit 2 below the query, bit 4 below the upper corners.
 */
function belowLevels(value, lowY, y, highY) {
    return (value < lowY ? 1 : 0) | (value < y ? 2 : 0) | (value < highY ? 4 : 0)
}

/**
 * Tests the rays of the two corners at one level against the edge ending at a vertex.
 * @param {Float64Array} xs Normalized U of every vertex.
 * @param {Float64Array} ys Normalized V of every vertex.
 * @param {number} index Vertex at the end of the edge; the edge straddles `level`.
 * @param {number} lowX U of the left corner.
 * @param {number} highX U of the right corner.
 * @param {number} level V of both corners.
 * @returns {number} Bit 1 when the left corner's ray crosses the edge, bit 2 when the right corner's ray does.
 */
function cornerCrossings(xs, ys, index, lowX, highX, level) {
    const previousY = ys[index - 1] - level
    const currentY = ys[index] - level
    return (
        (crossesRay(xs[index - 1] - lowX, previousY, xs[index] - lowX, currentY) ? 1 : 0) |
        (crossesRay(xs[index - 1] - highX, previousY, xs[index] - highX, currentY) ? 2 : 0)
    )
}

/**
 * Tests whether a straddling edge crosses the horizontal ray that runs from the origin towards positive X.
 * @param {number} previousX Edge start relative to the query.
 * @param {number} previousY Edge start relative to the query.
 * @param {number} currentX Edge end relative to the query.
 * @param {number} currentY Edge end relative to the query, on the other side of the ray's line.
 * @returns {boolean} Whether polygon interior test counts a crossing.
 */
function crossesRay(previousX, previousY, currentX, currentY) {
    return (
        (previousX > 0 && currentX > 0) ||
        ((previousX > 0 || currentX > 0) && previousX - (previousY * (currentX - previousX)) / (currentY - previousY) > 0)
    )
}

/**
 * Tests whether the edge ending at a vertex passes the query within the V tolerance.
 * @param {Float64Array} xs Normalized U of every vertex.
 * @param {Float64Array} ys Normalized V of every vertex.
 * @param {number} index Vertex at the end of the edge, whose ends lie on both sides of the query in U.
 * @param {number} currentX U of that vertex relative to the query.
 * @param {number} y Normalized query V.
 * @param {number} tv Normalized V tolerance.
 * @returns {boolean} Whether polygon interior and boundary test reports the query on this edge.
 */
function edgeHoldsPoint(xs, ys, index, currentX, y, tv) {
    const edgeX = xs[index] - xs[index - 1]
    if (!(Math.abs(edgeX) > 1e-9)) {
        return false
    }
    const deltaY = ys[index] - ((ys[index] - ys[index - 1]) / edgeX) * currentX - y
    return deltaY >= -tv && deltaY <= tv
}

/**
 * Indexes consecutive edge groups by their extents. An internal node represents
 * the same continuous run of edges as its two children, so its end signs give
 * the same ray parity even on intersecting or non-monotonic wires.
 * @param {Float64Array<ArrayBuffer>} xs Xs used by the operation.
 * @param {Float64Array<ArrayBuffer>} ys Ys used by the operation.
 * @returns {{ nodes: number, spans: Uint32Array<ArrayBuffer>, bounds: Float64Array<ArrayBuffer> }} Polygon tree.
 */
function buildPolygonTree(xs, ys) {
    const count = xs.length - 1
    const leaves = Math.ceil(count / groupSize)
    const nodes = 2 * leaves - 1
    const spans = new Uint32Array(3 * nodes)
    const bounds = new Float64Array(4 * nodes)
    let nextNode = 0
    /**
     * Stores a subtree in preorder and returns its position in the extent array.
     * @param {number} begin Begin used by the operation.
     * @param {number} end End used by the operation.
     * @returns {number} Range.
     */
    function indexRange(begin, end) {
        const node = nextNode++
        const index = node * 4
        const first = begin * groupSize
        const last = Math.min(end * groupSize, count)
        spans[node * 3] = first
        spans[node * 3 + 1] = last
        if (end - begin === 1) {
            let minX = xs[first]
            let maxX = xs[first]
            let minY = ys[first]
            let maxY = ys[first]
            for (let i = first + 1; i <= last; i += 1) {
                minX = Math.min(minX, xs[i])
                maxX = Math.max(maxX, xs[i])
                minY = Math.min(minY, ys[i])
                maxY = Math.max(maxY, ys[i])
            }
            bounds[index] = minX
            bounds[index + 1] = maxX
            bounds[index + 2] = minY
            bounds[index + 3] = maxY
        } else {
            const middle = begin + Math.floor((end - begin) / 2)
            const left = indexRange(begin, middle)
            const right = indexRange(middle, end)
            bounds[index] = Math.min(bounds[left], bounds[right])
            bounds[index + 1] = Math.max(bounds[left + 1], bounds[right + 1])
            bounds[index + 2] = Math.min(bounds[left + 2], bounds[right + 2])
            bounds[index + 3] = Math.max(bounds[left + 3], bounds[right + 3])
        }
        spans[node * 3 + 2] = nextNode
        return index
    }
    indexRange(0, leaves)
    return { nodes, spans, bounds }
}

/**
 * Applies face boundary traversal and 2D point classifier for retained line pcurves.
 * @param {number[]} point Query in face parameter space.
 * @param {object[]} edges Ordered transferred line adaptors.
 * @returns {number} topology state.
 */
export function classifyLineFace(point, edges) {
    const tol = 1e-9,
        tol2 = tol * tol
    /**
     * Computes the 2D vector magnitude without Math.hypot scaling.
     * @param {number} x X used by the operation.
     * @param {number} y Y used by the operation.
     * @returns {number} Value.
     */
    const magnitude = (x, y) => Math.sqrt(x * x + y * y)
    const lines = edges.map((edge) => {
        const pcurve = edge.pcurve ?? edge.curve
        const origin = pcurve.origin,
            [dx, dy] = pcurve.direction,
            [first, last] = edge.range
        return {
            origin,
            dx,
            dy,
            first,
            last,
            start: [origin[0] + first * dx, origin[1] + first * dy],
            end: [origin[0] + last * dx, origin[1] + last * dy],
            reversed: edge.reversed
        }
    })
    let hadRay = false,
        lastState = 3
    for (const owner of lines) {
        for (const par of [0.123, 0.3341, 0.5452]) {
            const parameter = par * owner.first + (1 - par) * owner.last
            let px = owner.origin[0] + parameter * owner.dx - point[0]
            let py = owner.origin[1] + parameter * owner.dy - point[1]
            let length = magnitude(px, py)
            if (!(length * length > tol2)) {
                continue
            }
            let dx = px / length,
                dy = py / length
            const small = Math.abs(owner.dx * dy - owner.dy * dx) < 0.001
            if (small && par + 0.2111 < 0.7) {
                continue
            }
            const d0 = Math.abs((owner.start[0] - point[0]) * dy - (owner.start[1] - point[1]) * dx)
            const d1 = Math.abs((owner.end[0] - point[0]) * dy - (owner.end[1] - point[1]) * dx)
            if (d0 * d0 <= tol2 || d1 * d1 <= tol2) {
                continue
            }
            if (small) {
                const projected = (point[0] - owner.origin[0]) * owner.dx + (point[1] - owner.origin[1]) * owner.dy
                if (projected >= owner.first - 1e-7 && projected <= owner.last + 1e-7) {
                    // Alternate classification ray selection compares the extrema result with both endpoints;
                    // analytic extrema allow linear tolerance beyond the trim.
                    let t = projected
                    let dist = magnitude(owner.origin[0] + t * owner.dx - point[0], owner.origin[1] + t * owner.dy - point[1])
                    const firstDistance = magnitude(owner.start[0] - point[0], owner.start[1] - point[1])
                    const lastDistance = magnitude(owner.end[0] - point[0], owner.end[1] - point[1])
                    if (dist > firstDistance) {
                        t = owner.first
                        dist = firstDistance
                    }
                    if (dist > lastDistance) {
                        t = owner.last
                        dist = lastDistance
                    }
                    px = owner.origin[0] + t * owner.dx - point[0]
                    py = owner.origin[1] + t * owner.dy - point[1]
                    if (dist < length) {
                        if (dist * dist < tol2) {
                            continue
                        }
                        dx = px / dist
                        dy = py / dist
                        length = dist
                    }
                }
            }
            hadRay = true
            let state = 3,
                closest = length,
                firstCompare = true,
                firstTransition = true,
                headOrEnd = false
            let cosFirst = 0,
                firstNormal = null,
                firstCross = null
            for (const edge of lines) {
                const qx = point[0] - edge.origin[0],
                    qy = point[1] - edge.origin[1]
                const projection = qx * edge.dx + qy * edge.dy
                // 2D point-to-curve distance extrema admits analytic-line minima within the adaptor's
                // Linear tolerance parameter tolerance around both endpoints.
                const ex = point[0] - (edge.origin[0] + projection * edge.dx),
                    ey = point[1] - (edge.origin[1] + projection * edge.dy)
                if (projection >= edge.first - 1e-7 && projection <= edge.last + 1e-7 && Math.sqrt(ex * ex + ey * ey) <= tol) {
                    return 2
                }
                const result = boundedLineResults(point, { dx, dy, length: closest }, edge)
                if (!result) {
                    continue
                }
                if (result.pos1 === 0) {
                    return 2
                }
                if (!firstCompare && result.u1 > closest) {
                    continue
                }
                firstCompare = false
                if (closest > result.u1) {
                    firstTransition = true
                }
                closest = result.u1
                headOrEnd = result.pos2 !== 1
                const cross = dx * edge.dy - dy * edge.dx
                if (Math.abs(cross) < 1e-15) {
                    continue
                }
                const transition = cross < 0 !== Boolean(edge.reversed) ? 1 : 0
                if (!headOrEnd) {
                    state = transition
                    continue
                }
                const orient = result.pos2 === 2 ? -1 : 1
                const cosine = (dx * edge.dx + dy * edge.dy) * orient
                const normal = [edge.dy, -edge.dx]
                if (firstTransition) {
                    cosFirst = cosine
                    firstNormal = normal
                    firstCross = transition
                    firstTransition = false
                } else {
                    const delta = cosine - cosFirst,
                        epsilon = Number.EPSILON
                    let before = delta < -epsilon
                    if (Math.abs(delta) <= epsilon) {
                        const n1 = dx * normal[0] + dy * normal[1],
                            n2 = dx * firstNormal[0] + dy * firstNormal[1]
                        before = Math.abs(n1) <= epsilon || Math.abs(n2) <= epsilon ? cosine > 0 : n1 < 0 && n2 > 0
                    }
                    if (before) {
                        cosFirst = cosine
                        firstNormal = normal
                        firstCross = transition
                    }
                }
                state = firstCross
            }
            lastState = state
            if (state === 1 || (!headOrEnd && state !== 3)) {
                return state
            }
        }
    }
    return hadRay ? lastState : 0
}

// Larger than every distance at which the search for intersections and extrema accepts a point.
const LINE_MARGIN = 1e-4
const RELATIVE_SPEED_TOLERANCE = 1e-6

/**
 * Tests whether a spline stays away from the whole line of a ray. Neither an intersection nor a point of the curve at the start of
 * the ray exists then.
 * @param {{degree: number, knotVector: number[], controlPoints: number[][]}} curve Polynomial B-spline in the parameter plane.
 * @param {number[]} point Start of the ray.
 * @param {number} dx First component of the normalized direction.
 * @param {number} dy Second component of the normalized direction.
 * @returns {boolean} Whether all control points lie on one side of the line, and the curve has a tangent everywhere. A curve that
 *     stops needs the complete search, which gives up there.
 */
function runsBesideLine(curve, point, dx, dy) {
    const { controlPoints, knotVector, degree } = curve
    const [startX, startY] = controlPoints[0]
    const side = Math.sign((startX - point[0]) * dy - (startY - point[1]) * dx)
    if (!controlPoints.every(([x, y]) => side * ((x - point[0]) * dy - (y - point[1]) * dx) > LINE_MARGIN)) {
        return false
    }
    const maximum = StepEdgeParameters.resolveBsplineCurveMaximumDerivativeBound(curve)
    const [endX, endY] = controlPoints.at(-1)
    const chord = Math.hypot(endX - startX, endY - startY)
    // The derivative is a mean of these differences. Its part along the chord is at least the smallest one.
    const limit = RELATIVE_SPEED_TOLERANCE * maximum * chord
    return (
        limit > 0 &&
        limit < Infinity &&
        controlPoints.every(([x, y], index) => {
            const span = knotVector[index + degree] - knotVector[index]
            const [previousX, previousY] = controlPoints[Math.max(index - 1, 0)]
            return (
                index === 0 ||
                span === 0 ||
                (degree * ((x - previousX) * (endX - startX) + (y - previousY) * (endY - startY))) / span > limit
            )
        })
    )
}

/**
 * Applies face boundary traversal and 2D point classifier for supported lines, circles and polynomial spline pcurves.
 * The bounded intersector retains tangent transitions, overlap intervals and endpoint flags.
 * @param {number[]} point UV query.
 * @param {object[]} edges Ordered transferred pcurve adaptors.
 * @returns {number|null} topology state or unsupported branch.
 */
export function classifyCurvedFace(point, edges) {
    const tol = 1e-9,
        tol2 = tol * tol
    const curves = edges.map((edge) => ({ ...edge, pc: edge.pcurve ?? edge.curve }))
    if (curves.some((edge) => !edge.pc || !['line', 'bspline_curve', 'circle'].includes(edge.pc.type))) {
        return null
    }
    if (curves.some((edge) => edge.pc.type === 'bspline_curve' && (edge.pc.degree < 1 || edge.pc.weights || edge.pc.periodic))) {
        return null
    }
    /**
     * Evaluates direct 2D curve first derivative used by alternate classification ray selection.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `pc`.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {unknown[]|null} Value, or null when unavailable.
     */
    function direct(edge, parameter) {
        if (edge.pc.type === 'line') {
            return [edge.pc.origin.map((v, i) => v + parameter * edge.pc.direction[i]), edge.pc.direction]
        }
        if (edge.pc.type === 'circle') {
            const { point, tangent } = PlanarCircleGeometry.derivatives(edge.pc, parameter)
            return [point, tangent]
        }
        const result = BsplineCurve.evaluateLocalDerivatives(edge.pc, parameter, 1, { clampParameter: false })
        return result ? [result[0], result[1]] : null
    }
    let hadRay = false,
        lastState = 3
    for (const owner of curves) {
        for (const par of [0.123, 0.3341, 0.5452]) {
            const [first, last] = owner.range,
                parameter = par * first + (1 - par) * last,
                evaluated = direct(owner, parameter)
            if (!evaluated) {
                return null
            }
            const [p, tangent] = evaluated,
                px = p[0] - point[0],
                py = p[1] - point[1],
                tan2 = tangent[0] * tangent[0] + tangent[1] * tangent[1]
            let lengthSquared = px * px + py * py,
                length = Math.sqrt(lengthSquared)
            if (!(lengthSquared > tol2) || tan2 < tol2) {
                continue
            }
            let dx = px / length,
                dy = py / length
            const ts = Math.sqrt(tan2),
                small = Math.abs((tangent[0] / ts) * dy - (tangent[1] / ts) * dx) < 0.001
            if (small && par + 0.2111 < 0.7) {
                continue
            }
            const ends = [first, last].map((t) => direct(owner, t)?.[0])
            if (ends.some((p) => !p)) {
                return null
            }
            const d0 = Math.abs((ends[0][0] - point[0]) * dy - (ends[0][1] - point[1]) * dx),
                d1 = Math.abs((ends[1][0] - point[0]) * dy - (ends[1][1] - point[1]) * dx)
            if (d0 * d0 <= tol2 || d1 * d1 <= tol2) {
                continue
            }
            // Alternate classification ray selection checks endpoint collinearity before its small-angle projector.
            if (small) {
                let candidates
                if (owner.pc.type === 'line') {
                    const q =
                        (point[0] - owner.pc.origin[0]) * owner.pc.direction[0] + (point[1] - owner.pc.origin[1]) * owner.pc.direction[1]
                    candidates = q >= first - 1e-7 && q <= last + 1e-7 ? [direct(owner, q)[0]] : []
                } else if (owner.pc.type === 'circle') {
                    candidates = planarCircularExtrema(owner.pc, point, owner.range).map((e) => [e[1], e[2]])
                } else {
                    const extrema = tracePlanarBsplineExtrema(owner.pc, point, owner.range)
                    if (extrema === null) {
                        return null
                    }
                    candidates = extrema.map((e) => [e[1], e[2]])
                }
                if (candidates.length) {
                    /**
                     * Computes squared point distance in XY.
                     * @param {unknown[]} q Q used by the operation.
                     * @returns {number} Value.
                     */
                    const square = (q) => (q[0] - point[0]) * (q[0] - point[0]) + (q[1] - point[1]) * (q[1] - point[1])
                    let nearest = candidates[0],
                        minimum = square(nearest)
                    for (const candidate of candidates.slice(1)) {
                        const d = square(candidate)
                        if (d < minimum) {
                            minimum = d
                            nearest = candidate
                        }
                    }
                    minimum = Math.sqrt(minimum)
                    minimum *= minimum
                    for (const end of ends) {
                        const d = square(end)
                        if (minimum > d) {
                            minimum = d
                            nearest = end
                        }
                    }
                    if (minimum < lengthSquared) {
                        lengthSquared = minimum
                        if (lengthSquared < tol2) {
                            continue
                        }
                        const x = nearest[0] - point[0],
                            y = nearest[1] - point[1],
                            norm = Math.sqrt(x * x + y * y)
                        dx = x / norm
                        dy = y / norm
                    }
                }
                length = Math.sqrt(lengthSquared)
            }
            hadRay = true
            let state = 3,
                closest = length,
                firstCompare = true,
                firstTransition = true,
                headOrEnd = false,
                cosFirst = 0,
                firstNormal = null,
                firstCurvature = 0,
                firstCross = null
            for (const edge of curves) {
                let hits
                if (edge.pc.type === 'line') {
                    const [first, last] = edge.range,
                        [ex, ey] = edge.pc.direction,
                        [ox, oy] = edge.pc.origin
                    const projection = (point[0] - ox) * ex + (point[1] - oy) * ey,
                        x = point[0] - (ox + projection * ex),
                        y = point[1] - (oy + projection * ey)
                    if (projection >= first - 1e-7 && projection <= last + 1e-7 && Math.sqrt(x * x + y * y) <= tol) {
                        return 2
                    }
                    const line = {
                        origin: edge.pc.origin,
                        dx: ex,
                        dy: ey,
                        first,
                        last,
                        start: [ox + first * ex, oy + first * ey],
                        end: [ox + last * ex, oy + last * ey]
                    }
                    const hit = boundedLineResults(point, { dx, dy, length: closest }, line)
                    hits = hit ? [[hit.u1, hit.u2, hit.pos1, hit.pos2]] : []
                } else if (edge.pc.type === 'circle') {
                    // Boundary membership test first measures distance to the
                    // bounded circular extrema. The ray may still hit its head when
                    // Boundary membership test fails, using independent line and edge endpoint tolerances.
                    const extrema = planarCircularExtrema(edge.pc, point, edge.range)
                    if (extrema.some((hit) => Math.sqrt(hit[3]) <= tol)) {
                        return 2
                    }
                    const result = BoundedLineCircleIntersection.intersect(
                        { origin: point, direction: [dx, dy] }, [0, closest], edge.pc, edge.range,
                        { lineTolerance: tol, circleTolerance: 1e-5, coincidenceTolerance: tol, intersection: tol * 0.01 }
                    )
                    hits = [...result.points, ...result.segments.map((segment) => segment.first)].map(({parameters, transitions}) =>
                        [parameters[0], parameters[1], transitions[0][0], transitions[1][0], transitions[0][1], transitions[1][1], transitions[0][3]]
                    )
                } else if (runsBesideLine(edge.pc, point, dx, dy)) {
                    continue
                } else {
                    const extrema = tracePlanarBsplineExtrema(edge.pc, point, edge.range)
                    if (extrema === null) {
                        return null
                    }
                    if (extrema.some((e) => e[3] <= tol2)) {
                        return 2
                    }
                    hits = intersectPlanarLineBspline({ origin: point, direction: [dx, dy] }, [0, closest], edge.pc, edge.range, {
                        lineTolerance: tol,
                        curveTolerance: 1e-5,
                        coincidenceTolerance: tol,
                        adaptorBounds: edge.range,
                        allowNonMonotone: true,
                        includeSegmentFirstPoints: true,
                        includeTransitions: true
                    })
                    if (hits === null) {
                        return null
                    }
                }
                // Compare checks ON across every intersection before selecting the first
                // strictly closest point of this edge. Only the first point of each
                // overlap segment participates (2D boundary crossing comparison).
                if (hits.some((hit) => hit[2] === 0)) {
                    return 2
                }
                let closestHit = null
                for (const hit of hits) {
                    if (!closestHit || hit[0] < closestHit[0]) {
                        closestHit = hit
                    }
                }
                for (const [u, v, pos1, pos2, transitionType, , situation] of closestHit ? [closestHit] : []) {
                    if (!firstCompare && u > closest) {
                        continue
                    }
                    firstCompare = false
                    if (closest > u) {
                        firstTransition = true
                    }
                    closest = u
                    headOrEnd = pos2 !== 1
                    const tangent = direct(edge, v)?.[1]
                    if (!tangent) {
                        return null
                    }
                    const mag = Math.sqrt(tangent[0] * tangent[0] + tangent[1] * tangent[1])
                    if (!(mag > tol)) {
                        return null
                    }
                    const tx = tangent[0] / mag,
                        ty = tangent[1] / mag,
                        cross = dx * ty - dy * tx
                    // The parallelism threshold for two lines differs from
                    // the spline tangency threshold. A small transverse line
                    // crossing still participates in edge classification.
                    if (edge.pc.type === 'line') {
                        if (Math.abs(cross) < 1e-15) {
                            continue
                        }
                    }
                    if (transitionType === 3 || (transitionType === 2 && situation === 2)) {
                        continue
                    }
                    const enters = edge.pc.type === 'circle' ? transitionType === 0 : cross < 0
                    let transition = enters !== Boolean(edge.reversed) ? 1 : 0
                    const internal = transitionType === 2 && (situation === 0) !== Boolean(edge.reversed)
                    if (transitionType === 2) {
                        transition = internal ? 0 : 1
                    }
                    if (!headOrEnd) {
                        state = transition
                        continue
                    }
                    const geometry = PlanarClassifierGeometry.resolvePlanarClassifierGeometry(edge.pc, v)
                    if (!geometry) {
                        return null
                    }
                    const rayDirection = PlanarClassifierGeometry.normalizeDirection3d([dx, dy])
                    const orient = pos2 === 2 ? -1 : 1,
                        cosine = (rayDirection[0] * geometry.tangent[0] + rayDirection[1] * geometry.tangent[1] + 0) * orient,
                        normal = geometry.normal
                    // Topological transition classification adjusts INTERNAL by endpoint orientation and the
                    // un-reversed tangent's dot product with the reference ray.
                    if (internal) {
                        const along = rayDirection[0] * geometry.tangent[0] + rayDirection[1] * geometry.tangent[1] + 0
                        const reversedTransition = (pos2 === 2) !== along < 0
                        transition = reversedTransition ? 0 : 1
                    }
                    if (firstTransition) {
                        cosFirst = cosine
                        firstNormal = normal
                        firstCurvature = geometry.curvature
                        firstCross = transition
                        firstTransition = false
                    } else {
                        const delta = cosine - cosFirst,
                            epsilon = Number.EPSILON
                        let before = delta < -epsilon
                        if (Math.abs(delta) <= epsilon) {
                            before = PlanarClassifierGeometry.isPlanarTransitionBefore(rayDirection, cosine, geometry, {
                                normal: firstNormal,
                                curvature: firstCurvature
                            })
                        }
                        if (before) {
                            cosFirst = cosine
                            firstNormal = normal
                            firstCurvature = geometry.curvature
                            firstCross = transition
                        }
                    }
                    state = firstCross
                }
            }
            lastState = state
            if (state === 1 || (!headOrEnd && state !== 3)) {
                return state
            }
        }
    }
    return hadRay ? lastState : 0
}
