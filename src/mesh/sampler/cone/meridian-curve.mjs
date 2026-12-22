import { ConeRange } from '../bands/conical/cone-range.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/trigonometry.mjs'

/**
 * Converts a trimmed cone generatrix to geometric operations's degree-one stored 3D spline.
 * Constant-U generator of the cone builds a normalized 3D line; geometry conversion retains its values
 * at the two trim parameters as poles. Seam amplification evaluates that curve
 * independently of the two translated pcurve representations.
 * @param {object} surface Conical support in transferred working coordinates.
 * @param {number} u Original surface isoline parameter.
 * @param {number[]} domain Slant-distance trim parameters.
 * @returns {object} Stored polynomial B-spline descriptor.
 */
export function buildConicalMeridianCurve(surface, u, domain) {
    const sine = Trigonometry.sin(surface.semiAngle)
    const cosine = Trigonometry.cos(surface.semiAngle)
    const radialX = sine * Trigonometry.cos(u)
    const radialY = sine * Trigonometry.sin(u)
    const vector = surface.origin.map((unused, axis) =>
        radialX * surface.xAxis[axis] + radialY * surface.yAxis[axis] + cosine * surface.zAxis[axis])
    const modulus = Math.sqrt(vector[0] * vector[0] + vector[1] * vector[1] + vector[2] * vector[2])
    const direction = vector.map((value) => value / modulus)
    const origin = ConeRange.evaluatePoint(surface, [u, 0])
    return {
        type: 'bspline_curve', degree: 1, domain,
        knotVector: [domain[0], domain[0], domain[1], domain[1]],
        controlPoints: domain.map((parameter) => origin.map((value, axis) => direction[axis] * parameter + value))
    }
}
