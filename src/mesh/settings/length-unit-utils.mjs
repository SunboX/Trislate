/**
 * Utility methods for supported linear unit conversions.
 */
export class LengthUnitUtils {
    /**
     * Returns the numeric STEP conversion factor used when transferring geometry.
     * Resolve the measure and SI prefix independently of the display label.
     * A conversion-based unit may have any name.
     * @param {{name?: string, scale?: number, unitConversionFactor?: number}|null} unit Source unit declaration.
     * @returns {number} Millimetres per source coordinate unit.
     */
    static declaredScaleInMillimeters(unit) {
        const scale = Number(unit?.scale)
        return this.workingUnitScale(
            Number.isFinite(scale) && scale > 0 ? scale : this.scaleInMillimeters(unit?.name),
            Number(unit?.unitConversionFactor)
        )
    }

    /**
     * Resolves the source-to-working-coordinate factor used by STEP transfer.
     * Transfer geometry into the requested document unit before evaluating curves, projections and meshes.
     * @param {{name?: string, scale?: number, unitConversionFactor?: number}|null} unit Source unit declaration.
     * @param {string} [targetUnitName='millimeter'] Requested assembly document unit.
     * @returns {number} Working units per source coordinate unit.
     */
    static transferUnitScale(unit, targetUnitName = 'millimeter') {
        return this.declaredScaleInMillimeters(unit) / this.scaleInMillimeters(targetUnitName)
    }

    /**
     * Returns the scale of a supported unit in millimeters.
     *
     * @param {string} unitName Unit label.
     * @returns {number} Unit scale in millimeters.
     */
    static scaleInMillimeters(unitName) {
        switch ((unitName ?? '').toLowerCase()) {
            case 'meter':
            case 'metre':
                return 1000
            case 'centimeter':
            case 'centimetre':
                return 10
            case 'millimeter':
            case 'millimetre':
                return 1
            case 'inch':
                return 25.4
            case 'foot':
                return 304.8
            default:
                return 1
        }
    }

    /**
     * Resolves the multiplicative factor for converting source-unit values to target-unit values.
     *
     * @param {string} sourceUnitName Source unit label.
     * @param {string} targetUnitName Target unit label.
     * @returns {number} Unit conversion factor.
     */
    static conversionFactor(sourceUnitName, targetUnitName) {
        const sourceScale = this.scaleInMillimeters(sourceUnitName)
        const targetScale = this.scaleInMillimeters(targetUnitName)
        if (targetScale === 0) {
            return 1
        }

        return sourceScale / targetScale
    }

    /**
     * Resolves the coordinate scale used during STEP unit transfer.
     *
     * Apply the declared factor to curve and surface poles before evaluation. Keeping that factor
     * unchanged preserves the rounding used when building derivative caches.
     *
     * @param {number} lengthUnitScale Public source-to-millimetre scale.
     * @param {number|null} [declaredScale=null] STEP-declaration-specific transfer scale.
     * @returns {number} Scale used by transferred geometry.
     */
    static workingUnitScale(lengthUnitScale, declaredScale = null) {
        if (Number.isFinite(declaredScale) && declaredScale > 0) {
            return declaredScale
        }
        return lengthUnitScale
    }

    /**
     * Converts one scalar value between two supported length units.
     *
     * @param {number} value Scalar value to convert.
     * @param {string} sourceUnitName Source unit label.
     * @param {string} targetUnitName Target unit label.
     * @returns {number} Converted scalar value.
     */
    static convertValue(value, sourceUnitName, targetUnitName) {
        return value * this.conversionFactor(sourceUnitName, targetUnitName)
    }
}
