/**
 * One edge of a planar outline in the parameter plane.
 * @typedef {object} OutlineEdge
 * @property {number[]} start First point in wire direction.
 * @property {number[]} end Last point in wire direction, equal to the first one for a full circle.
 * @property {number[]} [center] Circle center, missing for a line.
 * @property {number} [radius] Circle radius.
 * @property {number} [turn] 1 for a circle that turns to the left in wire direction, -1 to the right.
 * @property {number} [sweep] Positive angle between both ends.
 * @property {number[][]} [vertices] Vertices of both ends when they lie beside the curve.
 */

/** Builds outlines of lines and circles, their edge records and any allowed polygon of them. */
export class PlanarOutlines {
    /**
     * Joins points by lines and arcs.
     * @param {number[][]} points Corners in wire direction.
     * @param {number[]} [bulges=[]] Tangent of a quarter of the angle that the edge after each corner turns to the left. A missing or
     *     zero value is a line.
     * @returns {OutlineEdge[]} Closed wire.
     */
    static wire(points, bulges = []) {
        return points.map((start, index) => {
            const end = points[(index + 1) % points.length]
            const bulge = bulges[index] ?? 0
            if (bulge === 0) {
                return { start, end }
            }
            const [u, v] = [end[0] - start[0], end[1] - start[1]]
            // The center lies on the perpendicular through the middle of the chord.
            const offset = (1 - bulge * bulge) / (4 * bulge)
            const center = [(start[0] + end[0]) / 2 - v * offset, (start[1] + end[1]) / 2 + u * offset]
            return {
                start,
                end,
                center,
                radius: (Math.hypot(u, v) * (1 + bulge * bulge)) / (4 * Math.abs(bulge)),
                turn: Math.sign(bulge),
                sweep: 4 * Math.atan(Math.abs(bulge))
            }
        })
    }

    /**
     * Builds a wire of one full circle.
     * @param {number[]} center Circle center.
     * @param {number} radius Circle radius.
     * @param {number} [turn=1] 1 when the wire turns to the left, otherwise -1.
     * @param {number} [angle=0] Angle of the only vertex.
     * @returns {OutlineEdge[]} Closed wire.
     */
    static circle(center, radius, turn = 1, angle = 0) {
        const start = [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)]
        return [{ start, end: start, center, radius, turn, sweep: 2 * Math.PI }]
    }

    /**
     * Rounds the corners of a polygon by arcs that continue both lines.
     * @param {number[][]} corners Corners of the polygon.
     * @param {number} radius Radius of all arcs.
     * @returns {OutlineEdge[]} Closed wire with one line and one arc for each corner.
     */
    static rounded(corners, radius) {
        const points = []
        const bulges = []
        corners.forEach((corner, index) => {
            const [before, after] = [corners.at(index - 1), corners[(index + 1) % corners.length]].map((other) => {
                const delta = [other[0] - corner[0], other[1] - corner[1]]
                return delta.map((value) => value / Math.hypot(...delta))
            })
            const angle = Math.atan2(after[0] * before[1] - after[1] * before[0], after[0] * before[0] + after[1] * before[1])
            const distance = radius / Math.tan(Math.abs(angle) / 2)
            points.push([corner[0] + distance * before[0], corner[1] + distance * before[1]])
            points.push([corner[0] + distance * after[0], corner[1] + distance * after[1]])
            bulges.push(Math.sign(angle) * Math.tan((Math.PI - Math.abs(angle)) / 4), 0)
        })
        return PlanarOutlines.wire(points, bulges)
    }

    /**
     * Moves the vertices of a wire away from its curves. Each edge then ends at the points of its curve next to its vertices.
     * @param {OutlineEdge[]} wire Closed wire.
     * @param {number} distance Largest displacement in both directions.
     * @param {() => number} random Source of numbers between 0 and 1.
     * @returns {OutlineEdge[]} Wire whose neighbours no longer end at the same point.
     */
    static displace(wire, distance, random) {
        const vertices = wire.map(({ start }) => start.map((value) => value + distance * (2 * random() - 1)))
        return wire.map((edge, index) => {
            const ends = [vertices[index], vertices[(index + 1) % wire.length]]
            const [start, end] = ends.map((vertex) => PlanarOutlines.#project(edge, vertex))
            if (!edge.center || wire.length === 1) {
                return { ...edge, start, end, vertices: ends }
            }
            const [first, last] = [start, end].map(([u, v]) => Math.atan2(v - edge.center[1], u - edge.center[0]))
            const sweep = (edge.turn * (last - first) + 4 * Math.PI) % (2 * Math.PI)
            return { ...edge, start, end, sweep, vertices: ends }
        })
    }

    /**
     * Finds the point of a curve next to a vertex.
     * @param {OutlineEdge} edge Line or circle edge.
     * @param {number[]} vertex Point near the curve.
     * @returns {number[]} Point on the line or circle.
     */
    static #project({ start, end, center, radius }, vertex) {
        const origin = center ?? start
        const offset = [vertex[0] - origin[0], vertex[1] - origin[1]]
        if (center) {
            return origin.map((value, axis) => value + (offset[axis] * radius) / Math.hypot(...offset))
        }
        const delta = [end[0] - start[0], end[1] - start[1]]
        const share = (offset[0] * delta[0] + offset[1] * delta[1]) / (delta[0] ** 2 + delta[1] ** 2)
        return origin.map((value, axis) => value + share * delta[axis])
    }

    /**
     * Describes a face with these wires in space, as the topology does.
     * @param {OutlineEdge[][]} wires Wires in the parameter plane.
     * @param {{origin?: number[], xAxis?: number[], yAxis?: number[], zAxis?: number[]}} [plane={}] Placement of the plane.
     * @param {(index: number) => boolean} [isBackward] Whether an edge runs against its curve. All run forward by default.
     * @returns {{surface: object, faceBoundEdges: object[][]}} Face record with its edge occurrences.
     */
    static describe(wires, plane = {}, isBackward = () => false) {
        const surface = { type: 'plane', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], ...plane }
        /**
         * Places a vector of the parameter plane in space.
         * @param {number[]} vector Coordinates in the plane.
         * @param {number[]} [origin=surface.origin] Start of the vector.
         * @returns {number[]} End of the vector.
         */
        const place = ([u, v], origin = surface.origin) =>
            origin.map((value, axis) => value + u * surface.xAxis[axis] + v * surface.yAxis[axis])
        let edgeCount = 0
        let vertexCount = 0
        const faceBoundEdges = wires.map((wire) => {
            const firstVertex = vertexCount
            vertexCount += wire.length
            return wire.map((outline, index) => {
                const isReversed = isBackward(edgeCount)
                const [start, end] = (outline.vertices ?? [outline.start, outline.end]).map((point) => place(point))
                const sign = isReversed ? -1 : 1
                const [u, v] = [outline.end[0] - outline.start[0], outline.end[1] - outline.start[1]]
                const curveDescriptor = outline.center
                    ? {
                          type: 'circle',
                          origin: place(outline.center),
                          radius: outline.radius,
                          xAxis: surface.xAxis,
                          yAxis: surface.yAxis.map((value) => value * outline.turn * sign),
                          zAxis: surface.zAxis.map((value) => value * outline.turn * sign)
                      }
                    : {
                          type: 'line',
                          origin: place(outline.start),
                          direction: place([(sign * u) / Math.hypot(u, v), (sign * v) / Math.hypot(u, v)], [0, 0, 0])
                      }
                edgeCount += 1
                return {
                    id: edgeCount,
                    curveType: outline.center ? 'CIRCLE' : 'LINE',
                    curveDescriptor,
                    curveMatchesEdgeOrientation: !isReversed,
                    start,
                    end,
                    startVertexId: 1000 + firstVertex + index,
                    endVertexId: 1000 + firstVertex + ((index + 1) % wire.length)
                }
            })
        })
        return { surface, faceBoundEdges }
    }

    /**
     * Chooses any polygon of an edge whose steps stay within an edge budget.
     * @param {OutlineEdge} edge Line or circle edge.
     * @param {{linearDeflection: number, angularDeflection: number}} budget Deflections of the edge polygons.
     * @param {() => number} random Source of numbers between 0 and 1.
     * @returns {number[][]} Points in wire direction with both ends.
     */
    static tessellate(edge, { linearDeflection, angularDeflection }, random) {
        if (!edge.center) {
            return [edge.start, edge.end]
        }
        const smallest = 0.9 * Math.min(edge.sweep / 3, Math.sqrt(linearDeflection / edge.radius), angularDeflection / 4)
        const least = Math.max(3, Math.ceil(edge.sweep / angularDeflection))
        // A few long steps come closest to the center of the circle, and many short ones closest to the neighbours.
        const count = Math.min(200, least + Math.floor(random() ** 2 * (Math.floor(edge.sweep / smallest) - least + 1)))
        const steps = Array.from({ length: count }, () => edge.sweep / count)
        for (let exchange = 0; exchange < 2 * count; exchange += 1) {
            const [from, to] = [Math.floor(random() * count), Math.floor(random() * count)]
            const amount = Math.min(steps[from] - smallest, angularDeflection - steps[to]) * (random() < 0.5 ? 1 : random())
            if (from !== to && amount > 0) {
                steps[from] -= amount
                steps[to] += amount
            }
        }
        const first = Math.atan2(edge.start[1] - edge.center[1], edge.start[0] - edge.center[0])
        let turned = 0
        const inner = steps.slice(1).map((unused, index) => {
            turned += steps[index]
            const angle = first + edge.turn * turned
            return [edge.center[0] + edge.radius * Math.cos(angle), edge.center[1] + edge.radius * Math.sin(angle)]
        })
        return [edge.start, ...inner, edge.end]
    }

    /**
     * Joins any polygons of the edges of a wire. Every joint takes the end of one of its two edges.
     * @param {OutlineEdge[]} wire Closed wire.
     * @param {{linearDeflection: number, angularDeflection: number}} budget Deflections of the edge polygons.
     * @param {() => number} random Source of numbers between 0 and 1.
     * @returns {number[][]} Corners of the closed polygon without a repeated end.
     */
    static tessellateWire(wire, budget, random) {
        return wire.flatMap((edge, index) => {
            const joint = random() < 0.5 ? edge.start : wire.at(index - 1).end
            return [joint, ...PlanarOutlines.tessellate(edge, budget, random).slice(1, -1)]
        })
    }

    /**
     * Tests closed polygons for crossings.
     * @param {number[][][]} polygons Points of each closed polygon without a repeated end.
     * @returns {boolean} Whether two sides meet anywhere except at their common corner.
     */
    static hasCrossing(polygons) {
        const sides = polygons.flatMap((points, polygon) =>
            points.map((start, index) => ({ start, end: points[(index + 1) % points.length], polygon, index, count: points.length }))
        )
        return sides.some((side, index) => sides.slice(index + 1).some((other) => PlanarOutlines.#meet(side, other)))
    }

    /**
     * Tests two sides.
     * @param {{start: number[], end: number[], polygon: number, index: number, count: number}} side First side.
     * @param {{start: number[], end: number[], polygon: number, index: number, count: number}} other Later side.
     * @returns {boolean} Whether they have a common point that is no common corner, or lie on top of each other.
     */
    static #meet(side, other) {
        const isNext = side.polygon === other.polygon && other.index === side.index + 1
        const isPrevious = side.polygon === other.polygon && side.index === 0 && other.index === other.count - 1
        if (isNext || isPrevious) {
            const [corner, before, after] = isNext ? [side.end, side.start, other.end] : [side.start, other.start, side.end]
            const [u, v, toU, toV] = [before[0] - corner[0], before[1] - corner[1], after[0] - corner[0], after[1] - corner[1]]
            // Two sides in one polygon with two corners are always the same line.
            return Math.abs(u * toV - v * toU) <= 1e-12 * Math.hypot(u, v) * Math.hypot(toU, toV) && u * toU + v * toV > 0
        }
        /**
         * Resolves on which side of a line a point lies.
         * @param {number[]} from First point of the line.
         * @param {number[]} to Second point of the line.
         * @param {number[]} point Tested point.
         * @returns {number} Positive on the left, negative on the right and zero on the line.
         */
        const cross = (from, to, point) => (to[0] - from[0]) * (point[1] - from[1]) - (to[1] - from[1]) * (point[0] - from[0])
        const [first, second] = [cross(side.start, side.end, other.start), cross(side.start, side.end, other.end)]
        const [third, fourth] = [cross(other.start, other.end, side.start), cross(other.start, other.end, side.end)]
        if (first === 0 && second === 0) {
            return [0, 1].every(
                (axis) =>
                    Math.max(side.start[axis], side.end[axis]) >= Math.min(other.start[axis], other.end[axis]) &&
                    Math.max(other.start[axis], other.end[axis]) >= Math.min(side.start[axis], side.end[axis])
            )
        }
        return first * second <= 0 && third * fourth <= 0
    }
}
