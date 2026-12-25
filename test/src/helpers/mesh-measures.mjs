const GRID = 1e-5

/**
 * Measures of a triangle mesh.
 * @typedef {object} MeshMeasures
 * @property {number} area Sum of all triangle areas.
 * @property {number[]} vector Sum of the area vectors, which depends only on the border of the mesh.
 * @property {number} border Length of the triangle sides without a neighbor.
 * @property {number} borderSides Number of these sides.
 * @property {number} folded Area of the triangles that run against the normal of their first node.
 * @property {number} volume Space that the triangles enclose, positive when they face outwards. It tells nothing about an open mesh.
 */

/** Measures meshes independently of their nodes and triangles. */
export class MeshMeasures {
    /**
     * Measures one mesh.
     * @param {{positions: number[][], normals: number[][], indices: ArrayLike<number>}} sample Mesh with one normal per node.
     * @returns {MeshMeasures} Measures.
     */
    static ofSample({ positions, normals, indices }) {
        const measures = { area: 0, vector: [0, 0, 0], border: 0, borderSides: 0, folded: 0, volume: 0 }
        /** @type {Map<string, number[]>} Lengths of the directed sides that have no neighbor yet. */
        const open = new Map()
        for (let first = 0; first < indices.length; first += 3) {
            const nodes = [0, 1, 2].map((corner) => indices[first + corner])
            const corners = nodes.map((node) => positions[node])
            const cross = MeshMeasures.#areaVector(corners)
            const size = Math.hypot(...cross)
            const along = cross.reduce((sum, value, axis) => sum + value * normals[nodes[0]][axis], 0)
            measures.area += size
            measures.folded += along < 0 ? size : 0
            measures.volume += cross.reduce((sum, value, axis) => sum + value * corners[0][axis], 0) / 3
            cross.forEach((value, axis) => (measures.vector[axis] += value))
            corners.forEach((corner, index) => MeshMeasures.#addSide(open, corner, corners[(index + 1) % 3]))
        }
        const lengths = [...open.values()].flat()
        measures.border = lengths.reduce((sum, length) => sum + length, 0)
        measures.borderSides = lengths.length
        return measures
    }

    /**
     * Measures all meshes of an import together.
     * @param {{meshes: object[]}} result Successful import result.
     * @param {number} [scale=1] Length of the unit of the result in the unit of the measures.
     * @returns {MeshMeasures} Measures. Faces of different meshes can be neighbors.
     */
    static ofResult({ meshes }, scale = 1) {
        const sample = { positions: [], normals: [], indices: [] }
        for (const { attributes, index } of meshes) {
            const offset = sample.positions.length
            for (let node = 0; node < attributes.position.array.length; node += 3) {
                sample.positions.push(Array.from(attributes.position.array.slice(node, node + 3), (value) => value * scale))
                sample.normals.push(Array.from(attributes.normal.array.slice(node, node + 3)))
            }
            index.array.forEach((node) => sample.indices.push(offset + node))
        }
        return MeshMeasures.ofSample(sample)
    }

    /**
     * Computes the area vector of a triangle.
     * @param {number[][]} corners Three positions.
     * @returns {number[]} Vector along the normal of the counterclockwise side, as long as the area.
     */
    static #areaVector([origin, ...others]) {
        const [side, other] = others.map((corner) => corner.map((value, axis) => value - origin[axis]))
        return [0, 1, 2].map((axis) => {
            const [next, last] = [(axis + 1) % 3, (axis + 2) % 3]
            return (side[next] * other[last] - side[last] * other[next]) / 2
        })
    }

    /**
     * Adds a triangle side, or removes the opposite one of its neighbor.
     * @param {Map<string, number[]>} open Lengths of the directed sides without a neighbor.
     * @param {number[]} start First position.
     * @param {number[]} end Last position.
     * @returns {void}
     */
    static #addSide(open, start, end) {
        const [from, to] = [start, end].map((point) => point.map((value) => Math.round(value / GRID)).join())
        const opposite = open.get(`${to}|${from}`)
        if (opposite?.length > 0) {
            opposite.pop()
        } else if (from !== to) {
            const length = Math.hypot(...start.map((value, axis) => value - end[axis]))
            open.set(`${from}|${to}`, [...(open.get(`${from}|${to}`) ?? []), length])
        }
    }
}
