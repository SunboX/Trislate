import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'

/** Classifies and evaluates circular surface boundary descriptions. */
export class CircularBoundGeometry {
    /**
     * Linearly interpolates between two scalar values.
     *
     * @param {number} a Start value.
     * @param {number} b End value.
     * @param {number} t Interpolation factor.
     * @returns {number} Interpolated value.
     * @internal
     */
    static lerp(a, b, t) {
        return a + (b - a) * t
    }

    /**
     * Converts a scalar value between two supported length units.
     *
     * @param {number} value Scalar value to convert.
     * @param {string} sourceUnitName Source unit label.
     * @param {string} targetUnitName Target unit label.
     * @returns {number} Converted scalar value.
     * @internal
     */
    static convertBetweenUnits(value, sourceUnitName, targetUnitName) {
        return LengthUnitUtils.convertValue(value, sourceUnitName, targetUnitName)
    }

    /**
     * Returns the oriented plane normal for a face.
     *
     * @param {object} surface Analytic plane descriptor.
     * @param {boolean} sameSense STEP face orientation flag.
     * @returns {number[]} Oriented surface normal.
     * @internal
     */
    static orientedSurfaceNormal(surface, sameSense) {
        const normal = surface.zAxis.slice()
        return sameSense ? normal : normal.map((value) => -value)
    }
}
