import { CylinderSupportBounds } from './cylinder-support-bounds.mjs'
import { AffineTransform } from '../../../../brep/placement/transforms.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { BoundsMath } from './bounds-utils.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'
import { transformDirection } from '../../../../brep/placement/direction-transform.mjs'
import { projectSphericalParameters } from '../../../../brep/surfaces/analytic/adaptors/spherical-parameters.mjs'

const TAU = Math.PI * 2

/**
 * Applies sphere bounds calculation with global extrema and four analytic surface evaluation boundary circles.
 * The bounding routine adds the center coordinate plus or minus the radius directly when that Cartesian extremum belongs to
 * the restricted patch. Re-evaluating its UV coordinates loses the exact support
 * value and changes the shape's relative deflection after occurrence placement.
 * @param {object} surface Spherical support in the bounding coordinate unit.
 * @param {object} range Retained pcurve U/V bounds.
 * @param {number[][]|null} [matrix=null] Optional rigid placement in that unit.
 * @returns {{min:number[],max:number[]}} Raw support box.
 */
export function resolveSphericalRangeSupportBounds(surface, range, matrix = null) {
    const placed = matrix
        ? {
              ...surface,
              origin: AffineTransform.point(surface.origin, matrix),
              xAxis: transformDirection(surface.xAxis, matrix),
              yAxis: transformDirection(surface.yAxis, matrix),
              zAxis: transformDirection(surface.zAxis, matrix)
          }
        : surface
    const minimum = placed.origin.map((value) => value - placed.radius)
    const maximum = placed.origin.map((value) => value + placed.radius)
    // These are sphere bounds calculation's parameter tolerance period tests.
    if (range.uMax - range.uMin >= TAU - 1e-9 && range.vMax - range.vMin >= Math.PI - 1e-9) {
        return { min: minimum, max: maximum }
    }
    const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
    for (let axis = 0; axis < 3; axis++) {
        for (const coordinate of [minimum[axis], maximum[axis]]) {
            const point = placed.origin.slice()
            point[axis] = coordinate
            let [u, v] = projectSphericalParameters(placed, point)
            const period = range.uMin + TAU - range.uMin
            u = Math.max(range.uMin, u + period * Math.ceil((range.uMin - u) / period))
            if (u >= range.uMin && u <= range.uMax && v >= range.vMin && v <= range.vMax) {
                BoundsMath.accumulatePoint(point, box.min, box.max)
            }
        }
    }
    for (const u of [range.uMin, range.uMax]) {
        const radial = CylinderSupportBounds.normalizedUnitDirection(
            placed.xAxis.map((value, axis) => Trigonometry.cos(u) * value + Trigonometry.sin(u) * placed.yAxis[axis])
        )
        const direction = CylinderSupportBounds.normalizedUnitDirection(Vector3.cross(radial, placed.zAxis))
        const frame = buildAxisFrame({ ...placed, xAxis: radial, zAxis: direction, yAxis: Vector3.cross(direction, radial) })
        CylinderSupportBounds.accumulateCircleBounds({ ...frame, radius: placed.radius }, range.vMin, range.vMax, box)
    }
    for (const v of [range.vMin, range.vMax]) {
        let frame = buildAxisFrame(placed)
        const displacement = placed.radius * Trigonometry.sin(v)
        frame.origin = frame.origin.map((value, axis) => value + displacement * placed.zAxis[axis])
        let radius = placed.radius * Trigonometry.cos(v)
        if (radius < 0) {
            frame = buildAxisFrame({ ...frame, zAxis: frame.zAxis.map((value) => -value), yAxis: frame.yAxis.map((value) => -value) })
            radius = -radius
        }
        CylinderSupportBounds.accumulateCircleBounds({ ...frame, radius }, range.uMin, range.uMax, box)
    }
    return box
}

/**
 * Builds a right-handed frame by orienting Z, orthogonalizing X and deriving Y.
 * @param {{ zAxis: unknown, yAxis: unknown, origin: unknown, xAxis: unknown }} frame Input frame supplying `zAxis`, `xAxis`, `yAxis`.
 * @returns {{ origin: unknown, xAxis: unknown, yAxis: unknown, zAxis: unknown }} axis frame.
 */
function buildAxisFrame(frame) {
    const zAxis = Vector3.dot(frame.zAxis, Vector3.cross(frame.xAxis, frame.yAxis)) > 0 ? frame.zAxis.slice() : frame.zAxis.map((value) => -value)
    const xAxis = CylinderSupportBounds.normalizedUnitDirection(Vector3.cross(zAxis, Vector3.cross(frame.xAxis, zAxis)))
    return { origin: frame.origin.slice(), xAxis, yAxis: CylinderSupportBounds.normalizedUnitDirection(Vector3.cross(zAxis, xAxis)), zAxis }
}
