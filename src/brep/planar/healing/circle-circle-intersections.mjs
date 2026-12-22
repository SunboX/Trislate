import { Trigonometry } from '../../surfaces/analytic/numeric/trigonometry.mjs'
import { PlanarCircleGeometry } from '../geometry/circle-geometry.mjs'
import { PeriodicIntersection } from '../../intersections/periodic-intersection-intervals.mjs'
import { positionOnDomain, transitions } from '../geometry/conic-transitions.mjs'

const period = Math.PI * 2
const resolution = 2.2250738585072014e-308

/**
 * Intersects the second circle with both radial boundaries of the first circle's tolerance tube.
 * @param {object} first First operand with `origin`, `majorRadius`, `xAxis`.
 * @param {object} second Second operand with `origin`, `majorRadius`, `xAxis`.
 * @param {number} tolerance Comparison tolerance in the same space as the tested values.
 * @returns {{ intervals: unknown[][], identical: boolean }} Value.
 */
function geometricCircleIntervals(first, second, tolerance) {
    const r1 = first.majorRadius
    const r2 = second.majorRadius
    const delta = [second.origin[0] - first.origin[0], second.origin[1] - first.origin[1]]
    const distance = Math.sqrt(PlanarCircleGeometry.dot(delta, delta))
    if (distance > r1 + r2 + tolerance) {
        return { intervals: [], identical: false }
    }
    if (distance <= tolerance && Math.abs(r1 - r2) <= tolerance) {
        return { intervals: [[0, period]], identical: true }
    }
    if (distance <= Math.abs(r1 - r2) - tolerance) {
        return { intervals: [], identical: false }
    }

    /**
     * Computes one intersection phase from the radius of a tolerance boundary.
     * @param {number} radius Radius used by the operation.
     * @returns {{ phase: number, dy: number }} Value.
     */
    function boundary(radius) {
        const squared = radius * radius
        const dx = (squared + distance * distance - r2 * r2) / (distance + distance)
        const disc = squared - dx * dx
        const dy = disc >= 0 ? Math.sqrt(disc) : 0
        return { phase: Trigonometry.atan2(dy, dx), dy }
    }
    const outer = boundary(r1 + tolerance).phase
    let ranges = [[-outer, outer]]
    if (distance <= r1 + r2 - tolerance) {
        const inner = boundary(r1 - tolerance)
        if (inner.dy !== 0) {
            const lower = inner.phase < outer ? inner.phase : outer
            const upper = inner.phase > outer ? inner.phase : outer
            if (lower > 0) {
                ranges = [
                    [-upper, -lower],
                    [lower, upper]
                ]
            } else {
                ranges = [[-upper, upper]]
            }
        }
    }

    const axis = first.xAxis
    const other = distance <= resolution ? second.xAxis : delta
    const magnitude = Math.sqrt(PlanarCircleGeometry.dot(axis, axis)) * Math.sqrt(PlanarCircleGeometry.dot(other, other))
    let rotation = PlanarCircleGeometry.signedAngle(PlanarCircleGeometry.dot(axis, other) / magnitude, PlanarCircleGeometry.cross(axis, other) / magnitude, Math.SQRT1_2)
    if (!PlanarCircleGeometry.isDirect(first)) {
        rotation = -rotation
    }
    return { intervals: ranges.map(([a, b]) => PeriodicIntersection.shortInterval(a + rotation, b + rotation)), identical: false }
}

/**
 * Projects an interval onto the opposite circle, clips it, then reconstructs the first circle's solution interval.
 * @param {unknown} first First operand in the calculation.
 * @param {unknown} second Second operand in the calculation.
 * @param {unknown} firstDomain First domain used by the operation.
 * @param {unknown} secondDomain Second domain used by the operation.
 * @param {{ intervals: unknown[][], identical: boolean }} geometric Input geometric supplying `identical`, `intervals`.
 * @returns {unknown[][]} Solutions.
 */
function collectSolutions(first, second, firstDomain, secondDomain, geometric) {
    const result = []
    for (const tube of geometric.intervals) {
        for (const clipped of PeriodicIntersection.intersect(firstDomain, tube)) {
            let a = PlanarCircleGeometry.parameter(second, PlanarCircleGeometry.value(first, clipped[0]))
            const b = PlanarCircleGeometry.parameter(second, PlanarCircleGeometry.value(first, clipped[1]))
            let projected
            if (geometric.identical) {
                if (a >= period) {
                    a -= period
                }
                projected = [a, a + clipped[1] - clipped[0]]
            } else {
                projected = PeriodicIntersection.shortInterval(a, b)
            }
            for (const secondInterval of PeriodicIntersection.intersect(secondDomain, projected)) {
                const lower = PlanarCircleGeometry.parameter(first, PlanarCircleGeometry.value(second, secondInterval[0]))
                const upper = PlanarCircleGeometry.parameter(first, PlanarCircleGeometry.value(second, secondInterval[1]))
                const restored = geometric.identical ? PeriodicIntersection.interval(lower, upper) : PeriodicIntersection.shortInterval(lower, upper)
                if (geometric.identical) {
                    if (restored[1] <= restored[0]) {
                        restored[1] += period
                    }
                    if (restored[0] >= period) {
                        restored[0] -= period
                        restored[1] -= period
                    }
                }
                result.push([restored, secondInterval])
            }
        }
    }
    return result
}

/**
 * Resolves one endpoint against the original retained geometric domain and records any actual clamp.
 * @param {unknown} raw Raw used by the operation.
 * @param {number[]} range Parameter interval used by the evaluation.
 * @returns {unknown} Value produced by the current operation.
 */
function lowerEndpoint(raw, range) {
    let phase = PeriodicIntersection.normalizeOnCircleDomain(raw, range)
    if (phase < range[0]) {
        if (raw < range[0]) {
            return [range[0], true]
        }
        phase = raw
    }
    if (phase > range[1]) {
        return raw > range[1] ? [range[1], true] : [raw, false]
    }
    return [phase, false]
}

/**
 * Intersects two circular pcurves in the plane.
 * Outputs ordered intersection events on the original scopes, including endpoint transitions.
 * @param {object} first First operand with `majorRadius`, `origin`.
 * @param {number[]} firstRange First range used by the operation.
 * @param {object} originalSecond Input original second supplying `yAxis`.
 * @param {number[]} secondRange Second range used by the operation.
 * @param {number} [tolerance] Comparison tolerance in the same space as the tested values.
 * @returns {{ points: unknown[], segments: unknown[] }} Value.
 */
export function intersectPlanarCircles(first, firstRange, originalSecond, secondRange, tolerance = 1e-10) {
    const indirect = PlanarCircleGeometry.isDirect(first) !== PlanarCircleGeometry.isDirect(originalSecond)
    const second = indirect ? { ...originalSecond, yAxis: originalSecond.yAxis.map((value) => -value) } : originalSecond
    const workingRange = indirect ? [period - secondRange[1], period - secondRange[0]] : secondRange
    const geometric = geometricCircleIntervals(first, second, tolerance)
    const points = []
    const segments = []
    if (!geometric.intervals.length) {
        return { points, segments }
    }
    const firstEnds = firstRange.map((phase) => PlanarCircleGeometry.value(first, phase))
    const secondEnds = secondRange.map((phase) => PlanarCircleGeometry.value(originalSecond, phase))
    const solutions = collectSolutions(
        first,
        second,
        PeriodicIntersection.circleIntersectionDomain(firstRange),
        PeriodicIntersection.circleIntersectionDomain(workingRange),
        geometric
    )
    const lengthTolerance = tolerance < 1e-10 ? 1e-10 : tolerance + tolerance
    const opposite =
        PlanarCircleGeometry.squareDistance(first.origin, second.origin) > first.majorRadius * first.majorRadius + second.majorRadius * second.majorRadius
    for (const [one, two] of solutions) {
        if (
            first.majorRadius * Math.abs(one[1] - one[0]) <= lengthTolerance &&
            second.majorRadius * Math.abs(two[1] - two[0]) <= lengthTolerance
        ) {
            one[0] = one[1] = (one[0] + one[1]) * 0.5
            two[0] = two[1] = (two[0] + two[1]) * 0.5
        }
        const [firstPhase, firstClamped] = lowerEndpoint(one[0], firstRange)
        const [secondPhase, secondClamped] = lowerEndpoint(two[opposite ? 1 : 0], workingRange)
        if (
            (firstClamped || secondClamped) &&
            PlanarCircleGeometry.squareDistance(PlanarCircleGeometry.value(first, firstPhase), PlanarCircleGeometry.value(second, secondPhase)) > lengthTolerance * lengthTolerance
        ) {
            continue
        }
        const start = event(firstPhase, secondPhase)
        if (one[0] === one[1] && two[0] === two[1]) {
            points.push(start)
            continue
        }
        let lastFirst = PeriodicIntersection.normalizeOnCircleDomain(one[1], firstRange)
        if (lastFirst < firstPhase) {
            lastFirst += period
        }
        const lastSecond = PeriodicIntersection.normalizeOnCircleDomain(two[opposite ? 0 : 1], workingRange)
        const end = event(lastFirst, lastSecond)
        if (!opposite && (!indirect || !geometric.identical) && lastSecond < secondPhase) {
            end.parameters[1] = indirect ? period - (lastSecond + period) : lastSecond + period
        }
        segments.push({ first: start, last: end, opposite: opposite !== indirect })
    }
    return { points, segments }

    /**
     * Constructs a transition using the unreduced working point and restores the original circle orientation.
     * @param {unknown} firstPhase First phase used by the operation.
     * @param {number} secondPhase Second phase used by the operation.
     * @returns {{ uv: unknown[], parameters: unknown[], transitions: unknown[][] }} Value.
     */
    function event(firstPhase, secondPhase) {
        const a = PlanarCircleGeometry.derivatives(first, firstPhase)
        const b = PlanarCircleGeometry.derivatives(second, secondPhase)
        if (indirect) {
            b.tangent = b.tangent.map((value) => -value)
        }
        const phase = indirect ? period - secondPhase : secondPhase
        const firstPosition = positionOnDomain(a.point, firstPhase, firstRange, firstEnds, tolerance)
        const secondPosition = positionOnDomain(b.point, phase, secondRange, secondEnds, tolerance)
        return { uv: a.point, parameters: [firstPhase, phase], transitions: transitions(a, b, firstPosition, secondPosition) }
    }
}
