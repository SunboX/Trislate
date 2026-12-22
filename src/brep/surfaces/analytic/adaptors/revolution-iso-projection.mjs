import { BsplineRevolution } from '../../bspline/adaptors/revolution-evaluation.mjs'
import { CircularCurveParameters } from '../../../curves/circular-point-parameter.mjs'
import { AnalyticGeometry } from '../core.mjs'
import { LineRevolutionGeometry } from './line-revolution-parameters.mjs'
import { BsplineCurve } from '../../bspline/curves/curve-and-descriptors.mjs'
import { BsplineIsoProjection } from '../../bspline/projection/surface-iso-curve-projection.mjs'
import { BsplineCurveProjection } from '../../bspline/projection/curve-projection.mjs'
import { Vector3 } from '../../../placement/vector3-utils.mjs'

/** Refines projection onto a surface of revolution along isoparametric curves. */
export class RevolutionIsoProjection {
    /**
     * Applies isoparametric curve projection for a B-spline surface of revolution.
     *
     * The six initial projections use the natural boundaries and the original UV;
     * subsequent iterations alternate the current constant-V isoline and constant-U isoline, accepting only a
     * strictly smaller 3D distance. The curve representations are important: constant-U isoline
     * rotates the B-spline poles, while constant-V isoline builds a circle from the basis point evaluation.
     *
     * @param {object} surface Revolution in working coordinates.
     * @param {number[]} point Point to project.
     * @param {number[]} seed extrema or Newton solution.
     * @param {number} precision Working tolerance.
     * @returns {{uv: number[], distance: number}} Selected UV and squared distance.
     */
    static refineRevolutionProjectionByIsoCurves(surface, point, seed, precision) {
        let uv = seed.slice()
        let distance = RevolutionIsoProjection.#squaredDistance(point, BsplineRevolution.evaluateParametricPosition(surface, uv))
        if (Math.sqrt(distance) < precision / 10) {
            return { uv, distance }
        }

        /**
         * Retains the first candidate on an equal 3D distance.
         * @param {object} candidate Input candidate supplying `distance`, `uv`.
         * @returns {void}
         */
        const accept = (candidate) => {
            if (candidate && Math.sqrt(candidate.distance) < Math.sqrt(distance)) {
                uv = candidate.uv
                distance = candidate.distance
            }
        }
        for (const parameter of [0, Math.PI * 2, seed[0]]) {
            accept(RevolutionIsoProjection.#projectRevolutionUIso(surface, point, parameter, precision))
        }
        for (const parameter of [surface.basisCurve.domain[0], surface.basisCurve.domain[1], seed[1]]) {
            accept(RevolutionIsoProjection.#projectRevolutionVIso(surface, point, parameter, precision))
        }
        let previous = seed.slice()
        for (
            let iteration = 0;
            iteration < 5 && (previous[0] !== uv[0] || previous[1] !== uv[1]) && Math.sqrt(distance) > precision;
            iteration += 1
        ) {
            previous = uv.slice()
            accept(RevolutionIsoProjection.#projectRevolutionVIso(surface, point, uv[1], precision))
            accept(RevolutionIsoProjection.#projectRevolutionUIso(surface, point, uv[0], precision))
        }
        return { uv, distance }
    }

    /**
     * Projects onto the rotated B-spline meridian at constant U.
     * @param {object} surface Support surface descriptor for this operation with `basisCurve`.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {number} precision precision threshold in the current coordinate space.
     * @returns {{ uv: unknown[], distance: number }|null} Revolution u iso, or null when unavailable.
     */
    static #projectRevolutionUIso(surface, point, u, precision) {
        const basis = surface.basisCurve
        const curve = { ...basis, controlPoints: LineRevolutionGeometry.rotateRevolutionMeridian(surface, basis.controlPoints, u) }
        for (const parameter of curve.domain) {
            const endpoint = BsplineCurve.evaluateAdaptorPoint(curve, parameter, curve.domain)
            const distance = RevolutionIsoProjection.#squaredDistance(point, endpoint)
            if (Math.sqrt(distance) <= 1e-7) {
                return { uv: [u, parameter], distance }
            }
        }
        // Curve analysis extends an open bounded curve by its 3D resolution.
        const first = BsplineCurve.evaluateDerivatives(curve, curve.domain[0], 0)[0]
        const last = BsplineCurve.evaluateDerivatives(curve, curve.domain[1], 0)[0]
        const closed = curve.periodic === true || RevolutionIsoProjection.#squaredDistance(first, last) <= Number.EPSILON
        const extension = closed
            ? 0
            : Math.min(BsplineCurveProjection.resolveCurveParameterResolution(curve, precision), (curve.domain[1] - curve.domain[0]) * 0.1)
        const bounds = [curve.domain[0] - extension, curve.domain[1] + extension]
        const projection = BsplineIsoProjection.projectBsplineIsoCurve(curve, point, 0, bounds, precision, false, true)
        return projection.point ? { uv: [u, projection.parameter], distance: RevolutionIsoProjection.#squaredDistance(point, projection.point) } : null
    }

    /**
     * Projects onto the analytic circle at constant V.
     * @param {object} surface Support surface descriptor for this operation with `origin`, `basisCurve`, `zAxis`.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {number} v V coordinate in the surface parameter space.
     * @param {number} precision precision threshold in the current coordinate space.
     * @returns {{ uv: unknown[], distance: number }} Revolution v iso.
     */
    static #projectRevolutionVIso(surface, point, v, precision) {
        // Constant-V isoline calls the basis curve directly, rather than its cached adaptor point evaluation.
        const basisPoint = BsplineCurve.evaluateParametricPosition(surface.basisCurve, v, { clampParameter: false })
        const axis = surface.zAxis
        const offset = basisPoint.map((value, index) => value - surface.origin[index])
        const axialDistance = Vector3.dot(offset, axis)
        let origin = surface.origin.map((value, index) => axialDistance * axis[index] + value)
        const radial = basisPoint.map((value, index) => value - origin[index])
        const crossed = Vector3.cross(offset, axis)
        const radius = Math.sqrt(Vector3.dot(crossed, crossed))
        let radialDirection
        if (radius > 2.2250738585072014e-308 && Math.sqrt(Vector3.dot(radial, radial)) > 2.2250738585072014e-308) {
            // After normalizing the vector, normalize the resulting direction a second time.
            radialDirection = RevolutionIsoProjection.#normalizeDirection(RevolutionIsoProjection.#normalizeDirection(radial))
        } else {
            if (!(radius > 2.2250738585072014e-308)) {
                origin = basisPoint
            }
            radialDirection = RevolutionIsoProjection.#resolveDefaultAxisDirection(axis)
        }
        const xAxis = RevolutionIsoProjection.#normalizeDirection(Vector3.cross(axis, Vector3.cross(radialDirection, axis)))
        const yAxis = RevolutionIsoProjection.#normalizeDirection(Vector3.cross(axis, xAxis))
        const circle = { type: 'circle', origin, xAxis, yAxis, zAxis: axis, radius }
        const u = CircularCurveParameters.projectTransferParameter(circle, point, precision)
        return { uv: [u, v], distance: RevolutionIsoProjection.#squaredDistance(point, AnalyticGeometry.evaluateCirclePoint(circle, u)) }
    }

    /**
     * Skips normalization when the vector is already exactly unit length.
     * @param {number[]} vector Direction or displacement components used by the computation.
     * @returns {number[]} Direction components after normalization.
     */
    static #normalizeDirection(vector) {
        const squared = Vector3.dot(vector, vector)
        return squared === 1 ? vector : vector.map((value) => value / Math.sqrt(squared))
    }

    /**
     * Selects a perpendicular axis when the constant-V circle degenerates.
     * @param {number[]} axis Three components of the direction around which the default frame is constructed.
     * @returns {number[]} Normalized direction for the perpendicular axis of the default frame.
     */
    static #resolveDefaultAxisDirection([a, b, c]) {
        const aa = Math.abs(a), ab = Math.abs(b), ac = Math.abs(c)
        let direction
        if (ab <= aa && ab <= ac) {
            direction = aa > ac ? [-c, 0, a] : [c, 0, -a]
        } else if (aa <= ab && aa <= ac) {
            direction = ab > ac ? [0, -c, b] : [0, c, -b]
        } else {
            direction = aa > ab ? [-b, a, 0] : [b, -a, 0]
        }
        return RevolutionIsoProjection.#normalizeDirection(direction)
    }

    /**
     * Computes squared 3D distance in coordinate order.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squaredDistance(first, second) {
        const x = first[0] - second[0], y = first[1] - second[1], z = first[2] - second[2]
        return x * x + y * y + z * z
    }
}
