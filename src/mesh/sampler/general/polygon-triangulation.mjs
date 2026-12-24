import { PlanarGeometry } from '../planar/geometry-utils.mjs'

const GRID_CELLS = 2 ** 25
const CORNERS_PER_CELL = 4
// Steps between the smallest and the largest circle that a queue of ears tells apart, with two steps for a doubled radius.
const CIRCLE_STEPS = 2 ** 12
const MAX_TURNS = 2 ** 36
// Ratings of a corner, from the best one to the worst.
const CLEAR = 0
const TOUCHED = 1
const FLAT = 2
const BLOCKED = 3
// First node of a free place in a table of node pairs.
const FREE = -1
const PAIR_SIZE = 3

/**
 * Triangulates a polygon with holes by ear clipping.
 *
 * Every side of the polygon stays an edge of the result, whatever its shape. That makes ear clipping a safe start for wires whose
 * sides nearly touch, where an insertion of points followed by a search for missing sides can fail.
 */
export class PolygonTriangulation {
    #points
    #plane

    /**
     * Prepares a triangulation. The points move to an integer grid, on which every area is exact. Holes in one row differ by rounding
     * errors only, and without the grid such errors decide which side of a line a point is on.
     * @param {number[][]} points Plane coordinates of all nodes.
     */
    constructor(points) {
        this.#plane = points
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
        return this.#separateAreas(outer, holes).flatMap((area) => {
            const polygon = this.#mergeHoles(area.outer, area.holes)
            return polygon.length < 3 ? [] : this.#clipEars(polygon)
        })
    }

    /**
     * Separates the areas of an outer polygon that touches itself from outside. No ear reaches across the common point of two areas.
     * @param {number[]} outer Outer polygon. It can also run along a line and back.
     * @param {number[][]} holes Hole polygons.
     * @returns {{outer: number[], holes: number[][]}[]} Outer polygon and holes of every area. The given polygons stay together when
     *     nothing touches a single area from outside, or when one area covers another.
     */
    #separateAreas(outer, holes) {
        const parts = this.#divideAtSharedPoints(outer)
        if (parts.length < 2) {
            return [{ outer, holes }]
        }
        const loops = parts.map((nodes) => new PolygonLoop(nodes, this.#points))
        const areas = loops.filter(({ size }) => size > 0).sort((first, second) => first.size - second.size)
        const gaps = loops.filter(({ size }) => size < 0)
        // A line to a hole begins at a corner of the area as well, but it lies inside.
        const isTogether =
            areas.length < 2
                ? areas.every((area) => loops.every((loop) => loop === area || !area.touches(loop) || area.encloses(loop)))
                : areas.some(
                      (area) => areas.filter((other) => other.encloses(area)).length > gaps.filter((gap) => gap.encloses(area)).length
                  )
        if (isTogether) {
            return [{ outer, holes }]
        }
        // A line that the polygon follows in both directions limits nothing and drops out here.
        const separate = areas.map(({ nodes }) => ({ outer: nodes, holes: [] }))
        for (const hole of [...gaps, ...holes.map((nodes) => new PolygonLoop(nodes, this.#points))]) {
            // An area can lie in a hole of a larger one, so the hole belongs to the smallest area around it.
            separate[areas.findIndex((area) => area.encloses(hole))]?.holes.push(hole.nodes)
        }
        return separate
    }

    /**
     * Divides a closed polygon wherever it returns to a point.
     * @param {number[]} polygon Node indexes.
     * @returns {number[][]} Closed polygons that visit every point once. Together they have the sides of the given one.
     */
    #divideAtSharedPoints(polygon) {
        const loops = []
        const path = []
        const positions = new Map()
        for (const node of polygon) {
            const key = pointKey(this.#points[node])
            const start = positions.get(key)
            if (start === undefined) {
                positions.set(key, path.push(node) - 1)
                continue
            }
            const loop = [path[start], ...path.splice(start + 1)]
            for (const passed of loop.slice(1)) {
                positions.delete(pointKey(this.#points[passed]))
            }
            loops.push(loop)
        }
        return [...loops, path]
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
        const sharedPoints = this.#findSharedPoints([outer, ...holes])
        let polygon = outer
        const separate = []
        const pending = holes.toReversed()
        while (pending.length > 0) {
            const hole = pending.pop()
            if (!hole.some((node) => sharedPoints.has(pointKey(this.#points[node])))) {
                separate.push(hole)
                continue
            }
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
     * Finds the places at which different wires meet.
     * @param {number[][]} wires Node indexes of all wires.
     * @returns {Set<number>} Keys of the points that belong to several wires.
     */
    #findSharedPoints(wires) {
        const owners = new Map()
        const shared = new Set()
        for (const wire of wires) {
            for (const node of wire) {
                const key = pointKey(this.#points[node])
                if ((owners.get(key) ?? wire) !== wire) {
                    shared.add(key)
                }
                owners.set(key, wire)
            }
        }
        return shared
    }

    /**
     * Inserts a hole into another wire at a vertex that both share.
     * @param {number[]} wire Outer polygon or other hole.
     * @param {number[]} hole Hole to insert.
     * @returns {number[]|null} Combined wire, or null when the wires do not touch.
     */
    #joinAtVertex(wire, hole) {
        const positions = new Map(hole.map((node, position) => [pointKey(this.#points[node]), position]))
        for (const [index, node] of wire.entries()) {
            const position = positions.get(pointKey(this.#points[node]))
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
        // Every hole visits the whole polygon, so both loops read the coordinates directly.
        for (let index = 0; index < polygon.length; index += 1) {
            const next = index + 1 === polygon.length ? 0 : index + 1
            const first = points[polygon[index]]
            const last = points[polygon[next]]
            const firstY = first[1]
            const lastY = last[1]
            // The left border of a counterclockwise polygon runs downwards.
            if (firstY < holeY || lastY > holeY || firstY === lastY) {
                continue
            }
            const firstX = first[0]
            const lastX = last[0]
            const x = firstX + ((holeY - firstY) * (lastX - firstX)) / (lastY - firstY)
            if (x > holeX || x < nearest) {
                continue
            }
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
        for (let index = 0; index < polygon.length; index += 1) {
            const other = points[polygon[index]]
            const x = other[0]
            const y = other[1]
            if (x > holeX || x < end[0] || (x === end[0] && y === end[1]) || !PolygonTriangulation.#isInside(other, triangle, true)) {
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
        const corners = new CornerGrid(polygon.map((node) => this.#points[node]))
        const queue = new EarQueue(count)
        /** @type {Map<number, number[]>} Corners whose triangles contain another one, by this other corner. */
        const waiting = new Map()
        /**
         * Adds a corner to the queue, or gives it another place there.
         * @param {number} corner Position in the polygon.
         * @param {number} rating Rating of the corner. A new one counts as clear until its turn comes.
         * @returns {void}
         */
        const enqueue = (corner, rating) => {
            const circle = rating < FLAT ? this.#rankCircle(polygon[previous[corner]], polygon[corner], polygon[next[corner]]) : 0
            queue.add(corner, rating, circle)
        }
        for (let corner = 0; corner < count; corner += 1) {
            enqueue(corner, CLEAR)
        }
        const triangles = []
        while (triangles.length < count - 2) {
            const { corner, rating: assumed } = queue.take()
            const [before, after] = [previous[corner], next[corner]]
            if (assumed === CLEAR) {
                // A wire whose sides cross has no valid corner left at some point. Then a worse one has to do.
                const { rating, obstacle } = corners.rate(before, corner, after)
                if (obstacle >= 0) {
                    const others = waiting.get(obstacle)
                    if (others) {
                        others.push(corner)
                    } else {
                        waiting.set(obstacle, [corner])
                    }
                }
                if (rating !== CLEAR) {
                    enqueue(corner, rating)
                    continue
                }
            }
            triangles.push([polygon[before], polygon[corner], polygon[after]])
            corners.remove(corner)
            next[before] = after
            previous[after] = before
            const freed = waiting.get(corner) ?? []
            for (const changed of [before, after, ...freed.filter((other) => !corners.isRemoved(other))]) {
                enqueue(changed, CLEAR)
            }
        }
        return triangles.filter(([first, second, third]) => first !== second && second !== third && third !== first)
    }

    /**
     * Ranks a triangle by the circle through its corners.
     * @param {number} first Node index of a corner.
     * @param {number} second Node index of the next corner.
     * @param {number} third Node index of the last corner.
     * @returns {number} Step of the radius, which is the highest one for corners on a line.
     */
    #rankCircle(first, second, third) {
        const [[ax, ay], [bx, by], [cx, cy]] = [this.#plane[first], this.#plane[second], this.#plane[third]]
        const doubleArea = Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax))
        if (doubleArea === 0) {
            return CIRCLE_STEPS - 1
        }
        const product = Math.hypot(bx - ax, by - ay) * Math.hypot(cx - bx, cy - by) * Math.hypot(ax - cx, ay - cy)
        const step = Math.floor(2 * Math.log2(product / (2 * doubleArea))) + CIRCLE_STEPS / 2
        return Math.min(Math.max(step, 0), CIRCLE_STEPS - 1)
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

/**
 * Returns a number that identifies a point of the integer grid.
 * @param {number[]} point Grid point.
 * @returns {number} Key that only equal points share.
 */
function pointKey([x, y]) {
    return x * 2 * GRID_CELLS + y
}

/** Closed polygon on the integer grid that visits every point once. It can touch other ones but crosses none of them. */
class PolygonLoop {
    #corners
    #bounds
    /** @type {Set<number>|null} Keys of the corners, from the first comparison on. */
    #keys = null

    /**
     * Measures a polygon.
     * @param {number[]} nodes Node indexes.
     * @param {number[][]} points Points of all nodes.
     */
    constructor(nodes, points) {
        /** @type {number[]} Node indexes in the order of the polygon. */
        this.nodes = nodes
        this.#corners = nodes.map((node) => points[node])
        /** @type {number} Signed area, positive for a counterclockwise polygon. */
        this.size = PlanarGeometry.signedArea2D(this.#corners)
        this.#bounds = [Infinity, Infinity, -Infinity, -Infinity]
        for (const [x, y] of this.#corners) {
            this.#bounds = [
                Math.min(this.#bounds[0], x),
                Math.min(this.#bounds[1], y),
                Math.max(this.#bounds[2], x),
                Math.max(this.#bounds[3], y)
            ]
        }
    }

    /**
     * Tests whether another polygon has a corner at a corner of this one.
     * @param {PolygonLoop} other Other polygon.
     * @returns {boolean} Whether both have a common point.
     */
    touches(other) {
        return other.#corners.some((corner) => this.#hasCorner(corner))
    }

    /**
     * Tests whether another polygon lies inside.
     * @param {PolygonLoop} inner Other polygon.
     * @returns {boolean} Whether it is smaller and one of its sides lies in this one.
     */
    encloses(inner) {
        const [left, lower, right, upper] = this.#bounds
        const [innerLeft, innerLower, innerRight, innerUpper] = inner.#bounds
        if (
            Math.abs(this.size) <= Math.abs(inner.size) ||
            innerLeft < left ||
            innerLower < lower ||
            innerRight > right ||
            innerUpper > upper
        ) {
            return false
        }
        // A side between two common points can be a common side. The middle of any other side lies clearly inside or outside.
        const corners = inner.#corners
        const index = Math.max(
            corners.findIndex((corner) => !this.#hasCorner(corner)),
            0
        )
        const [start, end] = [corners[index], corners[(index + 1) % corners.length]]
        return this.#contains(0.5 * (start[0] + end[0]), 0.5 * (start[1] + end[1]))
    }

    /**
     * Tests whether a corner lies at a grid point.
     * @param {number[]} point Grid point.
     * @returns {boolean} Whether there is such a corner.
     */
    #hasCorner(point) {
        this.#keys ??= new Set(this.#corners.map(pointKey))
        return this.#keys.has(pointKey(point))
    }

    /**
     * Tests whether a point lies inside.
     * @param {number} x First coordinate.
     * @param {number} y Second coordinate.
     * @returns {boolean} Whether a ray to the left crosses an odd number of sides.
     */
    #contains(x, y) {
        let isInside = false
        let [firstX, firstY] = this.#corners.at(-1)
        for (const [lastX, lastY] of this.#corners) {
            if (firstY > y !== lastY > y && firstX + ((y - firstY) * (lastX - firstX)) / (lastY - firstY) < x) {
                isInside = !isInside
            }
            firstX = lastX
            firstY = lastY
        }
        return isInside
    }
}

/**
 * Holds the corners of a polygon from which ears are cut.
 *
 * An ear contains no other corner. Only corners near a triangle can lie in it, so a grid keeps the test short when the polygon has many.
 */
class CornerGrid {
    #x
    #y
    /** Number of cells in each direction. */
    #size
    /** Position in the list of corners at which each cell begins. */
    #starts
    #corners
    #isRemoved

    /**
     * Sorts the corners into cells of equal size.
     * @param {number[][]} points Points of the corners on the integer grid, in the order of the polygon.
     */
    constructor(points) {
        const count = points.length
        this.#x = Float64Array.from(points, (point) => point[0])
        this.#y = Float64Array.from(points, (point) => point[1])
        this.#size = Math.ceil(Math.sqrt(count / CORNERS_PER_CELL))
        this.#isRemoved = new Uint8Array(count)
        const cells = Int32Array.from(points, (point) => this.#cellAt(point[1]) * this.#size + this.#cellAt(point[0]))
        this.#starts = new Int32Array(this.#size * this.#size + 1)
        for (const cell of cells) {
            this.#starts[cell + 1] += 1
        }
        for (let cell = 1; cell < this.#starts.length; cell += 1) {
            this.#starts[cell] += this.#starts[cell - 1]
        }
        const ends = this.#starts.slice()
        this.#corners = new Int32Array(count)
        for (let corner = 0; corner < count; corner += 1) {
            this.#corners[ends[cells[corner]]++] = corner
        }
    }

    /**
     * Leaves out a corner that was cut off.
     * @param {number} corner Position in the polygon.
     * @returns {void}
     */
    remove(corner) {
        this.#isRemoved[corner] = 1
    }

    /**
     * Tells whether a corner was cut off.
     * @param {number} corner Position in the polygon.
     * @returns {boolean} Whether it has been removed.
     */
    isRemoved(corner) {
        return this.#isRemoved[corner] === 1
    }

    /**
     * Rates how well a corner can be cut off.
     * @param {number} before Position of the previous corner.
     * @param {number} corner Position of the tested corner.
     * @param {number} after Position of the following corner.
     * @returns {{rating: number, obstacle: number}} CLEAR when the triangle lies inside the remaining polygon, TOUCHED when other corners
     *     lie on its border, FLAT for a corner without area, otherwise BLOCKED. The obstacle is a corner that spoils the rating, or -1.
     */
    rate(before, corner, after) {
        const [ax, ay, bx, by, cx, cy] = [
            this.#x[before],
            this.#y[before],
            this.#x[corner],
            this.#y[corner],
            this.#x[after],
            this.#y[after]
        ]
        const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
        if (area <= 0) {
            return { rating: area === 0 ? FLAT : BLOCKED, obstacle: -1 }
        }
        let touching = -1
        const [firstColumn, lastColumn] = [this.#cellAt(Math.min(ax, bx, cx)), this.#cellAt(Math.max(ax, bx, cx))]
        const [firstRow, lastRow] = [this.#cellAt(Math.min(ay, by, cy)), this.#cellAt(Math.max(ay, by, cy))]
        for (let row = firstRow; row <= lastRow; row += 1) {
            const end = this.#starts[row * this.#size + lastColumn + 1]
            for (let index = this.#starts[row * this.#size + firstColumn]; index < end; index += 1) {
                const other = this.#corners[index]
                const [x, y] = [this.#x[other], this.#y[other]]
                // All areas are whole numbers. The smallest one is 0 on the border and positive inside.
                const share = Math.min(
                    (bx - ax) * (y - ay) - (by - ay) * (x - ax),
                    (cx - bx) * (y - by) - (cy - by) * (x - bx),
                    (ax - cx) * (y - cy) - (ay - cy) * (x - cx)
                )
                if (
                    share < 0 ||
                    this.#isRemoved[other] === 1 ||
                    // Several corners can lie at the same place where the polygon touches itself.
                    (x === ax && y === ay) ||
                    (x === bx && y === by) ||
                    (x === cx && y === cy)
                ) {
                    continue
                }
                if (share > 0) {
                    return { rating: BLOCKED, obstacle: other }
                }
                touching = other
            }
        }
        return { rating: touching < 0 ? CLEAR : TOUCHED, obstacle: touching }
    }

    /**
     * Finds the row or column of a coordinate.
     * @param {number} value Coordinate on the integer grid.
     * @returns {number} Index from 0 to the last cell.
     */
    #cellAt(value) {
        return Math.min(Math.floor((value * this.#size) / GRID_CELLS), this.#size - 1)
    }
}

/**
 * Decides which corner of a polygon is cut off next.
 *
 * Among corners of the same rating, the one whose triangle has the smallest circle around it comes first, as in a Delaunay mesh. Cutting
 * the flat corners of a long side early would leave fans of narrow triangles. Corners with circles of about the same size take turns.
 */
class EarQueue {
    /** @type {number[]} Binary heap. Every entry combines the rank of a corner with the turn at which it was added. */
    #heap = []
    /** @type {number[]} Corner of every turn. */
    #corners = []
    /** @type {Float64Array} Latest turn of every corner. An entry with another turn is out of date. */
    #turns
    #ratings

    /**
     * Creates an empty queue.
     * @param {number} count Number of corners.
     */
    constructor(count) {
        this.#turns = new Float64Array(count)
        this.#ratings = new Uint8Array(count)
    }

    /**
     * Adds a corner. An earlier entry of the same corner does not count any longer.
     * @param {number} corner Position in the polygon.
     * @param {number} rating Rating, which decides first.
     * @param {number} circle Step of the radius of its circle.
     * @returns {void}
     */
    add(corner, rating, circle) {
        const turn = this.#corners.push(corner) - 1
        this.#turns[corner] = turn
        this.#ratings[corner] = rating
        const entry = (rating * CIRCLE_STEPS + circle) * MAX_TURNS + turn
        const heap = this.#heap
        let place = heap.push(entry) - 1
        while (place > 0) {
            const parent = (place - 1) >>> 1
            if (heap[parent] <= entry) {
                break
            }
            heap[place] = heap[parent]
            place = parent
        }
        heap[place] = entry
    }

    /**
     * Takes out the first corner. At least one has to be in the queue.
     * @returns {{corner: number, rating: number}} Position in the polygon and the rating with which it was added.
     */
    take() {
        while (true) {
            const turn = this.#removeFirst() % MAX_TURNS
            const corner = this.#corners[turn]
            if (this.#turns[corner] === turn) {
                return { corner, rating: this.#ratings[corner] }
            }
        }
    }

    /**
     * Removes the smallest entry of the heap.
     * @returns {number} Its value.
     */
    #removeFirst() {
        const heap = this.#heap
        const first = heap[0]
        const entry = heap.pop()
        let place = 0
        while (2 * place + 1 < heap.length) {
            let child = 2 * place + 1
            if (child + 1 < heap.length && heap[child + 1] < heap[child]) {
                child += 1
            }
            if (heap[child] >= entry) {
                break
            }
            heap[place] = heap[child]
            place = child
        }
        if (heap.length > 0) {
            heap[place] = entry
        }
        return first
    }
}

/**
 * Keeps a number for each pair of nodes.
 *
 * As the key of a `Map`, a pair would exceed the 31 bits of a small integer, and larger keys take several times longer. This table has
 * open addressing in one typed array instead: a pair lies at the place that its hash value names or at the next free one.
 */
export class NodePairs {
    /** @type {Int32Array} First node, second node and number of every place. A free place has no first node. */
    #entries
    /** @type {number} Number of places less one. The number of places is a power of two. */
    #mask
    #shift
    #count = 0

    /**
     * Creates an empty table.
     * @param {number} expected Number of pairs that will probably be added. The table grows when there are more.
     */
    constructor(expected) {
        this.#allocate(Math.ceil(Math.log2(2 * expected + 8)))
    }

    /**
     * Reads the number of a pair.
     * @param {number} first Node index.
     * @param {number} second Node index.
     * @returns {number} Stored number, or a negative one for an unknown pair.
     */
    get(first, second) {
        const place = this.#find(first, second)
        return this.#entries[place] === FREE ? -1 : this.#entries[place + 2]
    }

    /**
     * Stores the number of a pair.
     * @param {number} first Node index.
     * @param {number} second Node index.
     * @param {number} value Number from 0.
     * @returns {void}
     */
    set(first, second, value) {
        let place = this.#find(first, second)
        if (this.#entries[place] === FREE) {
            if (2 * this.#count > this.#mask) {
                this.#grow()
                place = this.#find(first, second)
            }
            this.#count += 1
            this.#entries[place] = first
            this.#entries[place + 1] = second
        }
        this.#entries[place + 2] = value
    }

    /**
     * Removes a pair.
     * @param {number} first Node index.
     * @param {number} second Node index.
     * @returns {void}
     */
    delete(first, second) {
        const entries = this.#entries
        let free = this.#find(first, second)
        if (entries[free] === FREE) {
            return
        }
        this.#count -= 1
        // A search ends at a free place, so a later pair moves there unless its search begins behind it.
        for (let place = this.#next(free); entries[place] !== FREE; place = this.#next(place)) {
            const home = this.#home(entries[place], entries[place + 1])
            if (free <= place ? home <= free || home > place : home <= free && home > place) {
                this.#move(entries, place, free)
                free = place
            }
        }
        entries[free] = FREE
    }

    /**
     * Searches a pair.
     * @param {number} first Node index.
     * @param {number} second Node index.
     * @returns {number} Offset of the pair, or of the free place where it belongs.
     */
    #find(first, second) {
        const entries = this.#entries
        let place = this.#home(first, second)
        while (entries[place] !== FREE && (entries[place] !== first || entries[place + 1] !== second)) {
            place = this.#next(place)
        }
        return place
    }

    /**
     * Returns the place at which the search for a pair begins.
     * @param {number} first Node index.
     * @param {number} second Node index.
     * @returns {number} Offset of the place.
     */
    #home(first, second) {
        // The upper bits of a product depend on all bits of both factors.
        return PAIR_SIZE * (Math.imul(Math.imul(first, 0x9e3779b1) + second, 0x85ebca6b) >>> this.#shift)
    }

    /**
     * Returns the following place. The first one follows the last one.
     * @param {number} place Offset of a place.
     * @returns {number} Offset of the next place.
     */
    #next(place) {
        return place === PAIR_SIZE * this.#mask ? 0 : place + PAIR_SIZE
    }

    /**
     * Copies a pair and its number to a free place.
     * @param {Int32Array} source Table with the pair.
     * @param {number} from Its offset there.
     * @param {number} to Offset of the free place in the current table.
     * @returns {void}
     */
    #move(source, from, to) {
        this.#entries[to] = source[from]
        this.#entries[to + 1] = source[from + 1]
        this.#entries[to + 2] = source[from + 2]
    }

    /**
     * Creates free places.
     * @param {number} bits Number of bits of the last place.
     * @returns {void}
     */
    #allocate(bits) {
        this.#mask = 2 ** bits - 1
        this.#shift = 32 - bits
        this.#entries = new Int32Array(PAIR_SIZE * 2 ** bits).fill(FREE)
    }

    /**
     * Doubles the number of places.
     * @returns {void}
     */
    #grow() {
        const entries = this.#entries
        this.#allocate(33 - this.#shift)
        for (let place = 0; place < entries.length; place += PAIR_SIZE) {
            if (entries[place] !== FREE) {
                this.#move(entries, place, this.#find(entries[place], entries[place + 1]))
            }
        }
    }
}
