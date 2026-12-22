import { PlacementTransform } from '../../brep/placement/placement-transform.mjs'
import { transformDirection } from '../../brep/placement/direction-transform.mjs'
import { resolveTransferredLineDirection } from '../../brep/transfer/line-direction.mjs'

/**
 * Computes the finite endpoints of an auxiliary trimmed line. Project Cartesian trims onto
 * the normalized line in working coordinates. Scale numeric trims by the vector magnitude
 * and unit conversion factor. Try the preferred representation first, then the other form.
 * @param {object} item STEP TRIMMED_CURVE.
 * @param {object} curve Described line basis.
 * @param {number} scale Working length factor.
 * @param {number[][]|null} [matrix=null] Working-unit occurrence that transforms 3D line before its retained parameters are evaluated.
 * @returns {number[][]|null} Retained 3D curve endpoint evaluations, or unsupported input.
 */
export function resolveAuxiliaryTrimmedLineEndpoints(item, curve, scale, matrix = null) {
    if (item.name !== 'TRIMMED_CURVE' || curve.type !== 'line') {
        return null
    }
    const direction = resolveTransferredLineDirection(curve, scale)
    if (!direction) {
        return null
    }
    const origin = curve.origin.map((value) => value * scale)
    const magnitude = curve.vectorMagnitude ?? Math.sqrt(curve.direction.reduce((sum, value) => sum + value * value, 0))
    const factor = magnitude * scale
    /**
     * Resolves one trim select, preserving the requested priority.
     * @param {object} selects Selects used by the operation.
     * @returns {number|null} Value, or null when unavailable.
     */
    const extract = (selects) => {
        const numeric = selects.find((value) => value?.name === 'PARAMETER_VALUE' || typeof value === 'number')
        const point = selects.find((value) => value?.name === 'CARTESIAN_POINT')
        if (point && (item.linkedArgs[5] === '.CARTESIAN.' || numeric === undefined)) {
            const delta = point.linkedArgs[1].map((value, axis) => value * scale - origin[axis])
            return delta[0] * direction[0] + delta[1] * direction[1] + delta[2] * direction[2]
        }
        const parameter = numeric?.name === 'PARAMETER_VALUE' ? numeric.linkedArgs[0] : numeric
        return Number.isFinite(parameter) ? factor * parameter : null
    }
    const parameters = [item.linkedArgs[2], item.linkedArgs[3]].map(extract)
    if (parameters.some((value) => value === null)) {
        return null
    }
    const placedOrigin = matrix ? PlacementTransform.transformPlacedPoint(origin, matrix) : origin
    const placedDirection = matrix ? transformDirection(direction, matrix) : direction
    return parameters.map((parameter) => placedOrigin.map((value, axis) => parameter * placedDirection[axis] + value))
}
