import { GeneratedStepFaces } from './generated-step-faces.mjs'
import { RevolvedPatch } from './revolved-patch.mjs'

const TAU = 2 * Math.PI
const CYLINDER_RADIUS = 2.5
const CONE_ANGLE = 0.4
const SPHERE_RADIUS = 3
const TORUS_RADII = [5, 1.2]

/**
 * A surface around the Z axis with wires on it.
 * @typedef {object} Support
 * @property {RevolvedPatch} patch Writer for parallels and meridians.
 * @property {string} surface Surface reference.
 * @property {number[]} range Profile parameters between which the wires run.
 * @property {number[]} [whole] Profile parameters of the whole surface when it has no border.
 * @property {number[]} [cap] Profile parameters between a pole and one parallel.
 * @property {boolean} [isDoubled] Whether the surface passes every place twice, once with each of its normals.
 */

/**
 * The wires of a face.
 * @typedef {object} Variant
 * @property {number} [width] Angle between both ends of the outer wire. A full turn makes a band. Without it, the face has holes only.
 * @property {number[][]} [holes] First and last angle from the start of the face, first and last height as shares of the range.
 * @property {boolean} [holesFirst] Whether the file lists the holes before the outer wire.
 * @property {boolean} [seam] Whether one wire runs along both parallels of the band and twice along a seam.
 * @property {boolean} [cap] Whether the band ends at a pole, so that it has only one wire.
 * @property {number} [shift] Angle from the start of the lower parallel of a band to that of the upper one.
 * @property {number[]} [arcs] Number of edges along the lower and along the upper parallel of a band.
 */

/** @type {Record<string, Variant>} */
const variants = {
    patch: { width: 1.9 },
    'patch with a hole': { width: 1.9, holes: [[0.4, 1.1, 0.3, 0.6]] },
    'patch after its hole': { width: 1.9, holes: [[0.4, 1.1, 0.3, 0.6]], holesFirst: true },
    'patch with two holes': {
        width: 1.9,
        holes: [
            [0.2, 0.8, 0.3, 0.6],
            [1.1, 1.6, 0.2, 0.8]
        ]
    },
    'wide patch': { width: 5.4 },
    'wide patch with a hole': { width: 5.4, holes: [[2.4, 3.1, 0.3, 0.6]] },
    band: { width: TAU },
    'band with a hole': { width: TAU, holes: [[0.4, 1.1, 0.3, 0.6]] },
    'band after its hole': { width: TAU, holes: [[0.4, 1.1, 0.3, 0.6]], holesFirst: true },
    'band with a seam': { width: TAU, seam: true },
    'band with a seam and a hole': { width: TAU, seam: true, holes: [[0.4, 1.1, 0.3, 0.6]] },
    'band with a seam and two holes': {
        width: TAU,
        seam: true,
        holes: [
            [0.4, 1.1, 0.3, 0.6],
            [2.4, 4.1, 0.2, 0.7]
        ]
    },
    'band with shifted edges': { width: TAU, shift: 1.3 },
    'band with divided edges': { width: TAU, shift: 0.6, arcs: [2, 1] },
    cap: { width: TAU, cap: true },
    'surface with a hole': { holes: [[0.4, 1.1, 0.3, 0.6]] },
    'surface with two holes': {
        holes: [
            [0.4, 1.1, 0.3, 0.6],
            [2.4, 4.1, 0.2, 0.7]
        ]
    }
}

/**
 * A trim around the surface of a face with edges.
 * @typedef {object} SurfaceTrim
 * @property {boolean[]} senses Whether U and V keep their directions.
 * @property {number[]} [us] First and last limit in U. The default is a whole turn.
 * @property {number[]} [vs] First and last limit in V. The default is the whole surface, or more than its wires need.
 */

/**
 * A wire that walks an edge from the border of the face and back again.
 * @typedef {object} RetracedVariant
 * @property {number} width Angle between both ends of the face. A full turn makes a band.
 * @property {number} end Height of the far end as a share of the range. A negative share lies beside the face.
 * @property {number} [holes] Number of holes that the wire walks around at the far end. A second edge leads from the first to the next.
 * @property {boolean} [seam] Whether the wire of a band also runs along a seam.
 */

/** @type {Record<string, RetracedVariant>} */
const retracedVariants = {
    'patch with a slit to a hole': { width: 1.9, end: 0.35, holes: 1 },
    'patch with a slit to two holes': { width: 2.4, end: 0.35, holes: 2 },
    'patch with a cut': { width: 1.9, end: 0.5 },
    'patch with a spike': { width: 1.9, end: -0.12 },
    'band with a slit to a hole': { width: TAU, end: 0.35, holes: 1 },
    'band with a cut': { width: TAU, end: 0.5 },
    'band with a spike': { width: TAU, end: -0.12 },
    'band with a seam and a cut': { width: TAU, end: 0.5, seam: true }
}

/** @type {Record<string, number[][][]>} Corners of wires that touch themselves or each other, as shares of the width and of the range. */
const touchingVariants = {
    'two parts at a corner': [
        [
            [0, 0],
            [0.5, 0],
            [0.5, 0.5],
            [1, 0.5],
            [1, 1],
            [0.5, 1],
            [0.5, 0.5],
            [0, 0.5]
        ]
    ],
    'a narrow part at a corner': [
        [
            [0, 0],
            [0.95, 0],
            [0.95, 0.5],
            [1, 0.5],
            [1, 1],
            [0.95, 1],
            [0.95, 0.5],
            [0, 0.5]
        ]
    ],
    'a hole at a corner of the outline': [
        [
            [0, 0],
            [1, 0],
            [1, 0.5],
            [0.5, 0.5],
            [0.5, 0.25],
            [0.25, 0.25],
            [0.25, 0.5],
            [0.5, 0.5],
            [0.5, 1],
            [0, 1]
        ]
    ],
    'two holes at a corner': [
        [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1]
        ],
        [
            [0.5, 0.5],
            [0.5, 0.75],
            [0.75, 0.75],
            [0.75, 0.5],
            [0.5, 0.5],
            [0.5, 0.25],
            [0.25, 0.25],
            [0.25, 0.5]
        ]
    ]
}

/**
 * A face whose borders rise and fall in steps, like the rim of a crown.
 * @typedef {object} SteppedVariant
 * @property {number} width Angle between both ends of the face. A full turn makes a band.
 * @property {boolean} [cap] Whether the band ends at a pole, so that it has only one border.
 * @property {boolean} [hole] Whether the face also has a hole.
 */

/** @type {Record<string, SteppedVariant>} */
const steppedVariants = {
    'patch with steps': { width: 2.2 },
    'band with steps': { width: TAU },
    'band with steps and a hole': { width: TAU, hole: true },
    'cap with steps': { width: TAU, cap: true },
    'cap with steps and a hole': { width: TAU, cap: true, hole: true }
}

/** @type {Record<string, (file: GeneratedStepFaces) => Support>} */
const supports = {
    cylinder: (file) => SupportWriter.cylinder(file, file.add(`CYLINDRICAL_SURFACE('',${file.placement()},${CYLINDER_RADIUS})`)),
    cone: (file) => SupportWriter.cone(file, file.add(`CONICAL_SURFACE('',${file.placement()},${CYLINDER_RADIUS},${CONE_ANGLE})`)),
    sphere: (file) => SupportWriter.sphere(file, () => file.add(`SPHERICAL_SURFACE('',${file.placement()},${SPHERE_RADIUS}.)`)),
    torus: (file) =>
        SupportWriter.torus(file, () => file.add(`TOROIDAL_SURFACE('',${file.placement()},${TORUS_RADII[0]}.,${TORUS_RADII[1]})`)),
    'revolved line': (file) => {
        const patch = RevolvedPatch.straight(file, [2, 0], [3.1, 2.2])
        return { patch, surface: patch.revolution(), range: [0.3, 2.3] }
    },
    'revolved circle': (file) => SupportWriter.torus(file, (patch) => patch.revolution(), 0.3),
    'revolved diameter circle': (file) => ({ ...SupportWriter.sphere(file, (patch) => patch.revolution()), isDoubled: true }),
    'revolved spline': (file) => {
        const poles = [
            [3, 0],
            [4.2, 0.4],
            [4.4, 1.9],
            [3.1, 2.6]
        ]
        const patch = RevolvedPatch.cubic(file, poles)
        return { patch, surface: patch.revolution(), range: [0.1, 0.9] }
    },
    'revolved closed spline': (file) =>
        SupportWriter.torus(file, () => {
            const meridian = SupportWriter.splineCurve(
                file,
                SupportWriter.arc(...TORUS_RADII, 0, 4),
                ([radius, height]) => [radius, 0, height],
                false
            )
            return file.add(
                `SURFACE_OF_REVOLUTION('',${meridian},${file.add(`AXIS1_PLACEMENT('',${file.point([0, 0, 0])},${file.direction([0, 0, 1])})`)})`
            )
        }),
    'extruded circle': (file) =>
        SupportWriter.cylinder(file, SupportWriter.extrusion(file, file.add(`CIRCLE('',${file.placement()},${CYLINDER_RADIUS})`))),
    'extruded spline': (file) =>
        SupportWriter.cylinder(file, SupportWriter.extrusion(file, SupportWriter.splineCircle(file, CYLINDER_RADIUS))),
    'extruded unmarked spline': (file) =>
        SupportWriter.cylinder(file, SupportWriter.extrusion(file, SupportWriter.splineCircle(file, CYLINDER_RADIUS, false))),
    'spline cylinder': (file) =>
        SupportWriter.cylinder(file, SupportWriter.splineSurface(file, SupportWriter.line([CYLINDER_RADIUS, -1], [CYLINDER_RADIUS, 5]))),
    'spline cone': (file) => {
        const [low, high] = [-1, 5].map((height) => [CYLINDER_RADIUS + height * Math.tan(CONE_ANGLE), height])
        return SupportWriter.cone(file, SupportWriter.splineSurface(file, SupportWriter.line(low, high)))
    },
    'spline sphere': (file) =>
        SupportWriter.sphere(file, () => SupportWriter.splineSurface(file, SupportWriter.arc(0, SPHERE_RADIUS, -Math.PI / 2, 2))),
    'spline torus': (file) => SupportWriter.torus(file, () => SupportWriter.splineSurface(file, SupportWriter.arc(...TORUS_RADII, 0, 4)))
}

/**
 * Writes single faces with the usual combinations of wires on surfaces around an axis.
 *
 * The measures of each face follow from its surface and its wires alone. They do not depend on any importer.
 */
export class WireCombinations {
    /**
     * Lists all surfaces.
     * @returns {string[]} Names of the surfaces.
     */
    static listSupports() {
        return Object.keys(supports)
    }

    /**
     * Writes a surface for other wires.
     * @param {GeneratedStepFaces} file File under construction.
     * @param {string} support Name of the surface.
     * @returns {Support} Surface with a writer for its wires.
     */
    static describe(file, support) {
        return supports[support](file)
    }

    /**
     * Lists all combinations that are possible.
     * @returns {[string, string][]} Name of the surface and name of the wires.
     */
    static list() {
        return Object.keys(supports).flatMap((support) => {
            const { whole, cap } = supports[support](new GeneratedStepFaces())
            return Object.entries(variants)
                .filter(([, variant]) => (variant.cap ? cap && support !== 'spline cone' : variant.width || whole))
                .map(([name]) => [support, name])
        })
    }

    /**
     * Writes one face.
     * @param {string} support Name of the surface.
     * @param {string} name Name of the wires.
     * @param {{
     *     start?: number, sameSense?: boolean, isMisdirected?: boolean, placeVertex?: (point: number[]) => number[], trim?: SurfaceTrim
     * }} [options={}] Angle at which the wires start, the direction of the face against its surface, whether the file states the wrong
     *     direction for the outer wires, the stated position of the vertex at the end of an edge, and a trim around the surface.
     * @returns {{bytes: Uint8Array, area: number, vector: number[], border: number}} STEP file, area of the face, integral of the face
     *     normal over it and length of its border.
     */
    static build(support, name, { start = 0.4, sameSense = true, isMisdirected = false, placeVertex, trim } = {}) {
        const file = new GeneratedStepFaces(placeVertex)
        const surface = supports[support](file)
        const variant = variants[name]
        const [low, high] = surface.range
        const holes = (variant.holes ?? []).map(([firstU, lastU, firstV, lastV]) => ({
            us: [start + firstU, start + lastU],
            vs: [firstV, lastV].map((share) => low + (high - low) * share)
        }))
        const holeWires = holes.map(({ us, vs }) => GeneratedStepFaces.reverse(surface.patch.rectangle(us, vs)))
        const directedWires = WireCombinations.#writeOuterWires(surface, variant, start)
        const outerWires = isMisdirected ? directedWires.map(GeneratedStepFaces.reverse) : directedWires
        const wires = variant.holesFirst ? [...holeWires, ...outerWires] : [...outerWires, ...holeWires]
        const carrier = trim ? WireCombinations.#trim(file, support, surface, trim) : surface.surface
        // One reversed parameter turns the surface around. The face keeps its side, and so do its wires.
        const isTurned = trim !== undefined && trim.senses[0] !== trim.senses[1]
        file.face(carrier, sameSense ? wires : wires.map(GeneratedStepFaces.reverse), { sameSense: sameSense !== isTurned })
        // A trim states one of both sides of a doubled surface.
        const part = trim ? { ...surface, isDoubled: false } : surface
        return { bytes: file.bytes(), ...WireCombinations.#measure(part, variant, start, holes, sameSense ? 1 : -1) }
    }

    /**
     * Writes a trim around a surface.
     * @param {GeneratedStepFaces} file File under construction.
     * @param {string} name Name of the surface.
     * @param {Support} support Surface with this name.
     * @param {SurfaceTrim} trim Limits and directions.
     * @returns {string} Surface reference.
     */
    static #trim(file, name, { surface, whole }, { senses, us, vs }) {
        // The knots of the splines run from 0 to 1.
        const turn = /^(spline|extruded .*spline)/.test(name) ? [0, 1] : [0, TAU]
        const profile = /^(spline|revolved .*spline)/.test(name) ? [0, 1] : (whole ?? [0, 4])
        return file.trim(surface, us ?? turn, vs ?? profile, senses)
    }

    /**
     * Lists the surfaces that a face with staggered holes can cover.
     * @returns {[string, boolean][]} Name of the surface and whether the holes are its only wires.
     */
    static listPerforated() {
        return Object.keys(supports).flatMap((support) => {
            const { whole } = supports[support](new GeneratedStepFaces())
            return [[support, false], ...(whole ? [[support, true]] : [])]
        })
    }

    /**
     * Writes a face around the whole axis with staggered holes. From three rows on, every meridian and every parallel crosses some of
     * them, so that no straight line of the parameter plane connects its borders.
     * @param {string} support Name of the surface.
     * @param {boolean} isWhole Whether the holes are the only wires. The face is a band between two parallels otherwise.
     * @param {{count: number, sides?: number, isFilled?: boolean}} holes Number of holes, which has to be a Fibonacci number, spline edges
     *     of each hole, and whether another face on the same surface fills each hole and shares its edges.
     * @returns {{bytes: Uint8Array, area: number, border: number, wires: number}} STEP file, area of all faces, length of the edges that
     *     belong to one face only, and number of wires.
     */
    static perforate(support, isWhole, { count, sides = 1, isFilled = false }) {
        const file = new GeneratedStepFaces()
        const { patch, surface, range, whole } = supports[support](file)
        // The holes are spread evenly when their angles advance by the preceding Fibonacci number.
        let previous = 1
        let current = 1
        while (current < count) {
            const next = previous + current
            previous = current
            current = next
        }
        const isClosed = isWhole && whole[1] - whole[0] > Math.PI + 1e-9
        // The holes stay away from the poles of a sphere, at which all meridians meet.
        const [low, high] = isWhole && !isClosed ? whole.map((angle) => 0.8 * angle) : isWhole ? whole : range
        const margin = isWhole ? 0 : (0.36 * (high - low)) / Math.sqrt(count)
        const height = high - low - 2 * margin
        const radii = [TAU, height].map((extent) => (0.3 * extent) / Math.sqrt(count))
        const centers = Array.from({ length: count }, (unused, index) => [
            (TAU * (((index * previous) % count) + 0.31)) / count,
            low + margin + (height * (index + 0.5)) / count
        ])
        const holes = centers.map((center) => GeneratedStepFaces.reverse(patch.ellipse(center, radii, sides)))
        const rings = isWhole ? [] : [[patch.parallel(low, 0, TAU)], [patch.parallel(high, TAU, 0)]]
        file.face(surface, [...rings, ...holes])
        if (isFilled) {
            holes.forEach((hole) => file.face(surface, [GeneratedStepFaces.reverse(hole)]))
        }
        // The faces in the holes complete the surface and close the borders of the holes.
        const openings = isFilled ? [] : centers.map((center) => patch.measureEllipse(center, radii))
        const outer = patch.measure([0, TAU], isWhole ? whole : range)
        return {
            bytes: file.bytes(),
            area: openings.reduce((sum, { area }) => sum - area, outer.area),
            border: openings.reduce((sum, { border }) => sum + border, isWhole ? 0 : outer.parallels[0] + outer.parallels[1]),
            wires: rings.length + (isFilled ? 2 : 1) * holes.length
        }
    }

    /**
     * Lists the surfaces without a border on which a single wire can leave out a hole or a slot.
     * @returns {string[]} Names of the surfaces.
     */
    static listClosed() {
        return Object.keys(supports).filter((support) => {
            const { whole, isDoubled } = supports[support](new GeneratedStepFaces())
            // Both directions of a single wire fit the part inside when the surface has both normals.
            return whole && !isDoubled
        })
    }

    /**
     * Writes a face beside or inside a slot that winds around the axis of a closed surface more than once.
     * @param {string} support Name of the surface.
     * @param {{isInside?: boolean, turns?: number}} [options={}] Whether the face is the strip inside of the slot, and the number of turns.
     * @returns {{bytes: Uint8Array, area: number, border: number}} STEP file, area of the face and length of its border.
     */
    static wind(support, { isInside = false, turns = 1.4 } = {}) {
        const file = new GeneratedStepFaces()
        const { patch, surface, range, whole } = supports[support](file)
        // Many turns leave less space between each other than the usual width takes.
        const halfWidth = Math.min(0.12, (0.2 * (range[1] - range[0])) / turns)
        const slot = { from: [0.3, range[0]], to: [0.3 + turns * TAU, range[1]], halfWidth }
        const wire = patch.slot(slot)
        file.face(surface, [isInside ? wire : GeneratedStepFaces.reverse(wire)])
        const { area, border } = patch.measureSlot(slot)
        return { bytes: file.bytes(), area: isInside ? area : patch.measure([0, TAU], whole).area - area, border }
    }

    /**
     * Lists all faces with an edge that a wire walks twice.
     * @returns {[string, string][]} Name of the surface and name of the wires.
     */
    static listRetraced() {
        return Object.keys(supports).flatMap((support) => Object.keys(retracedVariants).map((name) => [support, name]))
    }

    /**
     * Writes a face with a wire that walks an edge from the lower border and back again. Both walks enclose nothing between them.
     * @param {string} support Name of the surface.
     * @param {string} name Name of the wires.
     * @param {{turn?: number, sameSense?: boolean}} [options={}] Number of edges by which the start of the wire is moved, and the
     *     direction of the face against its surface.
     * @returns {{bytes: Uint8Array, area: number, border: number}} STEP file, area of the face and length of its border without the edges
     *     inside of it.
     */
    static retrace(support, name, { turn = 0, sameSense = true } = {}) {
        const { width, end, holes = 0, seam = false } = retracedVariants[name]
        const file = new GeneratedStepFaces()
        const { patch, surface, range } = supports[support](file)
        const [low, high] = range
        const [start, foot, last] = [0.4, 1, 0.4 + width]
        const [far, top] = [end, 0.65].map((share) => low + (high - low) * share)
        const corners = Array.from({ length: holes }, (unused, index) => [foot + index, foot + index + 0.5])
        const outlines = corners.map((us) => GeneratedStepFaces.reverse(patch.rectangle(us, [far, top])))
        const slit = patch.meridian(foot, low, far)
        const walk = [slit, ...(outlines[0] ?? []), ...GeneratedStepFaces.reverse([slit])]
        if (holes === 2) {
            // The wire leaves the first hole at the end of its upper side, where a parallel leads to the next hole.
            const bridge = patch.parallel(top, corners[0][1], corners[1][0])
            const [firstSide, ...others] = outlines[1]
            walk.splice(3, 0, bridge, ...others, firstSide, ...GeneratedStepFaces.reverse([bridge]))
        }
        const side = width < TAU || seam ? patch.meridian(last, low, high) : null
        const opposite = width < TAU ? patch.meridian(start, high, low) : side && GeneratedStepFaces.reverse([side])[0]
        const upper = patch.parallel(high, last, start)
        const lower = side ? [patch.parallel(low, start, foot), ...walk, patch.parallel(low, foot, last)] : null
        const outer = side ? [...lower, side, upper, opposite] : [patch.parallel(low, foot, foot + TAU), ...walk]
        const wires = [[...outer.slice(turn), ...outer.slice(0, turn)], ...(side ? [] : [[upper]])]
        file.face(surface, sameSense ? wires : wires.map(GeneratedStepFaces.reverse), { sameSense })
        const whole = patch.measure([start, last], range)
        const parts = corners.map((us) => patch.measure(us, [far, top]))
        /**
         * Measures the outline of a part between two parallels and two meridians.
         * @param {{parallels: number[], meridian: number}} part Measured part.
         * @param {number} sides Number of meridians that belong to the outline.
         * @returns {number} Length.
         */
        const measureBorder = ({ parallels, meridian }, sides) => parallels[0] + parallels[1] + sides * meridian
        return {
            bytes: file.bytes(),
            area: parts.reduce((sum, { area }) => sum - area, whole.area),
            border: parts.reduce((sum, part) => sum + measureBorder(part, 2), measureBorder(whole, width < TAU ? 2 : 0))
        }
    }

    /**
     * Lists all faces with a vertex that a wire passes twice.
     * @returns {[string, string][]} Name of the surface and name of the wires.
     */
    static listTouching() {
        return Object.keys(supports).flatMap((support) => Object.keys(touchingVariants).map((name) => [support, name]))
    }

    /**
     * Writes a face with a wire that passes a vertex twice, so that two parts or two holes of the face touch each other there.
     * @param {string} support Name of the surface.
     * @param {string} name Name of the wires.
     * @param {{turn?: number, sameSense?: boolean}} [options={}] Number of edges by which the start of each wire is moved, and the
     *     direction of the face against its surface.
     * @returns {{bytes: Uint8Array, area: number, border: number}} STEP file, area of the face and length of its border.
     */
    static touch(support, name, { turn = 0, sameSense = true } = {}) {
        const file = new GeneratedStepFaces()
        const { patch, surface, range } = supports[support](file)
        const [low, high] = range
        const walks = touchingVariants[name].map((corners) => {
            const places = corners.map(([u, v]) => [0.4 + 2 * u, low + (high - low) * v])
            return WireCombinations.#walk(patch, low, [...places, places[0]])
        })
        const wires = walks.map(({ wire }) => [...wire.slice(turn), ...wire.slice(0, turn)])
        file.face(surface, sameSense ? wires : wires.map(GeneratedStepFaces.reverse), { sameSense })
        const [area, border] = ['area', 'border'].map((measure) => walks.reduce((sum, walk) => sum + walk[measure], 0))
        return { bytes: file.bytes(), area, border }
    }

    /**
     * Lists all faces with steps along their borders.
     * @returns {[string, string][]} Name of the surface and name of the wires.
     */
    static listStepped() {
        return Object.keys(supports).flatMap((support) => {
            const { cap } = supports[support](new GeneratedStepFaces())
            return Object.entries(steppedVariants)
                .filter(([, variant]) => !variant.cap || (cap && support !== 'spline cone'))
                .map(([name]) => [support, name])
        })
    }

    /**
     * Writes a face with steps along its borders.
     * @param {string} support Name of the surface.
     * @param {string} name Name of the wires.
     * @param {{teeth?: number, start?: number, turn?: number, sameSense?: boolean, isSeparate?: boolean}} [options={}] Number of steps
     *     along each border, the angle at which the borders start, the number of edges by which the start of each wire is moved, the
     *     direction of the face against its surface, and whether a closed border ends at a second vertex at the place of its first one.
     * @returns {{bytes: Uint8Array, area: number, border: number}} STEP file, area of the face and length of its border.
     */
    static step(support, name, { teeth = 3, start = 0.4, turn = 0, sameSense = true, isSeparate = false } = {}) {
        const { width, cap: isCap = false, hole = false } = steppedVariants[name]
        const places = []
        /**
         * Gives neighboring vertices the coordinates of the first one.
         * @param {number[]} point End of an edge.
         * @returns {number[]} Position of its vertex.
         */
        const placeVertex = (point) => {
            const known = places.find((place) => Math.hypot(...place.map((value, axis) => value - point[axis])) < 1e-7)
            places.push(known ?? point)
            return known ?? point
        }
        const file = new GeneratedStepFaces(isSeparate ? placeVertex : undefined)
        const { patch, surface, range, whole, cap } = supports[support](file)
        const [low, high] = isCap ? cap : range
        const angle = width / teeth
        // The file does not take vertices for the same one when they are more than 1e-9 mm apart.
        const gap = isSeparate ? 5e-9 : 0
        /**
         * Lists the corners of a border.
         * @param {number} foot Height of the border between the teeth as a share of the range.
         * @param {number} top Height of the teeth.
         * @returns {number[][]} Angle and profile parameter of every corner from the first to the last angle.
         */
        const listCorners = (foot, top) =>
            Array.from({ length: teeth }, (unused, tooth) => {
                const first = start + tooth * angle
                // A tooth takes less than half of its step and does not start in the middle, so that no corner is opposite to another one.
                const [rise, fall] = [first + 0.35 * angle, first + 0.8 * angle]
                const corners = [
                    [first, foot],
                    [rise, foot],
                    [rise, top],
                    [fall, top],
                    [fall, foot],
                    ...(tooth === teeth - 1 ? [[first + angle + gap, foot]] : [])
                ]
                return corners.map(([u, share]) => [u, low + (high - low) * share])
            }).flat()
        // The pole of a cone lies below the wires and that of a sphere above.
        const isBelowPole = isCap && whole !== undefined
        const upper = listCorners(...(isBelowPole ? [0.55, 0.8] : [0.6, 0.85]))
        const lower = isCap ? [] : listCorners(0.1, 0.25)
        const outlines = isCap ? [isBelowPole ? upper : upper.toReversed()] : [lower, upper.toReversed()]
        const outer = width < TAU ? [[...outlines.flat(), lower[0]]] : outlines
        const [near, far] = isBelowPole ? [0.85, 0.95] : [0.35, 0.5]
        const holeCorners = [
            [0.7, near],
            [0.7, far],
            [1.4, far],
            [1.4, near],
            [0.7, near]
        ].map(([u, share]) => [start + u, low + (high - low) * share])
        const walks = [...outer, ...(hole ? [holeCorners] : [])].map((corners) => WireCombinations.#walk(patch, low, corners))
        const wires = walks.map(({ wire }) => [...wire.slice(turn), ...wire.slice(0, turn)])
        file.face(surface, sameSense ? wires : wires.map(GeneratedStepFaces.reverse), { sameSense })
        const [area, border] = ['area', 'border'].map((measure) => walks.reduce((sum, walk) => sum + walk[measure], 0))
        return { bytes: file.bytes(), area: area + (isBelowPole ? patch.measure([0, TAU], [low, high]).area : 0), border }
    }

    /**
     * Writes a wire along parallels and meridians.
     * @param {RevolvedPatch} patch Writer for the edges.
     * @param {number} low Profile parameter from which the area is measured.
     * @param {number[][]} corners Angle and profile parameter of every corner. The last one closes the wire.
     * @returns {{wire: import('./generated-step-faces.mjs').DirectedEdge[], area: number, border: number}} Wire, the area on its left side
     *     as far as the parallel at `low`, and its length.
     */
    static #walk(patch, low, corners) {
        let [area, border] = [0, 0]
        const wire = corners.slice(1).map(([nextU, nextV], index) => {
            const [u, v] = corners[index]
            if (u === nextU) {
                border += patch.measure([0, 1], [v, nextV]).meridian
                return patch.meridian(u, v, nextV)
            }
            // The parts below all parallels together give the area between them.
            const below = patch.measure([u, nextU], [low, v])
            area -= below.area
            border += Math.abs(below.parallels[1])
            return patch.parallel(v, u, nextU)
        })
        return { wire, area, border }
    }

    /**
     * Writes the wires around the outside of a face.
     * @param {Support} support Surface.
     * @param {Variant} variant Kind of face.
     * @param {number} start First angle.
     * @returns {import('./generated-step-faces.mjs').DirectedEdge[][]} One wire, two for a band without a seam, or none.
     */
    static #writeOuterWires({ patch, range: [low, high], whole }, { width, seam, cap, shift = 0, arcs = [1, 1] }, start) {
        if (!width) {
            return []
        }
        if (width < TAU) {
            return [patch.rectangle([start, start + width], [low, high])]
        }
        /**
         * Writes the border at the start of the range.
         * @returns {import('./generated-step-faces.mjs').DirectedEdge[]} Edges in the direction of growing angles.
         */
        const lower = () => WireCombinations.#divideParallel(patch, low, [start, start + TAU], arcs[0])
        /**
         * Writes the border at the end of the range.
         * @returns {import('./generated-step-faces.mjs').DirectedEdge[]} Edges in the direction of falling angles.
         */
        const upper = () => WireCombinations.#divideParallel(patch, high, [start + shift + TAU, start + shift], arcs[1])
        if (cap) {
            // The pole of a cone lies below the wires and that of a sphere above.
            return [whole ? lower() : upper()]
        }
        if (!seam) {
            return [lower(), upper()]
        }
        const [edge, forward] = patch.meridian(start, low, high)
        return [[...lower(), [edge, forward], ...upper(), [edge, !forward]]]
    }

    /**
     * Writes a full parallel.
     * @param {RevolvedPatch} patch Writer for the edges.
     * @param {number} v Profile parameter of the parallel.
     * @param {number[]} angles First and last angle, one turn apart.
     * @param {number} count Number of edges.
     * @returns {import('./generated-step-faces.mjs').DirectedEdge[]} Edges from the first to the last angle.
     */
    static #divideParallel(patch, v, [first, last], count) {
        const angles = Array.from({ length: count + 1 }, (unused, index) =>
            index === count ? last : first + ((last - first) * index) / count
        )
        return angles.slice(1).map((angle, index) => patch.parallel(v, angles[index], angle))
    }

    /**
     * Measures a face.
     * @param {Support} support Surface.
     * @param {Variant} variant Kind of face.
     * @param {number} start First angle.
     * @param {{us: number[], vs: number[]}[]} holes Parts between two meridians and two parallels.
     * @param {number} direction 1 when the face has the direction of its surface, otherwise -1.
     * @returns {{area: number, vector: number[], border: number}} Area, integral of the face normal and length of the border.
     */
    static #measure({ patch, range, whole, cap, isDoubled }, variant, start, holes, direction) {
        const parts = holes.map(({ us, vs }) => patch.measure(us, vs))
        const holeBorder = parts.reduce((sum, { parallels, meridian }) => sum + parallels[0] + parallels[1] + 2 * meridian, 0)
        if (isDoubled && !variant.width && holes.length === 1) {
            // A single wire bounds the part inside. The wire of a hole runs around this part when it is seen from the other side.
            const [{ area, vector }] = parts
            return { area, vector: vector.map((value) => -direction * value), border: holeBorder }
        }
        const vs = variant.cap ? cap : variant.width ? range : whole
        const outer = patch.measure([start, start + (variant.width ?? TAU)], vs)
        const rings = variant.width ? outer.parallels[0] + outer.parallels[1] : 0
        return {
            area: parts.reduce((sum, { area }) => sum - area, outer.area),
            vector: [0, 1, 2].map((axis) => direction * parts.reduce((sum, { vector }) => sum - vector[axis], outer.vector[axis])),
            border: holeBorder + rings + (variant.width < TAU ? 2 * outer.meridian : 0)
        }
    }
}

/** Writes the surfaces and their patches. */
class SupportWriter {
    /**
     * Describes a cylinder.
     * @param {GeneratedStepFaces} file File under construction.
     * @param {string} surface Surface reference.
     * @returns {Support} Support.
     */
    static cylinder(file, surface) {
        return { patch: RevolvedPatch.straight(file, [CYLINDER_RADIUS, 0], [CYLINDER_RADIUS, 1]), surface, range: [0.4, 3.1] }
    }

    /**
     * Describes a cone.
     * @param {GeneratedStepFaces} file File under construction.
     * @param {string} surface Surface reference.
     * @returns {Support} Support.
     */
    static cone(file, surface) {
        const patch = RevolvedPatch.straight(file, [CYLINDER_RADIUS, 0], [CYLINDER_RADIUS + Math.tan(CONE_ANGLE), 1])
        return { patch, surface, range: [0.4, 3.1], cap: [-CYLINDER_RADIUS / Math.sin(CONE_ANGLE), 3.1] }
    }

    /**
     * Describes a sphere.
     * @param {GeneratedStepFaces} file File under construction.
     * @param {(patch: RevolvedPatch) => string} writeSurface Writer for the surface.
     * @returns {Support} Support.
     */
    static sphere(file, writeSurface) {
        const patch = RevolvedPatch.circular(file, 0, SPHERE_RADIUS)
        const half = Math.PI / 2
        return { patch, surface: writeSurface(patch), range: [-0.7, 1.1], whole: [-half, half], cap: [-0.7, half] }
    }

    /**
     * Describes a torus.
     * @param {GeneratedStepFaces} file File under construction.
     * @param {(patch: RevolvedPatch) => string} writeSurface Writer for the surface.
     * @param {number} [phase=0] Angle at which the profile starts.
     * @returns {Support} Support.
     */
    static torus(file, writeSurface, phase = 0) {
        const patch = RevolvedPatch.circular(file, ...TORUS_RADII, phase)
        return { patch, surface: writeSurface(patch), range: [-0.7, 1.4], whole: [0, TAU] }
    }

    /**
     * Writes an extrusion along the axis.
     * @param {GeneratedStepFaces} file File under construction.
     * @param {string} curve Reference of the closed profile.
     * @returns {string} Surface reference.
     */
    static extrusion(file, curve) {
        return file.add(`SURFACE_OF_LINEAR_EXTRUSION('',${curve},${file.add(`VECTOR('',${file.direction([0, 0, 1])},1.)`)})`)
    }

    /**
     * Returns a straight spline profile.
     * @param {number[]} start Radius and height of the first pole.
     * @param {number[]} end Radius and height of the last pole.
     * @returns {{degree: number, poles: number[][], knots: string[]}} Profile with radius, height and weight of each pole.
     */
    static line(start, end) {
        return {
            degree: 1,
            poles: [
                [...start, 1],
                [...end, 1]
            ],
            knots: ['(2,2)', '(0.,1.)']
        }
    }

    /**
     * Returns a circular spline profile of quarter circles.
     * @param {number} center Distance of the center from the axis.
     * @param {number} radius Circle radius.
     * @param {number} start First angle.
     * @param {number} count Number of quarters.
     * @returns {{degree: number, poles: number[][], knots: string[]}} Profile with radius, height and weight of each pole.
     */
    static arc(center, radius, start, count) {
        const poles = Array.from({ length: 2 * count + 1 }, (unused, index) => {
            const angle = start + (index * Math.PI) / 4
            // Every second pole is a corner of the square around the circle.
            const weight = index % 2 === 0 ? 1 : Math.SQRT1_2
            return [center + (radius * Math.cos(angle)) / weight, (radius * Math.sin(angle)) / weight, weight]
        })
        const multiplicities = Array.from({ length: count + 1 }, (unused, index) => (index === 0 || index === count ? 3 : 2))
        const values = Array.from({ length: count + 1 }, (unused, index) => (index / count).toFixed(6))
        return { degree: 2, poles, knots: [`(${multiplicities.join()})`, `(${values.join()})`] }
    }

    /**
     * Writes a circle around the axis as a rational spline.
     * @param {GeneratedStepFaces} file File under construction.
     * @param {number} radius Circle radius.
     * @param {boolean} [isMarked=true] Whether the file says that the curve is closed.
     * @returns {string} Curve reference.
     */
    static splineCircle(file, radius, isMarked = true) {
        return SupportWriter.splineCurve(file, SupportWriter.arc(0, radius, 0, 4), ([x, y]) => [x, y, 0], isMarked)
    }

    /**
     * Writes a closed rational spline.
     * @param {GeneratedStepFaces} file File under construction.
     * @param {{degree: number, poles: number[][], knots: string[]}} profile Profile with two coordinates and the weight of each pole.
     * @param {(pole: number[]) => number[]} place Function that returns the XYZ position of a pole.
     * @param {boolean} isMarked Whether the file says that the curve is closed. Otherwise, only its poles show it.
     * @returns {string} Curve reference.
     */
    static splineCurve(file, { degree, poles, knots }, place, isMarked) {
        const points = poles.map((pole) => file.point(place(pole))).join()
        const weights = poles.map(([, , weight]) => weight.toFixed(12)).join()
        return file.add(
            `(BOUNDED_CURVE()B_SPLINE_CURVE(${degree},(${points}),.UNSPECIFIED.,${isMarked ? '.T.' : '.F.'},.F.)` +
                `B_SPLINE_CURVE_WITH_KNOTS(${knots.join()},.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()` +
                `RATIONAL_B_SPLINE_CURVE((${weights}))REPRESENTATION_ITEM(''))`
        )
    }

    /**
     * Writes the revolution of a spline profile as a rational spline surface. U runs around the axis and V along the profile.
     * @param {GeneratedStepFaces} file File under construction.
     * @param {{degree: number, poles: number[][], knots: string[]}} profile Profile with radius, height and weight of each pole.
     * @returns {string} Surface reference.
     */
    static splineSurface(file, profile) {
        const around = SupportWriter.arc(0, 1, 0, 4)
        const points = around.poles.map(
            ([x, y]) => `(${profile.poles.map(([radius, height]) => file.point([radius * x, radius * y, height])).join()})`
        )
        const weights = around.poles.map(([, , weight]) => `(${profile.poles.map(([, , other]) => (weight * other).toFixed(12)).join()})`)
        return file.add(
            `(BOUNDED_SURFACE()B_SPLINE_SURFACE(2,${profile.degree},(${points.join()}),.UNSPECIFIED.,.F.,.F.,.F.)` +
                `B_SPLINE_SURFACE_WITH_KNOTS(${around.knots[0]},${profile.knots[0]},${around.knots[1]},${profile.knots[1]},.UNSPECIFIED.)` +
                `GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_SURFACE((${weights.join()}))REPRESENTATION_ITEM('')SURFACE())`
        )
    }
}
