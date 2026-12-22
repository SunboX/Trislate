import { CylinderSupportBounds } from './cylinder-support-bounds.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { BoundsMath } from './bounds-utils.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'

/**
 * Applies cone bounds calculation by bounding both constant-V circle of the cone circles.
 * @param {object} surface Cone descriptor with axial document V.
 * @param {number[]} minUv Restricted minimum pcurve UV.
 * @param {number[]} maxUv Restricted maximum pcurve UV.
 * @param {number} [workingUnitScale=1] Document lengths to transfer working lengths.
 * @param {number[]} [computedSlantDomain] Exact slant parameters when retained by the pcurve.
 * @returns {{min:number[],max:number[]}} Raw support box.
 */
export function resolveConicalRangeSupportBounds(surface, minUv, maxUv, workingUnitScale = 1, computedSlantDomain) {
    const scale = Math.max(Math.abs(Number(workingUnitScale) || 1), 1e-12)
    const cosine = Trigonometry.cos(surface.semiAngle)
    const sine = Trigonometry.sin(surface.semiAngle)
    const xAxis = CylinderSupportBounds.normalizedUnitDirection(Vector3.cross(surface.zAxis, Vector3.cross(surface.xAxis, surface.zAxis)))
    const yAxis = CylinderSupportBounds.normalizedUnitDirection(Vector3.cross(surface.zAxis, xAxis))
    const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
    for (const [index, axialV] of [minUv[1], maxUv[1]].entries()) {
        const v = computedSlantDomain?.[index] ?? axialV / cosine
        const origin = surface.origin.map((value, axis) => value + v * cosine * surface.zAxis[axis])
        const radius = surface.radius + v * sine
        // Cone bounds calculation receives the transferred cone. Its linear tolerance
        // radius is a physical working length, independent of source units.
        const workingV = computedSlantDomain ? v * scale : (axialV * scale) / cosine
        const workingRadius = surface.radius * scale + workingV * sine
        if (Math.abs(workingRadius) <= 1e-7) {
            BoundsMath.accumulatePoint(origin, box.min, box.max)
        } else {
            CylinderSupportBounds.accumulateCircleBounds(
                {
                    origin,
                    radius: Math.abs(radius),
                    xAxis: radius < 0 ? xAxis.map((value) => -value) : xAxis,
                    yAxis: radius < 0 ? yAxis.map((value) => -value) : yAxis
                },
                minUv[0],
                maxUv[0],
                box
            )
        }
    }
    return box
}
