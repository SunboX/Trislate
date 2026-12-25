import { GeneratedStepFaces } from './generated-step-faces.mjs'

const TAU = 2 * Math.PI

/**
 * Corner of a profile and the way from there to the next corner.
 * @typedef {object} ProfileCorner
 * @property {number[]} at Radius and height. A corner on the axis is a tip.
 * @property {number[]} [center] Center of the arc that leads counterclockwise to the next corner. Other ways are straight.
 * @property {number[]} [radii] Radii of an ellipse away from the axis and along it. The arc belongs to a circle by default.
 * @property {boolean} [isHollow=false] Whether the arc leads clockwise, around space outside of the solid.
 */

/**
 * Notation of a solid in its file. Only the sector changes the shape.
 * @typedef {object} SolidNotation
 * @property {boolean} [isNative=false] Whether planes, cylinders, cones, spheres and tori replace the turned lines and circles.
 * @property {1|-1} [axis=1] Direction of the axis.
 * @property {(1|-1)[]} [directions=[1]] Directions of the turned curves along the profile, used in turn.
 * @property {number} [phase=0] Angle in the plane of the profile at which the turned circles start. An ellipse starts at the end of its
 *     longer axis that is closer to this angle.
 * @property {boolean} [isTrimmed=false] Whether the turned circles and ellipses end where their face ends. A whole one with its center on
 *     the axis passes every place twice. A face with a single circle does not tell which half it means, so that such a curve has to start
 *     at its widest point.
 * @property {boolean} [hasCopies=false] Whether the edges along the profile lie on copies of the turned curves, as in the files of many CAD
 *     programs. All curves are whole then, and the copies show which half of them the faces use.
 * @property {number[]} [arcs=[1]] Numbers of edges in the circles, used in turn.
 * @property {number} [start=0] Angle at which the first circle starts.
 * @property {number} [offset=0] Angle between the first points of neighboring circles. Zero for a sector and for faces with a seam.
 * @property {number} [sector=TAU] Angle of the solid between two plane sides. A whole turn has no such sides.
 * @property {'circles'|'seam'|'point'} [border='circles'] What closes a face after a whole turn: only its circles, an edge that runs
 *     along the profile and straight back, or a point in each tip.
 * @property {boolean} [isReversed=false] Whether the file states the last face first and the upper circle of each face first.
 * @property {(point: number[]) => number[]} [placeVertex] Position that the file states for a vertex. It is exact by default.
 */

/** @type {Record<string, ProfileCorner[]>} Profiles whose material lies on the left. */
const profiles = {
    tube: [{ at: [2, 0] }, { at: [4, 0] }, { at: [4, 3] }, { at: [2, 3] }],
    'solid with a waist': [{ at: [1, 0] }, { at: [5, 0] }, { at: [3, 2] }, { at: [5, 4] }, { at: [1, 4] }, { at: [2, 2] }],
    'rounded tube': [
        { at: [2, 0] },
        { at: [4, 0], center: [4, 1] },
        { at: [5, 1] },
        { at: [5, 3], center: [4, 3] },
        { at: [4, 4] },
        { at: [2, 4] }
    ],
    cone: [{ at: [0, 0] }, { at: [2, 0] }, { at: [0, 3] }],
    'cone on its tip': [{ at: [0, 0] }, { at: [2, 3] }, { at: [0, 3] }],
    'double cone': [{ at: [0, 0] }, { at: [2, 2] }, { at: [0, 4] }],
    dome: [{ at: [0, 0] }, { at: [2, 0], center: [0, 0] }, { at: [0, 2] }],
    'dome on its tip': [{ at: [0, -2], center: [0, 0] }, { at: [2, 0] }, { at: [0, 0] }],
    lens: [{ at: [0, 0] }, { at: [3, 0], center: [0, -4] }, { at: [0, 1] }],
    'pointed dome': [{ at: [0, 0] }, { at: [2, 0], center: [-3, 0] }, { at: [0, 4] }],
    trumpet: [{ at: [0, 0] }, { at: [2, 0], center: [2, 2], isHollow: true }, { at: [0, 2] }],
    'dimpled dome': [{ at: [0, 0] }, { at: [3, 0], center: [1, 0] }, { at: [0, Math.sqrt(3)] }],
    'half egg': [{ at: [0, 0] }, { at: [2, 0], center: [0, 0], radii: [2, 3.5] }, { at: [0, 3.5] }],
    'cut egg': [{ at: [0, -1.75] }, { at: [Math.sqrt(3), -1.75], center: [0, 0], radii: [2, 3.5] }, { at: [0, 3.5] }],
    barrel: [{ at: [0, -1.75] }, { at: [Math.sqrt(3), -1.75], center: [0, 0], radii: [2, 3.5] }, { at: [1.6, 2.1] }, { at: [0, 2.1] }],
    ball: [{ at: [0, -2], center: [0, 0] }, { at: [0, 2] }],
    lemon: [{ at: [0, -2], center: [-1.5, 0] }, { at: [0, 2] }],
    apple: [{ at: [0, -Math.sqrt(3)], center: [1, 0] }, { at: [0, Math.sqrt(3)] }],
    egg: [{ at: [0, -3.5], center: [0, 0], radii: [2, 3.5] }, { at: [0, 3.5] }],
    pill: [{ at: [0, -1], center: [0, 0], radii: [2.5, 1] }, { at: [0, 1] }]
}

/** Writes solids of revolution around the Z axis and knows their exact size. */
export class TurnedSolids {
    /** @type {string[]} Names of all shapes. */
    static names = Object.keys(profiles)
    /** @type {string[]} Names of the shapes that reach the axis. */
    static tipped = TurnedSolids.names.filter((name) => profiles[name].some(({ at }) => at[0] === 0))

    #file
    #profile
    #notation
    /** @type {Map<string, GeneratedStepFaces.DirectedEdge>} Edges along the profile that several faces share. */
    #meridians = new Map()

    /**
     * Builds a solid.
     * @param {string} name Shape.
     * @param {SolidNotation} [notation={}] Notation in the file.
     * @returns {{bytes: Uint8Array, area: number, volume: number}} STEP file with the size of the solid.
     */
    static build(name, notation = {}) {
        const solid = new TurnedSolids(profiles[name], notation)
        solid.#write()
        return { bytes: solid.#file.bytes(), ...TurnedSolids.#measure(solid.#profile, solid.#notation.sector) }
    }

    /**
     * Prepares an empty file.
     * @param {ProfileCorner[]} profile Closed profile.
     * @param {SolidNotation} notation Notation in the file.
     */
    constructor(profile, notation) {
        this.#file = new GeneratedStepFaces(notation.placeVertex)
        this.#profile = profile
        this.#notation = { axis: 1, directions: [1], phase: 0, arcs: [1], start: 0, offset: 0, sector: TAU, border: 'circles', ...notation }
    }

    /**
     * Writes all faces.
     * @returns {void}
     */
    #write() {
        const { arcs, start, offset, sector, border, isReversed = false } = this.#notation
        const isWhole = sector === TAU
        const circles = this.#profile.map(({ at }, index) => this.#writeCircle(at, start + index * offset, arcs[index % arcs.length]))
        const faces = this.#profile.flatMap((corner, index) => {
            const next = (index + 1) % this.#profile.length
            if (this.#runsAlongAxis(index)) {
                return []
            }
            // Seen from outside, the face is on the left of its first circle.
            const [first, second] = [circles[index], GeneratedStepFaces.reverse(circles[next])]
            return () => {
                const { surface, sameSense } = this.#writeSurface(index)
                if (isWhole && border !== 'seam') {
                    const wires = (isReversed ? [second, first] : [first, second]).filter((wire) => wire.length > 0)
                    const tips = [index, next].map((end) => this.#profile[end].at).filter(([radius]) => radius === 0)
                    const points = border === 'point' ? tips.map(([, height]) => [0, 0, height]) : []
                    this.#file.face(surface, wires, { sameSense, points })
                    return
                }
                const [left, right] = [start, isWhole ? start : start + sector].map((angle) => this.#writeMeridian(index, angle))
                this.#file.face(surface, [[...first, right, ...second, ...GeneratedStepFaces.reverse([left])]], { sameSense })
            }
        })
        if (!isWhole) {
            faces.push(
                () => this.#writeSide(start, false),
                () => this.#writeSide(start + sector, true)
            )
        }
        for (const write of isReversed ? faces.toReversed() : faces) {
            write()
        }
    }

    /**
     * Tests whether the way from a corner to the next one lies on the axis and bounds only the plane sides.
     * @param {number} index Number of the corner.
     * @returns {boolean} Whether no face belongs to it.
     */
    #runsAlongAxis(index) {
        const { at, center } = this.#profile[index]
        return !center && at[0] === 0 && this.#profile[(index + 1) % this.#profile.length].at[0] === 0
    }

    /**
     * Writes a circle around the axis, or its part in the sector.
     * @param {number[]} at Radius and height.
     * @param {number} start Angle at which the first edge starts.
     * @param {number} count Number of edges.
     * @returns {GeneratedStepFaces.DirectedEdge[]} Edges in the direction around the axis. A tip has none.
     */
    #writeCircle([radius, height], start, count) {
        if (radius === 0) {
            return []
        }
        const { sector } = this.#notation
        const corners = Array.from({ length: count + 1 }, (unused, index) =>
            TurnedSolids.#turn([radius, height], sector === TAU && index === count ? start : start + (index * sector) / count)
        )
        return corners.slice(1).map((corner, index) => this.#file.arc([0, 0, height], radius, corners[index], corner))
    }

    /**
     * Writes an edge along the profile or returns the one that is there already.
     * @param {number} index Number of the corner at which the edge starts.
     * @param {number} angle Angle around the axis.
     * @returns {GeneratedStepFaces.DirectedEdge} Edge to the next corner.
     */
    #writeMeridian(index, angle) {
        const key = this.#runsAlongAxis(index) ? `${index}` : `${index} ${angle}`
        if (!this.#meridians.has(key)) {
            const corner = this.#profile[index]
            const to = this.#profile[(index + 1) % this.#profile.length]
            const [start, end] = [corner, to].map(({ at }) => TurnedSolids.#turn(at, angle))
            const { hasCopies = false, directions, phase } = this.#notation
            const forward = hasCopies ? directions[index % directions.length] : 1
            if (!corner.center) {
                this.#meridians.set(key, this.#file.line(start, end))
            } else if (forward > 0) {
                this.#meridians.set(key, this.#file.edge(this.#writeArc(corner, angle, 1, hasCopies ? phase : 0).curve, start, end))
            } else {
                const [edge, isForward] = this.#file.edge(this.#writeArc(corner, angle, -1, phase).curve, end, start)
                this.#meridians.set(key, [edge, !isForward])
            }
        }
        return this.#meridians.get(key)
    }

    /**
     * Writes the circle or the ellipse to which an arc of the profile belongs.
     * @param {ProfileCorner} corner Corner at which the arc starts.
     * @param {number} angle Angle around the axis.
     * @param {1|-1} forward Direction of the curve along the profile.
     * @param {number} [phase=0] Angle at which the curve starts. For an ellipse, the closer end of its longer axis counts.
     * @returns {{curve: string, locate: (at: number[]) => number}} Curve reference, and a function that returns the curve parameter of a
     *     point of the profile.
     */
    #writeArc({ at, center, radii, isHollow = false }, angle, forward, phase = 0) {
        const direction = isHollow ? -forward : forward
        const size = radii ?? [0, 1].map(() => Math.hypot(at[0] - center[0], at[1] - center[1]))
        // The first radius of an ellipse is the longer one.
        const longer = radii && radii[1] > radii[0] ? TAU / 4 : 0
        const start = radii ? longer + Math.round((phase - longer) / Math.PI) * Math.PI : phase
        const reference = TurnedSolids.#turn([Math.cos(start), Math.sin(start)], angle)
        const inward = [direction * Math.sin(angle), -direction * Math.cos(angle), 0]
        const placement = this.#file.placement(TurnedSolids.#turn(center, angle), inward, reference)
        const sizes = (radii ? size.toSorted((first, second) => second - first) : [size[0]]).map((value) => value.toFixed(12))
        return {
            curve: this.#file.add(`${radii ? 'ELLIPSE' : 'CIRCLE'}('',${placement},${sizes})`),
            locate: ([radius, height]) => {
                const position = Math.atan2((height - center[1]) / size[1], (radius - center[0]) / size[0])
                return ((direction * (position - start)) % TAU) + TAU
            }
        }
    }

    /**
     * Writes a plane side of a sector.
     * @param {number} angle Angle around the axis.
     * @param {boolean} isLast Whether the sector ends there.
     * @returns {void}
     */
    #writeSide(angle, isLast) {
        const wire = this.#profile.map((corner, index) => this.#writeMeridian(index, angle))
        const outside = [Math.sin(angle), -Math.cos(angle), 0].map((value) => (isLast ? -value : value))
        const plane = this.#file.plane(this.#file.placement([0, 0, 0], outside, TurnedSolids.#turn([1, 0], angle)))
        this.#file.face(plane, [isLast ? GeneratedStepFaces.reverse(wire) : wire])
    }

    /**
     * Writes the surface of a face.
     * @param {number} index Number of the corner at which the face starts.
     * @returns {{surface: string, sameSense: boolean}} Surface, and whether its normal leads out of the solid.
     */
    #writeSurface(index) {
        const file = this.#file
        const { isNative = false, axis, directions, phase } = this.#notation
        const { at, center, radii, isHollow = false } = this.#profile[index]
        const [radius, height] = at
        const to = this.#profile[(index + 1) % this.#profile.length].at
        const [rise, lift] = [to[0] - radius, to[1] - height]
        const size = center ? Math.hypot(radius - center[0], height - center[1]) : 0
        /** @type {(z: number, direction: number) => string} Writes the frame of a native surface. */
        const place = (z, direction) => file.placement([0, 0, z], [0, 0, direction])
        // A circle that meets the axis has a native surface only when its center lies there.
        if (isNative && center && !radii && (center[0] === 0 || center[0] > size)) {
            const sizes = [...(center[0] > 0 ? [center[0]] : []), size].map((value) => value.toFixed(12))
            const type = center[0] > 0 ? 'TOROIDAL_SURFACE' : 'SPHERICAL_SURFACE'
            return { surface: file.add(`${type}('',${place(center[1], axis)},${sizes})`), sameSense: !isHollow }
        }
        if (isNative && !center && lift === 0) {
            // The solid is above a way that leads outwards.
            return { surface: file.plane(place(height, axis)), sameSense: rise * axis < 0 }
        }
        if (isNative && !center && rise === 0) {
            return { surface: file.add(`CYLINDRICAL_SURFACE('',${place(height, axis)},${radius}.)`), sameSense: lift > 0 }
        }
        if (isNative && !center) {
            // A native cone always widens along its axis.
            const surface = `CONICAL_SURFACE('',${place(height, Math.sign(rise * lift))},${radius}.,${Math.atan(Math.abs(rise / lift))})`
            return { surface: file.add(surface), sameSense: lift > 0 }
        }
        const forward = directions[index % directions.length]
        const start = forward > 0 ? at : to
        const profile = center
            ? this.#writeTurnedArc(index, forward, phase)
            : file.add(`LINE('',${file.point([start[0], 0, start[1]])},${this.#writeVector([forward * rise, 0, forward * lift])})`)
        const placement = file.add(`AXIS1_PLACEMENT('',${file.point([0, 0, 0])},${file.direction([0, 0, axis])})`)
        // The outside is on the right. There the normal of a curve that follows the way looks when the axis points up.
        return { surface: file.add(`SURFACE_OF_REVOLUTION('',${profile},${placement})`), sameSense: forward * axis > 0 }
    }

    /**
     * Writes the curve that sweeps a rounded face. A face from tip to tip has no circles that limit it, so its curve has to end there
     * unless an edge shows the way between both tips.
     * @param {number} index Number of the corner at which the arc starts.
     * @param {1|-1} forward Direction of the curve along the profile.
     * @param {number} phase Angle at which the curve starts.
     * @returns {string} Curve reference.
     */
    #writeTurnedArc(index, forward, phase) {
        const corner = this.#profile[index]
        const ends = [corner.at, this.#profile[(index + 1) % this.#profile.length].at]
        const { curve, locate } = this.#writeArc(corner, 0, forward, phase)
        const { isTrimmed = false, hasCopies = false } = this.#notation
        if (hasCopies || (!isTrimmed && ends.some(([radius]) => radius !== 0))) {
            return curve
        }
        const [first, last] = (forward > 0 ? ends : ends.toReversed()).map(locate)
        const limits = [first, last > first ? last : last + TAU].map((value) => `(PARAMETER_VALUE(${value.toFixed(15)}))`)
        return this.#file.add(`TRIMMED_CURVE('',${curve},${limits},.T.,.PARAMETER.)`)
    }

    /**
     * Writes a vector of length 1.
     * @param {number[]} direction Direction with any length.
     * @returns {string} Vector reference.
     */
    #writeVector(direction) {
        const length = Math.hypot(...direction)
        return this.#file.add(`VECTOR('',${this.#file.direction(direction.map((value) => value / length))},1.)`)
    }

    /**
     * Places a point of the profile.
     * @param {number[]} at Radius and height.
     * @param {number} angle Angle around the axis.
     * @returns {number[]} XYZ position.
     */
    static #turn([radius, height], angle) {
        return radius === 0 ? [0, 0, height] : [radius * Math.cos(angle), radius * Math.sin(angle), height]
    }

    /**
     * Measures the solid below a profile.
     * @param {ProfileCorner[]} profile Closed profile.
     * @param {number} sector Angle of the solid.
     * @returns {{area: number, volume: number}} Area of all faces, and space inside.
     */
    static #measure(profile, sector) {
        const steps = 400
        const points = profile.flatMap(({ at, center, radii, isHollow = false }, index) => {
            if (!center) {
                return [at]
            }
            const to = profile[(index + 1) % profile.length].at
            const [width, height] = radii ?? [0, 1].map(() => Math.hypot(at[0] - center[0], at[1] - center[1]))
            const [first, last] = [at, to].map((end) => Math.atan2((end[1] - center[1]) / height, (end[0] - center[0]) / width))
            const way = isHollow ? -((first - last + TAU) % TAU) : (last - first + TAU) % TAU
            return Array.from({ length: steps }, (unused, step) => {
                const angle = first + (step / steps) * way
                return [center[0] + width * Math.cos(angle), center[1] + height * Math.sin(angle)]
            })
        })
        // Two plane sides show the profile itself.
        const sides = sector === TAU ? 0 : 2
        return points.reduce(
            ({ area, volume }, [r, z], index) => {
                const [nextR, nextZ] = points[(index + 1) % points.length]
                return {
                    area: area + (sector * (r + nextR) * Math.hypot(nextR - r, nextZ - z) + sides * (r * nextZ - nextR * z)) / 2,
                    volume: volume + (sector * (r * r + r * nextR + nextR * nextR) * (nextZ - z)) / 6
                }
            },
            { area: 0, volume: 0 }
        )
    }
}
