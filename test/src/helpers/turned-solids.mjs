import { GeneratedStepFaces } from './generated-step-faces.mjs'

const TAU = 2 * Math.PI

/**
 * Corner of a profile and the way from there to the next corner.
 * @typedef {object} ProfileCorner
 * @property {number[]} at Radius and height.
 * @property {number[]} [center] Center of the quarter circle that leads counterclockwise to the next corner. Other ways are straight.
 */

/**
 * Notation of a solid in its file. None of it changes the shape.
 * @typedef {object} SolidNotation
 * @property {boolean} [isNative=false] Whether planes, cylinders, cones and tori replace the turned lines and circles.
 * @property {1|-1} [axis=1] Direction of the axis.
 * @property {(1|-1)[]} [directions=[1]] Directions of the turned curves along the profile, used in turn.
 * @property {number[]} [arcs=[1]] Numbers of edges in the circles, used in turn.
 * @property {number} [start=0] Angle at which the first circle starts.
 * @property {number} [offset=0] Angle between the first points of neighboring circles.
 * @property {boolean} [isReversed=false] Whether the file states the last face first and the upper circle of each face first.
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
    ]
}

/** Writes solids of revolution around the Z axis and knows their exact size. */
export class TurnedSolids {
    /** @type {string[]} Names of all shapes. */
    static names = Object.keys(profiles)

    /**
     * Builds a solid.
     * @param {string} name Shape.
     * @param {SolidNotation} [notation={}] Notation in the file.
     * @returns {{bytes: Uint8Array, area: number, volume: number}} STEP file with the size of the solid.
     */
    static build(name, notation = {}) {
        const { arcs = [1], start = 0, offset = 0, isReversed = false } = notation
        const file = new GeneratedStepFaces()
        const profile = profiles[name]
        const circles = profile.map(({ at }, index) =>
            TurnedSolids.#writeCircle(file, at, start + index * offset, arcs[index % arcs.length])
        )
        const faces = profile.map((corner, index) => {
            const next = (index + 1) % profile.length
            const piece = { ...corner, to: profile[next].at }
            /** @type {GeneratedStepFaces.DirectedEdge[]} Seen from outside, the face is on the left of its first circle. */
            const first = circles[index].map((edge) => [edge, true])
            const second = circles[next].toReversed().map((edge) => [edge, false])
            return () => {
                const { surface, sameSense } = TurnedSolids.#writeSurface(file, piece, index, notation)
                file.face(surface, isReversed ? [second, first] : [first, second], { sameSense })
            }
        })
        for (const write of isReversed ? faces.toReversed() : faces) {
            write()
        }
        return { bytes: file.bytes(), ...TurnedSolids.#measure(profile) }
    }

    /**
     * Writes a circle around the axis.
     * @param {GeneratedStepFaces} file File to extend.
     * @param {number[]} at Radius and height.
     * @param {number} start Angle at which the first edge starts.
     * @param {number} count Number of edges.
     * @returns {string[]} Edges in the direction around the axis.
     */
    static #writeCircle(file, [radius, height], start, count) {
        const corners = Array.from({ length: count }, (unused, index) => {
            const angle = start + (index * TAU) / count
            return [radius * Math.cos(angle), radius * Math.sin(angle), height]
        })
        return corners.map((corner, index) => file.arc([0, 0, height], radius, corner, corners[(index + 1) % count])[0])
    }

    /**
     * Writes the surface of a face.
     * @param {GeneratedStepFaces} file File to extend.
     * @param {ProfileCorner & {to: number[]}} piece Way from one corner to the next one.
     * @param {number} index Number of the face.
     * @param {SolidNotation} notation Notation in the file.
     * @returns {{surface: string, sameSense: boolean}} Surface, and whether its normal leads out of the solid.
     */
    static #writeSurface(file, { at: [radius, height], center, to }, index, { isNative = false, axis = 1, directions = [1] }) {
        const [rise, lift] = [to[0] - radius, to[1] - height]
        /** @type {(z: number, direction: number) => string} Writes the frame of a native surface. */
        const place = (z, direction) => file.placement([0, 0, z], [0, 0, direction])
        if (isNative && center) {
            return { surface: file.add(`TOROIDAL_SURFACE('',${place(center[1], axis)},${center[0]}.,1.)`), sameSense: true }
        }
        if (isNative && lift === 0) {
            // The solid is above a way that leads outwards.
            return { surface: file.plane(place(height, axis)), sameSense: rise * axis < 0 }
        }
        if (isNative && rise === 0) {
            return { surface: file.add(`CYLINDRICAL_SURFACE('',${place(height, axis)},${radius}.)`), sameSense: lift > 0 }
        }
        if (isNative) {
            // A native cone always widens along its axis.
            const surface = `CONICAL_SURFACE('',${place(height, Math.sign(rise * lift))},${radius}.,${Math.atan(Math.abs(rise / lift))})`
            return { surface: file.add(surface), sameSense: lift > 0 }
        }
        const forward = directions[index % directions.length]
        const curve = center
            ? `CIRCLE('',${file.placement([center[0], 0, center[1]], [0, -forward, 0])},1.)`
            : `LINE('',${file.point([radius, 0, height])},${TurnedSolids.#writeVector(file, [forward * rise, 0, forward * lift])})`
        const placement = file.add(`AXIS1_PLACEMENT('',${file.point([0, 0, 0])},${file.direction([0, 0, axis])})`)
        // The outside is on the right. There the normal of a curve that follows the way looks when the axis points up.
        return { surface: file.add(`SURFACE_OF_REVOLUTION('',${file.add(curve)},${placement})`), sameSense: forward * axis > 0 }
    }

    /**
     * Writes a vector of length 1.
     * @param {GeneratedStepFaces} file File to extend.
     * @param {number[]} direction Direction with any length.
     * @returns {string} Vector reference.
     */
    static #writeVector(file, direction) {
        const length = Math.hypot(...direction)
        return file.add(`VECTOR('',${file.direction(direction.map((value) => value / length))},1.)`)
    }

    /**
     * Measures the solid below a profile.
     * @param {ProfileCorner[]} profile Closed profile.
     * @returns {{area: number, volume: number}} Area of all faces, and space inside.
     */
    static #measure(profile) {
        const steps = 200
        const points = profile.flatMap(({ at, center }) =>
            Array.from({ length: center ? steps : 1 }, (unused, step) => {
                const angle = (step / steps) * (TAU / 4)
                const [x, y] = center ? [at[0] - center[0], at[1] - center[1]] : at
                return center
                    ? [center[0] + x * Math.cos(angle) - y * Math.sin(angle), center[1] + x * Math.sin(angle) + y * Math.cos(angle)]
                    : at
            })
        )
        return points.reduce(
            ({ area, volume }, [r, z], index) => {
                const [nextR, nextZ] = points[(index + 1) % points.length]
                return {
                    area: area + Math.PI * (r + nextR) * Math.hypot(nextR - r, nextZ - z),
                    volume: volume + (Math.PI * (r * r + r * nextR + nextR * nextR) * (nextZ - z)) / 3
                }
            },
            { area: 0, volume: 0 }
        )
    }
}
