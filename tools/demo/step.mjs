import { BoxDocument } from '../../test/helpers/box.mjs'

/**
 * Locates a point on a pitch circle in the sketch plane.
 * @param {number} radius Distance to the axis in millimetres.
 * @param {number} turns Rotation about Z in revolutions.
 * @returns {number[]} XY coordinates in millimetres.
 */
function radial(radius, turns) {
    const angle = 2 * Math.PI * turns
    return [radius * Math.cos(angle), radius * Math.sin(angle)].map((value) => Number(value.toFixed(7)))
}

/**
 * Draws a counterclockwise polygon with no duplicated closing vertex.
 * @param {number} sides Number of sides.
 * @param {number} radius Circumradius in millimetres.
 * @param {number[]} [center=[0,0]] XY centre in millimetres.
 * @returns {number[][]} Ordered XY vertices.
 */
function polygon(sides, radius, center = [0, 0]) {
    return Array.from({ length: sides }, (_, i) => radial(radius, i / sides).map((value, axis) => value + center[axis]))
}

/**
 * Distributes identical instances around a common axis, each with its local X pointing outwards.
 * @param {number} count Number of occurrences.
 * @param {number} radius Offset from the axis in millimetres.
 * @param {number} z Base elevation in millimetres.
 * @param {number} [offset=0] Starting angle in turns.
 * @returns {number[][]} Placement rows with X, Y, Z and rotation in turns.
 */
function circularArray(count, radius, z, offset = 0) {
    return Array.from({ length: count }, (_, i) => {
        const turn = offset + i / count
        return [...radial(radius, turn), z, turn]
    })
}

/** Builds coloured, instanced faceted solids in a single millimetre STEP assembly. */
class Assembly extends BoxDocument {
    #context = this.context()
    #origin = this.frame([0, 0, 0])
    #members = []

    /**
     * Encodes an oriented planar face using shared point references on adjacent walls and caps.
     * @param {string[][]} loops Outer boundary and hole references, wound in opposite directions.
     * @param {number[]} start Point on the plane in millimetres.
     * @param {number[]} normal Outward-facing plane normal.
     * @param {number[]} tangent In-plane direction perpendicular to the normal.
     * @returns {string} Face reference in this document.
     */
    #face(loops, start, normal, tangent) {
        const bounds = loops.map((points, index) => {
            const loop = this.add(`POLY_LOOP('',(${points.join(',')}))`)
            return this.add(`${index === 0 ? 'FACE_OUTER_BOUND' : 'FACE_BOUND'}('',${loop},.T.)`)
        })
        const surface = this.add(`PLANE('',${this.frame(start, normal, tangent)})`)
        return this.add(`FACE_SURFACE('',(${bounds.join(',')}),${surface},.T.)`)
    }

    /**
     * Gives every surface of a solid the same double-sided fill.
     * @param {string} solid Faceted body reference.
     * @param {number} color Packed 24-bit sRGB.
     * @returns {void}
     */
    #paint(solid, color) {
        const channels = [16, 8, 0].map((shift) => (((color >> shift) & 255) / 255).toFixed(6))
        const rgb = this.add(`COLOUR_RGB('',${channels.join(',')})`)
        const paint = this.add(`FILL_AREA_STYLE_COLOUR('',${rgb})`)
        const fill = this.add(`FILL_AREA_STYLE('',(${paint}))`)
        const surface = this.add(`SURFACE_STYLE_FILL_AREA(${fill})`)
        const side = this.add(`SURFACE_SIDE_STYLE('',(${surface}))`)
        const usage = this.add(`SURFACE_STYLE_USAGE(.BOTH.,${side})`)
        const assignment = this.add(`PRESENTATION_STYLE_ASSIGNMENT((${usage}))`)
        const style = this.add(`STYLED_ITEM('',(${assignment}),${solid})`)
        this.add(`MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(${style}),${this.#context})`)
    }

    /**
     * Extrudes a sketch parallel to Z and places instances of the shared solid in the assembly.
     * @param {string} name Display name of the shared part.
     * @param {number} color Packed 24-bit sRGB.
     * @param {number} height Distance between caps along Z in millimetres.
     * @param {number[][]} outline Counterclockwise XY outline in millimetres.
     * @param {number[][][]} holes Counterclockwise internal profiles, reversed during construction.
     * @param {number[][]} placements XYZ origins in millimetres with optional rotation about Z in turns.
     * @param {number} [slope=0] Rise in local Z per millimetre along Y on both caps.
     * @returns {void}
     */
    part(name, color, height, outline, holes, placements, slope = 0) {
        const lower = []
        const upper = []
        const faces = []
        for (const ring of [outline, ...holes.map((hole) => hole.toReversed())]) {
            const base = ring.map(([x, y]) => this.point([x, y, y * slope]))
            const top = ring.map(([x, y]) => this.point([x, y, y * slope + height]))
            lower.push(base.toReversed())
            upper.push(top)
            for (const [i, [x, y]] of ring.entries()) {
                const next = (i + 1) % ring.length
                const [u, v] = ring[next]
                // Material is to the left on all rings, including the clockwise inner wires.
                const wall = [base[i], base[next], top[next], top[i]]
                faces.push(this.#face([wall], [x, y, y * slope], [v - y, x - u, 0], [0, 0, 1]))
            }
        }
        faces.push(this.#face(lower, [0, 0, 0], [0, slope, -1], [1, 0, 0]))
        faces.push(this.#face(upper, [0, 0, height], [0, -slope, 1], [1, 0, 0]))
        const shell = this.add(`CLOSED_SHELL('',(${faces.join(',')}))`)
        const body = this.add(`FACETED_BREP('',${shell})`)
        this.#paint(body, color)
        const shape = this.add(`FACETED_BREP_SHAPE_REPRESENTATION('',(${body},${this.#origin}),${this.#context})`)
        const product = this.product(name, shape)
        for (const [x, y, z, turns = 0] of placements) {
            const frame = this.frame([x, y, z], [0, 0, 1], [...radial(1, turns), 0])
            this.#members.push({ name, shape, product, frame })
        }
    }

    /**
     * Appends the root product and all occurrence transforms, then serializes the finished assembly once.
     * @param {string} name Root product and gallery label.
     * @param {string} file Lowercase STEP filename.
     * @returns {{name: string, file: string, data: string}} Gallery entry with a complete Part 21 document.
     */
    finish(name, file) {
        const frames = this.#members.map((member) => member.frame)
        const parent = this.add(`SHAPE_REPRESENTATION('',(${this.#origin},${frames.join(',')}),${this.#context})`)
        const root = this.product(name, parent)
        for (const [i, member] of this.#members.entries()) {
            const usage = this.add(`NEXT_ASSEMBLY_USAGE_OCCURRENCE('${i}','${member.name}','',${root},${member.product},$)`)
            const occurrence = this.add(`PRODUCT_DEFINITION_SHAPE('','',${usage})`)
            const transform = this.add(`ITEM_DEFINED_TRANSFORMATION('','',${member.frame},${this.#origin})`)
            const relation = this.add(
                `(REPRESENTATION_RELATIONSHIP('','',${parent},${member.shape})` +
                    `REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(${transform})SHAPE_REPRESENTATION_RELATIONSHIP())`
            )
            this.add(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(${relation},${occurrence})`)
        }
        return { name, file, data: new TextDecoder().decode(this.bytes()) }
    }
}

/**
 * Sketches straight-sided teeth with clearance between the tip and the mating root.
 * @param {number} count Tooth count. At module 2 mm the pitch radius in millimetres equals this count.
 * @param {boolean} [internal=false] Set for the inside profile of a ring gear.
 * @returns {number[][]} Counterclockwise tooth profile, centred on a tooth at zero angle.
 */
function gear(count, internal = false) {
    const sign = internal ? -1 : 1
    const root = count - sign * 2.25
    const tip = count + sign * 1.8
    return Array.from({ length: count }, (_, tooth) => [
        radial(root, (tooth - 0.34) / count),
        radial(tip, (tooth - 0.115) / count),
        radial(tip, (tooth + 0.115) / count),
        radial(root, (tooth + 0.34) / count)
    ]).flat()
}

/**
 * Models a three-planet reduction stage with a brass carrier and a hollow input shaft.
 * @returns {{name: string, file: string, data: string}} Coloured STEP demonstration assembly.
 */
function planetaryDrive() {
    const drive = new Assembly()
    const sun = 24
    const planet = 24
    const ring = sun + 2 * planet
    const pitch = sun + planet
    // Each inward-facing planet gap follows the sun's tooth phase. The outer mesh also
    // aligns because (sun + ring) is divisible by three and each planet has an even tooth count.
    const planets = circularArray(3, pitch, 8).map(([x, y, z, turn]) => [x, y, z, turn + (turn * sun + 0.5) / planet])
    const socket = polygon(40, 13.5)
    const mounts = polygon(12, 79).map((center) => polygon(12, 2.7, center))
    const carrier = circularArray(3, pitch, 0).flatMap(([x, y, , turn]) =>
        Array.from({ length: 9 }, (_, i) => radial(13, turn + (i - 4) / 24).map((value, axis) => value + [x, y][axis]))
    )
    const pivots = polygon(3, pitch).map((center) => polygon(20, 7.5, center))
    const locks = circularArray(3, 31.5, 7, 1 / 6)
    const holes = polygon(12, 60).map((center) => polygon(12, 2.8, center))
    drive.part('Back plate', 0x243b62, 4, polygon(96, 84), [polygon(40, 15)], [[0, 0, -4]])
    drive.part('Outer race', 0xa2a8b8, 1, polygon(72, 67), [polygon(72, 54), ...holes], [[0, 0, 0]])
    drive.part('Inner race', 0x798496, 1, polygon(72, 52.5), [polygon(40, 15)], [[0, 0, 0]])
    drive.part('Ring gear', 0x2868d5, 26, polygon(96, 84), [gear(ring, true), ...mounts], [[0, 0, 0]])
    drive.part('Outer trim', 0x72aaff, 0.8, polygon(96, 84), [polygon(96, 83)], [[0, 0, 26]])
    drive.part('Mounting bolt', 0x1f2c46, 3.2, polygon(12, 2.5), [polygon(6, 1.4)], circularArray(12, 79, 21.8))
    drive.part('Planet carrier', 0xedb339, 5, carrier, [polygon(40, 15), ...pivots], [[0, 0, 2]])
    drive.part('Lock screw', 0xd4dae5, 2.2, polygon(18, 3.5), [polygon(6, 1.7)], locks)
    drive.part('Sun gear', 0xf3b736, 23, gear(sun), [socket], [[0, 0, 8]])
    drive.part('Drive collar', 0xffd379, 1.4, polygon(40, 18.5), [socket], [[0, 0, 31]])
    drive.part('Planet gear', 0xd6dce5, 20, gear(planet), [polygon(32, 7.7)], planets)
    drive.part('Planet pin', 0x4a5365, 25, polygon(20, 7.45), [], circularArray(3, pitch, 2))
    drive.part('Bearing seat', 0x566175, 1.2, polygon(36, 13.8), [polygon(32, 7.7)], circularArray(3, pitch, 28))
    drive.part('Bearing', 0x9ca6b7, 1.4, polygon(36, 12.5), [polygon(32, 7.7)], circularArray(3, pitch, 29.2))
    drive.part('Pin cap', 0xe7ebf3, 5.9, polygon(32, 7.45), [polygon(6, 4)], circularArray(3, pitch, 27))
    return drive.finish('Planetary drive', 'planetary-drive.step')
}

/**
 * Builds a rotor with pitched, swept blades, a contrasting shroud and concentric hub.
 * @returns {{name: string, file: string, data: string}} Coloured STEP demonstration assembly.
 */
function turbofanRotor() {
    const rotor = new Assembly()
    const blades = 14
    const radii = [14, 19, 24, 30, 36, 42, 48, 52]
    // Sweep back towards the tip while leaving a narrow gap between adjacent blades.
    const sweep = radii.map((radius) => 0.05 * ((radius - 14) / 38) ** 2)
    const edge = radii.map((radius, i) => radial(radius, sweep[i] - 0.42 / blades))
    const leading = radii.map((radius, i) => radial(radius, sweep[i] - 0.35 / blades))
    const trailing = radii.map((radius, i) => radial(radius, sweep[i] + 0.42 / blades))
    // Terminate the root against a flat of the hub and share a boundary with the metal edge.
    for (const profile of [edge, leading, trailing]) {
        profile[0][0] = 14 * Math.cos(Math.PI / blades)
    }
    const blade = [...leading, ...trailing.reverse()]
    const strip = [...edge, ...leading.reverse()]
    const placements = circularArray(blades, 0, 4)
    rotor.part('Shroud', 0x303957, 20, polygon(84, 59), [polygon(84, 53)], [[0, 0, -10]])
    rotor.part('Intake rim', 0xbecde0, 1.3, polygon(84, 59), [polygon(84, 53)], [[0, 0, 10]])
    rotor.part('Inlet trim', 0xff682e, 0.8, polygon(84, 56.8), [polygon(84, 55.2)], [[0, 0, 11.3]])
    rotor.part('Swept blade', 0x239dbf, 2.5, blade, [], placements, -0.54)
    rotor.part('Leading edge', 0xbcd8ed, 2.5, strip, [], placements, -0.54)
    rotor.part('Hub', 0x27314b, 17, polygon(blades, 14), [polygon(24, 5)], [[0, 0, -8, 0.5 / blades]])
    rotor.part('Hub flange', 0xfb6a2a, 2.2, polygon(56, 16), [polygon(24, 5)], [[0, 0, 9]])
    rotor.part('Fastener', 0x2a3049, 1.3, polygon(6, 1.4), [], circularArray(7, 13, 11.2))
    rotor.part('Axle sleeve', 0xc4d8ed, 4.6, polygon(42, 10), [polygon(24, 5)], [[0, 0, 11.2]])
    rotor.part('Axle', 0x29354a, 19, polygon(24, 4.9), [polygon(6, 2.6)], [[0, 0, -2]])
    return rotor.finish('Turbofan rotor', 'turbofan-rotor.step')
}

/**
 * Creates the gallery's original STEP models from deterministic sketches in millimetres.
 * @returns {{name: string, file: string, data: string}[]} Standalone exchange files with the front along +Z.
 */
export function stepModels() {
    return [planetaryDrive(), turbofanRotor()]
}
