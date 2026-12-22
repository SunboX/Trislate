import { AnalyticCurveEvaluation } from '../analytic-derivative-workspace.mjs'
import { Trigonometry } from '../../../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { LengthUnitUtils } from '../../../../settings/length-unit-utils.mjs'

/**
 * Tests an endpoint chord in the analytic parameter frame and working units.
 * Check the squared length of the cross product of the surface partials before
 * normalizing it to measure the distance to the normal line. A singular normal
 * restarts the test using squared point distances and excludes the final sample.
 * @param {object} surface Analytic support in document coordinates.
 * @param {number[]} startUv First projected endpoint.
 * @param {number[]} endUv Last projected endpoint.
 * @param {{parameter:number, point:number[]}[]} samples Source lattice in increasing parameter order.
 * @param {{lengthUnitScale?:number, modelPrecision?:number, slantParameters?:boolean}} [settings={}]
 *     Working units and precision. Cone callers can supply their retained slant parameters directly.
 * @returns {{accepted:boolean, isRegular:boolean, maximumNormalLineDistance:number, maximumPointDeviation:number}}
 *     Decision and diagnostic distances in document units.
 */
export function checkAnalyticEndpointLineSamples(surface, startUv, endUv, samples, settings = {}) {
    const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
    const working =
        scale === 1
            ? surface
            : {
                  ...surface,
                  origin: surface.origin.map((v) => v * scale),
                  radius: surface.radius * scale,
                  majorRadius: surface.majorRadius * scale,
                  minorRadius: surface.minorRadius * scale
              }
    let scaleU = 1,
        scaleV = 1
    if (surface.type === 'plane') {
        scaleU = scaleV = scale
    } else if (surface.type === 'cylinder') {
        scaleV = scale
    } else if (surface.type === 'cone') {
        scaleV = settings.slantParameters ? scale : scale / Trigonometry.cos(surface.semiAngle)
    }
    const u0 = startUv[0] * scaleU,
        v0 = startUv[1] * scaleV
    const first = samples[0].parameter,
        span = samples.at(-1).parameter - first
    const du = (endUv[0] * scaleU - u0) / span,
        dv = (endUv[1] * scaleV - v0) / span
    // The lower bound applies only to the squared-distance fallback.
    // Its normal-line check keeps the requested tolerance even below linear tolerance.
    let tolerance = (Number(settings?.modelPrecision) || 1e-7) * scale
    if (tolerance * tolerance > 1) {
        tolerance = 1e-7
    }
    let toleranceSquared = Math.max(tolerance * tolerance, 1e-14)
    const state = AnalyticCurveEvaluation.createWorkspace()
    let maximumNormalLineDistance = 0,
        maximumPointDeviation = 0,
        isRegular = true
    for (const sample of samples) {
        const t = sample.parameter - first
        AnalyticCurveEvaluation.d1(working, u0 + du * t, v0 + dv * t, state)
        const a = state.firstU,
            b = state.firstV
        const nx = a[1] * b[2] - a[2] * b[1],
            ny = a[2] * b[0] - a[0] * b[2],
            nz = a[0] * b[1] - a[1] * b[0]
        const squared = nx * nx + ny * ny + nz * nz
        const ox = sample.point[0] * scale - state.point[0],
            oy = sample.point[1] * scale - state.point[1],
            oz = sample.point[2] * scale - state.point[2]
        maximumPointDeviation = Math.max(maximumPointDeviation, Math.sqrt(ox * ox + oy * oy + oz * oz) / scale)
        if (squared < 1e-14) {
            isRegular = false
            break
        }
        const length = Math.sqrt(squared)
        const dx = nx / length,
            dy = ny / length,
            dz = nz / length
        const cx = oy * dz - oz * dy,
            cy = oz * dx - ox * dz,
            cz = ox * dy - oy * dx
        const distance = Math.sqrt(cx * cx + cy * cy + cz * cz)
        maximumNormalLineDistance = Math.max(maximumNormalLineDistance, distance / scale)
        if (distance > tolerance) {
            return { accepted: false, isRegular, maximumNormalLineDistance, maximumPointDeviation }
        }
    }
    if (!isRegular) {
        let firstDistance = 0
        for (let index = 0; index < samples.length - 1; index++) {
            const sample = samples[index],
                t = sample.parameter - first
            AnalyticCurveEvaluation.d0(working, u0 + du * t, v0 + dv * t, state)
            const ox = sample.point[0] * scale - state.point[0],
                oy = sample.point[1] * scale - state.point[1],
                oz = sample.point[2] * scale - state.point[2]
            const squared = ox * ox + oy * oy + oz * oz
            maximumPointDeviation = Math.max(maximumPointDeviation, Math.sqrt(squared) / scale)
            if (index === 0) {
                firstDistance = squared
                toleranceSquared = Math.max(toleranceSquared, toleranceSquared * 2 * firstDistance)
            } else if (Math.abs(firstDistance - squared) > toleranceSquared) {
                return { accepted: false, isRegular, maximumNormalLineDistance, maximumPointDeviation }
            }
        }
    }
    return { accepted: true, isRegular, maximumNormalLineDistance, maximumPointDeviation }
}
