import { Trigonometry } from '../numeric/trigonometry.mjs'

/**
 * Applies spherical coordinate recovery, including its axis singularity and 3D transformation arithmetic.
 * @param {object} surface Spherical support with an orthonormal local frame.
 * @param {number[]} point World-space point.
 * @returns {number[]} U and V parameters.
 */
export function projectSphericalParameters(surface, point) {
    // 3D transformation first multiplies the point by the transposed frame, then adds the
    // inverse translation. Subtracting the origin before multiplication rounds differently.
    const coordinates = [surface.xAxis, surface.yAxis, surface.zAxis].map((axis) =>
        axis[0] * point[0] + axis[1] * point[1] + axis[2] * point[2] -
        (axis[0] * surface.origin[0] + axis[1] * surface.origin[1] + axis[2] * surface.origin[2])
    )
    const [x, y, z] = coordinates
    const radial = Math.sqrt(x * x + y * y)
    if (radial < 2.2250738585072014e-308) {
        return [0, z > 0 ? Math.PI / 2 : -Math.PI / 2]
    }
    let u = Trigonometry.atan2(y, x)
    // Angle normalization uses -machine precision before adding
    // a period. Smaller negative residues clamp to the opening seam instead.
    if (u < -Number.EPSILON) {
        u += Math.PI * 2
    }
    if (u < 0) {
        u = 0
    }
    return [u, Trigonometry.atan(z / radial)]
}
