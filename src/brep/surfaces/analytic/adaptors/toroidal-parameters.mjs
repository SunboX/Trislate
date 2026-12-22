import { InverseTrigonometry } from '../numeric/inverse-trigonometry.mjs'
import { Trigonometry } from '../numeric/trigonometry.mjs'
import { Vector3 } from '../../../placement/vector3-utils.mjs'

const TAU = Math.PI * 2
const MIN_UNIT_VECTOR_NORM = 2.2250738585072014e-308
// sinCosInto() result for one major angle; each use copies both values into locals at once.
const trigonometry = new Float64Array(2)
// unit direction results of one projection: the major direction at [0, 3), the tube radial at [3, 6) and
// the V reference at [6, 9). Every call writes a slot before reading it and retains nothing.
const directions = new Float64Array(9)

/**
 * Applies torus parameter recovery, including the spindle branch and unit direction angle arithmetic.
 *
 * Scalar operations preserve the component order of cross products, dot products and normalization.
 * The paired sine and cosine share one reduction and have the same rounding as the individual functions.
 *
 * @param {{majorRadius: number, minorRadius: number, origin: number[], xAxis: number[], yAxis: number[], zAxis: number[]}} surface Toroidal support with an orthonormal local frame.
 * @param {number[]} point Model-space point.
 * @returns {number[]} New U and V parameter pair.
 */
export function projectToroidalParameters(surface, point) {
    const { origin, xAxis, yAxis, zAxis } = surface
    // 3D transformation multiplies first and then adds its inverse translation. Moving the origin
    // subtraction inside the products changes low bits used by Delaunay decisions.
    const x = Vector3.dot(xAxis, point) - Vector3.dot(xAxis, origin)
    const y = Vector3.dot(yAxis, point) - Vector3.dot(yAxis, origin)
    const z = Vector3.dot(zAxis, point) - Vector3.dot(zAxis, origin)
    let u = Trigonometry.atan2(y, x)
    if (surface.majorRadius < surface.minorRadius) {
        Trigonometry.sinCosInto(u, trigonometry, 0)
        const cosine = trigonometry[1]
        const sine = trigonometry[0]
        const zSquared = z * z
        const radiusSquared = surface.minorRadius * surface.minorRadius
        const radialX = surface.majorRadius * cosine
        const radialY = surface.majorRadius * sine
        const minusX = x - radialX
        const minusY = y - radialY
        const plusX = x + radialX
        const plusY = y + radialY
        const first = minusX * minusX + minusY * minusY + zSquared - radiusSquared
        const second = plusX * plusX + plusY * plusY + zSquared - radiusSquared
        if (Math.abs(second) < Math.abs(first)) {
            u += Math.PI
        }
    }
    u = normalizeAngle(u)
    Trigonometry.sinCosInto(u, trigonometry, 0)
    const cosine = trigonometry[1]
    const sine = trigonometry[0]
    normalizeDirectionInto(cosine, sine, 0, directions, 0)
    const offsetX = x - surface.majorRadius * cosine
    const offsetY = y - surface.majorRadius * sine
    if (Math.sqrt(offsetX * offsetX + offsetY * offsetY + z * z) <= MIN_UNIT_VECTOR_NORM) {
        return [u, 0]
    }
    normalizeDirectionInto(offsetX, offsetY, z, directions, 3)
    const directionX = directions[0]
    const directionY = directions[1]
    const directionZ = directions[2]
    const tubeX = directions[3]
    const tubeY = directions[4]
    const tubeZ = directions[5]
    // Use the normalized cross product of the direction and Z, with the literal unit-Z components of the
    // former cross product so the signed zero and NaN propagation of each term is unchanged.
    normalizeDirectionInto(directionY * 1 - directionZ * 0, directionZ * 0 - directionX * 1, directionX * 0 - directionY * 0, directions, 6)
    const crossX = directionY * tubeZ - directionZ * tubeY
    const crossY = directionZ * tubeX - directionX * tubeZ
    const crossZ = directionX * tubeY - directionY * tubeX
    const cosineAngle = directionX * tubeX + directionY * tubeY + directionZ * tubeZ
    const sineAngle = Math.sqrt(crossX * crossX + crossY * crossY + crossZ * crossZ)
    let v =
        cosineAngle > -0.70710678118655 && cosineAngle < 0.70710678118655
            ? InverseTrigonometry.acos(cosineAngle)
            : cosineAngle < 0
              ? Math.PI - InverseTrigonometry.asin(sineAngle)
              : InverseTrigonometry.asin(sineAngle)
    if (crossX * directions[6] + crossY * directions[7] + crossZ * directions[8] < 0) {
        v = -v
    }
    return [u, normalizeAngle(v)]
}

/**
 * Applies analytic surface evaluation's angle normalization without discarding positive seam residues.
 * @param {number} angle Angle in radians.
 * @returns {number} Angle wrapped into `[0, 2π]`, with tiny negative residues above `-Number.EPSILON` clamped to zero.
 */
function normalizeAngle(angle) {
    while (angle < -Number.EPSILON) {
        angle += TAU
    }
    while (angle > TAU) {
        angle -= TAU
    }
    return angle < 0 ? 0 : angle
}

/**
 * Normalizes three components with the order used by unit direction and writes them into caller-owned storage.
 * A vector whose squared length is exactly one is written unchanged, as the former array form returned it.
 * @param {number} x X component.
 * @param {number} y Y component.
 * @param {number} z Z component.
 * @param {Float64Array} target Receives the unit components at `offset`, `offset + 1` and `offset + 2`.
 * @param {number} offset First of the three consecutive elements written in `target`.
 * @returns {void}
 */
function normalizeDirectionInto(x, y, z, target, offset) {
    const squaredLength = x * x + y * y + z * z
    if (squaredLength === 1) {
        target[offset] = x
        target[offset + 1] = y
        target[offset + 2] = z
        return
    }
    const length = Math.sqrt(squaredLength)
    target[offset] = x / length
    target[offset + 1] = y / length
    target[offset + 2] = z / length
}
