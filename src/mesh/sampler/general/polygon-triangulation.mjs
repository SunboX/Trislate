import { PlanarGeometry } from '../planar/geometry-utils.mjs'

const GRID_CELLS = 2 ** 25

/**
 * Triangulates a polygon with holes by ear clipping.
 *
 * Every side of the polygon stays an edge of the result, whatever its shape. That makes ear clipping a safe start for wires whose
 * sides nearly touch, where an insertion of points followed by a search for missing sides can fail.
 */
export class PolygonTriangulation {
    #points

    /**
     * Prepares a triangulation. The points move to an integer grid, on which every area is exact. Holes in one row differ by rounding
     * errors only, and without the grid such errors decide which side of a line a point is on.
     * @param {number[][]} points Plane coordinates of all nodes.
     */
    constructor(points) {
        const ranges = [0, 1].map((axis) => {
            const values = points.map((point) => point[axis])
            const minimum = values.reduce((first, second) => Math.min(first, second), Infinity)
            const extent = values.reduce((first, second) => Math.max(first, second), -Infinity) - minimum
            return { minimum, factor: extent > 0 ? GRID_CELLS / extent : 0 }
        })
        this.#points = points.map((point) => point.map((value, axis) => Math.round((value - ranges[axis].minimum) * ranges[axis].factor)))
    }

    /**
     * Divides the area between an outer polygon and its holes into triangles.
     * @param {number[]} outer Node indexes of the outer polygon in counterclockwise order.
     * @param {number[][]} holes Node indexes of the holes in clockwise order.
     * @returns {number[][]} Counterclockwise triangles.
     */
    triangulate(outer, holes) {
        const polygon = this.#mergeHoles(outer, holes)
        return polygon.length < 3 ? [] : this.#clipEars(polygon)
    }

    /**
     * Joins all holes to the outer polygon, at a shared vertex where there is one and otherwise with double bridges.
     * @param {number[]} outer Outer polygon.
     * @param {number[][]} holes Hole polygons.
     * @returns {number[]} One closed polygon that runs over each bridge in both directions.
     */
    #mergeHoles(outer, holes) {
        const points = this.#points
        const { polygon: touched, separate } = this.#joinTouchingWires(outer, holes)
        const ordered = separate
            .map((hole) => {
                const start = hole.reduce(
                    (best, node, index) => (PolygonTriangulation.#compare(points[node], points[hole[best]]) < 0 ? index : best),
                    0
                )
                return [...hole.slice(start), ...hole.slice(0, start)]
            })
            .sort((first, second) => PolygonTriangulation.#compare(points[first[0]], points[second[0]]))
        let polygon = touched
        for (const hole of ordered) {
            const bridge = this.#findBridge(polygon, hole[0])
            if (bridge >= 0) {
                polygon = [...polygon.slice(0, bridge + 1), ...hole, hole[0], ...polygon.slice(bridge)]
            }
        }
        return polygon
    }

    /**
     * Combines wires that meet at a vertex. As separate wires they would leave a corner at which a cut could run through the other wire.
     * @param {number[]} outer Outer polygon.
     * @param {number[][]} holes Hole polygons.
     * @returns {{polygon: number[], separate: number[][]}} Outer polygon with the holes that touch it, and the remaining holes.
     */
    #joinTouchingWires(outer, holes) {
        let polygon = outer
        const separate = []
        const pending = holes.toReversed()
        while (pending.length > 0) {
            const hole = pending.pop()
            const joined = this.#joinAtVertex(polygon, hole)
            if (joined) {
                polygon = joined
                // The polygon can touch other holes now.
                pending.push(...separate.splice(0).reverse())
                continue
            }
            const index = separate.findIndex((other) => this.#joinAtVertex(other, hole))
            if (index < 0) {
                separate.push(hole)
            } else {
                pending.push(this.#joinAtVertex(separate.splice(index, 1)[0], hole))
            }
        }
        return { polygon, separate }
    }

    /**
     * Inserts a hole into another wire at a vertex that both share.
     * @param {number[]} wire Outer polygon or other hole.
     * @param {number[]} hole Hole to insert.
     * @returns {number[]|null} Combined wire, or null when the wires do not touch.
     */
    #joinAtVertex(wire, hole) {
        const positions = new Map(hole.map((node, position) => [this.#points[node].join(), position]))
        for (const [index, node] of wire.entries()) {
            const position = positions.get(this.#points[node].join())
            if (position !== undefined && this.#opensTowards(wire, index, hole[(position + 1) % hole.length])) {
                return [...wire.slice(0, index + 1), ...hole.slice(position + 1), ...hole.slice(0, position + 1), ...wire.slice(index + 1)]
            }
        }
        return null
    }

    /**
     * Finds a polygon node that is visible from the leftmost node of a hole.
     *
     * A ray to the left meets the nearest side. The outer end of this side is visible unless other nodes lie in the triangle between
     * the hole, the meeting point and that end. In that case the node with the smallest angle to the ray is visible.
     * @param {number[]} polygon Polygon with the holes that are already joined.
     * @param {number} node Leftmost node of the next hole.
     * @returns {number} Position in the polygon, or -1 when the hole does not lie inside it.
     */
    #findBridge(polygon, node) {
        const points = this.#points
        const [holeX, holeY] = points[node]
        let nearest = -Infinity
        let bridge = -1
        for (const [index, first] of polygon.entries()) {
            const last = polygon[(index + 1) % polygon.length]
            const [firstX, firstY] = points[first]
            const [lastX, lastY] = points[last]
            // The left border of a counterclockwise polygon runs downwards.
            if (firstY < holeY || lastY > holeY || firstY === lastY) {
                continue
            }
            const x = firstX + ((holeY - firstY) * (lastX - firstX)) / (lastY - firstY)
            if (x > holeX || x < nearest) {
                continue
            }
            const next = (index + 1) % polygon.length
            // A corner on the ray is visible itself. Bridges can run through it, so its angle has to be open towards the hole.
            const corner = firstY === holeY ? index : lastY === holeY ? next : -1
            if (corner >= 0 ? this.#opensTowards(polygon, corner, node) : x > nearest) {
                nearest = x
                bridge = corner >= 0 ? corner : firstX < lastX ? index : next
            }
        }
        if (bridge < 0 || points[polygon[bridge]][1] === holeY) {
            return bridge
        }

        const meeting = [nearest, holeY]
        const end = points[polygon[bridge]]
        const isAbove = end[1] > holeY
        const triangle = isAbove ? [points[node], end, meeting] : [points[node], meeting, end]
        let best = Infinity
        for (const [index, other] of polygon.entries()) {
            const [x, y] = points[other]
            if (
                x > holeX ||
                x < end[0] ||
                (x === end[0] && y === end[1]) ||
                !PolygonTriangulation.#isInside(points[other], triangle, true)
            ) {
                continue
            }
            const slope = Math.abs(y - holeY) / (holeX - x)
            if ((slope < best || (slope === best && x > points[polygon[bridge]][0])) && this.#opensTowards(polygon, index, node)) {
                best = slope
                bridge = index
            }
        }
        return bridge
    }

    /**
     * Cuts off corners until one triangle is left.
     * @param {number[]} polygon Closed polygon, which can touch itself along bridges.
     * @returns {number[][]} Counterclockwise triangles.
     */
    #clipEars(polygon) {
        const count = polygon.length
        const next = Array.from({ length: count }, (unused, index) => (index + 1) % count)
        const previous = Array.from({ length: count }, (unused, index) => (index + count - 1) % count)
        const triangles = []
        let corner = 0
        let checked = 0
        // Every level accepts worse corners. A wire whose sides cross has no valid corner left at some point.
        let level = 0
        for (let remaining = count; remaining > 2; ) {
            const [before, after] = [previous[corner], next[corner]]
            if (this.#isEar(polygon, before, corner, after, next, level)) {
                triangles.push([polygon[before], polygon[corner], polygon[after]])
                next[before] = after
                previous[after] = before
                remaining -= 1
                checked = 0
                level = 0
                // Leaving out one corner avoids a fan of narrow triangles.
                corner = next[after]
                continue
            }
            corner = after
            checked += 1
            if (checked === remaining) {
                checked = 0
                level += 1
            }
        }
        return triangles.filter(([first, second, third]) => first !== second && second !== third && third !== first)
    }

    /**
     * Tests whether a corner can be cut off.
     * @param {number[]} polygon Node indexes.
     * @param {number} before Position of the previous corner.
     * @param {number} corner Position of the tested corner.
     * @param {number} after Position of the following corner.
     * @param {number[]} next Following position of every remaining corner.
     * @param {number} level 0 for a clear corner, 1 when other nodes can lie on its border, 2 for a corner without area, 3 for any corner.
     * @returns {boolean} Whether the triangle lies inside the remaining polygon.
     */
    #isEar(polygon, before, corner, after, next, level) {
        const triangle = [before, corner, after].map((position) => this.#points[polygon[position]])
        const area = PlanarGeometry.signedTriangleArea2D(...triangle)
        if (level >= 3) {
            return true
        }
        if (level === 2 ? area < 0 : area <= 0) {
            return false
        }
        for (let position = next[after]; position !== before; position = next[position]) {
            const point = this.#points[polygon[position]]
            if (triangle.some((end) => end[0] === point[0] && end[1] === point[1])) {
                continue
            }
            if (PolygonTriangulation.#isInside(point, triangle, level === 0)) {
                return false
            }
        }
        return true
    }

    /**
     * Tests whether a point lies in a counterclockwise triangle.
     * @param {number[]} point Point to test.
     * @param {number[][]} triangle Corners.
     * @param {boolean} withBorder Whether points on the border count as inside.
     * @returns {boolean} Whether the point is inside.
     */
    static #isInside(point, triangle, withBorder) {
        return triangle.every((corner, index) => {
            const area = PlanarGeometry.signedTriangleArea2D(corner, triangle[(index + 1) % 3], point)
            return withBorder ? area >= 0 : area > 0
        })
    }

    /**
     * Tests whether the polygon is open at one of its corners towards another node. A node with bridges occurs several times.
     * @param {number[]} polygon Counterclockwise polygon.
     * @param {number} index Position of the corner.
     * @param {number} node Node to look at.
     * @returns {boolean} Whether the direction to this node lies inside the polygon.
     */
    #opensTowards(polygon, index, node) {
        const points = this.#points
        const corner = points[polygon[index]]
        const before = points[polygon[(index + polygon.length - 1) % polygon.length]]
        const after = points[polygon[(index + 1) % polygon.length]]
        const target = points[node]
        const leftOfFirst = PlanarGeometry.signedTriangleArea2D(before, corner, target) >= 0
        const leftOfSecond = PlanarGeometry.signedTriangleArea2D(corner, after, target) >= 0
        const isConvex = PlanarGeometry.signedTriangleArea2D(before, corner, after) >= 0
        return isConvex ? leftOfFirst && leftOfSecond : leftOfFirst || leftOfSecond
    }

    /**
     * Orders points from left to right and from bottom to top.
     * @param {number[]} first Plane point.
     * @param {number[]} second Plane point.
     * @returns {number} Negative when the first point comes first.
     */
    static #compare(first, second) {
        return first[0] - second[0] || first[1] - second[1]
    }
}
