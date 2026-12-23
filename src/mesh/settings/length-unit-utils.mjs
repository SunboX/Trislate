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

export const DEFAULT_LINEAR_DEFLECTION = 0.001
export const DEFAULT_ANGULAR_DEFLECTION = 0.5

const outputUnits = new Set(['millimeter', 'centimeter', 'meter', 'inch', 'foot'])
const enumDecoder = new TextDecoder('utf-8', { ignoreBOM: true })

/**
 * Reads the public STEP options once before transferring the file.
 * Both deflection modes use the same default numeric value. Unknown enum strings keep the defaults.
 * @param {object|null} params Caller-provided import options.
 * @returns {object} Meshing parameters in the requested assembly document unit.
 */
export function readStepMeshingParameters(params) {
    const unit = params && Object.hasOwn(params, 'linearUnit') ? readEnumString(params.linearUnit) : 'millimeter'
    const mode = params && Object.hasOwn(params, 'linearDeflectionType') ? readEnumString(params.linearDeflectionType) : 'bounding_box_ratio'
    return {
        linearUnit: outputUnits.has(unit) ? unit : 'millimeter',
        linearDeflectionType: mode === 'absolute_value' ? mode : 'bounding_box_ratio',
        // Unary plus uses numeric coercion and rejects BigInt and Symbol values.
        linearDeflection: params && Object.hasOwn(params, 'linearDeflection') ? +params.linearDeflection : DEFAULT_LINEAR_DEFLECTION,
        angularDeflection: params && Object.hasOwn(params, 'angularDeflection') ? +params.angularDeflection : DEFAULT_ANGULAR_DEFLECTION
    }
}

/** Reports a value that cannot be decoded as a UTF-8 option name. */
class BindingError extends Error {
    name = 'BindingError'
}

/**
 * Decodes byte-valued option names for comparison. Preserve UTF-8 BOMs and embedded NULs,
 * which are part of the compared bytes and therefore distinguish an unknown enum from a supported one.
 * @param {unknown} value Own parameter property.
 * @returns {string} String to compare with enum literals.
 */
function readEnumString(value) {
    if (typeof value === 'string') {
        return value
    }
    if (value instanceof ArrayBuffer || value instanceof Uint8Array || value instanceof Uint8ClampedArray || value instanceof Int8Array) {
        return enumDecoder.decode(value)
    }
    throw new BindingError('Cannot pass non-string to std::string')
}

/** Identifies the numeric error raised specifically by meshing parameter initialization. */
export class StepMeshingParameterError extends RangeError {}

/**
 * Checks the numeric thresholds when a transferred free shape reaches the incremental mesher.
 * Ratio mode already substitutes one millimetre in the requested unit when the computed deflection falls below tolerance.
 * @param {object|null} params Requested meshing parameters.
 * @returns {void}
 */
export function validateStepMeshingParameters(params) {
    if ((params?.linearDeflectionType === 'absolute_value' && params.linearDeflection < 1e-7) || params?.angularDeflection < 1e-12) {
        throw new StepMeshingParameterError('STEP meshing received an invalid parameter value (deflection below tolerance)')
    }
}
