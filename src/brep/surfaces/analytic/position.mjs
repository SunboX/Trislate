import { Trigonometry } from './numeric/trigonometry.mjs'

/**
 * Evaluates the position terms for elementary analytic surfaces.
 *
 * Every evaluator keeps the component arithmetic order of the corresponding analytic surface evaluation routine and
 * of the former vector-helper formulation, so results are bit-identical. Frames whose origin is a
 * three-component point are evaluated with scalar locals and one result array; a malformed
 * two-component STEP origin keeps the original `origin.map()` result length.
 */
export class AnalyticSurfacePosition {
    // sinCosInto() writes sin/cos(U) to [0, 1] and sin/cos(V) to [2, 3]. Each evaluator copies
    // the four values into locals before it calls anything else, so the slots never outlive a call.
    static #trigonometry = new Float64Array(4)
    // Clamped torus frame coefficients written by torusCoefficientsInto() for one evaluation.
    static #torusCoefficients = new Float64Array(3)

    /**
     * Evaluates a planar surface position in arithmetic order.
     * @param {{origin: number[], xAxis: number[], yAxis: number[]}} surface Plane frame in working coordinates.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {number} v V coordinate in the surface parameter space.
     * @returns {number[]} New three-component plane surface position.
     */
    static evaluatePlanePosition(surface, u, v) {
        const origin = surface.origin
        const xAxis = surface.xAxis
        const yAxis = surface.yAxis
        // Vector3.add(origin, Vector3.add(Vector3.scale(xAxis, u), Vector3.scale(yAxis, v))) per component.
        return [
            origin[0] + (xAxis[0] * u + yAxis[0] * v),
            origin[1] + (xAxis[1] * u + yAxis[1] * v),
            origin[2] + (xAxis[2] * u + yAxis[2] * v)
        ]
    }

    /**
     * Evaluates the untranslated radial vector used by sphere point evaluation.
     * @param {{radius: number, origin: number[], xAxis: number[], yAxis: number[], zAxis: number[]}} surface Sphere frame and radius.
     * @param {number} u Longitude in radians.
     * @param {number} v Latitude in radians.
     * @returns {number[]} New radial vector with one component per origin coordinate.
     */
    static evaluateSphereRadial(surface, u, v) {
        const trigonometry = AnalyticSurfacePosition.#trigonometry
        Trigonometry.sinCosInto(u, trigonometry, 0)
        Trigonometry.sinCosInto(v, trigonometry, 2)
        const radialRadius = surface.radius * trigonometry[3]
        const first = radialRadius * trigonometry[1]
        const second = radialRadius * trigonometry[0]
        const third = surface.radius * trigonometry[2]
        const { origin, xAxis, yAxis, zAxis } = surface
        if (origin.length !== 3) {
            return origin.map((unused, axis) => first * xAxis[axis] + second * yAxis[axis] + third * zAxis[axis])
        }
        return [
            first * xAxis[0] + second * yAxis[0] + third * zAxis[0],
            first * xAxis[1] + second * yAxis[1] + third * zAxis[1],
            first * xAxis[2] + second * yAxis[2] + third * zAxis[2]
        ]
    }

    /**
     * Evaluates a point on the sphere by translating the radial vector by the sphere origin.
     * @param {{radius: number, origin: number[], xAxis: number[], yAxis: number[], zAxis: number[]}} surface Sphere frame and radius.
     * @param {number} u Longitude in radians.
     * @param {number} v Latitude in radians.
     * @returns {number[]} New position with one component per origin coordinate.
     */
    static evaluateSpherePosition(surface, u, v) {
        const origin = surface.origin
        if (origin.length !== 3) {
            return AnalyticSurfacePosition.evaluateSphereRadial(surface, u, v).map((value, axis) => value + origin[axis])
        }
        const trigonometry = AnalyticSurfacePosition.#trigonometry
        Trigonometry.sinCosInto(u, trigonometry, 0)
        Trigonometry.sinCosInto(v, trigonometry, 2)
        const radialRadius = surface.radius * trigonometry[3]
        const first = radialRadius * trigonometry[1]
        const second = radialRadius * trigonometry[0]
        const third = surface.radius * trigonometry[2]
        const { xAxis, yAxis, zAxis } = surface
        // The radial sum completes before the origin is added, as in radial.map(value + origin).
        return [
            first * xAxis[0] + second * yAxis[0] + third * zAxis[0] + origin[0],
            first * xAxis[1] + second * yAxis[1] + third * zAxis[1] + origin[1],
            first * xAxis[2] + second * yAxis[2] + third * zAxis[2] + origin[2]
        ]
    }

    /**
     * Writes the clamped torus coefficients into caller-owned storage.
     * @param {{minorRadius: number, majorRadius: number}} surface Torus radii.
     * @param {number} cosineU Cosine of the major angle.
     * @param {number} sineU Sine of the major angle.
     * @param {number} cosineV Cosine of the minor angle.
     * @param {number} sineV Sine of the minor angle.
     * @param {Float64Array} target Receives the X, Y and Z frame coefficients at indices 0, 1 and 2.
     * @returns {Float64Array} The filled `target`.
     */
    static torusCoefficientsInto(surface, cosineU, sineU, cosineV, sineV, target) {
        const radius = surface.majorRadius + surface.minorRadius * cosineV
        const epsilon = AnalyticSurfacePosition.#torusEpsilon(surface)
        target[0] = AnalyticSurfacePosition.#clampTorusCoefficient(radius * cosineU, epsilon)
        target[1] = AnalyticSurfacePosition.#clampTorusCoefficient(radius * sineU, epsilon)
        target[2] = AnalyticSurfacePosition.#clampTorusCoefficient(surface.minorRadius * sineV, epsilon)
        return target
    }

    /**
     * Evaluates a point on the torus using the transferred frame and clamped coefficients.
     * @param {{minorRadius: number, majorRadius: number, origin: number[], xAxis: number[], yAxis: number[], zAxis: number[]}} surface Torus frame and radii.
     * @param {number} u Major angle in radians.
     * @param {number} v Minor angle in radians.
     * @returns {number[]} New position with one component per origin coordinate.
     */
    static evaluateTorusPosition(surface, u, v) {
        const trigonometry = AnalyticSurfacePosition.#trigonometry
        Trigonometry.sinCosInto(u, trigonometry, 0)
        Trigonometry.sinCosInto(v, trigonometry, 2)
        const coefficients = AnalyticSurfacePosition.torusCoefficientsInto(
            surface,
            trigonometry[1],
            trigonometry[0],
            trigonometry[3],
            trigonometry[2],
            AnalyticSurfacePosition.#torusCoefficients
        )
        const first = coefficients[0]
        const second = coefficients[1]
        const third = coefficients[2]
        const { origin, xAxis, yAxis, zAxis } = surface
        if (origin.length !== 3) {
            return origin.map((value, axis) => first * xAxis[axis] + second * yAxis[axis] + third * zAxis[axis] + value)
        }
        return [
            first * xAxis[0] + second * yAxis[0] + third * zAxis[0] + origin[0],
            first * xAxis[1] + second * yAxis[1] + third * zAxis[1] + origin[1],
            first * xAxis[2] + second * yAxis[2] + third * zAxis[2] + origin[2]
        ]
    }

    /**
     * Evaluates a point on the cylinder in coefficient and frame order.
     * @param {{radius: number, origin: number[], xAxis: number[], yAxis: number[], zAxis: number[]}} surface Cylinder frame and radius.
     * @param {number} u Angular parameter.
     * @param {number} v Axial parameter.
     * @returns {number[]} Independently owned position with one component per origin coordinate.
     * @internal
     */
    static evaluateCylinderPosition(surface, u, v) {
        const trigonometry = AnalyticSurfacePosition.#trigonometry
        Trigonometry.sinCosInto(u, trigonometry, 0)
        const cosineRadius = surface.radius * trigonometry[1]
        const sineRadius = surface.radius * trigonometry[0]
        const { origin, xAxis, yAxis, zAxis } = surface
        if (origin.length !== 3) {
            return origin.map((value, axis) => cosineRadius * xAxis[axis] + sineRadius * yAxis[axis] + v * zAxis[axis] + value)
        }
        return [
            cosineRadius * xAxis[0] + sineRadius * yAxis[0] + v * zAxis[0] + origin[0],
            cosineRadius * xAxis[1] + sineRadius * yAxis[1] + v * zAxis[1] + origin[1],
            cosineRadius * xAxis[2] + sineRadius * yAxis[2] + v * zAxis[2] + origin[2]
        ]
    }

    /**
     * Computes the tolerance for clamping torus coefficients.
     * @param {{minorRadius: number, majorRadius: number}} surface Torus radii in working units.
     * @returns {number} Ten binary64 epsilons scaled by the summed radii.
     */
    static #torusEpsilon(surface) {
        return 10 * (surface.minorRadius + surface.majorRadius) * Number.EPSILON
    }

    /**
     * Replaces a torus frame coefficient by zero when torus point evaluation treats it as negligible.
     * @param {number} value Raw frame coefficient.
     * @param {number} epsilon Clamp tolerance from #torusEpsilon().
     * @returns {number} Zero within the tolerance, otherwise the unchanged coefficient (NaN stays NaN).
     */
    static #clampTorusCoefficient(value, epsilon) {
        return Math.abs(value) <= epsilon ? 0 : value
    }
}
