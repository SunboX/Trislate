import { PlanarGeometry } from '../planar/geometry-utils.mjs'

/** Finds the outer wire of a face and combines the frontiers of all its wires. */
export class MultiwireFrontier {
    /**
     * Selects the wire that encloses the largest part of the parameter plane.
     * @param {number[][][]} polygons Parameter polygon of every wire.
     * @returns {number} Index of the outer wire.
     */
    static selectOuterWire(polygons) {
        const areas = polygons.map((polygon) => Math.abs(PlanarGeometry.signedArea2D(polygon)))
        return areas.indexOf(Math.max(...areas))
    }

    /**
     * Finds the period translation that puts a hole inside the outer wire.
     * @param {number[][]} hole Parameter polygon of the hole.
     * @param {number[][]} outer Parameter polygon of the outer wire.
     * @param {(number|null)[]} periods Period of each surface parameter, or null for an open parameter.
     * @returns {number[]|null} Translation in U and V, or null when the hole does not lie inside the outer wire.
     */
    static resolveHolePlacement(hole, outer, periods) {
        const [shiftsU, shiftsV] = periods.map((period, axis) => MultiwireFrontier.#listOverlappingShifts(hole, outer, axis, period))
        for (const shiftU of shiftsU) {
            for (const shiftV of shiftsV) {
                // A hole can touch the outer wire at single points. The majority of its samples decides.
                const inside = hole.filter(([u, v]) => PlanarGeometry.pointInsidePolygon([u + shiftU, v + shiftV], outer)).length
                if (inside * 2 > hole.length) {
                    return [shiftU, shiftV]
                }
            }
        }
        return null
    }

    /**
     * Lists the translations by whole periods with which a hole and the outer wire overlap along one parameter.
     * @param {number[][]} hole Parameter polygon of the hole.
     * @param {number[][]} outer Parameter polygon of the outer wire.
     * @param {number} axis Parameter to compare, 0 for U and 1 for V.
     * @param {number|null} period Period of this parameter, or null for an open parameter.
     * @returns {number[]} Translations in ascending order of their size.
     */
    static #listOverlappingShifts(hole, outer, axis, period) {
        if (!period) {
            return [0]
        }
        const [inner, bounds] = [hole, outer].map((polygon) => polygon.map((uv) => uv[axis]))
        const first = Math.ceil((Math.min(...bounds) - Math.max(...inner)) / period)
        const last = Math.floor((Math.max(...bounds) - Math.min(...inner)) / period)
        return Array.from({ length: Math.max(0, last - first + 1) }, (unused, index) => (first + index) * period).sort(
            (left, right) => Math.abs(left) - Math.abs(right) || left - right
        )
    }

    /**
     * Combines the frontiers of several wires. Mesh generation visits the outer wire first and then the holes in source order.
     * The links of each wire have the area that it encloses on their left. The material lies outside a hole,
     * so the links of a hole run in the opposite direction.
     * @param {{frontierLoop: object[], constraintEdges: number[][], boundaryConstraintEdges: number[][], edgePolygons: number[][], edgeParameters: number[][]}[]} wires Wire replays in source order.
     * @param {number} [outerIndex=-1] Position of the outer wire. Without it, all wires keep their own direction.
     * @returns {{frontierLoop: object[], constraintEdges: number[][], boundaryConstraintEdges: number[][], edgePolygons: number[][], edgeParameters: number[][]}} Common frontier with renumbered links.
     */
    static merge(wires, outerIndex = -1) {
        const outer = wires[outerIndex]
        const frontierLoop = []
        const constraintEdges = []
        const boundaryConstraintEdges = []
        const edgePolygons = []
        const edgeParameters = []
        for (const wire of MultiwireFrontier.outerFirst(wires, outerIndex)) {
            const offset = frontierLoop.length
            for (const sample of wire.frontierLoop) {
                frontierLoop.push(sample)
            }
            for (const [start, end] of wire.constraintEdges) {
                constraintEdges.push([start + offset, end + offset])
            }
            for (const [start, end] of wire.boundaryConstraintEdges) {
                boundaryConstraintEdges.push(outer && wire !== outer ? [end + offset, start + offset] : [start + offset, end + offset])
            }
            for (const polygon of wire.edgePolygons) {
                edgePolygons.push(polygon.map((node) => node + offset))
            }
            for (const parameters of wire.edgeParameters) {
                edgeParameters.push(parameters)
            }
        }
        return { frontierLoop, constraintEdges, boundaryConstraintEdges, edgePolygons, edgeParameters }
    }

    /**
     * Puts the outer wire before the holes.
     * @template T
     * @param {T[]} wires One entry for each wire in source order.
     * @param {number} outerIndex Position of the outer wire, or -1 to keep the source order.
     * @returns {T[]} Entries in the order in which mesh generation visits the wires.
     */
    static outerFirst(wires, outerIndex) {
        return outerIndex < 0 ? wires : [wires[outerIndex], ...wires.filter((wire, index) => index !== outerIndex)]
    }
}
