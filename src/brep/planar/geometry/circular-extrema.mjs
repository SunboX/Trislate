import { InverseTrigonometry } from '../../surfaces/analytic/numeric/inverse-trigonometry.mjs'
import { PlanarCircleGeometry } from './circle-geometry.mjs'
import { Trigonometry } from '../../surfaces/analytic/numeric/trigonometry.mjs'

const period = 2 * Math.PI

/**
 * Finds distance extrema from a point to a bounded 2D circle.
 * The two candidate points lie on the line through the query and the center.
 * Only an endpoint snapped by periodic interval adjustment is rebuilt from its axis and parameter.
 * @param {object} circle Input circle supplying `xAxis`, `yAxis`, `origin`.
 * @param {number[]} point Point used for this evaluation or geometric test.
 * @param {[number, number]} interval Lower and upper parameters of the materialized circular arc.
 * @returns {[number, number, number, number][]} Retained extrema as parameter, X, Y, and squared distance, in traversal order.
 */
export function planarCircularExtrema(circle, point, [lower, upper]) {
    const [cx, cy] = circle.origin
    const x = cx - point[0]
    const y = cy - point[1]
    const distance = Math.sqrt(x * x + y * y)
    if (distance <= 1e-7) {
        return []
    }
    const radius = circle.majorRadius
    const dx = x / distance
    const dy = y / distance
    const far = [cx + radius * dx, cy + radius * dy]
    const near = [cx + -radius * dx, cy + -radius * dy]
    const farPhase = PlanarCircleGeometry.parameter(circle, far)
    const domainPeriod = lower + period - lower
    const parameterTolerance = radius > 1e-7 / 2 ? 2 * InverseTrigonometry.asin(1e-7 / (2 * radius)) : period
    const result = []
    for (const [phase, initialPoint] of [
        [farPhase, far],
        [farPhase + Math.PI, near]
    ]) {
        let value = phase - Math.floor((phase - lower) / domainPeriod) * domainPeriod
        if (value - lower < 1e-9) {
            value += domainPeriod
        }
        let q = initialPoint
        if (Math.abs(value - period - lower) < 1e-7) {
            value = lower
            const cosine = Trigonometry.cos(value)
            const sine = Trigonometry.sin(value)
            q = [
                cx + radius * (cosine * circle.xAxis[0] + sine * circle.yAxis[0]),
                cy + radius * (cosine * circle.xAxis[1] + sine * circle.yAxis[1])
            ]
        }
        if (lower - value >= 1e-7 || value - upper >= 1e-7) {
            continue
        }
        const canonical = Math.max(lower, value + domainPeriod * Math.ceil((lower - value) / domainPeriod))
        if (canonical < lower - parameterTolerance || canonical > upper + parameterTolerance) {
            continue
        }
        const px = point[0] - q[0]
        const py = point[1] - q[1]
        result.push([canonical, q[0], q[1], px * px + py * py])
    }
    return result
}
