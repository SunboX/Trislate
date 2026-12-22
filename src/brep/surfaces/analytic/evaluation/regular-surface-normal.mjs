import { Vector3 } from '../../../placement/vector3-utils.mjs'

/**
 * Computes the regular surface normal from the support's working-unit partial derivatives.
 * @param {number} u U coordinate in the surface parameter space.
 * @param {number} v V coordinate in the surface parameter space.
 * @returns {number[]|null} Value, or null when unavailable.
 */
export function regularNormalFromSurfaceTangents(u, v) {
    const coincidenceToleranceSquared = 1e-7 * 1e-7
    if (Vector3.dot(u, u) < coincidenceToleranceSquared || Vector3.dot(v, v) < coincidenceToleranceSquared) {
        return null
    }
    const normal = Vector3.cross(u, v)
    const squaredLength = Vector3.dot(normal, normal)
    if (squaredLength < coincidenceToleranceSquared) {
        return null
    }
    const length = Math.sqrt(squaredLength)
    return normal.map((component) => component / length)
}
