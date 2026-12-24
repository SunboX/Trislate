import { GeneratedStepFaces } from './generated-step-faces.mjs'

const TAU = 2 * Math.PI
const HEIGHT = 5.65
const MAJOR = 2.6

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
 * Shape of a column. The edges of its wall are ellipses unless the profile is a circle and the end is level.
 * @typedef {object} ColumnShape
 * @property {'extrusion'|'closed spline'|'cylinder'|'turned line'|'turned line against the axis'} [support='extrusion'] Surface of the
 *     wall. The last three have the profile of a circle.
 * @property {number} [minor=MAJOR] Second radius of the profile. The first one is always the same.
 * @property {number[]} slopes Rise of the lower and of the upper end along X.
 * @property {number} start Angle at which the lower edge starts.
 * @property {number} [offset=0] Angle from there to the start of the upper edge. Only a wall without a seam can have one.
 * @property {1|-1} run Direction of the lower edge around the axis. The upper edge runs the other way.
 * @property {boolean} [hasSeam=true] Whether a line connects the two edges.
 * @property {boolean} [hasCaps=true] Whether two planes close the body.
 */

/**
 * Builds a column. Planes cut it off at both ends.
 * @param {ColumnShape} shape Shape of the column.
 * @returns {{bytes: Uint8Array, area: number, volume: number}} STEP file with the exact size of the body.
 */
export function buildColumn({ support = 'extrusion', minor = MAJOR, slopes, start, offset = 0, run, hasSeam = true, hasCaps = true }) {
    const file = new GeneratedStepFaces()
    const vertices = slopes.map((slope, end) => {
        const angle = start + end * offset
        return [MAJOR * Math.cos(angle), minor * Math.sin(angle), end * HEIGHT + slope * MAJOR * Math.cos(angle)]
    })
    const planes = slopes.map((slope, end) => {
        const length = Math.hypot(1, slope)
        return {
            length,
            normal: [-slope / length, 0, 1 / length],
            reference: [1 / length, 0, slope / length],
            center: [0, 0, end * HEIGHT]
        }
    })
    /** @type {(end: number, direction: number) => string} Writes the curve in which a plane cuts the wall. */
    const writeCurve = (end, direction) => {
        const { length, normal, reference, center } = planes[end]
        const axis = normal.map((value) => value * direction)
        const placement = file.placement(center, axis, reference)
        return length === 1 && minor === MAJOR
            ? file.add(`CIRCLE('',${placement},${MAJOR})`)
            : file.add(`ELLIPSE('',${placement},${MAJOR * length},${minor})`)
    }
    const directions = [run, -run]
    const edges = directions.map((direction, end) => file.edge(writeCurve(end, direction), vertices[end], vertices[end])[0])
    const surface = writeSupport(file, support, minor)
    /** @type {[string, boolean][]} The wall is on the left of its lower edge around the axis and of its upper edge the other way. */
    const [lower, upper] = edges.map((edge) => [edge, run > 0])
    // The normal of a turned line that runs against the axis looks inwards.
    const sameSense = support !== 'turned line against the axis'
    if (hasSeam) {
        const [seam] = file.line(vertices[0], vertices[1])
        file.face(surface, [[lower, [seam, true], upper, [seam, false]]], { sameSense })
    } else {
        file.face(surface, [[lower], [upper]], { sameSense })
    }
    if (hasCaps) {
        planes.forEach(({ normal, reference, center }, end) => {
            const outside = normal.map((value) => (end === 0 ? -value : value))
            file.face(file.plane(file.placement(center, outside, reference)), [[[edges[end], run < 0]]])
        })
    }

    const pieces = 2000
    const step = TAU / pieces
    let area = hasCaps ? planes.reduce((sum, { length }) => sum + Math.PI * MAJOR * minor * length, 0) : 0
    for (let piece = 0; piece < pieces; piece += 1) {
        const angle = (piece + 0.5) * step
        const width = Math.hypot(MAJOR * Math.sin(angle), minor * Math.cos(angle)) * step
        area += width * (HEIGHT + (slopes[1] - slopes[0]) * MAJOR * Math.cos(angle))
    }
    return { bytes: file.bytes(), area, volume: Math.PI * MAJOR * minor * HEIGHT }
}

/**
 * Writes the surface of the wall.
 * @param {GeneratedStepFaces} file File to extend.
 * @param {ColumnShape['support']} support Kind of surface.
 * @param {number} minor Second radius of the profile.
 * @returns {string} Surface reference.
 */
function writeSupport(file, support, minor) {
    const profile = file.placement()
    if (support === 'cylinder') {
        return file.add(`CYLINDRICAL_SURFACE('',${profile},${MAJOR})`)
    }
    if (support === 'extrusion') {
        const basis = minor === MAJOR ? `CIRCLE('',${profile},${MAJOR})` : `ELLIPSE('',${profile},${MAJOR},${minor})`
        const vector = file.add(`VECTOR('',${file.direction([0, 0, 1])},1.)`)
        return file.add(`SURFACE_OF_LINEAR_EXTRUSION('',${file.add(basis)},${vector})`)
    }
    if (support === 'closed spline') {
        const rows = CIRCLE_POLES.map(({ pole: [x, y] }) => [-3, HEIGHT + 3].map((z) => file.point([MAJOR * x, minor * y, z])))
        const weights = CIRCLE_POLES.map(({ weight }) => `(${weight.toFixed(15)},${weight.toFixed(15)})`)
        return file.add(
            `(BOUNDED_SURFACE()B_SPLINE_SURFACE(2,1,(${rows.map((row) => `(${row})`)}),.UNSPECIFIED.,.T.,.F.,.F.)` +
                'B_SPLINE_SURFACE_WITH_KNOTS((3,2,2,2,3),(2,2),(0.,0.25,0.5,0.75,1.),(0.,1.),.UNSPECIFIED.)' +
                `GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_SURFACE((${weights}))REPRESENTATION_ITEM('')SURFACE())`
        )
    }
    const direction = support === 'turned line' ? 1 : -1
    const line = file.add(`LINE('',${file.point([MAJOR, 0, 1])},${file.add(`VECTOR('',${file.direction([0, 0, direction])},1.)`)})`)
    const axis = file.add(`AXIS1_PLACEMENT('',${file.point([0, 0, 0])},${file.direction([0, 0, 1])})`)
    return file.add(`SURFACE_OF_REVOLUTION('',${line},${axis})`)
}
