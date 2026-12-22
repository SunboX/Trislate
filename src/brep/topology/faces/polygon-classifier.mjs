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
