import { PlanarCircleGeometry } from '../planar/geometry/circle-geometry.mjs'
import { Trigonometry } from '../surfaces/analytic/numeric/trigonometry.mjs'
import { PeriodicIntersection } from './periodic-intersection-intervals.mjs'
import { positionOnDomain, transitions } from '../planar/geometry/conic-transitions.mjs'

/** Intersects a trimmed line with a circular arc in parameter order. */
export class BoundedLineCircleIntersection {
    /**
     * Computes line-circle intersections using each domain and its intersection tolerances.
     * @param {{ origin: number[], direction: number[] }} line Input line supplying `direction`, `origin`.
     * @param {number[]} lineRange Line range used by the operation.
     * @param {object} circle Input circle supplying `majorRadius`.
     * @param {number[]} circleRange Circle range used by the operation.
     * @param {{ lineTolerance: number, circleTolerance: number, coincidenceTolerance: number, intersection: number }} options Optional overrides for this operation.
     * @returns {{ points: unknown[], segments: unknown[] }} Value.
     */
    static intersect(line, lineRange, circle, circleRange, options) {
        const { lineTolerance, circleTolerance, coincidenceTolerance, intersection } = options
        const points = []
        const segments = []
        const original = BoundedLineCircleIntersection.#intersectSupports(line, circle, coincidenceTolerance, intersection)
        if (!original.length) {
            return { points, segments }
        }
        if (original.length === 2 && original[1][1] === original[0][0] + period) {
            if (original[0][0] === 0 && circleRange[0] - circleTolerance > original[0][1]) {
                original.shift()
            } else if (original[1][1] === period && circleRange[1] + circleTolerance < original[1][0]) {
                original.pop()
            }
        }
        const circleDomain = BoundedLineCircleIntersection.#expandedCircleDomain(circleRange, circleTolerance, circle.majorRadius)
        const solutions = []
        const tolerance = Math.max(coincidenceTolerance, intersection, 1e-10)
        for (const phaseRange of original) {
            for (const clipped of PeriodicIntersection.intersect(circleDomain, phaseRange)) {
                const a = BoundedLineCircleIntersection.#project(line, PlanarCircleGeometry.value(circle, clipped[0]))
                const b = BoundedLineCircleIntersection.#project(line, PlanarCircleGeometry.value(circle, clipped[1]))
                const low = a < b ? a : b
                const high = a < b ? b : a
                if (high < lineRange[0] - lineTolerance || low > lineRange[1] + lineTolerance) {
                    continue
                }
                // Strict comparisons preserve an intersection located at negative zero.
                const lineInterval = [low, high].map((value) =>
                    value < lineRange[0] ? lineRange[0] : value > lineRange[1] ? lineRange[1] : value
                )
                const curveInterval = PeriodicIntersection.shortInterval(...clipped)
                if (
                    circle.majorRadius * Math.abs(curveInterval[1] - curveInterval[0]) < tolerance &&
                    lineInterval[1] - lineInterval[0] < tolerance
                ) {
                    curveInterval[0] = curveInterval[1] = (curveInterval[0] + curveInterval[1]) * 0.5
                    lineInterval[0] = lineInterval[1] = (lineInterval[0] + lineInterval[1]) * 0.5
                }
                solutions.push([curveInterval, lineInterval])
            }
        }
        if (!solutions.length) {
            return { points, segments }
        }
        /**
         * Evaluates a point on the original line domain.
         * @param {number} p P used by the operation.
         * @returns {number[]} Value produced by the current operation.
         */
        const lineAt = (p) => [line.origin[0] + p * line.direction[0], line.origin[1] + p * line.direction[1]]
        const circleEnds = circleRange.map((p) => PlanarCircleGeometry.value(circle, p))
        const lineEnds = lineRange.map(lineAt)
        const opposite = PlanarCircleGeometry.dot(PlanarCircleGeometry.derivatives(circle, solutions[0][0][0]).tangent, line.direction) < 0
        for (const [[lo, hi], [lineLow, lineHigh]] of solutions) {
            let a = lo
            let b = hi
            if (a > circleRange[1]) {
                do {
                    a -= period
                    b -= period
                } while (a > circleRange[1])
            } else if (b < circleRange[0]) {
                do {
                    a += period
                    b += period
                } while (b < circleRange[0])
            }
            if (a < circleRange[0] && b > circleRange[0]) {
                a = circleRange[0]
            }
            if (a < circleRange[1] && b > circleRange[1]) {
                b = circleRange[1]
            }
            if (opposite && lineHigh > lineLow) {
                [a, b] = [b, a]
            }
            const first = point(a, lineLow)
            if (lineHigh === lineLow && a === b) {
                BoundedLineCircleIntersection.#insert(points, first)
                continue
            }
            const last = point(b, lineHigh)
            if (
                (Math.abs(last.parameters[1] - first.parameters[1]) * circle.majorRadius > tolerance &&
                    Math.abs(last.parameters[0] - first.parameters[0]) > tolerance) ||
                first.transitions[0][1] !== first.transitions[1][1]
            ) {
                segments.push({ first, last, opposite })
            } else {
                if (first.transitions.some((s) => s[0] !== 1)) {
                    BoundedLineCircleIntersection.#insert(points, first)
                }
                if (last.transitions.some((s) => s[0] !== 1)) {
                    BoundedLineCircleIntersection.#insert(points, last)
                }
            }
        }
        return { points, segments }

        /**
         * Applies the circular endpoint's spatial test before recomputing its projection on the line.
         * @param {unknown} phase Phase used by the operation.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {{ uv: unknown[], parameters: unknown[], transitions: unknown[][] }} Value.
         */
        function point(phase, parameter) {
            let curve = PlanarCircleGeometry.derivatives(circle, phase)
            let circlePosition = positionOnDomain(curve.point, phase, circleRange, circleEnds, circleTolerance)
            let circleParameter
            if (circlePosition !== 1) {
                const end = circlePosition === 0 ? 0 : 1
                circleParameter = circleRange[end]
                parameter = BoundedLineCircleIntersection.#project(line, circleEnds[end])
                curve = PlanarCircleGeometry.derivatives(circle, circleParameter)
                circlePosition = positionOnDomain(curve.point, circleParameter, circleRange, circleEnds, circleTolerance)
            } else {
                circleParameter = PeriodicIntersection.normalizeOnCircleDomain(phase, circleRange)
            }
            const linePosition = positionOnDomain(lineAt(parameter), parameter, lineRange, lineEnds, lineTolerance)
            const [curveEvent, lineEvent] = transitions(curve, { tangent: line.direction, second: [0, 0] }, circlePosition, linePosition)
            return { uv: curve.point, parameters: [parameter, circleParameter], transitions: [lineEvent, curveEvent] }
        }
    }

    /**
     * Reads a point's increasing parameter on the supplied normalized line.
     * @param {object} line Input line supplying `origin`, `direction`.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {number} Value.
     */
    static #project(line, point) {
        return (point[0] - line.origin[0]) * line.direction[0] + (point[1] - line.origin[1]) * line.direction[1]
    }

    /**
     * Classifies a line-circle intersection, including the pair of representatives at a seam.
     * @param {object} line Input line supplying `origin`, `direction`.
     * @param {object} circle Input circle supplying `xAxis`, `origin`, `majorRadius`.
     * @param {number} coincidenceTolerance Linear tolerance for coincident points.
     * @param {unknown} intersection Intersection used by the operation.
     * @returns {unknown[][]} Value.
     */
    static #intersectSupports(line, circle, coincidenceTolerance, intersection) {
        const [dx, dy] = line.direction
        const [x, y] = circle.origin
        const radius = circle.majorRadius
        const distance = Math.abs((x - line.origin[0]) * dy - (y - line.origin[1]) * dx)
        if (distance > radius + coincidenceTolerance && distance > radius + intersection) {
            return []
        }
        let ranges = [[0, 0]]
        if (distance <= radius + coincidenceTolerance) {
            const twoCrossings = radius > distance + intersection && 4 * (radius * radius - distance * distance) > coincidenceTolerance * coincidenceTolerance
            if (distance <= radius - coincidenceTolerance || twoCrossings) {
                const disc = radius * radius - distance * distance
                const alpha = Trigonometry.atan2(disc >= 0 ? Math.sqrt(disc) : 0, distance)
                ranges =
                    alpha * radius < Math.max(coincidenceTolerance, intersection)
                        ? [[-alpha, alpha]]
                        : [
                              [-alpha, -alpha],
                              [alpha, alpha]
                          ]
            } else {
                ranges = [[-0, 0]]
            }
        }
        let angle = PlanarCircleGeometry.signedAngle(PlanarCircleGeometry.dot(circle.xAxis, line.direction), circle.xAxis[0] * dy - circle.xAxis[1] * dx, 0.70710678118655)
        const c = -(dy * line.origin[0] + -dx * line.origin[1])
        angle += dy * x + -dx * y + c > 0 ? Math.PI / 2 : -Math.PI / 2
        if (angle < 0) {
            angle += period
        } else if (angle > period) {
            angle -= period
        }
        const direct = PlanarCircleGeometry.isDirect(circle)
        const result = ranges.map(([lo, hi]) =>
            direct ? PeriodicIntersection.shortInterval(lo + angle, hi + angle) : PeriodicIntersection.shortInterval(-(hi + angle), -(lo + angle))
        )
        const [lo, hi] = result[0]
        if (result.length === 1 && lo < period && hi > period) {
            return [PeriodicIntersection.shortInterval(0, hi - period), PeriodicIntersection.shortInterval(lo, period)]
        }
        return result
    }

    /**
     * Widens the arc domain before projecting it onto the bounded line.
     * @param {number[]} range Parameter interval used by the evaluation.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @param {number} radius Radius used by the operation.
     * @returns {number[]} Value.
     */
    static #expandedCircleDomain(range, tolerance, radius) {
        const originalWidth = range[1] - range[0]
        let start = range[0]
        while (start >= period) {
            start -= period
        }
        while (start < 0) {
            start += period
        }
        let a = start - tolerance / radius
        let b = start + originalWidth + tolerance / radius
        if (b - a > period) {
            const rounding = (period - (b - a)) * 0.5
            a += rounding
            b -= rounding
        }
        const width = b - a
        while (a >= period) {
            a -= period
        }
        while (a < 0) {
            a += period
        }
        return [a, a + width]
    }

    /**
     * Inserts intersection points in increasing line parameter order, rejecting duplicates with identical transitions.
     * @param {number[][]} points Input points supplying `splice`.
     * @param {{ uv: unknown[], parameters: unknown[], transitions: unknown[][] }} event Input event supplying `parameters`, `transitions`.
     * @returns {void}
     */
    static #insert(points, event) {
        let index = 0
        for (; index < points.length; ++index) {
            const saved = points[index]
            if (
                Math.abs(saved.parameters[0] - event.parameters[0]) < 1e-8 &&
                Math.abs(saved.parameters[1] - event.parameters[1]) < 1e-8 &&
                saved.transitions.every((row, i) => row.every((v, j) => v === event.transitions[i][j]))
            ) {
                return
            }
            if (saved.parameters[0] >= event.parameters[0]) {
                break
            }
        }
        points.splice(index, 0, event)
    }
}

const period = 2 * Math.PI
