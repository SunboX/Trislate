import { GeneratedStepFaces } from './generated-step-faces.mjs'

const TAU = 2 * Math.PI
const RADIUS = 30
/** Radius of the sphere of a dimple, relative to the radius of its rim. */
const DEPTH = 2

/** Writes a ball with round dimples as a closed shell. Two spheres share the rim of each dimple. */
export class DimpledBall {
    #file = new GeneratedStepFaces()
    #count
    #isWhole
    #sides
    #angle
    /** @type {import('./generated-step-faces.mjs').DirectedEdge[][][]} Rims in the upper and in the lower half, seen from the dimple. */
    #rims = [[], []]

    /**
     * Writes the ball.
     * @param {number} count Number of dimples on an even spiral. Those that would cross the equator of a divided ball are missing.
     * @param {{isWhole?: boolean, sides?: number}} [form={}] Whether the ball is a single face instead of two halves, and the number
     *     of arcs around a dimple.
     * @returns {{bytes: Uint8Array, area: number, volume: number, faces: number}} STEP file, area of all faces, volume of the ball and
     *     number of faces.
     */
    static build(count, { isWhole = false, sides = 1 } = {}) {
        const ball = new DimpledBall(count, isWhole, sides)
        const dimples = ball.#rims.flat().length
        const rim = RADIUS * Math.sin(ball.#angle)
        const [outside, inside] = [RADIUS, DEPTH * rim].map((radius) => {
            const height = radius - Math.sqrt(radius ** 2 - rim ** 2)
            return { area: TAU * radius * height, volume: (Math.PI * height ** 2 * (3 * radius - height)) / 3 }
        })
        return {
            bytes: ball.#file.bytes(),
            area: 2 * TAU * RADIUS ** 2 + dimples * (inside.area - outside.area),
            volume: (2 * TAU * RADIUS ** 3) / 3 - dimples * (inside.volume + outside.volume),
            faces: dimples + (isWhole ? 1 : 2)
        }
    }

    /**
     * Writes all faces.
     * @param {number} count Number of places for dimples.
     * @param {boolean} isWhole Whether the ball is a single face.
     * @param {number} sides Number of arcs around a dimple.
     */
    constructor(count, isWhole, sides) {
        this.#count = count
        this.#isWhole = isWhole
        this.#sides = sides
        this.#angle = 0.38 * Math.sqrt((2 * TAU) / count)
        for (let index = 0; index < count; index += 1) {
            this.#cutDimple(index)
        }
        this.#coverBall()
    }

    /**
     * Writes a dimple.
     * @param {number} index Position on the spiral.
     * @returns {void}
     */
    #cutDimple(index) {
        const height = 1 - (2 * index + 1) / this.#count
        if (!this.#isWhole && Math.abs(height) < Math.sin(1.2 * this.#angle)) {
            return
        }
        const turn = index * Math.PI * (3 - Math.sqrt(5))
        const distance = Math.sqrt(1 - height ** 2)
        const axis = [distance * Math.cos(turn), distance * Math.sin(turn), height]
        const reference = [-Math.sin(turn), Math.cos(turn), 0]
        const side = [0, 1, 2].map((k) => axis[(k + 1) % 3] * reference[(k + 2) % 3] - axis[(k + 2) % 3] * reference[(k + 1) % 3])
        const [rim, level] = [RADIUS * Math.sin(this.#angle), RADIUS * Math.cos(this.#angle)]
        const center = axis.map((value) => value * level)
        const corners = Array.from({ length: this.#sides }, (_, corner) => {
            const angle = (TAU * corner) / this.#sides
            return center.map((value, k) => value + rim * (Math.cos(angle) * reference[k] + Math.sin(angle) * side[k]))
        })
        const wire = corners.map((start, corner) =>
            this.#file.arc(center, rim, start, corners[(corner + 1) % this.#sides], { axis, reference })
        )
        const origin = axis.map((value) => value * (level + rim * Math.sqrt(DEPTH ** 2 - 1)))
        this.#file.face(this.#sphere(DEPTH * rim, this.#file.placement(origin, axis, reference)), [wire], { sameSense: false })
        this.#rims[height > 0 ? 0 : 1].push(wire)
    }

    /**
     * Writes the ball around the dimples.
     * @returns {void}
     */
    #coverBall() {
        const holes = this.#rims.map((rims) => rims.map((wire) => GeneratedStepFaces.reverse(wire)))
        if (this.#isWhole) {
            this.#file.face(this.#sphere(RADIUS), holes.flat())
            return
        }
        const [start, end] = [RADIUS, -RADIUS].map((x) => [x, 0, 0])
        const equator = [this.#file.arc([0, 0, 0], RADIUS, start, end), this.#file.arc([0, 0, 0], RADIUS, end, start)]
        this.#file.face(this.#sphere(RADIUS), [equator, ...holes[0]])
        this.#file.face(this.#sphere(RADIUS), [GeneratedStepFaces.reverse(equator), ...holes[1]])
    }

    /**
     * Writes a sphere.
     * @param {number} radius Radius.
     * @param {string} [placement] Placement reference.
     * @returns {string} Surface reference.
     */
    #sphere(radius, placement = this.#file.placement()) {
        return this.#file.add(`SPHERICAL_SURFACE('',${placement},${Number.isInteger(radius) ? `${radius}.` : radius})`)
    }
}
