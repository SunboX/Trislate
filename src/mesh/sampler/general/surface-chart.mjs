import { CircularRevolutionParameters } from '../../../brep/surfaces/analytic/adaptors/revolution-parameters.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { CurveGeometry, GeometryMath } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { Vector3 } from '../../../brep/placement/vector3-utils.mjs'
import { resolveBsplineSurfaceClosure } from '../../../brep/surfaces/bspline/surface-domain.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { PolygonTriangulation } from './polygon-triangulation.mjs'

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

    /**
     * Tests whether a surface continues without limit in one parameter, as a cylinder does. Such a surface always has a border.
     * @param {object} surface Surface descriptor.
     * @returns {boolean} Whether one of its parameters has no natural limits. The profile of a surface of revolution can get other
     *     limits in a chart, so it counts as limited.
     */
    static isUnlimited(surface) {
        return surface.type !== 'surface_of_revolution' && SurfaceChart.#resolveLimits(surface).includes(null)
    }

    /**
     * Measures the natural range of a surface.
     * @param {object} surface Surface descriptor.
     * @returns {number[]} Extent in U and V, or Infinity for a parameter without limits.
     */
    static measureExtents(surface) {
        return SurfaceChart.#resolveLimits(surface).map((limits) => (limits ? limits[1] - limits[0] : Infinity))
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
     * The height above the chord is measured along the normal, because the parameters can run unevenly. A chord can also leave its line
     * within the surface, as around the flat side of a ring. A test in the middle alone would miss a wave that the line crosses once or
     * twice, since its middle then lies on the chord as well.
     * @param {import('./types.mjs').SurfacePoint} from Start of a straight line in the parameter plane.
     * @param {import('./types.mjs').SurfacePoint} to End of the line.
     * @param {import('./types.mjs').RefinementLimits} limits Allowed distances, angle and size.
     * @returns {import('./types.mjs').SurfacePoint|null} Middle of the line when it needs a node, otherwise null.
     */
    findMissingNode(from, to, { deflection, drift, angle, minimumSize }) {
        /**
         * Interpolates between both ends.
         * @param {'uv'|'position'} key Coordinates to interpolate.
         * @param {number} share Place on the line, from 0 at its start to 1 at its end.
         * @returns {number[]} Coordinates.
         */
        const interpolate = (key, share) => from[key].map((value, axis) => value + share * (to[key][axis] - value))
        /**
         * Evaluates the surface below a place on the line.
         * @param {number} share Place on the line.
         * @returns {import('./types.mjs').SurfacePoint} Point of the surface.
         */
        const probe = (share) => this.locate(interpolate('uv', share))
        /**
         * Compares a point of the surface with the chord.
         * @param {import('./types.mjs').SurfacePoint} point Point of the surface.
         * @param {number} share Its place on the line.
         * @returns {number[]} Vector from the chord to the point.
         */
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
            const distance = SurfaceChart.distanceToSegment(point.position, from.position, to.position)
            const lowest = Math.min(
                SurfaceChart.#dot(from.normal, to.normal),
                SurfaceChart.#dot(from.normal, point.normal),
                SurfaceChart.#dot(point.normal, to.normal)
            )
            return height > deflection || distance > drift || lowest < Math.cos(angle)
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
     * Tests whether two nodes are the same place of the surface in different periods.
     * @param {import('./types.mjs').ChartNode} node Node of a loop.
     * @param {import('./types.mjs').ChartNode} other Node of the same loop.
     * @returns {boolean} Whether they share one position, but not the period of their parameters.
     */
    isRepetition(node, other) {
        return (
            this.#periods.some((period, axis) => period !== null && Math.abs(node.uv[axis] - other.uv[axis]) > 0.5 * period) &&
            PointDistance.between(node.position, other.position) <= this.#tolerance
        )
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
     * Tests whether a place lies on the half of a doubled surface that the natural limits leave out.
     * @param {number[]} uv Surface parameters in any period.
     * @returns {boolean} Whether the surface shows its other side there, so that the left of a path is its right on the first half.
     */
    showsOtherSide([, v]) {
        return this.#sphericalHalf !== null && CircularRevolutionParameters.moveIntoHalf([0, v], this.#sphericalHalf)[0] !== 0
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

const MAX_NODES = 100_000
const FLIP_TOLERANCE = 1e-12
const MAX_FLIPS_PER_EDGE = 64
const COVER_TOLERANCE = 1e-6
const FLAT_TOLERANCE = 1e-12
const RELATIVE_MINIMUM_SPAN = 2 ** -11
const RELATIVE_CLEARANCE = 0.25
const EDGE_STRIDE = 2 ** 26

/**
 * Meshes one region of the parameter plane.
 *
 * The sides of the wires stay as they are, because neighboring faces use the same nodes. Edges inside the region are flipped until
 * the triangles are as regular as possible and divided until they follow the surface.
 */
export class RegionMesh {
    #chart
    #limits
    #nodes = []
    #points = []
    /**
     * Places of the nodes on the surface. A wire node can lie beside the surface, and no division would make this distance smaller.
     * @type {import('./types.mjs').SurfacePoint[]}
     */
    #surfacePoints = []
    #scale
    #triangles
    #edges = new Map()
    #fixed = new Set()
    /** @type {Map<number, number[]>} Next nodes on the wires. */
    #wireNeighbors = new Map()
    #isSimple
    #span
    /** @type {number[]} Numbers of the triangles that changed since the refinement began. */
    #changed = []

    /**
     * Triangulates the nodes of the wires.
     * @param {import('./types.mjs').TrimmedRegion} region Outer polygon and holes.
     * @param {SurfaceChart} chart Parameter plane of the surface.
     * @param {import('./types.mjs').RefinementLimits} limits Limits for the interior.
     */
    constructor(region, chart, limits) {
        this.#chart = chart
        this.#limits = limits
        const step = Math.ceil(region.outer.length / 32)
        this.#scale = chart.measureScale(region.outer.filter((node, index) => index % step === 0).map((node) => node.uv))
        const registry = new Map()
        const [outer, ...holes] = [region.outer, ...region.holes].map((wire) => wire.map((node) => this.#register(node, registry)))
        for (const wire of [outer, ...holes]) {
            for (const [index, node] of wire.entries()) {
                const next = wire[(index + 1) % wire.length]
                this.#fixed.add(RegionMesh.#undirectedKey(node, next))
                this.#wireNeighbors.set(node, [...(this.#wireNeighbors.get(node) ?? []), next])
                this.#wireNeighbors.set(next, [...(this.#wireNeighbors.get(next) ?? []), node])
            }
        }
        this.boundaryNodeCount = this.#nodes.length
        this.#triangles = new PolygonTriangulation(this.#points).triangulate(outer, holes)
        this.#isSimple = this.#coversOnce([outer, ...holes])
        for (const [index, triangle] of this.#triangles.entries()) {
            this.#store(index, triangle)
        }
        this.#legalize(this.#triangles.flatMap(([first, second, third]) => [first, second, second, third, third, first]))
    }

    /** @returns {{position: number[], uv: number[], normal: number[]}[]} Nodes of the wires in their order, followed by those inside. */
    get nodes() {
        return this.#nodes
    }

    /** @returns {number[][]} Triangles that run counterclockwise in the parameter plane. */
    get triangles() {
        return this.#triangles
    }

    /**
     * @returns {boolean} Whether the triangles cover the region once. Wires that cross or lie in a hole of others bound no region, and
     *     neither do coarse polygons that collapse to a line.
     */
    get isSimple() {
        return this.#isSimple
    }

    /**
     * Compares the area of all triangles with that between the wires. Triangles with the wrong direction increase the first one only.
     * @param {number[][]} wires Outer polygon and holes.
     * @returns {boolean} Whether both agree.
     */
    #coversOnce(wires) {
        const read = (nodes) => nodes.map((node) => this.#points[node])
        const enclosed = wires.reduce((sum, wire) => sum + PlanarGeometry.signedArea2D(read(wire)), 0)
        const covered = this.#triangles.reduce((sum, triangle) => sum + Math.abs(PlanarGeometry.signedArea2D(read(triangle))), 0)
        const extents = [0, 1].map((axis) => {
            const values = this.#points.map((point) => point[axis])
            return values.reduce((first, second) => Math.max(first, second)) - values.reduce((first, second) => Math.min(first, second))
        })
        this.#span = Math.max(...extents)
        return enclosed > FLAT_TOLERANCE * this.#span ** 2 && Math.abs(covered - enclosed) <= COVER_TOLERANCE * extents[0] * extents[1]
    }

    /**
     * Adds nodes where the triangles leave the surface.
     * @returns {void}
     */
    refine() {
        const settled = new Set()
        // Every division appends the numbers of the triangles that it changes, and this loop reaches them as well.
        this.#changed = [...this.#triangles.keys()]
        for (const index of this.#changed) {
            if (this.#nodes.length >= MAX_NODES) {
                return
            }
            const triangle = this.#triangles[index]
            if (settled.has(triangle)) {
                continue
            }
            const edge = this.#findLongestMissingEdge(triangle, settled)
            const middle = edge ? null : this.#findMissingCenter(triangle)
            if (edge) {
                this.#divideEdge(...edge)
            } else if (middle) {
                this.#divideTriangle(index, middle)
            } else {
                settled.add(triangle)
            }
        }
    }

    /**
     * Finds the longest side of a triangle that needs a node.
     * @param {number[]} triangle Node indexes.
     * @param {Set<number|number[]>} settled Sides and triangles that need no node. Receives the tested sides.
     * @returns {[number, number, import('./types.mjs').SurfacePoint]|null} Ends of the side and its new node, or null.
     */
    #findLongestMissingEdge(triangle, settled) {
        let longest = null
        let greatestSpan = RELATIVE_MINIMUM_SPAN * this.#span
        for (const [corner, first] of triangle.entries()) {
            const second = triangle[(corner + 1) % 3]
            const key = RegionMesh.#undirectedKey(first, second)
            const [start, end] = [this.#points[first], this.#points[second]]
            const span = Math.hypot(end[0] - start[0], end[1] - start[1])
            if (settled.has(key) || this.#fixed.has(key) || span <= greatestSpan) {
                continue
            }
            const [from, to] = [first, second].map((node) => this.#surfacePoints[node])
            const clearance = this.#measureClearance(first, second)
            // The sides of the wires stay as they are. An edge that leaves one of them at a small angle would be halved again and again
            // when the normals turn along the wire, so it only has to follow the surface.
            const isBeside = clearance < RELATIVE_CLEARANCE * SurfaceChart.distance(from.position, to.position)
            const limits = isBeside ? { ...this.#limits, angle: Math.PI } : this.#limits
            const middle = clearance > this.#limits.deflection ? this.#chart.findMissingNode(from, to, limits) : null
            if (middle) {
                longest = [first, second, middle]
                greatestSpan = span
            } else {
                settled.add(key)
            }
        }
        return longest
    }

    /**
     * Measures how close the middle of an edge is to the sides of the wires that meet at its ends.
     * @param {number} first Start of the edge.
     * @param {number} second End of the edge.
     * @returns {number} Smallest distance, or infinity when no end lies on a wire.
     */
    #measureClearance(first, second) {
        const [from, to] = [first, second].map((node) => this.#surfacePoints[node].position)
        const middle = from.map((value, axis) => 0.5 * (value + to[axis]))
        return Math.min(
            Infinity,
            ...[first, second].flatMap((node) =>
                (this.#wireNeighbors.get(node) ?? []).map((neighbor) =>
                    SurfaceChart.distanceToSegment(middle, this.#surfacePoints[node].position, this.#surfacePoints[neighbor].position)
                )
            )
        )
    }

    /**
     * Adds a node, or returns the node of another wire at the same place.
     * @param {import('./types.mjs').ChartNode} node Node of a wire or of the interior.
     * @param {Map<string, number>|null} [registry=null] Wire nodes by their parameters.
     * @returns {number} Node index.
     */
    #register(node, registry = null) {
        const point = node.uv.map((value, axis) => value * this.#scale[axis])
        const key = point.join()
        const known = registry?.get(key)
        if (known !== undefined) {
            return known
        }
        const surfacePoint = this.#chart.locate(node.uv)
        const index = this.#nodes.length
        this.#nodes.push({ ...node, normal: surfacePoint.normal })
        this.#points.push(point)
        this.#surfacePoints.push(surfacePoint)
        registry?.set(key, index)
        return index
    }

    /**
     * Tests a triangle against the surface at its center.
     * @param {number[]} triangle Node indexes.
     * @returns {import('./types.mjs').SurfacePoint|null} Surface point at the center when it is needed, otherwise null.
     */
    #findMissingCenter(triangle) {
        const corners = triangle.map((node) => this.#surfacePoints[node])
        const heights = corners.map(({ position }, index) =>
            SurfaceChart.distanceToSegment(position, corners[(index + 1) % 3].position, corners[(index + 2) % 3].position)
        )
        // Beside a coarse side of a wire, only the height of the triangle becomes smaller with every division.
        if (Math.min(...heights) <= this.#limits.deflection) {
            return null
        }
        const average = (key, axis) => corners.reduce((sum, corner) => sum + corner[key][axis], 0) / 3
        const center = this.#chart.locate([0, 1].map((axis) => average('uv', axis)))
        const distance = center.position.reduce((sum, value, axis) => sum + (value - average('position', axis)) * center.normal[axis], 0)
        return Math.abs(distance) > this.#limits.deflection ? center : null
    }

    /**
     * Divides an edge and both triangles beside it.
     * @param {number} first Start of the edge.
     * @param {number} second End of the edge.
     * @param {import('./types.mjs').ChartNode} node New node on the edge.
     * @returns {void}
     */
    #divideEdge(first, second, node) {
        const left = this.#edges.get(first * EDGE_STRIDE + second)
        const right = this.#edges.get(second * EDGE_STRIDE + first)
        if (left === undefined || right === undefined) {
            return
        }
        const [leftApex, rightApex] = [this.#apex(left, first, second), this.#apex(right, first, second)]
        const middle = this.#register(node)
        this.#remove(left)
        this.#remove(right)
        this.#store(left, [first, middle, leftApex])
        this.#store(right, [middle, first, rightApex])
        this.#store(this.#triangles.length, [middle, second, leftApex])
        this.#store(this.#triangles.length, [second, middle, rightApex])
        this.#legalize([second, leftApex, leftApex, first, first, rightApex, rightApex, second])
    }

    /**
     * Divides a triangle at a node inside it.
     * @param {number} index Triangle index.
     * @param {import('./types.mjs').ChartNode} node New node.
     * @returns {void}
     */
    #divideTriangle(index, node) {
        const [first, second, third] = this.#triangles[index]
        const middle = this.#register(node)
        this.#remove(index)
        this.#store(index, [first, second, middle])
        this.#store(this.#triangles.length, [second, third, middle])
        this.#store(this.#triangles.length, [third, first, middle])
        this.#legalize([first, second, second, third, third, first])
    }

    /**
     * Flips edges until no node lies in the circle around a neighboring triangle.
     * @param {number[]} ends Start and end of every edge to test, one after another.
     * @returns {void}
     */
    #legalize(ends) {
        const pending = ends.slice()
        // Rounding can let two flips undo each other. The Delaunay algorithm itself needs far fewer steps.
        for (let budget = MAX_FLIPS_PER_EDGE * pending.length; pending.length > 0 && budget > 0; budget -= 1) {
            const second = pending.pop()
            const first = pending.pop()
            const left = this.#edges.get(first * EDGE_STRIDE + second)
            const right = this.#edges.get(second * EDGE_STRIDE + first)
            if (left === undefined || right === undefined || this.#fixed.has(RegionMesh.#undirectedKey(first, second))) {
                continue
            }
            const [leftApex, rightApex] = [this.#apex(left, first, second), this.#apex(right, first, second)]
            if (
                leftApex === rightApex ||
                this.#edges.has(leftApex * EDGE_STRIDE + rightApex) ||
                this.#edges.has(rightApex * EDGE_STRIDE + leftApex)
            ) {
                continue
            }
            if (this.#shouldFlip(first, second, leftApex, rightApex)) {
                this.#remove(left)
                this.#remove(right)
                this.#store(left, [first, rightApex, leftApex])
                this.#store(right, [rightApex, second, leftApex])
                pending.push(first, rightApex, rightApex, second, second, leftApex, leftApex, first)
            }
        }
    }

    /**
     * Compares both diagonals of the quadrilateral around an edge.
     * @param {number} first Start of the edge.
     * @param {number} second End of the edge.
     * @param {number} left Opposite node on the left.
     * @param {number} right Opposite node on the right.
     * @returns {boolean} Whether the other diagonal gives more regular triangles.
     */
    #shouldFlip(first, second, left, right) {
        const [a, b, c, d] = [first, second, left, right].map((index) => this.#points[index])
        const [ca, cb, da, db] = [
            [a, c],
            [b, c],
            [a, d],
            [b, d]
        ].map(([end, start]) => [end[0] - start[0], end[1] - start[1]])
        const [sineLeft, cosineLeft] = [ca[0] * cb[1] - ca[1] * cb[0], ca[0] * cb[0] + ca[1] * cb[1]]
        const [sineRight, cosineRight] = [db[0] * da[1] - db[1] * da[0], da[0] * db[0] + da[1] * db[1]]
        const size = Math.hypot(...ca) * Math.hypot(...cb) * Math.hypot(...da) * Math.hypot(...db)
        // The angles opposite to an edge of a Delaunay mesh add up to at most 180 degrees.
        if (sineLeft * cosineRight + cosineLeft * sineRight >= -FLIP_TOLERANCE * size) {
            return false
        }
        // Both new triangles must have an area. Otherwise the quadrilateral has a corner on or behind the new diagonal.
        const diagonal = [c[0] - d[0], c[1] - d[1]]
        const atFirst = diagonal[0] * (a[1] - d[1]) - diagonal[1] * (a[0] - d[0])
        const atSecond = diagonal[0] * (b[1] - d[1]) - diagonal[1] * (b[0] - d[0])
        return atFirst > 0 && atSecond < 0
    }

    /**
     * Returns the corner of a triangle opposite to an edge.
     * @param {number} index Triangle index.
     * @param {number} first One end of the edge.
     * @param {number} second Other end of the edge.
     * @returns {number} Node index.
     */
    #apex(index, first, second) {
        return this.#triangles[index].find((node) => node !== first && node !== second)
    }

    /**
     * Stores a triangle and its directed edges.
     * @param {number} index Triangle index.
     * @param {number[]} triangle Counterclockwise node indexes.
     * @returns {void}
     */
    #store(index, triangle) {
        this.#triangles[index] = triangle
        this.#changed.push(index)
        for (let side = 0; side < 3; side += 1) {
            this.#edges.set(triangle[side] * EDGE_STRIDE + triangle[(side + 1) % 3], index)
        }
    }

    /**
     * Removes the directed edges of a triangle that is about to change.
     * @param {number} index Triangle index.
     * @returns {void}
     */
    #remove(index) {
        const triangle = this.#triangles[index]
        for (let side = 0; side < 3; side += 1) {
            this.#edges.delete(triangle[side] * EDGE_STRIDE + triangle[(side + 1) % 3])
        }
    }

    /**
     * Returns the same number for both directions of an edge.
     * @param {number} first Node index.
     * @param {number} second Node index.
     * @returns {number} Edge key.
     */
    static #undirectedKey(first, second) {
        return Math.min(first, second) * EDGE_STRIDE + Math.max(first, second)
    }
}
