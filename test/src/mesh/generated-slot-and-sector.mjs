import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'

/**
 * Generates a planar disk or a cylinder sector containing one or more two-spline slots.
 * @param {boolean} cylindrical Whether to wrap the outline and slots onto a cylinder.
 * @param {number[]} centers Horizontal slot centers measured along the developed support in mm.
 * @param {number} [phase=0.12] Angular origin of the developed cylinder chart in radians.
 * @returns {Uint8Array} Single trimmed analytic face.
 */
export function buildSlots(cylindrical, centers, phase = 0.12) {
    const step = new GeneratedStepFaces()
    const radius = 4
    const base = cylindrical ? step.add(`CYLINDRICAL_SURFACE('',${step.placement()},${radius}.)`) : step.plane()
    /**
     * Maps points from a developed chart to world coordinates, crossing the cylinder's zero meridian.
     * @param {number} s Arc length on the cylinder or X on the plane.
     * @param {number} t Axial height or Y on the plane.
     * @returns {number[]} Point on the analytic surface.
     */
    function position(s, t) {
        return cylindrical ? [radius * Math.cos(phase + s / radius), radius * Math.sin(phase + s / radius), t] : [s, t, 0]
    }
    const corners = [[-4, -2], [4, -2], [4, 2], [-4, 2]].map(([s, t]) => position(s, t))
    const [a, b, c, d] = corners
    const outline = cylindrical
        ? [
            step.arc([0, 0, -2], radius, a, b), step.line(b, c),
            step.arc([0, 0, 2], radius, c, d, { axis: [0, 0, -1] }), step.line(d, a)
        ]
        : [step.arc([0, 0, 0], 4, [4, 0, 0], [-4, 0, 0]), step.arc([0, 0, 0], 4, [-4, 0, 0], [4, 0, 0])]
    const holes = centers.map((center) => {
        /**
         * Traces a clockwise ellipse for the inner wire.
         * @param {number} angle Polar angle in radians.
         * @returns {number[]} Point on the hole in document coordinates.
         */
        const point = (angle) => position(center + 0.95 * Math.cos(angle), -0.55 * Math.sin(angle))
        return [0, Math.PI].map((first) => {
            const last = first + Math.PI
            return step.edge(step.interpolated(point, first, last, 8), point(first), point(last))
        })
    })
    step.face(base, [outline, ...holes])
    return step.bytes()
}

/**
 * Builds a cone sector with two meridians meeting at the apex or a finite strip with an axial notch.
 * @param {number} sweep Angular width in radians.
 * @param {boolean} apex Whether to collapse the short rail to a single vertex.
 * @param {boolean} reversed Whether to walk the wire in reverse.
 * @returns {Uint8Array} Surface patch whose lower and upper radii differ.
 */
export function buildConeSector(sweep, apex, reversed) {
    const step = new GeneratedStepFaces()
    const angle = Math.atan(0.5)
    const surface = step.add(`CONICAL_SURFACE('',${step.placement([0, 0, 2])},1.,${angle})`)
    const left = -0.37
    const right = left + sweep
    const levels = apex
        ? [[left, 0], [right, 6], [left, 6]]
        : [[left, 2], [right, 2], [right, 6], [left + sweep * 0.7, 6], [left + sweep * 0.7, 4],
            [left + sweep * 0.4, 4], [left + sweep * 0.4, 6], [left, 6]]
    const points = levels.map(([u, z]) => [z / 2 * Math.cos(u), z / 2 * Math.sin(u), z])
    const wire = points.map((start, index) => {
        const next = (index + 1) % points.length
        const end = points[next]
        if (start[2] !== end[2]) {
            return step.line(start, end)
        }
        const sign = levels[next][0] > levels[index][0] ? 1 : -1
        return step.arc([0, 0, start[2]], start[2] / 2, start, end, { axis: [0, 0, sign] })
    })
    step.face(surface, [reversed ? GeneratedStepFaces.reverse(wire) : wire])
    return step.bytes()
}
