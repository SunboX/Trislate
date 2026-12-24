import { GeneratedStepFaces } from './generated-step-faces.mjs'

const TAU = 2 * Math.PI
const WIDTH = 6
const HEIGHT = 4
const CENTER = [3, 3]

/** Rational quadratic poles of a circle with the radius 1, and their weights. */
const CIRCLE_POLES = [
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [-1, -1],
    [0, -1],
    [1, -1],
    [1, 0]
].map((pole, index) => ({ pole, weight: index % 2 ? Math.SQRT1_2 : 1 }))

/**
 * Notation of a circle in the file. It does not change the shape.
 * @typedef {object} CircleNotation
 * @property {number} [count=1] Number of arcs.
 * @property {number} [zero=0] Angle at which the parameter of the circle starts.
 * @property {1|-1} [direction=1] Direction of the arcs.
 */

/**
 * Circle around the axis of the hole.
 * @typedef {CircleNotation & {radius: number, height: number, start?: number}} Ring Radius, height above the lower side of the block, and
 *     angle of the first vertex.
 */

/**
 * Notation of the face between two rings. Its shape is a cylinder or a cone.
 * @typedef {object} Wall
 * @property {'native'|'extruded'|'turned'|'spline'} [kind='native'] Kind of surface. Only a cylinder can be extruded.
 * @property {number} [seam=0] Angle at which the surface starts.
 * @property {1|-1} [up=1] Direction of its straight lines.
 * @property {1|-1} [direction=1] Direction of an extruded circle, or of the axis of a turned line.
 */

/**
 * Notation of a face on the ball.
 * @typedef {object} BallFace
 * @property {number[]|{ring: number}|{cut: number}} pole Direction from the center to a pole. The pole can also be the point of the last
 *     ring or of the cut at an angle.
 * @property {number} [turn=0] Angle by which the seam is turned around this direction.
 */

/**
 * Ball that closes a hole or a stud.
 * @typedef {object} Ball
 * @property {number} [radius] Radius, by default that of the last ring.
 * @property {boolean} [isDeep=false] Whether the center is in front of the last ring, so that more than a half ball remains.
 * @property {BallFace[]} faces One face, or two halves with a cut through the first vertex of the last ring.
 * @property {CircleNotation} [cut={}] Notation of this cut. Its angles start at the first vertex of the ring and grow toward the tip.
 */

/**
 * Block with a hole, or with a stud when its rings lie above the block.
 * @typedef {object} DrilledBlock
 * @property {Ring[]} rings Circles from the upper side of the block to the end of the hole.
 * @property {Wall[]} walls Faces between neighboring rings.
 * @property {Ball|null} [ball=null] Ball at the end. Without it, a plane closes the hole unless the hole leads through the block.
 * @property {string[]} [order] Curved faces in the order of the file: `wall 0`, `wall 1`, `ball 0`, `ball 1`. The planes come first.
 */

/** Writes blocks with a round hole or stud and knows their exact size. */
export class DrilledBlocks {
    /**
     * Builds a block.
     * @param {DrilledBlock} block Shape and notation.
     * @returns {{bytes: Uint8Array, area: number, volume: number}} STEP file with the size of the solid.
     */
    static build({ rings, walls, ball = null, order = null }) {
        const file = new GeneratedStepFaces()
        const last = rings.at(-1)
        const side = last.height > HEIGHT ? 1 : -1
        const isThrough = last.height === 0
        const wires = rings.map((ring) => {
            const frame = { center: [...CENTER, ring.height], x: [1, 0, 0], y: [0, 1, 0], radius: ring.radius }
            return DrilledBlocks.#writeArcs(file, frame, ring.start ?? 0, TAU, ring)
        })
        DrilledBlocks.#writePlanes(file, wires[0](-1), isThrough ? wires.at(-1)(1) : null)

        /** @type {Map<string, () => void>} Writers of the curved faces. */
        const faces = new Map()
        for (const [index, wall] of walls.entries()) {
            faces.set(`wall ${index}`, () => {
                const { surface, isOutwards } = DrilledBlocks.#writeWall(file, rings[index], rings[index + 1], wall)
                file.face(surface, [wires[index](1), wires[index + 1](-1)], { sameSense: isOutwards === side > 0 })
            })
        }
        if (ball) {
            DrilledBlocks.#addBall(file, faces, ball, last, wires.at(-1)(1), side)
        } else if (!isThrough) {
            const placement = file.placement([...CENTER, last.height])
            file.face(file.plane(placement), [wires.at(-1)(1)])
        }
        for (const name of order ?? faces.keys()) {
            faces.get(name)()
        }
        return { bytes: file.bytes(), ...DrilledBlocks.#measure(rings, ball, side, isThrough) }
    }

    /**
     * Writes evenly divided arcs of a circle.
     * @param {GeneratedStepFaces} file File to extend.
     * @param {{center: number[], x: number[], y: number[], radius: number}} frame Circle with the directions at its first quarter turn.
     * @param {number} first Angle of the first vertex.
     * @param {number} sweep Angle of all arcs together, or a full turn.
     * @param {CircleNotation} notation Notation of the circle.
     * @returns {(direction: 1|-1) => GeneratedStepFaces.DirectedEdge[]} Wire along growing angles or back.
     */
    static #writeArcs(file, { center, x, y, radius }, first, sweep, { count = 1, zero = 0, direction = 1 }) {
        /** @type {(angle: number, size: number) => number[]} Leads from the center into the direction of an angle. */
        const reach = (angle, size) => x.map((value, axis) => size * (Math.cos(angle) * value + Math.sin(angle) * y[axis]))
        /** @type {(index: number) => number[]} Vertex behind a number of arcs. */
        const vertex = (index) => {
            const angle = first + (sweep === TAU ? index % count : index) * (sweep / count)
            return reach(angle, radius).map((value, axis) => center[axis] + value)
        }
        const axis = DrilledBlocks.#cross(x, y).map((value) => value * direction)
        const edges = Array.from({ length: count }, (unused, index) => {
            const ends = [vertex(index), vertex(index + 1)]
            const [start, end] = direction > 0 ? ends : ends.toReversed()
            return file.arc(center, radius, start, end, { axis, reference: reach(zero, 1) })[0]
        })
        return (along) => (along > 0 ? edges : edges.toReversed()).map((edge) => [edge, along === direction])
    }

    /**
     * Writes the six sides of the block.
     * @param {GeneratedStepFaces} file File to extend.
     * @param {GeneratedStepFaces.DirectedEdge[]} upper Wire of the hole on the upper side.
     * @param {GeneratedStepFaces.DirectedEdge[]|null} lower Wire on the lower side when the hole leads through the block.
     * @returns {void}
     */
    static #writePlanes(file, upper, lower) {
        const corners = [
            [0, 0],
            [WIDTH, 0],
            [WIDTH, WIDTH],
            [0, WIDTH]
        ]
        const levels = [0, HEIGHT].map((height) =>
            corners.map((corner, index) => file.line([...corner, height], [...corners[(index + 1) % 4], height]))
        )
        const posts = corners.map((corner) => file.line([...corner, 0], [...corner, HEIGHT]))
        const [below, above] = levels
        file.face(file.plane(file.placement([0, 0, HEIGHT])), [above, upper])
        file.face(file.plane(file.placement([0, 0, 0], [0, 0, -1])), [GeneratedStepFaces.reverse(below), ...(lower ? [lower] : [])])
        corners.forEach(([x, y], index) => {
            const next = corners[(index + 1) % 4]
            const along = [Math.sign(next[0] - x), Math.sign(next[1] - y), 0]
            const back = GeneratedStepFaces.reverse([posts[index], above[index]])
            const plane = file.plane(file.placement([x, y, 0], [along[1], -along[0], 0], along))
            file.face(plane, [[below[index], posts[(index + 1) % 4], ...back]])
        })
    }

    /**
     * Writes the surface between two rings.
     * @param {GeneratedStepFaces} file File to extend.
     * @param {Ring} first One ring.
     * @param {Ring} second Other ring.
     * @param {Wall} wall Notation of the surface.
     * @returns {{surface: string, isOutwards: boolean}} Surface, and whether its normal leads away from the axis.
     */
    static #writeWall(file, first, second, { kind = 'native', seam = 0, up = 1, direction = 1 }) {
        const [low, high] = first.height < second.height ? [first, second] : [second, first]
        const [start, end] = up > 0 ? [low, high] : [high, low]
        const x = [Math.cos(seam), Math.sin(seam), 0]
        if (kind === 'spline') {
            const rows = CIRCLE_POLES.map(({ pole: [u, v] }) =>
                [start, end].map(({ radius, height }) =>
                    file.point([CENTER[0] + radius * (u * x[0] - v * x[1]), CENTER[1] + radius * (u * x[1] + v * x[0]), height])
                )
            )
            const weights = CIRCLE_POLES.map(({ weight }) => `(${weight.toFixed(15)},${weight.toFixed(15)})`)
            const surface =
                `(BOUNDED_SURFACE()B_SPLINE_SURFACE(2,1,(${rows.map((row) => `(${row})`)}),.UNSPECIFIED.,.T.,.F.,.F.)` +
                'B_SPLINE_SURFACE_WITH_KNOTS((3,2,2,2,3),(2,2),(0.,0.25,0.5,0.75,1.),(0.,1.),.UNSPECIFIED.)' +
                `GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_SURFACE((${weights}))REPRESENTATION_ITEM('')SURFACE())`
            return { surface: file.add(surface), isOutwards: up > 0 }
        }
        const rise = high.radius - low.radius
        if (kind === 'native') {
            // A cone always widens along its axis.
            const axis = [0, 0, rise ? Math.sign(rise) : up]
            const placement = file.placement([...CENTER, low.height], axis, x)
            const slope = Math.atan(Math.abs(rise) / (high.height - low.height))
            const surface = rise
                ? `CONICAL_SURFACE('',${placement},${low.radius},${slope})`
                : `CYLINDRICAL_SURFACE('',${placement},${low.radius})`
            return { surface: file.add(surface), isOutwards: true }
        }
        /** @type {(vector: number[]) => string} Writes a vector of length 1. */
        const writeVector = (vector) => file.add(`VECTOR('',${file.direction(DrilledBlocks.#normalize(vector))},1.)`)
        if (kind === 'extruded') {
            const placement = file.placement([...CENTER, start.height], [0, 0, direction], x)
            const circle = file.add(`CIRCLE('',${placement},${low.radius})`)
            const surface = `SURFACE_OF_LINEAR_EXTRUSION('',${circle},${writeVector([0, 0, up])})`
            return { surface: file.add(surface), isOutwards: direction === up }
        }
        const origin = file.point([CENTER[0] + start.radius * x[0], CENTER[1] + start.radius * x[1], start.height])
        const widening = end.radius - start.radius
        const vector = writeVector([widening * x[0], widening * x[1], end.height - start.height])
        const axis = file.add(`AXIS1_PLACEMENT('',${file.point([...CENTER, 0])},${file.direction([0, 0, direction])})`)
        const line = file.add(`LINE('',${origin},${vector})`)
        return { surface: file.add(`SURFACE_OF_REVOLUTION('',${line},${axis})`), isOutwards: direction === up }
    }

    /**
     * Adds the faces of the ball at the end.
     * @param {GeneratedStepFaces} file File to extend.
     * @param {Map<string, () => void>} faces Writers of the curved faces. This function adds one per face of the ball.
     * @param {Ball} ball Ball to write.
     * @param {Ring} ring Last ring.
     * @param {GeneratedStepFaces.DirectedEdge[]} wire Edges of this ring along growing angles.
     * @param {1|-1} side Direction from the ring to the tip.
     * @returns {void}
     */
    static #addBall(file, faces, ball, ring, wire, side) {
        const { radius, offset } = DrilledBlocks.#placeBall(ball, ring)
        const { start = 0 } = ring
        const center = [...CENTER, ring.height - side * offset]
        // The cut runs from the first vertex of the ring over the tip to the opposite one.
        const frame = { center, x: [Math.cos(start), Math.sin(start), 0], y: [0, 0, side], radius }
        const first = Math.atan2(offset, ring.radius)
        const cut = ball.faces.length === 2 ? DrilledBlocks.#writeArcs(file, frame, first, Math.PI - 2 * first, ball.cut ?? {}) : null
        const half = wire.length / ball.faces.length
        for (const [index, { pole, turn = 0 }] of ball.faces.entries()) {
            let axis = pole
            if (pole.ring !== undefined) {
                axis = [ring.radius * Math.cos(pole.ring), ring.radius * Math.sin(pole.ring), side * offset]
            } else if (pole.cut !== undefined) {
                axis = frame.x.map((value, component) => Math.cos(pole.cut) * value + Math.sin(pole.cut) * frame.y[component])
            }
            axis = DrilledBlocks.#normalize(axis)
            const across = DrilledBlocks.#normalize(DrilledBlocks.#cross(axis, Math.abs(axis[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1]))
            const upwards = DrilledBlocks.#cross(axis, across)
            const reference = across.map((value, component) => Math.cos(turn) * value + Math.sin(turn) * upwards[component])
            const edges = [...wire.slice(index * half, (index + 1) * half), ...(cut ? cut(index === 0 ? -1 : 1) : [])]
            faces.set(`ball ${index}`, () => {
                const surface = file.add(`SPHERICAL_SURFACE('',${file.placement(center, axis, reference)},${radius})`)
                file.face(surface, [edges], { sameSense: side > 0 })
            })
        }
    }

    /**
     * Resolves the place of the ball.
     * @param {Ball} ball Ball at the end.
     * @param {Ring} ring Last ring.
     * @returns {{radius: number, offset: number}} Radius, and distance from the center to the plane of the ring. It is negative when more
     *     than a half ball is behind the ring.
     */
    static #placeBall({ radius, isDeep = false }, ring) {
        const size = radius ?? ring.radius
        return { radius: size, offset: Math.sqrt(size * size - ring.radius * ring.radius) * (isDeep ? -1 : 1) }
    }

    /**
     * Measures the solid.
     * @param {Ring[]} rings Rings of the hole.
     * @param {Ball|null} ball Ball at the end.
     * @param {1|-1} side Whether the shape stands on the block (1) or leads into it (-1).
     * @param {boolean} isThrough Whether the hole leads through the block.
     * @returns {{area: number, volume: number}} Area of all faces, and space inside.
     */
    static #measure(rings, ball, side, isThrough) {
        const last = rings.at(-1)
        let area = 2 * WIDTH * WIDTH + 4 * WIDTH * HEIGHT - Math.PI * rings[0].radius ** 2
        let volume = 0
        for (const [index, { radius, height }] of rings.slice(0, -1).entries()) {
            const next = rings[index + 1]
            const distance = Math.abs(next.height - height)
            area += Math.PI * (radius + next.radius) * Math.hypot(next.radius - radius, distance)
            volume += (Math.PI * distance * (radius ** 2 + radius * next.radius + next.radius ** 2)) / 3
        }
        if (ball) {
            const { radius, offset } = DrilledBlocks.#placeBall(ball, last)
            const depth = radius - offset
            area += TAU * radius * depth
            volume += (Math.PI * depth * depth * (3 * radius - depth)) / 3
        } else {
            area += (isThrough ? -1 : 1) * Math.PI * last.radius ** 2
        }
        return { area, volume: WIDTH * WIDTH * HEIGHT + side * volume }
    }

    /**
     * Computes the cross product.
     * @param {number[]} first First vector.
     * @param {number[]} second Second vector.
     * @returns {number[]} Vector across both.
     */
    static #cross(first, second) {
        return [0, 1, 2].map((axis) => {
            const [next, last] = [(axis + 1) % 3, (axis + 2) % 3]
            return first[next] * second[last] - first[last] * second[next]
        })
    }

    /**
     * Scales a vector to length 1.
     * @param {number[]} vector Vector with any length.
     * @returns {number[]} Unit vector.
     */
    static #normalize(vector) {
        const length = Math.hypot(...vector)
        return vector.map((value) => value / length)
    }
}
