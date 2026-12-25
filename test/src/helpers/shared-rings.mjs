import assert from 'node:assert/strict'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { GeneratedStepFaces } from './generated-step-faces.mjs'
import { MeshMeasures } from './mesh-measures.mjs'
import { WireCombinations } from './wire-combinations.mjs'

const TAU = 2 * Math.PI
const SPANS = 48
const SLICES = 360
const WALL_HEIGHT = 0.9
/** Units of a result, in millimetres. */
const UNITS = { millimeter: 1, inch: 25.4, meter: 1000 }

/**
 * @typedef {import('./generated-step-faces.mjs').DirectedEdge} DirectedEdge
 */

/**
 * A closed ring of edges around the axis.
 * @typedef {object} Ring
 * @property {number} [arcs=1] Number of its edges.
 * @property {number} [start=0] Angle of its first vertex.
 * @property {number} [zero] Angle at which the parameters of its circles start. Every circle starts at its first vertex by default.
 * @property {number} [wave] Share of the height by which a ring of spline edges rises and falls. Without it, the edges are circles.
 * @property {number} [curve] Angle from the first vertex to the start of one periodic spline on which all edges lie. Every edge has a
 *     curve of its own by default.
 * @property {number} [knot=0] First knot of this periodic spline.
 * @property {number} [spans=48] Number of its spans. With 120 of them, a ring in one plane differs from a circle by less than 0.0000001.
 */

/**
 * Points of a line around the axis.
 * @typedef {object} RingShape
 * @property {(angle: number) => number} elevate Finds the profile parameter of the point at an angle.
 * @property {(angle: number) => number[]} place Finds the XYZ position of this point.
 */

/**
 * Two faces with a common ring.
 * @typedef {object} SharedRing
 * @property {Uint8Array} bytes STEP file.
 * @property {number} area Area of both faces.
 * @property {number} border Length of the edges that belong to one face only.
 * @property {number[]} vector Integral of the face normals over both faces.
 */

/**
 * A surface that continues a body behind a ring.
 * @typedef {object} Neighbor
 * @property {string} surface Surface reference.
 * @property {number[][]} profile Radius and height of points from the ring to the other end of the face.
 */

/**
 * Samples a circular profile.
 * @param {number[]} center Radius and height of the center.
 * @param {number} radius Circle radius.
 * @param {number} first First angle.
 * @param {number} last Last angle.
 * @returns {number[][]} Radius and height of the points.
 */
function sampleArc(center, radius, first, last) {
    return Array.from({ length: SLICES + 1 }, (unused, index) => {
        const angle = first + ((last - first) * index) / SLICES
        return [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)]
    })
}

/**
 * Surfaces behind a ring with a radius and a height.
 * @type {Record<string, (file: GeneratedStepFaces, radius: number, height: number) => Neighbor>}
 */
const neighbors = {
    cylinder: (file, radius, height) => ({
        surface: file.add(`CYLINDRICAL_SURFACE('',${file.placement([0, 0, height])},${radius})`),
        profile: [
            [radius, height],
            [radius, height + 1.5]
        ]
    }),
    cone: (file, radius, height) => ({
        surface: file.add(`CONICAL_SURFACE('',${file.placement([0, 0, height])},${radius},0.3)`),
        profile: [
            [radius, height],
            [radius + 1.5 * Math.sin(0.3), height + 1.5 * Math.cos(0.3)]
        ]
    }),
    torus: (file, radius, height) => ({
        surface: file.add(`TOROIDAL_SURFACE('',${file.placement([0, 0, height])},${0.6 * radius},${0.4 * radius})`),
        profile: sampleArc([0.6 * radius, height], 0.4 * radius, 0, 1.1)
    }),
    sphere: (file, radius, height) => {
        const size = radius / Math.cos(0.3)
        const center = height - size * Math.sin(0.3)
        return {
            surface: file.add(`SPHERICAL_SURFACE('',${file.placement([0, 0, center])},${size})`),
            profile: sampleArc([0, center], size, 0.3, 0.9)
        }
    },
    'spline cylinder': (file, radius, height) => {
        // A rational quadratic circle has the corners of the square around it as every second pole.
        const poles = Array.from({ length: 9 }, (unused, index) => {
            const [angle, distance] = [(index * Math.PI) / 4, index % 2 === 0 ? radius : radius * Math.SQRT2]
            const ends = [height, height + 1.5].map((z) => file.point([distance * Math.cos(angle), distance * Math.sin(angle), z]))
            return `(${ends})`
        })
        const weights = poles.map((unused, index) => (index % 2 === 0 ? '(1.,1.)' : `(${Math.SQRT1_2},${Math.SQRT1_2})`))
        return {
            surface: file.add(
                `(BOUNDED_SURFACE()B_SPLINE_SURFACE(2,1,(${poles}),.UNSPECIFIED.,.T.,.F.,.F.)` +
                    'B_SPLINE_SURFACE_WITH_KNOTS((3,2,2,2,3),(2,2),(0.,0.25,0.5,0.75,1.),(0.,1.),.UNSPECIFIED.)' +
                    `GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_SURFACE((${weights}))REPRESENTATION_ITEM('')SURFACE())`
            ),
            profile: [
                [radius, height],
                [radius, height + 1.5]
            ]
        }
    }
}

/**
 * Writes faces that share a closed ring of edges.
 *
 * The seam of a closed surface divides the edges on its border. Both faces must have the same points on the ring, wherever their seams
 * and the ends of the edges lie.
 */
export class SharedRings {
    /**
     * Rings of circles. Their edges end at the seam of every surface, beside it or at other angles in each half.
     * @type {Ring[]}
     */
    static circles = [
        { arcs: 3, start: 2.2 },
        { arcs: 1, start: 1.1 },
        { arcs: 2, start: 0.7, zero: 3 },
        { arcs: 1, start: 0 },
        { arcs: 1, start: 1.1, zero: 0 },
        { arcs: 2, start: 0.7, zero: 0 }
    ]

    /**
     * Rings of spline edges. Some have one periodic spline for all edges. It starts beside the first vertex, and its knots need not begin
     * at zero.
     * @type {Ring[]}
     */
    static splines = [
        { arcs: 2, start: 0.7 },
        { arcs: 3, start: 2.2, wave: 0.18 },
        { arcs: 3, start: 2.2, curve: -0.8 },
        { arcs: 2, start: 0.7, curve: 0.8, knot: 100 },
        { arcs: 1, start: 1.1, wave: 0.18 }
    ]

    /**
     * Imports faces with the default settings and checks that they are complete, look in the right direction and are open at their outer
     * borders only.
     * @param {SharedRing} faces STEP file with its measures.
     * @param {string} name Name of the case.
     * @returns {Promise<void>} Completes after the import.
     */
    static async assertFaces({ bytes, area, border, vector }, name) {
        const result = await ReadStepFile(bytes, null)
        assert.equal(result.success, true, name)
        const mesh = MeshMeasures.ofResult(result)
        const message = `${name}: ${JSON.stringify({ expected: { area, border, vector }, mesh })}`
        assert.ok(Math.abs(mesh.area - area) < 0.02 * area, message)
        // A gap adds its part of the common ring twice.
        assert.ok(Math.abs(mesh.border - border) <= 0.02 * border, message)
        assert.ok(Math.hypot(...mesh.vector.map((value, axis) => value - vector[axis])) < 0.02 * area, message)
        assert.ok(mesh.folded < 1e-3 * area, message)
    }

    /**
     * Imports a body and checks that its faces leave no gap.
     * @param {{bytes: Uint8Array, volume: number, unit?: number}} body STEP file, volume of the body in the unit of the file, and this unit
     *     in millimetres.
     * @param {string} name Name of the case.
     * @param {keyof typeof UNITS} [linearUnit='millimeter'] Unit of the result. All other settings are the default ones.
     * @returns {Promise<void>} Completes after the import.
     */
    static async assertBody({ bytes, volume, unit = 1 }, name, linearUnit = 'millimeter') {
        const result = await ReadStepFile(bytes, { linearUnit })
        assert.equal(result.success, true, name)
        const mesh = MeshMeasures.ofResult(result, UNITS[linearUnit] / unit)
        const message = `${name}: ${JSON.stringify({ volume, mesh })}`
        assert.equal(mesh.borderSides, 0, message)
        assert.ok(Math.abs(mesh.volume - volume) < 0.03 * volume, message)
    }

    /**
     * Lists the surfaces that can continue a body.
     * @returns {string[]} Names of the surfaces.
     */
    static listNeighbors() {
        return Object.keys(neighbors)
    }

    /**
     * Writes two bands of one surface.
     * @param {string} support Name of the surface.
     * @param {Ring} ring Common ring halfway between the outer borders.
     * @param {{isUpperFirst?: boolean, sameSense?: boolean}} [options={}] Whether the file lists the upper band first, and the direction
     *     of both faces against the surface.
     * @returns {SharedRing} Both faces.
     */
    static divide(support, ring, { isUpperFirst = false, sameSense = true } = {}) {
        const file = new GeneratedStepFaces()
        const { patch, surface, range } = WireCombinations.describe(file, support)
        const [low, high] = range
        const shape = SharedRings.#describeShape(patch, range, ring.wave)
        const wire = SharedRings.#writeRing(file, patch, shape, ring, SharedRings.#writePeriodicCurve(file, shape, ring))
        const lower = [[patch.parallel(low, 0, TAU)], GeneratedStepFaces.reverse(wire)]
        const upper = [wire, [patch.parallel(high, TAU, 0)]]
        SharedRings.#writeFaces(file, surface, isUpperFirst ? [upper, lower] : [lower, upper], sameSense)
        return SharedRings.#finish(file, patch, range, sameSense)
    }

    /**
     * Writes a face with a hole and the face that fills this hole.
     * @param {string} support Name of the surface.
     * @param {{angle: number, sides?: number, isWhole?: boolean}} hole Angle of its center, number of its spline edges and whether the
     *     face is the whole closed surface instead of a band. A hole without this number has two parallels and two meridians as its edges.
     * @param {{sameSense?: boolean}} [options={}] Direction of both faces against the surface.
     * @returns {SharedRing} Both faces.
     */
    static fill(support, { angle, sides = 0, isWhole = false }, { sameSense = true } = {}) {
        const file = new GeneratedStepFaces()
        const { patch, surface, range, whole } = WireCombinations.describe(file, support)
        const [low, high] = range
        const [middle, size] = [0.5 * (low + high), 0.2 * (high - low)]
        const hole = sides
            ? patch.ellipse([angle, middle], [0.55, size], sides)
            : patch.rectangle([angle - 0.55, angle + 0.55], [middle - size, middle + size])
        const borders = isWhole ? [] : [[patch.parallel(low, 0, TAU)], [patch.parallel(high, TAU, 0)]]
        SharedRings.#writeFaces(file, surface, [[...borders, GeneratedStepFaces.reverse(hole)], [hole]], sameSense)
        return SharedRings.#finish(file, patch, isWhole ? whole : range, sameSense, isWhole)
    }

    /**
     * Writes a cap over the pole of a sphere or the tip of a cone and the band around it.
     * @param {string} support Name of the surface.
     * @param {Ring} ring Common ring of circles.
     * @param {{angle?: number|null, sameSense?: boolean}} [options={}] Angle of the center of a hole in the cap that a third face fills,
     *     and the direction of all faces against the surface.
     * @returns {SharedRing} All faces.
     */
    static cap(support, ring, { angle = null, sameSense = true } = {}) {
        const file = new GeneratedStepFaces()
        const { patch, surface, cap, whole } = WireCombinations.describe(file, support)
        const [first, last] = cap
        // The pole of a sphere lies above the ring and the tip of a cone below it.
        const isUpper = Boolean(whole)
        const outer = isUpper ? first - 0.3 : last + 1
        const inner = isUpper ? first : last
        const wire = SharedRings.#writeRing(file, patch, SharedRings.#describeShape(patch, [inner, inner]), ring)
        const border = [patch.parallel(outer, 0, TAU)]
        const [upper, lower] = isUpper ? [wire, border] : [border, wire]
        const faces = [[isUpper ? wire : GeneratedStepFaces.reverse(wire)], [lower, GeneratedStepFaces.reverse(upper)]]
        if (angle !== null) {
            const rows = [0.35, 0.75].map((share) => first + share * (last - first))
            const hole = patch.rectangle([angle - 0.55, angle + 0.55], rows)
            faces[0].push(GeneratedStepFaces.reverse(hole))
            faces.push([hole])
        }
        SharedRings.#writeFaces(file, surface, faces, sameSense)
        return SharedRings.#finish(file, patch, isUpper ? [outer, last] : [first, outer], sameSense)
    }

    /**
     * Writes a body from a band, another surface behind the upper border of the band and two flat faces.
     * @param {string} support Name of the surface of the band.
     * @param {string|null} neighbor Name of the other surface. Without it, a flat face closes the band at the ring.
     * @param {Ring} ring Common ring.
     * @param {{isNeighborFirst?: boolean}} [options={}] Whether the file lists the neighbor before the band.
     * @returns {{bytes: Uint8Array, volume: number}} STEP file and volume of the body.
     */
    static join(support, neighbor, ring, { isNeighborFirst = false } = {}) {
        const file = new GeneratedStepFaces()
        const { patch, surface, range } = WireCombinations.describe(file, support)
        const [low, high] = range
        const profile = SharedRings.#sampleProfile(patch, range)
        const foot = [patch.parallel(low, 0, TAU)]
        const shape = SharedRings.#describeShape(patch, [high, high])
        const wire = SharedRings.#writeRing(file, patch, shape, ring, SharedRings.#writePeriodicCurve(file, shape, ring))
        const faces = [[surface, [foot, GeneratedStepFaces.reverse(wire)]]]
        let head = wire
        if (neighbor) {
            const other = neighbors[neighbor](file, ...profile.at(-1))
            const [radius, height] = other.profile.at(-1)
            head = [file.arc([0, 0, height], radius, [radius, 0, height], [radius, 0, height])]
            faces.push([other.surface, [wire, GeneratedStepFaces.reverse(head)]])
            profile.push(...other.profile.slice(1))
        }
        for (const [carrier, wires] of isNeighborFirst ? faces.toReversed() : faces) {
            file.face(carrier, wires)
        }
        SharedRings.#writeEnds(file, profile, foot, head)
        return { bytes: file.bytes(), volume: SharedRings.#measureVolume(profile) }
    }

    /**
     * Writes a body from a band and spline patches that widen it behind its upper border. Each patch has one edge of this border, so its
     * own wire does not run around the axis. Its surface reaches beyond the face on all sides.
     * @param {string} support Name of the surface of the band.
     * @param {Ring} ring Common ring of two or more edges in one plane.
     * @param {{arePatchesFirst?: boolean, unit?: number, accuracy?: number}} [options={}] Whether the file lists the patches before the band,
     *     its unit in millimetres and the accuracy that it states in this unit.
     * @returns {{bytes: Uint8Array, volume: number, unit: number}} STEP file, volume of the body in the unit of the file, and this unit.
     */
    static flare(support, ring, { arePatchesFirst = false, unit = 1, accuracy } = {}) {
        const file = new GeneratedStepFaces()
        const { patch, surface, range } = WireCombinations.describe(file, support)
        const [low, high] = range
        const { arcs, start = 0 } = ring
        const profile = SharedRings.#sampleProfile(patch, range)
        const [near, far] = [profile.at(-1), profile.at(-1).map((value) => value + 0.7)]
        const angles = Array.from({ length: arcs + 1 }, (unused, index) => start + (TAU * index) / arcs)
        const [inner, outer] = [near, far].map(([radius, height]) =>
            angles.map((unused, index) => {
                const angle = angles[index % arcs]
                return [radius * Math.cos(angle), radius * Math.sin(angle), height]
            })
        )
        const foot = [patch.parallel(low, start, start + Math.PI), patch.parallel(low, start + Math.PI, start + TAU)]
        const wire = SharedRings.#writeRing(file, patch, SharedRings.#describeShape(patch, [high, high]), ring)
        const head = wire.map((unused, index) => file.arc([0, 0, far[1]], far[0], outer[index], outer[index + 1]))
        const ribs = wire.map((unused, index) => file.line(inner[index], outer[index]))
        const band = [surface, [foot, GeneratedStepFaces.reverse(wire)]]
        const patches = wire.map((edge, index) => [
            SharedRings.#writeConicalPatch(file, [near, far], angles[index], angles[index + 1]),
            [[edge, ribs[(index + 1) % arcs], ...GeneratedStepFaces.reverse([ribs[index], head[index]])]]
        ])
        for (const [carrier, wires] of arePatchesFirst ? [...patches, band] : [band, ...patches]) {
            file.face(carrier, wires)
        }
        SharedRings.#writeEnds(file, [...profile, far], foot, head)
        return { bytes: file.bytes({ unit, accuracy }), volume: SharedRings.#measureVolume([...profile, far]), unit }
    }

    /**
     * Writes the upper part of a band and a straight wall below its lower border.
     * @param {string} support Name of the surface of the band.
     * @param {{isRuled?: boolean, seam?: number, sharesCurve?: boolean}} wall Whether the wall is a spline surface instead of an
     *     extrusion, the angle from the first vertex of the ring to its seam, and whether the edges lie on its own curve instead.
     * @param {Ring} ring Common ring of spline edges.
     * @param {{isWallFirst?: boolean}} [options={}] Whether the file lists the wall before the band.
     * @returns {SharedRing} Both faces.
     */
    static wall(support, { isRuled = false, seam = 0, sharesCurve = false }, ring, { isWallFirst = false } = {}) {
        const file = new GeneratedStepFaces()
        const { patch, surface, range } = WireCombinations.describe(file, support)
        const shape = SharedRings.#describeShape(patch, range, ring.wave)
        const origin = (ring.start ?? 0) + (sharesCurve ? (ring.curve ?? 0) : seam)
        const poles = SharedRings.#fitPoles(shape.place, origin)
        const feet = poles.map(([x, y, z]) => [x, y, z - WALL_HEIGHT])
        const periodic = SharedRings.#writePeriodicCurve(file, shape, ring)
        const profile = (sharesCurve ? periodic : null) ?? SharedRings.#writeCurve(file, poles)
        const wire = SharedRings.#writeRing(file, patch, shape, { wave: 0, ...ring }, periodic ?? (sharesCurve ? profile : null))
        const vertex = feet[0]
        const foot = sharesCurve
            ? SharedRings.#writeCurve(file, feet)
            : file.interpolated((angle) => shape.place(angle).with(2, shape.place(angle)[2] - WALL_HEIGHT), origin, origin + TAU, 24)
        const other = isRuled
            ? SharedRings.#writeRuledSurface(file, feet, poles)
            : file.add(`SURFACE_OF_LINEAR_EXTRUSION('',${profile},${file.add(`VECTOR('',${file.direction([0, 0, 1])},1.)`)})`)
        const faces = [
            [surface, [wire, [patch.parallel(range[1], TAU, 0)]]],
            [other, [GeneratedStepFaces.reverse(wire), [file.edge(foot, vertex, vertex)]]]
        ]
        for (const [carrier, wires] of isWallFirst ? faces.toReversed() : faces) {
            file.face(carrier, wires)
        }
        return { bytes: file.bytes(), ...SharedRings.#measureWall(patch, range[1], shape) }
    }

    /**
     * Samples the profile of a surface.
     * @param {import('./revolved-patch.mjs').RevolvedPatch} patch Surface.
     * @param {number[]} range Profile parameters of both ends.
     * @returns {number[][]} Radius and height of the points.
     */
    static #sampleProfile(patch, [low, high]) {
        return Array.from({ length: SLICES + 1 }, (unused, index) => {
            const [radius, , height] = patch.point(0, low + ((high - low) * index) / SLICES)
            return [radius, height]
        })
    }

    /**
     * Measures a body that consists of slices with the shape of a truncated cone.
     * @param {number[][]} profile Radius and height of the points between the slices.
     * @returns {number} Volume.
     */
    static #measureVolume(profile) {
        return profile.slice(1).reduce((sum, [radius, height], index) => {
            const [other, foot] = profile[index]
            return sum + (Math.PI / 3) * (radius * radius + radius * other + other * other) * (height - foot)
        }, 0)
    }

    /**
     * Writes the flat faces at both ends of a body.
     * @param {GeneratedStepFaces} file File under construction.
     * @param {number[][]} profile Radius and height of the points of its profile.
     * @param {DirectedEdge[]} foot Lower ring.
     * @param {DirectedEdge[]} head Upper ring. Both run counterclockwise around the axis.
     * @returns {void}
     */
    static #writeEnds(file, profile, foot, head) {
        file.face(file.plane(file.placement([0, 0, profile[0][1]], [0, 0, -1])), [GeneratedStepFaces.reverse(foot)])
        file.face(file.plane(file.placement([0, 0, profile.at(-1)[1]])), [head])
    }

    /**
     * Writes a spline surface around a part of a cone.
     * @param {GeneratedStepFaces} file File under construction.
     * @param {number[][]} profile Radius and height of the lower and of the upper border of this part.
     * @param {number} start Its first angle.
     * @param {number} end Its last angle.
     * @returns {string} Surface reference.
     */
    static #writeConicalPatch(file, [near, far], start, end) {
        const [first, last] = [start - 0.2, end + 0.2]
        const borders = [
            near.map((value, axis) => value - 0.2 * (far[axis] - value)),
            far.map((value, axis) => value + 0.2 * (value - near[axis]))
        ]
        // A rational quadratic span turns by a quarter at most. The tangents of its ends meet in its middle pole.
        const spans = Math.ceil((last - first) / (Math.PI / 2))
        const step = (last - first) / (2 * spans)
        const rows = Array.from({ length: 2 * spans + 1 }, (unused, index) => {
            const [angle, weight] = [first + index * step, index % 2 === 0 ? 1 : Math.cos(step)]
            return {
                weight,
                poles: borders.map(([radius, z]) =>
                    [radius * Math.cos(angle), radius * Math.sin(angle), z * weight].map((value) => value / weight)
                )
            }
        })
        const poles = rows.map(({ poles }) => `(${poles.map((pole) => file.point(pole))})`)
        const weights = rows.map(({ weight }) => `(${[weight, weight].map((value) => value.toFixed(15))})`)
        const multiplicities = Array.from({ length: spans + 1 }, (unused, index) => (index === 0 || index === spans ? 3 : 2))
        const knots = `(${multiplicities}),(2,2),(${multiplicities.map((unused, index) => `${index}.`)}),(0.,1.)`
        return file.add(
            `(BOUNDED_SURFACE()B_SPLINE_SURFACE(2,1,(${poles}),.UNSPECIFIED.,.F.,.F.,.F.)` +
                `B_SPLINE_SURFACE_WITH_KNOTS(${knots},.UNSPECIFIED.)` +
                `GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_SURFACE((${weights}))REPRESENTATION_ITEM('')SURFACE())`
        )
    }

    /**
     * Writes faces of one surface.
     * @param {GeneratedStepFaces} file File under construction.
     * @param {string} surface Surface reference.
     * @param {DirectedEdge[][][]} faces Wires of all faces in the direction of the surface.
     * @param {boolean} sameSense Whether the faces have this direction as well.
     * @returns {void}
     */
    static #writeFaces(file, surface, faces, sameSense) {
        for (const wires of faces) {
            file.face(surface, sameSense ? wires : wires.map(GeneratedStepFaces.reverse), { sameSense })
        }
    }

    /**
     * Finishes a file whose faces cover a part of one surface.
     * @param {GeneratedStepFaces} file File under construction.
     * @param {import('./revolved-patch.mjs').RevolvedPatch} patch Surface.
     * @param {number[]} part Profile parameters of both ends of the part.
     * @param {boolean} sameSense Whether the faces have the direction of the surface.
     * @param {boolean} [isWhole=false] Whether the part is a closed surface without any border.
     * @returns {SharedRing} All faces.
     */
    static #finish(file, patch, part, sameSense, isWhole = false) {
        const { area, vector, parallels } = patch.measure([0, TAU], part)
        return {
            bytes: file.bytes(),
            area,
            border: isWhole ? 0 : parallels[0] + parallels[1],
            vector: vector.map((value) => (sameSense ? value : -value))
        }
    }

    /**
     * Describes a line around the axis.
     * @param {import('./revolved-patch.mjs').RevolvedPatch} patch Surface below it.
     * @param {number[]} range Profile parameters of the borders around the line.
     * @param {number} [wave=0] Share of the height by which it rises and falls.
     * @returns {RingShape} Its points.
     */
    static #describeShape(patch, [low, high], wave = 0) {
        /**
         * Finds the profile parameter of a point.
         * @param {number} angle Angle around the axis.
         * @returns {number} Profile parameter.
         */
        const elevate = (angle) => 0.5 * (low + high) + wave * (high - low) * Math.sin(2 * angle + 0.6)
        return { elevate, place: (angle) => patch.point(angle, elevate(angle)) }
    }

    /**
     * Writes the edges of a ring.
     * @param {GeneratedStepFaces} file File under construction.
     * @param {import('./revolved-patch.mjs').RevolvedPatch} patch Writer for the parallels of the surface.
     * @param {RingShape} shape Points of the ring.
     * @param {Ring} ring Number, kind and position of the edges.
     * @param {string|null} [carrier=null] Closed curve for all spline edges.
     * @returns {DirectedEdge[]} Edges counterclockwise around the axis.
     */
    static #writeRing(file, patch, { place, elevate }, { arcs = 1, start = 0, zero, wave }, carrier = null) {
        return Array.from({ length: arcs }, (unused, index) => {
            const [first, last] = [index, index + 1].map((step) => start + (TAU * step) / arcs)
            if (wave === undefined) {
                return patch.parallel(elevate(first), first, last, zero ?? first)
            }
            const end = place(index === arcs - 1 ? start : last)
            return file.edge(carrier ?? file.interpolated(place, first, last, arcs === 1 ? 24 : 12), place(first), end)
        })
    }

    /**
     * Writes the periodic spline that carries all edges of a ring.
     * @param {GeneratedStepFaces} file File under construction.
     * @param {RingShape} shape Points of the ring.
     * @param {Ring} ring Position of the spline.
     * @returns {string|null} Curve reference, or null when every edge has a curve of its own.
     */
    static #writePeriodicCurve(file, { place }, { start = 0, curve, knot = 0, spans }) {
        return curve === undefined ? null : SharedRings.#writeCurve(file, SharedRings.#fitPoles(place, start + curve, spans), knot)
    }

    /**
     * Finds the poles of a closed cubic spline that is smooth at its closing point as well.
     * @param {(angle: number) => number[]} place Closed curve.
     * @param {number} start Angle at which the spline starts.
     * @param {number} [spans=SPANS] Number of its spans.
     * @returns {number[][]} Poles for knots that are repeated at both ends.
     */
    static #fitPoles(place, start, spans = SPANS) {
        const points = Array.from({ length: spans }, (unused, index) => place(start + (TAU * index) / spans))
        // At a knot, the spline has the mean of three poles with the weights 1, 4 and 1. Every round halves the error at least.
        let poles = points
        for (let round = 0; round < 60; round += 1) {
            poles = points.map((point, index) =>
                point.map((value, axis) => 1.5 * value - 0.25 * (poles.at(index - 1)[axis] + poles[(index + 1) % spans][axis]))
            )
        }
        /**
         * Blends two poles at a third of their distance.
         * @param {number[]} near Pole with twice the weight.
         * @param {number[]} far Other pole.
         * @returns {number[]} Point between them.
         */
        const blend = (near, far) => near.map((value, axis) => (2 * value + far[axis]) / 3)
        const [closing, second] = poles
        return [points[0], blend(closing, second), ...poles.slice(1), blend(closing, poles.at(-1)), points[0]]
    }

    /**
     * Writes a closed cubic spline.
     * @param {GeneratedStepFaces} file File under construction.
     * @param {number[][]} poles Poles for knots that are repeated at both ends.
     * @param {number|null} [knot=null] First knot of a periodic spline. The curve only ends where it starts without it.
     * @returns {string} Curve reference.
     */
    static #writeCurve(file, poles, knot = null) {
        const points = poles.map((pole) => file.point(pole))
        // The knots of a periodic spline reach over both ends of its period.
        const [ends, outside] = knot === null ? [4, []] : [3, [1]]
        const multiplicities = [...outside, ends, ...Array(poles.length - 4).fill(1), ends, ...outside]
        const knots = multiplicities.map((unused, index) => `${index + (knot ?? 0) - outside.length}.`)
        return file.add(`B_SPLINE_CURVE_WITH_KNOTS('',3,(${points}),.UNSPECIFIED.,.T.,.F.,(${multiplicities}),(${knots}),.UNSPECIFIED.)`)
    }

    /**
     * Writes the straight surface between two closed curves.
     * @param {GeneratedStepFaces} file File under construction.
     * @param {number[][]} feet Poles of the lower curve.
     * @param {number[][]} heads Poles of the upper curve.
     * @returns {string} Surface reference.
     */
    static #writeRuledSurface(file, feet, heads) {
        const poles = feet.map((foot, index) => `(${file.point(foot)},${file.point(heads[index])})`)
        const multiplicities = Array.from({ length: SPANS + 1 }, (unused, index) => (index === 0 || index === SPANS ? 4 : 1))
        const knots = `(${multiplicities}),(2,2),(${multiplicities.map((unused, index) => `${index}.`)}),(0.,1.)`
        return file.add(`B_SPLINE_SURFACE_WITH_KNOTS('',3,1,(${poles}),.UNSPECIFIED.,.T.,.F.,.F.,${knots},.UNSPECIFIED.)`)
    }

    /**
     * Measures the part of a surface above a ring together with a wall below it.
     * @param {import('./revolved-patch.mjs').RevolvedPatch} patch Surface.
     * @param {number} high Profile parameter of the upper border.
     * @param {RingShape} shape Points of the ring.
     * @returns {{area: number, border: number, vector: number[]}} Measures of both faces.
     */
    static #measureWall(patch, high, { place, elevate }) {
        const sum = { area: 0, border: 0, vector: [0, 0, 0] }
        for (let index = 0; index < SLICES; index += 1) {
            const [first, last] = [index, index + 1].map((step) => (TAU * step) / SLICES)
            const { area, vector, parallels } = patch.measure([first, last], [elevate(0.5 * (first + last)), high])
            const [start, end] = [place(first), place(last)]
            const [across, along, up] = end.map((value, axis) => value - start[axis])
            const wall = [along * WALL_HEIGHT, -across * WALL_HEIGHT, 0]
            sum.area += area + Math.hypot(across, along) * WALL_HEIGHT
            sum.border += parallels[1] + Math.hypot(across, along, up)
            sum.vector = sum.vector.map((value, axis) => value + vector[axis] + wall[axis])
        }
        return sum
    }
}
