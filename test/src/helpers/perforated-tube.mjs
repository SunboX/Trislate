import { GeneratedStepFaces } from './generated-step-faces.mjs'

const TAU = 2 * Math.PI
const INNER = 4
const OUTER = 5
/** Height of a row of windows, and the lower and the upper edge of the windows in it. */
const ROW = { height: 3, low: 0.8, high: 2.2 }
/** Share of a column that its window covers. */
const WIDTH = 0.6

/**
 * Edges around a window. The first index is 0 for the inner wall of the tube and 1 for the outer one.
 * @typedef {object} WindowEdges
 * @property {import('./generated-step-faces.mjs').DirectedEdge[][]} arcs Lower and upper arc towards larger angles.
 * @property {import('./generated-step-faces.mjs').DirectedEdge[][]} posts Upward lines at the smaller and at the larger angle.
 * @property {import('./generated-step-faces.mjs').DirectedEdge[][]} spokes Outward lines, by the angle and then by the height.
 */

/** Writes a tube with windows as a closed shell. Area and volume follow from its measures alone. */
export class PerforatedTube {
    #file = new GeneratedStepFaces()
    #height
    /** @type {WindowEdges[]} */
    #windows = []

    /**
     * Writes the tube.
     * @param {number} rows Number of rows of windows.
     * @param {number} columns Number of windows in a row.
     * @returns {{bytes: Uint8Array, area: number, volume: number, faces: number}} STEP file, area of all faces, volume of the material
     *     and number of faces.
     */
    static build(rows, columns) {
        const angle = (WIDTH * TAU) / columns
        const [count, height, sector] = [rows * columns, ROW.high - ROW.low, (angle * (OUTER ** 2 - INNER ** 2)) / 2]
        const walls = (OUTER + INNER) * (TAU * rows * ROW.height - count * angle * height)
        const rings = TAU * (OUTER ** 2 - INNER ** 2)
        return {
            bytes: new PerforatedTube(rows, columns).#file.bytes(),
            area: walls + rings + count * (2 * (OUTER - INNER) * height + 2 * sector),
            volume: (rings / 2) * rows * ROW.height - count * sector * height,
            faces: 4 + 4 * count
        }
    }

    /**
     * Writes all faces.
     * @param {number} rows Number of rows of windows.
     * @param {number} columns Number of windows in a row.
     */
    constructor(rows, columns) {
        this.#height = rows * ROW.height
        for (let index = 0; index < rows * columns; index += 1) {
            const [column, row] = [index % columns, Math.floor(index / columns)]
            const angles = [0.5 - WIDTH / 2, 0.5 + WIDTH / 2].map((share) => (TAU * (column + share)) / columns)
            const heights = [ROW.low, ROW.high].map((height) => row * ROW.height + height)
            this.#windows.push(this.#cutWindow(angles, heights))
        }
        const [inner, outer] = [INNER, OUTER].map((radius) => this.#ring(radius))
        this.#wall(OUTER, outer, 1)
        this.#wall(INNER, inner, 0)
        for (const [top, height] of [0, this.#height].entries()) {
            const plane = this.#file.plane(this.#file.placement([0, 0, height]))
            const [border, hole] = [[outer.circles[top]], [inner.circles[top]]]
            // The upper ring faces upwards, and the lower one downwards.
            const wires = top === 1 ? [border, GeneratedStepFaces.reverse(hole)] : [GeneratedStepFaces.reverse(border), hole]
            this.#file.face(plane, wires, { sameSense: top === 1 })
        }
    }

    /**
     * Writes both circles of a wall and the seam between them.
     * @param {number} radius Radius of the wall.
     * @returns {{circles: import('./generated-step-faces.mjs').DirectedEdge[], seam: import('./generated-step-faces.mjs').DirectedEdge}}
     *     Lower and upper circle and the upward seam.
     */
    #ring(radius) {
        const circles = [0, this.#height].map((height) => {
            const start = PerforatedTube.#locate(radius, 0, height)
            return this.#file.arc([0, 0, height], radius, start, start)
        })
        const seam = this.#file.line(PerforatedTube.#locate(radius, 0, 0), PerforatedTube.#locate(radius, 0, this.#height))
        return { circles, seam }
    }

    /**
     * Writes the curved wall with its windows.
     * @param {number} radius Radius of the wall.
     * @param {ReturnType<PerforatedTube['#ring']>} ring Circles and seam of the wall.
     * @param {0|1} side 1 for the outer wall, 0 for the inner one, which faces the axis.
     * @returns {void}
     */
    #wall(radius, { circles, seam }, side) {
        const outline = [circles[0], seam, ...GeneratedStepFaces.reverse([seam, circles[1]])]
        const holes = this.#windows.map(({ arcs, posts }) => {
            const [[low, high], [first, last]] = [arcs[side], posts[side]]
            return [...GeneratedStepFaces.reverse([low]), first, high, ...GeneratedStepFaces.reverse([last])]
        })
        const wires = [outline, ...holes]
        this.#file.face(
            this.#file.add(`CYLINDRICAL_SURFACE('',${this.#file.placement()},${radius}.)`),
            side === 1 ? wires : wires.map((wire) => GeneratedStepFaces.reverse(wire)),
            { sameSense: side === 1 }
        )
    }

    /**
     * Writes the edges and the four flat walls of a window.
     * @param {number[]} angles Smaller and larger angle.
     * @param {number[]} heights Lower and upper height.
     * @returns {WindowEdges} Edges for the curved walls.
     */
    #cutWindow(angles, heights) {
        const file = this.#file
        const radii = [INNER, OUTER]
        const arcs = radii.map((radius) =>
            heights.map((height) => {
                const [start, end] = angles.map((angle) => PerforatedTube.#locate(radius, angle, height))
                return file.arc([0, 0, height], radius, start, end)
            })
        )
        const posts = radii.map((radius) =>
            angles.map((angle) => file.line(...heights.map((height) => PerforatedTube.#locate(radius, angle, height))))
        )
        const spokes = angles.map((angle) =>
            heights.map((height) => file.line(...radii.map((radius) => PerforatedTube.#locate(radius, angle, height))))
        )
        for (const side of [0, 1]) {
            // The lower wall faces upwards. The wall at the smaller angle faces the larger one.
            const level = [spokes[0][side], arcs[1][side], ...GeneratedStepFaces.reverse([spokes[1][side]])]
            level.push(...GeneratedStepFaces.reverse([arcs[0][side]]))
            const flat = file.plane(file.placement([0, 0, heights[side]]))
            file.face(flat, [side === 0 ? level : GeneratedStepFaces.reverse(level)], { sameSense: side === 0 })
            const upright = [spokes[side][0], posts[1][side], ...GeneratedStepFaces.reverse([spokes[side][1]])]
            upright.push(...GeneratedStepFaces.reverse([posts[0][side]]))
            const [cosine, sine] = [Math.cos(angles[side]), Math.sin(angles[side])]
            // The normal of this plane points to smaller angles.
            const plane = file.plane(file.placement([0, 0, 0], [sine, -cosine, 0], [cosine, sine, 0]))
            file.face(plane, [side === 1 ? upright : GeneratedStepFaces.reverse(upright)], { sameSense: side === 1 })
        }
        return { arcs, posts, spokes }
    }

    /**
     * Evaluates cylindrical coordinates.
     * @param {number} radius Distance from the axis.
     * @param {number} angle Angle around the axis.
     * @param {number} height Height.
     * @returns {number[]} XYZ position.
     */
    static #locate(radius, angle, height) {
        return [radius * Math.cos(angle), radius * Math.sin(angle), height]
    }
}
