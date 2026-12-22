import { CircularCurveParameters } from '../../../curves/circular-point-parameter.mjs'
import { LineRevolutionGeometry } from './line-revolution-parameters.mjs'
import { Trigonometry } from '../numeric/trigonometry.mjs'
import { Vector3 } from '../../../placement/vector3-utils.mjs'

/** Projects and refines parameters on a circular revolution. */
export class CircularRevolutionParameters {
    /**
     * Projects a coplanar circular meridian with distance extrema on a surface of revolution and analytic point-to-curve distance extrema.
     * Both meridian planes and both circle extrema participate in the minimum search.
     * Trimmed extrema use periodic clipping and its boundary-extremum test.
     * @param {object} surface Circular revolution in working coordinates.
     * @param {number[]} point Working point.
     * @param {{precision?: number}} [options={}] geometric analysis working precision.
     * @returns {number[]|null} Closest surface parameters, or null when analytical projection is unavailable.
     */
    static projectOntoGeometry(surface, point, options = {}) {
        const curve = surface.basisCurve
        if (curve?.type !== 'circle') {
            return null
        }
        const axis = surface.zAxis
        const z = curve.zAxis
        // Test two axis points against the square of 100 times the angular tolerance.
        const axisPoint = surface.origin.map((value, i) => value + 100 * axis[i])
        if ([surface.origin, axisPoint].some((p) => Vector3.dot(CircularRevolutionParameters.#subtract(p, curve.origin), z) ** 2 >= 1e-20)) {
            return null
        }
        const pp = point.map((value, i) => value + axis[i] * -Vector3.dot(CircularRevolutionParameters.#subtract(point, surface.origin), axis))
        const ppDelta = CircularRevolutionParameters.#subtract(pp, surface.origin)
        if (Vector3.dot(ppDelta, ppDelta) <= 1e-14) {
            return null
        }
        const normalDistance = Vector3.dot(ppDelta, z)
        const ppp = Math.abs(normalDistance) <= Number.MIN_VALUE ? pp : pp.map((value, i) => value + z[i] * -normalDistance)
        const pppDelta = CircularRevolutionParameters.#subtract(ppp, surface.origin)
        let u =
            Math.abs(normalDistance) <= Number.MIN_VALUE ? 0 : Vector3.dot(pppDelta, pppDelta) <= 1e-14 ? Math.PI / 2 : CircularRevolutionParameters.#angle(pppDelta, ppDelta, axis)
        let quarter = LineRevolutionGeometry.rotateRevolutionPoint(surface, CircularRevolutionParameters.#circleState(curve, 0).point, Math.PI / 2)
        if (u !== Math.PI / 2) {
            if (Math.sqrt(Vector3.dot(CircularRevolutionParameters.#subtract(quarter, surface.origin), CircularRevolutionParameters.#subtract(quarter, surface.origin))) <= Number.MIN_VALUE) {
                quarter = LineRevolutionGeometry.rotateRevolutionPoint(surface, CircularRevolutionParameters.#circleState(curve, (curve.domain?.[1] ?? Math.PI * 2) / 10).point, Math.PI / 2)
            }
            if (CircularRevolutionParameters.#angle(pppDelta, CircularRevolutionParameters.#subtract(quarter, surface.origin), axis) < 0) {
                u += Math.PI
            }
        }
        const first = LineRevolutionGeometry.rotateRevolutionPoint(surface, point, -u)
        const points = [first, LineRevolutionGeometry.rotateRevolutionPoint(surface, first, Math.PI)]
        let best = null
        const naturalDomain = curve.domain ?? [0, Math.PI * 2]
        const precision = Number(options.precision) > 0 ? Number(options.precision) : 1e-7
        const ratio = precision / (2 * curve.radius)
        const extension = Math.min((naturalDomain[1] - naturalDomain[0]) / 100, ratio <= 1 ? 2 * Math.asin(ratio) : Math.PI * 2)
        const domain = [naturalDomain[0] - extension, naturalDomain[1] + extension]
        for (const [index, projected] of points.entries()) {
            // Point projection initializes point-to-surface distance extrema with parameter tolerance in both axes.
            const minimum = CircularCurveParameters.projectPointParameterInRange(curve, projected, 0, Math.PI * 2, 1e-9)
            if (minimum === null) {
                continue
            }
            // Analytic curve distance extrema emits its minimum followed by the opposite maximum.
            const opposite = minimum < Math.PI ? minimum + Math.PI : minimum - Math.PI
            for (const [extremumIndex, parameter] of [minimum, opposite].entries()) {
                const upper = parameter > domain[1]
                const lower = parameter < domain[0]
                let v = parameter
                if (upper) {
                    v = CircularRevolutionParameters.#inPeriod(parameter, domain[0], domain[0] + Math.PI * 2)
                    if (v > domain[1]) {
                        v -= Math.PI * 2
                        if (v + 1e-9 < domain[0]) {
                            v = domain[1]
                        } else if (v < domain[0]) {
                            v = domain[0]
                        }
                    }
                } else if (lower) {
                    v = CircularRevolutionParameters.#inPeriod(parameter, domain[1] - Math.PI * 2, domain[1])
                    if (v < domain[0]) {
                        v += Math.PI * 2
                        if (v - 1e-9 > domain[1]) {
                            v = domain[0]
                        } else if (v > domain[1]) {
                            v = domain[1]
                        }
                    }
                }
                const candidateU = u + index * Math.PI
                const evaluated = LineRevolutionGeometry.rotateRevolutionPoint(surface, CircularRevolutionParameters.#circleState(curve, v).point, candidateU)
                const residual = CircularRevolutionParameters.#subtract(evaluated, point)
                const distance = Vector3.dot(residual, residual)
                if (upper || lower) {
                    // Distance extremum test on a surface of revolution probes one unit on either side
                    // in U and one unit toward the interior in V after clipping.
                    const probes = [[candidateU + 1, v], [candidateU - 1, v], [candidateU, upper ? v - 1 : v + 1]]
                    if (!probes.every(([pu, pv]) => {
                        const r = CircularRevolutionParameters.#subtract(LineRevolutionGeometry.rotateRevolutionPoint(surface, CircularRevolutionParameters.#circleState(curve, pv).point, pu), point)
                        return extremumIndex === 0 ? distance < Vector3.dot(r, r) : distance > Vector3.dot(r, r)
                    })) {
                        continue
                    }
                }
                if (!best || distance < best.distance) {
                    best = { u: candidateU, v, distance }
                }
            }
        }
        if (!best) {
            return null
        }
        while (best.u < 0) {
            best.u += Math.PI * 2
        }
        while (best.u > Math.PI * 2) {
            best.u -= Math.PI * 2
        }
        return [best.u, best.v]
    }

    /**
     * Applies Newton surface projection with second-order evaluation of a surface of revolution.
     * @param {object} surface Support surface descriptor for this operation with `zAxis`, `basisCurve`, `origin`.
     * @param {unknown} point Point used for this evaluation or geometric test.
     * @param {object} seed Seed used by the operation.
     * @param {object} [options={}] Optional overrides for this operation with precision.
     * @returns {number[]} Value.
     */
    static refineProjection(surface, point, seed, options = {}) {
        const curve = surface.basisCurve
        const precision = Number(options.precision) > 0 ? Number(options.precision) : 1e-7
        const uResolution = precision * 0.01
        const vResolution = precision / (2 * curve.radius) <= 1 ? 2 * Math.asin(precision / (2 * curve.radius)) : Math.PI * 2
        const domain = curve.domain ?? [0, Math.PI * 2]
        const vectors = { ...surface, origin: [0, 0, 0] }
        let [u, v] = seed
        const initial = CircularRevolutionParameters.#subtract(point, LineRevolutionGeometry.rotateRevolutionPoint(surface, CircularRevolutionParameters.#circleState(curve, v).point, u))
        /**
         * Projects the point independently after the continuation step fails.
         * @returns {unknown} Value produced by the current operation.
         */
        const fallback = () => CircularRevolutionParameters.projectOntoGeometry(surface, point, options) ?? seed.slice()
        for (let iteration = 0; iteration < 25; iteration += 1) {
            const basis = CircularRevolutionParameters.#circleState(curve, v)
            const radial = CircularRevolutionParameters.#subtract(basis.point, surface.origin)
            const residual = CircularRevolutionParameters.#subtract(point, LineRevolutionGeometry.rotateRevolutionPoint(surface, basis.point, u))
            const du = LineRevolutionGeometry.rotateRevolutionPoint(vectors, Vector3.cross(surface.zAxis, radial), u)
            const dv = LineRevolutionGeometry.rotateRevolutionPoint(vectors, basis.first, u)
            const axial = Vector3.dot(surface.zAxis, radial)
            const duu = LineRevolutionGeometry.rotateRevolutionPoint(
                vectors,
                radial.map((value, i) => axial * surface.zAxis[i] - value),
                u
            )
            const dvv = LineRevolutionGeometry.rotateRevolutionPoint(vectors, basis.second, u)
            const duv = LineRevolutionGeometry.rotateRevolutionPoint(vectors, Vector3.cross(surface.zAxis, basis.first), u)
            const normal = Vector3.cross(du, dv)
            const n2 = Vector3.dot(normal, normal)
            if (n2 < 1e-10 || !Number.isFinite(n2)) {
                return fallback()
            }
            const rSuu = Vector3.dot(residual, duu),
                rSvv = Vector3.dot(residual, dvv),
                rSuv = Vector3.dot(residual, duv)
            const determinant = -n2 + Vector3.dot(dv, dv) * rSuu + Vector3.dot(du, du) * rSvv - 2 * rSuv * Vector3.dot(du, dv) + rSuv * rSuv - rSuu * rSvv
            if (Math.abs(determinant) < 1e-10) {
                return fallback()
            }
            const reciprocal = 1 / determinant
            const stepU =
                Vector3.dot(
                    residual,
                    Vector3.cross(normal, dv).map((value, i) => value + du[i] * rSvv - dv[i] * rSuv)
                ) * reciprocal
            const stepV =
                Vector3.dot(
                    residual,
                    Vector3.cross(du, normal).map((value, i) => value + dv[i] * rSuu - du[i] * rSuv)
                ) * reciprocal
            u += stepU
            v += stepV
            if (u < -uResolution || u > Math.PI * 2 + uResolution || v < domain[0] - vResolution || v > domain[1] + vResolution) {
                return fallback()
            }
            if (Math.abs(stepU) + Math.abs(stepV) > Math.max(1e-12, (u + v) * 10e-16)) {
                continue
            }
            const squared = Vector3.dot(residual, residual)
            const normalResidual = Vector3.dot(residual, normal)
            if (squared > Vector3.dot(initial, initial) || squared - (normalResidual * normalResidual) / n2 > 1e-14) {
                return fallback()
            }
            return [u, v]
        }
        return fallback()
    }

    /**
     * Evaluates the circle through second order using ordered linear combinations.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `xAxis`, `yAxis`, `radius`.
     * @param {number} v V coordinate in the surface parameter space.
     * @returns {{ point: unknown, first: unknown, second: unknown }} Value.
     */
    static #circleState(curve, v) {
        const x = curve.radius * Trigonometry.cos(v),
            y = curve.radius * Trigonometry.sin(v)
        return {
            point: curve.origin.map((value, i) => x * curve.xAxis[i] + y * curve.yAxis[i] + value),
            first: curve.xAxis.map((value, i) => -y * value + x * curve.yAxis[i]),
            second: curve.xAxis.map((value, i) => -x * value + -y * curve.yAxis[i])
        }
    }

    /**
     * Normalizes the vectors before measuring their signed angle about a reference direction.
     * @param {unknown} first First operand in the calculation.
     * @param {unknown} second Second operand in the calculation.
     * @param {unknown} reference Reference used by the operation.
     * @returns {number} Value.
     */
    static #angle(first, second, reference) {
        return CircularCurveParameters.directionAngleWithReference(CircularRevolutionParameters.#normalize(first), CircularRevolutionParameters.#normalize(second), CircularRevolutionParameters.#normalize(reference))
    }

    /**
     * Converts a vector to unit direction coordinates.
     * @param {number[]} vector Direction or displacement components used by the computation.
     * @returns {number[]} Value produced by the current operation.
     */
    static #normalize(vector) {
        const magnitude = Math.sqrt(Vector3.dot(vector, vector))
        return vector.map((value) => value / magnitude)
    }

    /**
     * Forms an ordered point-to-point vector.
     * @param {number[]} a First sequence in the calculation.
     * @param {number[]} b Second sequence in the calculation.
     * @returns {number[]} Value produced by the current operation.
     */
    static #subtract(a, b) {
        return a.map((value, i) => value - b[i])
    }

    /**
     * Applies periodic parameter wrapping, including its inclusive lower-bound correction.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {number} first First scalar in the calculation.
     * @param {number} last Last scalar in the calculation.
     * @returns {number} Value.
     */
    static #inPeriod(parameter, first, last) {
        const period = last - first
        return Math.max(first, parameter + period * Math.ceil((first - parameter) / period))
    }
}
