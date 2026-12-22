import { ParameterCorrespondence } from './correspondence-distribution.mjs'
import { BsplineCurveProjection } from '../../../../brep/surfaces/bspline/projection/curve-projection.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'
import { projectAnalyticCurvePoint } from './analytic-curve.mjs'
import { evaluateSharedParameterMap } from './parameter-map.mjs'

/**
 * Applies pcurve parameter consistency check's monotonicity and geometric deviation gates.
 * @param {object} curve 3D B-spline adaptor.
 * @param {number[]} domain2d Physical pcurve range.
 * @param {(parameter:number)=>number[]} evaluateOnSurface Lifted adaptor point evaluation.
 * @param {object[]} samples Current parameter correspondence stations.
 * @param {object} map Interpolated scalar change of variable.
 * @param {number} tolerance Current geometric threshold.
 * @param {number} previousTolerance Previous iteration's checked deviation.
 * @returns {{accepted:boolean,tolerance:number}} Check result.
 */
export function checkSharedParameterMap(curve, domain2d, evaluateOnSurface, samples, map, tolerance, previousTolerance) {
    const first = samples[0].parameter3d,
        last = samples.at(-1).parameter3d
    const lower = Math.max(3 * first - 2 * last, domain2d[0])
    const upper = Math.min(3 * last - 2 * first, domain2d[1])
    const count = 2 * samples.length
    const inverse = 1 / count
    let previous = lower
    let maximum = 0
    for (let i = 0; i <= count; i += 1) {
        const fraction = inverse * i
        const parameter3d = first * (1 - fraction) + last * fraction
        const parameter2d = evaluateSharedParameterMap(map, parameter3d)?.[0]
        if (!Number.isFinite(parameter2d) || parameter2d < previous || parameter2d > upper) {
            return { accepted: false, tolerance: 2e100 } // Finite sentinel above every acceptable tolerance.
        }
        previous = parameter2d
        maximum = Math.max(maximum, squaredDistance(ParameterCorrespondence.evaluateAdaptorCurvePoint(curve, parameter3d), evaluateOnSurface(parameter2d)))
    }
    const measured = Math.sqrt(maximum)
    for (let i = 1; i < map.controlPoints.length; i += 1) {
        if (map.controlPoints[i - 1][0] > map.controlPoints[i][0]) {
            return { accepted: false, tolerance: measured }
        }
    }
    return { accepted: measured <= tolerance || measured > 0.8 * previousTolerance, tolerance: measured }
}

/**
 * Applies control point count increase's midpoint map test and bounded local projection.
 * Its fixed 1000-slot workspace and parameter-separation gate are limits of the interpolation routine,
 * independent of any desired vertex, triangle or repaired-pole count.
 * @param {object} curve 3D B-spline adaptor.
 * @param {(parameter:number)=>number[]} evaluateOnSurface Lifted adaptor point evaluation.
 * @param {object[]} samples Current correspondence stations.
 * @param {object} map Current scalar map.
 * @param {number} tolerance Working tolerance.
 * @param {number} bestSquaredTolerance Retained best geometric tolerance squared.
 * @returns {object} Updated correspondence state and growth flag.
 */
export function increaseParameterCorrespondences(curve, evaluateOnSurface, samples, map, tolerance, bestSquaredTolerance) {
    const intervalCount = samples.length - 1
    // The solver first targets only non-monotone map intervals. If that cannot
    // grow a valid distribution, it retries every interval from the original
    // stations. The second pass can use the final reserved workspace slot.
    for (const selective of [true, false]) {
        const next = []
        for (let i = 0; i < intervalCount; i += 1) {
            const first = samples[i],
                last = samples[i + 1]
            next.push(first)
            if (intervalCount - i + next.length === 1000) {
                continue
            }
            const middle3d = 0.5 * (first.parameter3d + last.parameter3d)
            if (selective) {
                const evaluated = evaluateSharedParameterMap(map, middle3d)?.[0]
                if (evaluated >= first.parameter2d && evaluated <= last.parameter2d) {
                    continue
                }
            }
            const middle2d = 0.5 * (first.parameter2d + last.parameter2d)
            const point = evaluateOnSurface(middle2d)
            const local =
                curve.type === 'bspline_curve'
                    ? BsplineCurveProjection.solveGeometricCurveLocalRoot(curve, point, middle3d, curve.domain, tolerance, curve.domain)
                    : projectAnalyticCurvePoint(curve, point, middle3d, curve.domain)
            if (local) {
                bestSquaredTolerance = Math.max(bestSquaredTolerance, local.distance)
            }
            const parameter = local?.parameter ?? ParameterCorrespondence.projectOrderedPoint(curve, point, middle3d, tolerance)
            if (parameter !== null && parameter > first.parameter3d + 1e-9 && parameter < last.parameter3d - 1e-9) {
                next.push({ parameter3d: parameter, parameter2d: middle2d })
            }
        }
        const changed = next.length !== intervalCount
        if (changed && (!selective || next.length < 999)) {
            return { changed: true, samples: [...next, samples.at(-1)], bestSquaredTolerance }
        }
    }
    return { changed: false, samples, bestSquaredTolerance }
}

/**
 * Evaluates squared 3D distance in its original component order.
 * @param {number[]|undefined} a First sequence in the calculation.
 * @param {number[]} b Second sequence in the calculation.
 * @returns {number} Value.
 */
function squaredDistance(a, b) {
    const delta = a.map((value, i) => value - b[i])
    return Vector3.dot(delta, delta)
}
