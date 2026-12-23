import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { AffineTransform } from '../../../../brep/placement/transforms.mjs'
import { CircularRailSampling } from '../circular-rail-parameters.mjs'

/** Evaluates conical positions and derives the geometric scale and division steps for a parameter range. */
export class ConeRange {
    static #anglePair = new Float64Array(2)

    /**
     * Returns the angular and slant-distance sampling steps for the cone.
     * @param {object} surface Support surface descriptor for this operation with `semiAngle`, `radius`.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @param {number[]} rangeU Range u used by the operation.
     * @param {number[]} rangeV Range v used by the operation.
     * @returns {{ du: number, dv: number }|null} Value, or null when unavailable.
     */
    static splitSteps(surface, settings, rangeU, rangeV) {
        const sine = Trigonometry.sin(surface.semiAngle)
        const radius = Math.max(...rangeV.map((v) => Math.abs(surface.radius + v * sine)))
        const angularStep = CircularRailSampling.resolveArcAngularStep(radius, settings)
        const diffU = rangeU[1] - rangeU[0]
        const diffV = rangeV[1] - rangeV[0]
        const scale = angularStep * radius
        const ratio = Math.max(1, Math.log(diffV / scale))
        const nu = Math.trunc(diffU / angularStep)
        const nv = Math.trunc(diffV / scale / ratio)
        const du = diffU / (nu + 1)
        const dv = diffV / (nv + Math.trunc(ratio))
        return Number.isFinite(du) && du > 0 && Number.isFinite(dv) && dv > 0 ? { du, dv } : null
    }

    /**
     * Evaluates the cone at a given angle and slant distance.
     * @param {{semiAngle: number, radius: number, origin: number[], xAxis: number[], yAxis: number[], zAxis: number[]}} surface
     *     Cone with semi-angle in radians and an orthonormal XYZ frame.
     * @param {[number, number]} uv Angular U and slant-distance V coordinates on the cone.
     * @returns {number[]} XYZ position on the cone at the supplied angle and slant distance.
     */
    static evaluatePoint(surface, [u, v]) {
        // Cone point evaluation applies the slant coefficients before the frame transform.
        // Consume both coefficients before the same scratch pair is reused for U.
        const referenceRadius = surface.radius
        const pair = ConeRange.#anglePair
        Trigonometry.sinCosInto(surface.semiAngle, pair)
        const radius = referenceRadius + v * pair[0]
        const z = v * pair[1]
        Trigonometry.sinCosInto(u, pair)
        const x = radius * pair[1]
        const y = radius * pair[0]
        const { xAxis, yAxis, zAxis, origin } = surface
        return [
            x * xAxis[0] + y * yAxis[0] + z * zAxis[0] + origin[0],
            x * xAxis[1] + y * yAxis[1] + z * zAxis[1] + origin[1],
            x * xAxis[2] + y * yAxis[2] + z * zAxis[2] + origin[2]
        ]
    }

    /**
     * Computes surface parameter subdivision's twenty chord samples on three iso lines.
     * Face surface adaptor applies its occurrence location after each support-surface point evaluation;
     * although rigid placement preserves exact lengths, it changes floating-point chord differences.
     * @param {object} surface Source cone descriptor.
     * @param {number[]} rangeU Angular bounds.
     * @param {number[]} rangeV Slant-distance bounds in document units.
     * @param {object} [settings={}] Occurrence surface-evaluation context.
     * @returns {object} Range metric for Delaunay predicates.
     */
    static geometryScale(surface, rangeU, rangeV, settings = {}) {
        const lengths = [0, 0]
        const ranges = [rangeU, rangeV]
        /**
         * Applies placement before measuring the chord length.
         * @param {unknown} uv Point in the support surface’s UV parameter space.
         * @returns {unknown} Value produced by the current operation.
         */
        const point = (uv) => {
            const position = ConeRange.evaluatePoint(surface, uv)
            return Array.isArray(settings.supportTransform) ? AffineTransform.point(position, settings.supportTransform) : position
        }
        for (let axis = 0; axis < 2; axis += 1) {
            const range = ranges[axis]
            const opposite = ranges[1 - axis]
            const fixed = [opposite[0], 0.5 * (opposite[0] + opposite[1]), opposite[1]]
            /**
             * Evaluates the surface parameter pair.
             * @param {number} varying Varying used by the operation.
             * @param {number} value Input value to evaluate or validate.
             * @returns {number[]} Value produced by the current operation.
             */
            const uv = (varying, value) => axis === 0 ? [varying, value] : [value, varying]
            let previous = fixed.map((value) => point(uv(range[0], value)))
            const step = 0.05 * (range[1] - range[0])
            let parameter = range[0] + step
            for (let index = 1; index <= 20; index += 1, parameter += step) {
                const current = fixed.map((value) => point(uv(parameter, value)))
                lengths[axis] += ConeRange.#distance(previous[0], current[0]) + ConeRange.#distance(previous[1], current[1]) + ConeRange.#distance(previous[2], current[2])
                previous = current
            }
            lengths[axis] /= 3
        }
        return { rangeU, rangeV, lengthU: lengths[0], lengthV: lengths[1], deltaU: (rangeU[1] - rangeU[0]) / lengths[0], deltaV: (rangeV[1] - rangeV[0]) / lengths[1] }
    }

    /**
     * Computes a Euclidean point distance.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #distance(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return Math.sqrt(x * x + y * y + z * z)
    }
}
