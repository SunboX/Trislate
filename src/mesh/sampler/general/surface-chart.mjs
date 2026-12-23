import { CircularRevolutionParameters } from '../../../brep/surfaces/analytic/adaptors/circular-revolution-parameters.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { CurveGeometry, GeometryMath } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { Vector3 } from '../../../brep/placement/vector3-utils.mjs'
import { resolveBsplineSurfaceClosure } from '../../../brep/surfaces/bspline/domain/surface-closure.mjs'

const TAU = Math.PI * 2
const MERIDIAN_SAMPLES = 64
const MERIDIAN_ITERATIONS = 60
const COLLAPSE_SAMPLES = 8
const COLLAPSE_WIDTH = 1e-9
const STEP_ASIDE = 1e-3
// The middle comes first, because it becomes the new node. The other places have no simple ratio to it.
const LINE_PROBES = [0.5, 0.276, 0.724]

/** Gives every kind of surface the same view of its parameter plane: periods, limits, collapsed lines, evaluation and projection. */
export class SurfaceChart {
    #surface
    #tolerance
    #sphericalHalf
    #limits
    #periods
    #poles = null

    /**
     * Reads the parameterization of a surface.
     * @param {object} surface Surface descriptor in document units.
     * @param {number} tolerance Distance in document units below which two points count as the same.
     */
    constructor(surface, tolerance) {
        this.#surface = surface
        this.#tolerance = tolerance
        this.#sphericalHalf =
            surface.type === 'surface_of_revolution' ? CircularRevolutionParameters.resolveSphericalHalf(surface, tolerance) : null
        this.#limits = this.#sphericalHalf ? [[0, TAU], this.#sphericalHalf] : SurfaceChart.#resolveLimits(surface)
        this.#periods = [0, 1].map((axis) => this.#resolvePeriod(axis))
    }

    /** @returns {(number|null)[]} Period in U and V, or null for a parameter in which the surface is open. */
    get periods() {
        return this.#periods
    }

    /** @returns {(number[]|null)[]} Natural lower and upper limits of U and V, or null for an unlimited parameter. */
    get limits() {
        return this.#limits
    }

    /** @returns {boolean} Whether the surface has no border. Each parameter is then periodic or ends at two poles, as on a sphere. */
    get isClosed() {
        return (
            !this.#limits.includes(null) &&
            this.#limits.every((limits, axis) => this.#periods[axis] !== null || limits.every((value) => this.#isCollapsed(axis, value)))
        )
    }

    /** @returns {boolean} Whether the surface passes every place twice, as a full circle does that turns around its diameter. */
    get isDoubled() {
        return this.#sphericalHalf !== null
    }

    /** @returns {import('./types.mjs').SurfacePole[]} Parameter lines that collapse to a point, such as the apex of a cone. */
    get poles() {
        this.#poles ??= this.#collectPoles()
        return this.#poles
    }

    /**
     * Evaluates the surface at a point of the unrolled parameter plane.
     * @param {number[]} uv Surface parameters, which can lie in any period.
     * @returns {{position: number[], normal: number[]}} Position and unit normal. The normal of a collapsed line is that of its
     *     surroundings.
     */
    evaluate(uv) {
        const sample = AnalyticGeometry.evaluateSurface(this.#surface, this.#wrap(uv))
        // On a collapsed line, the derivatives of splines and profiles leave rounding noise, even when it has the length of a normal.
        const pole = ['bspline_surface', 'surface_of_revolution'].includes(this.#surface.type) && this.#poleLineAt(uv)
        if (!pole && SurfaceChart.#isUnit(sample.normal)) {
            return sample
        }
        for (const axis of pole ? [pole.axis] : [1, 0]) {
            const limits = this.#limits[axis]
            const middle = limits ? 0.5 * (limits[0] + limits[1]) : 0
            const beside = uv.slice()
            beside[axis] += (middle - beside[axis]) * STEP_ASIDE
            const { normal } = AnalyticGeometry.evaluateSurface(this.#surface, this.#wrap(beside))
            if (SurfaceChart.#isUnit(normal)) {
                return { position: sample.position, normal }
            }
        }
        return sample
    }

    /**
     * Evaluates the surface at a point of the unrolled parameter plane.
     * @param {number[]} uv Surface parameters, which can lie in any period.
     * @returns {import('./types.mjs').SurfacePoint} Parameters together with the evaluated position and normal.
     */
    locate(uv) {
        const { position, normal } = this.evaluate(uv)
        return { uv, position, normal }
    }

    /**
     * Tests whether the chord between two places follows the surface.
     *
     * The distance is measured along the normal, because the parameters can run unevenly. A test in the middle alone would miss a wave
     * that the line crosses once or twice, since its middle then lies on the chord as well.
     * @param {import('./types.mjs').SurfacePoint} from Start of a straight line in the parameter plane.
     * @param {import('./types.mjs').SurfacePoint} to End of the line.
     * @param {import('./types.mjs').RefinementLimits} limits Allowed distance, angle and size.
     * @returns {import('./types.mjs').SurfacePoint|null} Middle of the line when it needs a node, otherwise null.
     */
    findMissingNode(from, to, { deflection, angle, minimumSize }) {
        const interpolate = (key, share) => from[key].map((value, axis) => value + share * (to[key][axis] - value))
        const probe = (share) => this.locate(interpolate('uv', share))
        const measureOffset = ({ position }, share) => {
            const chordPoint = interpolate('position', share)
            return position.map((value, axis) => value - chordPoint[axis])
        }
        const middle = probe(LINE_PROBES[0])
        const extent = Math.max(
            SurfaceChart.distance(from.position, to.position),
            // Both ends of a line around a closed surface can be the same point.
            2 * Math.hypot(...measureOffset(middle, LINE_PROBES[0]))
        )
        if (extent <= 2 * minimumSize) {
            return null
        }
        const isMissing = LINE_PROBES.some((share, index) => {
            const point = index === 0 ? middle : probe(share)
            const height = Math.abs(SurfaceChart.#dot(measureOffset(point, share), point.normal))
            const lowest = Math.min(
                SurfaceChart.#dot(from.normal, to.normal),
                SurfaceChart.#dot(from.normal, point.normal),
                SurfaceChart.#dot(point.normal, to.normal)
            )
            return height > deflection || lowest < Math.cos(angle)
        })
        return isMissing ? middle : null
    }

    /**
     * Measures the distance between two points.
     * @param {number[]} first XYZ position.
     * @param {number[]} second XYZ position.
     * @returns {number} Distance.
     */
    static distance(first, second) {
        return Math.hypot(first[0] - second[0], first[1] - second[1], first[2] - second[2])
    }

    /**
     * Measures the distance of a point from a chord.
     * @param {number[]} point XYZ position.
     * @param {number[]} start Start of the chord.
     * @param {number[]} end End of the chord, which can be its start again.
     * @returns {number} Distance.
     */
    static distanceToSegment(point, start, end) {
        const direction = end.map((value, axis) => value - start[axis])
        const offset = point.map((value, axis) => value - start[axis])
        const square = SurfaceChart.#dot(direction, direction)
        const share = square > 0 ? Math.min(Math.max(SurfaceChart.#dot(offset, direction) / square, 0), 1) : 0
        return Math.hypot(...offset.map((value, axis) => value - share * direction[axis]))
    }

    /**
     * Computes the dot product of two vectors.
     * @param {number[]} first XYZ vector.
     * @param {number[]} second XYZ vector.
     * @returns {number} Sum of the products.
     */
    static #dot(first, second) {
        return first[0] * second[0] + first[1] * second[1] + first[2] * second[2]
    }

    /**
     * Finds the collapsed line that contains a point of the parameter plane.
     * @param {number[]} uv Surface parameters.
     * @returns {import('./types.mjs').SurfacePole|undefined} Pole, or nothing for a regular point.
     */
    #poleLineAt(uv) {
        return this.poles.find(({ axis, value }) => {
            const limits = this.#limits[axis]
            return Math.abs(uv[axis] - value) <= COLLAPSE_WIDTH * (limits ? limits[1] - limits[0] : 1)
        })
    }

    /**
     * Tests the length of a normal.
     * @param {number[]} normal Vector from an evaluation.
     * @returns {boolean} Whether the surface has a normal at this place.
     */
    static #isUnit(normal) {
        return Math.abs(GeometryMath.vectorLength(normal) - 1) < 1e-3
    }

    /**
     * Finds the parameters of a point on the surface.
     * @param {number[]} position XYZ position in document units.
     * @returns {number[]} Surface parameters in the natural period.
     */
    project(position) {
        const uv = AnalyticGeometry.projectToSurface(this.#surface, position)
        return this.#sphericalHalf ? CircularRevolutionParameters.moveIntoHalf(uv, this.#sphericalHalf) : uv
    }

    /**
     * Finds the second parameters of a place on a doubled surface.
     * @param {number[]} uv Surface parameters.
     * @returns {number[]} Parameters beyond the upper pole, where the surface has the opposite normal.
     */
    mirror([u, v]) {
        return [u + Math.PI, 2 * this.#sphericalHalf[1] - v]
    }

    /**
     * Moves the periodic parameters by whole periods until they are as close as possible to a neighbor.
     * @param {number[]} uv Surface parameters.
     * @param {number[]} neighbor Parameters of the neighboring node.
     * @returns {number[]} Equivalent parameters without a jump.
     */
    continueFrom(uv, neighbor) {
        return uv.map((value, axis) => {
            const period = this.#periods[axis]
            return period ? value - Math.round((value - neighbor[axis]) / period) * period : value
        })
    }

    /**
     * Finds the collapsed line on which a point lies.
     * @param {number[]} position XYZ position in document units.
     * @returns {import('./types.mjs').SurfacePole|null} Pole at this place, or null for a regular point.
     */
    poleAt(position) {
        return this.poles.find((pole) => PointDistance.between(position, pole.position) <= this.#tolerance) ?? null
    }

    /**
     * Measures how long one unit of each parameter is on the surface.
     * @param {number[][]} uvs Places at which to measure.
     * @returns {number[]} Mean length per unit in U and V, in document units.
     */
    measureScale(uvs) {
        const sums = [0, 0]
        for (const uv of uvs) {
            for (const axis of [0, 1]) {
                const step = 1e-4 * (this.#limits[axis] ? this.#limits[axis][1] - this.#limits[axis][0] : 1)
                const beside = [uv.slice(), uv.slice()]
                beside[0][axis] -= step
                beside[1][axis] += step
                const [first, last] = beside.map((point) => AnalyticGeometry.evaluateSurface(this.#surface, this.#wrap(point)).position)
                sums[axis] += PointDistance.between(first, last) / (2 * step)
            }
        }
        return sums.map((sum) => (sum > 0 ? sum / uvs.length : 1))
    }

    /**
     * Returns the natural parameter limits of a surface.
     * @param {object} surface Surface descriptor.
     * @returns {(number[]|null)[]} Limits in U and V, or null where the surface has none.
     */
    static #resolveLimits(surface) {
        switch (surface.type) {
            case 'cylinder':
            case 'cone':
                return [[0, TAU], null]
            case 'sphere':
                return [
                    [0, TAU],
                    [-Math.PI / 2, Math.PI / 2]
                ]
            case 'torus':
                return [
                    [0, TAU],
                    [0, TAU]
                ]
            case 'surface_of_revolution':
                return [[0, TAU], SurfaceChart.#curveLimits(surface.basisCurve)]
            case 'linear_extrusion':
                return [SurfaceChart.#curveLimits(surface.basisCurve), null]
            case 'bspline_surface':
                return [surface.uDomain, surface.vDomain]
            default:
                return [null, null]
        }
    }

    /**
     * Returns the parameter limits of a profile curve.
     * @param {object} curve Curve descriptor.
     * @returns {number[]|null} Limits, or null for an unlimited curve.
     */
    static #curveLimits(curve) {
        return curve.domain ?? (['circle', 'ellipse'].includes(curve.type) ? [0, TAU] : null)
    }

    /**
     * Tests whether the surface closes in one parameter.
     * @param {0|1} axis U or V.
     * @returns {number|null} Period, or null for an open parameter.
     */
    #resolvePeriod(axis) {
        const limits = this.#limits[axis]
        const { type, basisCurve } = this.#surface
        if (!limits) {
            return null
        }
        const length = limits[1] - limits[0]
        if (this.#sphericalHalf) {
            return axis === 0 ? length : null
        }
        if (type === 'bspline_surface') {
            return resolveBsplineSurfaceClosure(this.#surface, axis, this.#tolerance, this.#tolerance).closed ? length : null
        }
        if ((type === 'surface_of_revolution' && axis === 1) || type === 'linear_extrusion') {
            const [first, middle, last] = [limits[0], 0.5 * (limits[0] + limits[1]), limits[1]].map((parameter) =>
                CurveGeometry.evaluatePoint(basisCurve, parameter)
            )
            const gap = PointDistance.between(first, last)
            return gap <= this.#tolerance && gap < PointDistance.between(first, middle) ? length : null
        }
        return type === 'sphere' && axis === 1 ? null : length
    }

    /**
     * Moves periodic parameters into the natural period.
     * @param {number[]} uv Surface parameters.
     * @returns {number[]} Equivalent parameters within the limits.
     */
    #wrap(uv) {
        return uv.map((value, axis) => {
            const period = this.#periods[axis]
            const limits = this.#limits[axis]
            if (!period) {
                return this.#surface.type === 'bspline_surface' ? Math.min(limits[1], Math.max(limits[0], value)) : value
            }
            return value >= limits[0] && value <= limits[1] ? value : value - Math.floor((value - limits[0]) / period) * period
        })
    }

    /**
     * Finds all collapsed parameter lines.
     * @returns {import('./types.mjs').SurfacePole[]} Poles of the surface.
     */
    #collectPoles() {
        const surface = this.#surface
        let values = []
        if (surface.type === 'cone') {
            values = [-surface.radius / Math.tan(surface.semiAngle)]
        } else if (surface.type === 'sphere') {
            values = this.#limits[1]
        } else if (surface.type === 'surface_of_revolution') {
            values = this.#axisCrossings()
        } else if (surface.type === 'bspline_surface') {
            return [0, 1].flatMap((axis) =>
                this.#limits[axis].filter((value) => this.#isCollapsed(axis, value)).map((value) => this.#pole(axis, value))
            )
        }
        return values.filter(Number.isFinite).map((value) => this.#pole(1, value))
    }

    /**
     * Describes one collapsed line.
     * @param {0|1} axis Constant parameter.
     * @param {number} value Its value.
     * @returns {import('./types.mjs').SurfacePole} Pole with its position.
     */
    #pole(axis, value) {
        const uv = this.#limits.map((limits) => (limits ? 0.5 * (limits[0] + limits[1]) : 0))
        uv[axis] = value
        return { axis, value, position: AnalyticGeometry.evaluateSurface(this.#surface, uv).position }
    }

    /**
     * Tests whether a boundary line of the natural parameter range is a single point.
     * @param {0|1} axis Constant parameter.
     * @param {number} value Its value.
     * @returns {boolean} Whether all points of the line coincide.
     */
    #isCollapsed(axis, value) {
        const limits = this.#limits[1 - axis]
        const points = Array.from({ length: COLLAPSE_SAMPLES + 1 }, (unused, index) => {
            const uv = [value, value]
            uv[1 - axis] = limits[0] + ((limits[1] - limits[0]) * index) / COLLAPSE_SAMPLES
            return AnalyticGeometry.evaluateSurface(this.#surface, uv).position
        })
        return points.every((point) => PointDistance.between(point, points[0]) <= this.#tolerance)
    }

    /**
     * Finds the places where the profile of a revolution meets the axis.
     * @returns {number[]} Profile parameters.
     */
    #axisCrossings() {
        const { basisCurve, origin, zAxis } = this.#surface
        const axis = Vector3.normalize(zAxis)
        /**
         * Measures the distance of a profile point from the axis.
         * @param {number} parameter Profile parameter.
         * @returns {number} Radius in document units.
         */
        const radius = (parameter) => {
            const offset = Vector3.subtract(CurveGeometry.evaluatePoint(basisCurve, parameter), origin)
            return GeometryMath.vectorLength(Vector3.cross(offset, axis))
        }
        const limits = this.#limits[1]
        if (!limits) {
            return SurfaceChart.#lineAxisCrossing(basisCurve, origin, axis).filter((parameter) => radius(parameter) <= this.#tolerance)
        }
        const step = (limits[1] - limits[0]) / MERIDIAN_SAMPLES
        const radii = Array.from({ length: MERIDIAN_SAMPLES + 1 }, (unused, index) => radius(limits[0] + step * index))
        const crossings = []
        for (let index = 0; index <= MERIDIAN_SAMPLES; index += 1) {
            if (radii[index] > (radii[index - 1] ?? Infinity) || radii[index] > (radii[index + 1] ?? Infinity)) {
                continue
            }
            let low = Math.max(limits[0], limits[0] + step * (index - 1))
            let high = Math.min(limits[1], limits[0] + step * (index + 1))
            for (let iteration = 0; iteration < MERIDIAN_ITERATIONS; iteration += 1) {
                const third = (high - low) / 3
                if (radius(low + third) <= radius(high - third)) {
                    high -= third
                } else {
                    low += third
                }
            }
            const parameter = 0.5 * (low + high)
            if (radius(parameter) <= this.#tolerance && crossings.every((other) => Math.abs(other - parameter) > step)) {
                crossings.push(parameter)
            }
        }
        return crossings
    }

    /**
     * Finds the point of a straight profile that is closest to the axis.
     * @param {object} line Line descriptor.
     * @param {number[]} origin Point on the axis.
     * @param {number[]} axis Unit direction of the axis.
     * @returns {number[]} One parameter, or none when the line is parallel to the axis or is no line.
     */
    static #lineAxisCrossing(line, origin, axis) {
        const [first, second] = [0, 1].map((parameter) => CurveGeometry.evaluatePoint(line, parameter))
        const across = (vector) => Vector3.subtract(vector, Vector3.scale(axis, Vector3.dot(vector, axis)))
        const direction = across(Vector3.subtract(second, first))
        const length = Vector3.dot(direction, direction)
        return length > 0 ? [-Vector3.dot(across(Vector3.subtract(first, origin)), direction) / length] : []
    }
}

/** Measures distances between points. */
class PointDistance {
    /**
     * Returns the distance between two points.
     * @param {number[]} first XYZ position.
     * @param {number[]} second XYZ position.
     * @returns {number} Euclidean distance.
     */
    static between(first, second) {
        return Math.hypot(first[0] - second[0], first[1] - second[1], first[2] - second[2])
    }
}
