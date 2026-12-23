const TAU = 2 * Math.PI
const PROFILE_STEPS = 2000

/**
 * @typedef {import('./generated-step-faces.mjs').DirectedEdge} DirectedEdge
 */

/**
 * Writes wires on a surface around the Z axis. The wires run along parallels and meridians.
 *
 * U is the angle around the axis in radians and V the parameter of the profile. A wire that runs counterclockwise in the UV plane has
 * the material of a forward face on its left.
 */
export class RevolvedPatch {
    #file
    #profile

    /**
     * Prepares wires for one surface.
     * @param {import('./generated-step-faces.mjs').GeneratedStepFaces} file STEP file under construction.
     * @param {{point: (parameter: number) => number[], curve: (turn: (point: number[], isDirection?: boolean) => number[]) => string}} profile
     *     Radius and height of a profile point, and a writer for the profile curve after a rotation.
     */
    constructor(file, profile) {
        this.#file = file
        this.#profile = profile
    }

    /**
     * Prepares a circular profile whose parameter is the angle from the outside, as on a torus.
     * @param {import('./generated-step-faces.mjs').GeneratedStepFaces} file STEP file under construction.
     * @param {number} major Distance of the circle center from the axis.
     * @param {number} minor Circle radius.
     * @param {number} [phase=0] Angle at which the profile curve starts.
     * @returns {RevolvedPatch} Patch writer.
     */
    static circular(file, major, minor, phase = 0) {
        return new RevolvedPatch(file, {
            point: (angle) => [major + minor * Math.cos(angle + phase), minor * Math.sin(angle + phase)],
            curve: (turn) => {
                const reference = turn([Math.cos(phase), 0, Math.sin(phase)], true)
                const placement = file.placement(turn([major, 0, 0]), turn([0, -1, 0], true), reference)
                return file.add(`CIRCLE('',${placement},${minor.toFixed(9)})`)
            }
        })
    }

    /**
     * Prepares a straight profile whose parameter is the distance from the first point.
     * @param {import('./generated-step-faces.mjs').GeneratedStepFaces} file STEP file under construction.
     * @param {number[]} start Radius and height at parameter 0.
     * @param {number[]} end Radius and height of a second point.
     * @returns {RevolvedPatch} Patch writer.
     */
    static straight(file, start, end) {
        const length = Math.hypot(end[0] - start[0], end[1] - start[1])
        const direction = [(end[0] - start[0]) / length, (end[1] - start[1]) / length]
        return new RevolvedPatch(file, {
            point: (distance) => [start[0] + distance * direction[0], start[1] + distance * direction[1]],
            curve: (turn) => {
                const vector = file.add(`VECTOR('',${file.direction(turn([direction[0], 0, direction[1]], true))},1.)`)
                return file.add(`LINE('',${file.point(turn([start[0], 0, start[1]]))},${vector})`)
            }
        })
    }

    /**
     * Prepares a profile of one clamped cubic spline span whose parameter runs from 0 to 1.
     * @param {import('./generated-step-faces.mjs').GeneratedStepFaces} file STEP file under construction.
     * @param {number[][]} poles Radius and height of the four control points.
     * @returns {RevolvedPatch} Patch writer.
     */
    static cubic(file, poles) {
        return new RevolvedPatch(file, {
            point: (t) => {
                const weights = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3]
                return [0, 1].map((axis) => poles.reduce((sum, pole, index) => sum + weights[index] * pole[axis], 0))
            },
            curve: (turn) => file.cubic(poles.map(([radius, height]) => turn([radius, 0, height])))
        })
    }

    /**
     * Writes the surface of revolution of the profile.
     * @returns {string} Surface reference.
     */
    revolution() {
        const axis = this.#file.add(`AXIS1_PLACEMENT('',${this.#file.point([0, 0, 0])},${this.#file.direction([0, 0, 1])})`)
        return this.#file.add(`SURFACE_OF_REVOLUTION('',${this.#profile.curve((point) => point)},${axis})`)
    }

    /**
     * Evaluates the surface.
     * @param {number} u Angle around the axis.
     * @param {number} v Profile parameter.
     * @returns {number[]} XYZ position.
     */
    point(u, v) {
        const [radius, height] = this.#profile.point(v)
        return [radius * Math.cos(u), radius * Math.sin(u), height]
    }

    /**
     * Writes an edge around the axis.
     * @param {number} v Profile parameter of the parallel.
     * @param {number} [from=0] First angle.
     * @param {number} [to=TAU] Last angle, one turn later for a full circle.
     * @returns {DirectedEdge} Edge from the first to the last angle.
     */
    parallel(v, from = 0, to = TAU) {
        const [radius, height] = this.#profile.point(v)
        const isClosed = Math.abs(to - from) > TAU - 1e-9
        const start = this.point(from, v)
        const edge = this.#file.arc([0, 0, height], radius, start, isClosed ? start : this.point(to, v), {
            axis: [0, 0, to > from ? 1 : -1],
            reference: [Math.cos(from), Math.sin(from), 0]
        })
        return edge
    }

    /**
     * Writes an edge along the profile.
     * @param {number} u Angle of the meridian.
     * @param {number} from First profile parameter.
     * @param {number} to Last profile parameter.
     * @param {boolean} [isClosed=false] Whether the edge is the whole closed profile.
     * @returns {DirectedEdge} Edge from the first to the last parameter.
     */
    meridian(u, from, to, isClosed = false) {
        const [cosine, sine] = [Math.cos(u), Math.sin(u)]
        const curve = this.#profile.curve(([x, y, z]) => [x * cosine - y * sine, x * sine + y * cosine, z])
        const [low, high] = [Math.min(from, to), Math.max(from, to)]
        const start = this.point(u, low)
        const [edge] = this.#file.edge(curve, start, isClosed ? start : this.point(u, high))
        return [edge, to > from]
    }

    /**
     * Measures the part of the surface between two parallels and two meridians.
     * @param {number[]} us First and last angle.
     * @param {number[]} vs First and last profile parameter.
     * @returns {{area: number, vector: number[], parallels: number[], meridian: number}} Area, integral of the surface normal over
     *     it, lengths of the first and the last parallel and length of a meridian.
     */
    measure([firstU, lastU], [firstV, lastV]) {
        const angle = lastU - firstU
        const [cosine, sine] = [Math.sin(lastU) - Math.sin(firstU), Math.cos(firstU) - Math.cos(lastU)]
        let [area, outward, upward, meridian] = [0, 0, 0, 0]
        let previous = this.#profile.point(firstV)
        for (let step = 1; step <= PROFILE_STEPS; step += 1) {
            const next = this.#profile.point(firstV + ((lastV - firstV) * step) / PROFILE_STEPS)
            const [across, along] = [next[0] - previous[0], next[1] - previous[1]]
            const radius = 0.5 * (previous[0] + next[0])
            const length = Math.hypot(across, along)
            area += angle * radius * length
            outward += radius * along
            upward -= angle * radius * across
            meridian += length
            previous = next
        }
        const parallels = [firstV, lastV].map((v) => angle * this.#profile.point(v)[0])
        return { area, vector: [cosine * outward, sine * outward, upward], parallels, meridian }
    }

    /**
     * Writes a wire along two parallels and two meridians.
     * @param {number[]} us First and last angle.
     * @param {number[]} vs First and last profile parameter.
     * @returns {DirectedEdge[]} Counterclockwise wire in the UV plane.
     */
    rectangle([firstU, lastU], [firstV, lastV]) {
        return [
            this.parallel(firstV, firstU, lastU),
            this.meridian(lastU, firstV, lastV),
            this.parallel(lastV, lastU, firstU),
            this.meridian(firstU, lastV, firstV)
        ]
    }
}
