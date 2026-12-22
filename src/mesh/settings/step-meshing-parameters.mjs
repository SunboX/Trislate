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
