import { resolveAdaptorCacheSpan } from '../surfaces/bspline/adaptors/adaptor-cache.mjs'
import { BsplineCurve } from '../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineCurveSpanEntries } from '../surfaces/bspline/curves/curve-span-entries.mjs'
import { Trigonometry } from '../surfaces/analytic/numeric/trigonometry.mjs'

/**
 * Evaluates a private B-spline pcurve on a cylinder or cone without
 * allocating a vector per query. The extrema search of one edge reads thousands of first derivative states.
 *
 * Positions and tangents of polynomial spans strictly inside the trim stay in packed storage. Every
 * other query (the exact trim limits, which require one-sided local evaluation, rational spans and
 * second derivatives) belongs to {@link RuledPcurveAdaptor.read} and the caller's ordinary dispatch.
 * Both routes select the span from one retained 2D curve evaluator cache, in query order.
 */
export class RuledPcurveAdaptor {
    #curve
    #degree
    #count
    #first
    #last
    #cache
    #interior
    #span = -1
    #polynomial = null
    #cylinder
    // Stores the X, Y and Z axes of the coordinate frame followed by the origin.
    #frame = new Float64Array(12)
    // Radius, cosine and sine of the semi-angle.
    #shape = new Float64Array(3)
    #sinCos = new Float64Array(2)
    // Position at 0..2 and first derivative at 3..5 of the last packed query.
    #state = new Float64Array(6)

    /**
     * Prepares an adaptor, or returns null when the ordinary evaluator must serve the curve.
     * @param {object} curve Private B-spline pcurve in working coordinates; its knots and poles stay unchanged for the adaptor's lifetime.
     * @param {{type: 'cylinder'|'cone', origin: number[], xAxis: number[], yAxis: number[], zAxis: number[], radius: number, semiAngle?: number}} surface Ruled support in working units.
     * @returns {RuledPcurveAdaptor|null} Adaptor for one synchronous projection, or null for periodic, malformed or traced curves.
     */
    static create(curve, surface) {
        const cache = { span: null }
        const interior = BsplineCurve.createInteriorDerivativeAdaptor(curve, curve.domain, cache)
        return interior ? new RuledPcurveAdaptor(curve, surface, interior, cache) : null
    }

    /**
     * Copies the support frame and the curve's fixed basis data.
     * @param {object} curve Curve accepted by `BsplineCurve.createInteriorDerivativeAdaptor`.
     * @param {object} surface Cylinder or cone in working units.
     * @param {(parameter: number, order: number) => number[][]|null} interior Allocating derivative reader that shares `cache`.
     * @param {{span: number|null}} cache Span retained by this adaptor.
     */
    constructor(curve, surface, interior, cache) {
        this.#curve = curve
        this.#count = curve.controlPoints.length
        this.#degree = Math.min(curve.degree, this.#count - 1)
        this.#first = curve.domain[0]
        this.#last = curve.domain[1]
        this.#cache = cache
        this.#interior = interior
        this.#cylinder = surface.type === 'cylinder'
        for (let axis = 0; axis < 3; axis += 1) {
            this.#frame[axis] = surface.xAxis[axis]
            this.#frame[3 + axis] = surface.yAxis[axis]
            this.#frame[6 + axis] = surface.zAxis[axis]
            this.#frame[9 + axis] = surface.origin[axis]
        }
        this.#shape[0] = surface.radius
        this.#shape[1] = this.#cylinder ? 1 : Trigonometry.cos(surface.semiAngle)
        this.#shape[2] = this.#cylinder ? 0 : Trigonometry.sin(surface.semiAngle)
    }

    /**
     * Reads owned pcurve derivatives through the same retained span.
     * @param {number} parameter Pcurve parameter.
     * @param {number} order Highest derivative order.
     * @returns {number[][]|null} UV position and derivatives, or null at the trim limits.
     */
    read(parameter, order) {
        return this.#interior(parameter, order)
    }

    /**
     * Evaluates the 3D position on the surface.
     * @param {number} parameter Pcurve parameter.
     * @returns {number[]|null} Newly owned position, or null when the ordinary evaluator must serve the query.
     */
    point(parameter) {
        if (!this.#select(parameter)) {
            return null
        }
        const { spanStart, spanLength, coefficients } = this.#polynomial
        const local = (parameter - spanStart) / spanLength
        // Use Horner evaluation in XYZ order. The pcurve has no third coordinate.
        let offset = this.#degree * 3
        let u = coefficients[offset]
        let v = coefficients[offset + 1]
        for (offset -= 3; offset >= 0; offset -= 3) {
            u = u * local + coefficients[offset]
            v = v * local + coefficients[offset + 1]
        }
        const frame = this.#frame
        const pair = this.#sinCos
        Trigonometry.sinCosInto(u, pair, 0)
        const radius = this.#cylinder ? this.#shape[0] : this.#shape[0] + v * this.#shape[2]
        const a1 = radius * pair[1]
        const a2 = radius * pair[0]
        const a3 = v * this.#shape[1]
        return [
            a1 * frame[0] + a2 * frame[3] + a3 * frame[6] + frame[9],
            a1 * frame[1] + a2 * frame[4] + a3 * frame[7] + frame[10],
            a1 * frame[2] + a2 * frame[5] + a3 * frame[8] + frame[11]
        ]
    }

    /**
     * Updates the packed state with the tangent at one parameter.
     * @param {number} parameter Pcurve parameter.
     * @returns {boolean} Whether {@link RuledPcurveAdaptor.distanceDerivative} can read the state; false leaves the query to the ordinary evaluator.
     */
    moveTo(parameter) {
        if (!this.#select(parameter)) {
            return false
        }
        const { spanStart, spanLength, coefficients } = this.#polynomial
        const local = (parameter - spanStart) / spanLength
        let offset = this.#degree * 3
        let u = coefficients[offset]
        let v = coefficients[offset + 1]
        let du = 0
        let dv = 0
        for (offset -= 3; offset >= 0; offset -= 3) {
            du = du * local + u
            dv = dv * local + v
            u = u * local + coefficients[offset]
            v = v * local + coefficients[offset + 1]
        }
        // B-spline curve span cache multiplies by the reciprocal span length.
        const scale = 1 / spanLength
        du *= scale
        dv *= scale

        const frame = this.#frame
        const state = this.#state
        const pair = this.#sinCos
        Trigonometry.sinCosInto(u, pair, 0)
        const sineU = pair[0]
        const cosineU = pair[1]
        const cylinder = this.#cylinder
        const cosine = this.#shape[1]
        const sine = this.#shape[2]
        const radius = cylinder ? this.#shape[0] : this.#shape[0] + v * sine
        const a1 = radius * cosineU
        const a2 = radius * sineU
        const a3 = v * cosine
        const r1 = sine * cosineU
        const r2 = sine * sineU
        for (let axis = 0; axis < 3; axis += 1) {
            const x = frame[axis]
            const y = frame[3 + axis]
            const z = frame[6 + axis]
            state[axis] = a1 * x + a2 * y + a3 * z + frame[9 + axis]
            state[3 + axis] = du * (-a2 * x + a1 * y) + dv * (cylinder ? z : r1 * x + r2 * y + cosine * z)
        }
        return true
    }

    /**
     * Evaluates curve orthogonality residual, the normalized distance derivative, at the last {@link RuledPcurveAdaptor.moveTo}.
     * @param {number[]} target Projected 3D point in working units.
     * @returns {number} Distance derivative along the lifted curve.
     */
    distanceDerivative(target) {
        const state = this.#state
        const dx = state[3]
        const dy = state[4]
        const dz = state[5]
        return (
            ((state[0] - target[0]) * dx + (state[1] - target[1]) * dy + (state[2] - target[2]) * dz) /
            Math.sqrt(dx * dx + dy * dy + dz * dz)
        )
    }

    /**
     * Selects the polynomial of the retained or newly located span.
     * @param {number} parameter Pcurve parameter.
     * @returns {boolean} Whether `#polynomial` is an unweighted polynomial containing the parameter strictly inside the trim.
     */
    #select(parameter) {
        if (!(parameter > this.#first && parameter < this.#last)) {
            return false
        }
        const span = resolveAdaptorCacheSpan(this.#curve, parameter, this.#cache, this.#degree)
        if (span === null) {
            return false
        }
        if (span !== this.#span) {
            const entry = BsplineCurveSpanEntries.resolve(this.#curve, span, this.#degree, this.#count)
            this.#polynomial = entry !== null && entry.dimension === 3 ? entry : null
            this.#span = span
        }
        return this.#polynomial !== null
    }
}
