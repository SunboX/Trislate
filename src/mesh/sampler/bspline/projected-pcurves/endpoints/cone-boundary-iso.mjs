import { ConeRange } from '../../../bands/conical/cone-range.mjs'
import { Trigonometry } from '../../../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { Vector3 } from '../../../../../brep/placement/vector3-utils.mjs'

/**
 * Finds individual endpoints on a cone's constant-U generators. Near the apex,
 * projection onto a normalized generator can differ from direct recovery of the
 * surface parameters. Interpolation retains the projected coordinates.
 * @param {object} surface Cone in working units.
 * @param {number[][]} points Evaluated 3D curve interval endpoints.
 * @returns {(number[]|null)[]} Accepted boundary-iso endpoint UVs.
 */
export function resolveConeBoundaryIsoEndpointUvs(surface, points) {
    const result = [null, null]
    const distances = [4e-14, 4e-14]
    const sine = Trigonometry.sin(surface.semiAngle)
    const cosine = Trigonometry.cos(surface.semiAngle)
    for (const u of [0, Math.PI * 2]) {
        const origin = ConeRange.evaluatePoint(surface, [u, 0])
        const r1 = sine * Trigonometry.cos(u)
        const r2 = sine * Trigonometry.sin(u)
        const direction = surface.zAxis.map((value, axis) => r1 * surface.xAxis[axis] + r2 * surface.yAxis[axis] + cosine * value)
        const length = Math.sqrt(Vector3.dot(direction, direction))
        const unit = direction.map((value) => value / length)
        const projections = points.map((point) => {
            const parameter = Vector3.dot(
                point.map((value, axis) => value - origin[axis]),
                unit
            )
            if (parameter < -1000 || parameter > 1000) {
                return null
            }
            const residual = point.map((value, axis) => value - (origin[axis] + parameter * unit[axis]))
            const squaredDistance = Vector3.dot(residual, residual)
            return squaredDistance <= 1e-14 ? { parameter, squaredDistance } : null
        })
        if (projections.every(Boolean) && Math.abs(projections[0].parameter - projections[1].parameter) < 1e-9) {
            continue
        }
        projections.forEach((projection, index) => {
            if (projection && (result[index] === null || projection.squaredDistance < distances[index])) {
                result[index] = [u, projection.parameter]
                distances[index] = projection.squaredDistance
            }
        })
    }
    return result
}
