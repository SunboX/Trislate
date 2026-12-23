import { PlanarCircleGeometry, positionOnDomain, transitions } from '../planar/geometry/conic-geometry.mjs'
import { Trigonometry } from '../surfaces/analytic/numeric/elementary-functions.mjs'
import { PeriodicIntersection } from './curve-polygons.mjs'

/**
 * Classifies transitions between a line and a parametric curve.
 * A vanishing tangent falls back to the second derivative. The fixed 1e-12 squared derivative
 * and 1e-8 angular thresholds classify transitions independently of deflection.
 * @param {number[]} lineDirection Unit line tangent.
 * @param {number[][]} derivatives Curve point, first derivative and second derivative.
 * @returns {number[]} First/second transition types, situations and opposite flag.
 */
export function determineLineCurveTransition(lineDirection, derivatives) {
    let tangent = derivatives[1],
        curvature = true
    /**
     * Measures 2D vector squared magnitude.
     * @param {number[]} v V coordinate in the surface parameter space.
     * @returns {number} Value.
     */
    const square = (v) => v[0] * v[0] + v[1] * v[1]
    if (square(tangent) <= 1e-12) {
        tangent = derivatives[2]
        curvature = false
        if (square(tangent) <= 1e-12) {
            return [3, 3, 2, 2, false]
        }
    }
    const cross = lineDirection[0] * tangent[1] - lineDirection[1] * tangent[0]
    const norm = Math.sqrt(square(lineDirection)) * Math.sqrt(square(tangent))
    if (Math.abs(cross) > 1e-8 * norm) {
        return cross < 0 ? [0, 1, 2, 2, false] : [1, 0, 2, 2, false]
    }
    const opposite = lineDirection[0] * tangent[0] + lineDirection[1] * tangent[1] < 0
    const value = curvature ? -lineDirection[1] * derivatives[2][0] + lineDirection[0] * derivatives[2][1] : 0
    if (Math.abs(value) <= 1e-8) {
        return [2, 2, 2, 2, opposite]
    }
    if (value > 0) {
        return [2, 2, opposite ? 0 : 1, 0, opposite]
    }
    return [2, 2, opposite ? 1 : 0, 1, opposite]
}

/**
 * Intersects a bounded classifier ray with a line.
 * The ray uses the parameter tolerance and the edge endpoints use 1e-5.
 * The parallelism test uses a separate threshold of 1e-15.
 * @param {number[]} origin Ray origin.
 * @param {object} ray Directed line and increasing parameter interval.
 * @param {object} edge Retained line origin, direction and parameter range.
 * @param {number} [firstTol=1e-9] First domain endpoint tolerance.
 * @param {number} [edgeTol=1e-5] Second domain endpoint tolerance.
 * @returns {object|null} First point or segment and its transition positions.
 */
export function boundedLineResults(origin, ray, edge, firstTol = 1e-9, edgeTol = 1e-5) {
    const tol = 1e-9,
        edgeOrigin = edge.origin ?? edge.start
    const edgeFirst = edge.first ?? 0,
        edgeLast = edge.last ?? edge.length
    const ox = edgeOrigin[0] - origin[0],
        oy = edgeOrigin[1] - origin[1]
    const determinant = ray.dy * edge.dx - ray.dx * edge.dy
    const cosine = ray.dx * edge.dx + ray.dy * edge.dy,
        opposite = cosine < 0
    // The geometric intersection uses parameter tolerance, while 2D intersection domain
    // carries separate endpoint tolerances for the two participating lines.
    const rayFirst = ray.first ?? 0,
        rayLast = ray.last ?? ray.length
    const rayStart = [origin[0] + rayFirst * ray.dx, origin[1] + rayFirst * ray.dy]
    const rayEnd = [origin[0] + rayLast * ray.dx, origin[1] + rayLast * ray.dy]
    /**
     * Measures perpendicular distance to the edge support.
     * @param {number} x X used by the operation.
     * @param {number} y Y used by the operation.
     * @returns {number} Value.
     */
    const lineDistance = (x, y) => Math.abs((x - edgeOrigin[0]) * edge.dy - (y - edgeOrigin[1]) * edge.dx)
    /**
     * Measures perpendicular distance to the classifier support.
     * @param {number} x X used by the operation.
     * @param {number} y Y used by the operation.
     * @returns {number} Value.
     */
    const rayDistance = (x, y) => Math.abs((x - origin[0]) * ray.dy - (y - origin[1]) * ray.dx)
    /**
     * Selects the head, middle or end transition position.
     * @param {number} x X used by the operation.
     * @param {number} max Max used by the operation.
     * @param {number} t T used by the operation.
     * @param {number} [min=0] Min used by the operation.
     * @returns {number} Value.
     */
    const position = (x, max, t, min = 0) => {
        const a = Math.abs(x - min),
            b = Math.abs(x - max)
        return a <= t && (b > t || a <= b) ? 0 : b <= t ? 2 : 1
    }
    const parallel = Math.abs(determinant) < 1e-15
    if (parallel && lineDistance(origin[0], origin[1]) > tol) {
        return null
    }
    const coincident =
        parallel ||
        (lineDistance(rayStart[0], rayStart[1]) < tol && lineDistance(rayEnd[0], rayEnd[1]) < tol) ||
        (rayDistance(edge.start[0], edge.start[1]) < tol && rayDistance(edge.end[0], edge.end[1]) < tol)
    if (coincident) {
        const offset = ox * ray.dx + oy * ray.dy
        let start = Math.max(rayFirst, offset + (opposite ? -edgeLast : edgeFirst))
        const end = Math.min(rayLast, offset + (opposite ? -edgeFirst : edgeLast))
        if (end < start - tol) {
            return null
        }
        let second = opposite ? offset - start : start - offset
        const pos1 = position(start, rayLast, firstTol, rayFirst),
            pos2 = position(second, edgeLast, edgeTol, edgeFirst)
        if (pos1 !== 1) {
            start = pos1 === 0 ? rayFirst : rayLast
        }
        if (pos2 !== 1) {
            second = pos2 === 0 ? edgeFirst : edgeLast
        }
        if (!(end > start + tol)) {
            return { pos1, pos2, u1: start, u2: second, kind: 'point' }
        }
        const lastSecond = opposite ? offset - end : end - offset
        const lastPos1 = position(end, rayLast, firstTol, rayFirst),
            lastPos2 = position(lastSecond, edgeLast, edgeTol, edgeFirst)
        return {
            pos1,
            pos2,
            u1: start,
            u2: second,
            kind: 'segment',
            last: {
                pos1: lastPos1,
                pos2: lastPos2,
                u1: lastPos1 === 1 ? end : lastPos1 === 0 ? rayFirst : rayLast,
                u2: lastPos2 === 1 ? lastSecond : lastPos2 === 0 ? edgeFirst : edgeLast
            }
        }
    }
    let p1 = (oy * edge.dx - ox * edge.dy) / determinant,
        p2 = (oy * ray.dx - ox * ray.dy) / determinant
    const width = (0.5 * tol) / Math.sin(0.5 * Math.asin(Math.min(1, Math.abs(determinant))))
    let lo = p1 - width,
        hi = p1 + width
    /**
     * Includes one accepted endpoint in the intersection interval.
     * @param {number} v V coordinate in the surface parameter space.
     * @returns {void}
     */
    const expand = (v) => {
        lo = Math.min(lo, v)
        hi = Math.max(hi, v)
    }
    if (lineDistance(rayStart[0], rayStart[1]) < firstTol) {
        expand(rayFirst)
    }
    if (lineDistance(rayEnd[0], rayEnd[1]) < firstTol) {
        expand(rayLast)
    }
    for (const point of [edge.start, edge.end]) {
        if (rayDistance(point[0], point[1]) < edgeTol) {
            expand((point[0] - origin[0]) * ray.dx + (point[1] - origin[1]) * ray.dy)
        }
    }
    /**
     * Clips an intersection interval to one curve domain.
     * @param {number} a First scalar in the calculation.
     * @param {number} b Second scalar in the calculation.
     * @param {number} max Max used by the operation.
     * @param {number} t T used by the operation.
     * @param {number} [min=0] Min used by the operation.
     * @returns {{ lo: unknown, hi: unknown, lp: number, hp: number }|null} Value, or null when unavailable.
     */
    const clip = (a, b, max, t, min = 0) => {
        if (b < min - t || a > max + t) {
            return null
        }
        const lp = a > min + t ? 1 : 0,
            hp = b < max - t ? 1 : 2
        a = lp === 0 ? min : a
        b = hp === 2 ? max : b
        if (a > b) {
            if (hp === 1) {
                b = a
            } else {
                a = b
            }
        }
        return { lo: a, hi: b, lp, hp }
    }
    /**
     * Applies isolated-point domain and position handling.
     * @param {{ lo: unknown, hi: unknown, lp: number, hp: number }} clipped Input clipped supplying `hi`, `lo`.
     * @param {number} cur Cur used by the operation.
     * @param {number} other Other used by the operation.
     * @param {unknown} otherMax Other max used by the operation.
     * @param {number} otherTol Other tol used by the operation.
     * @param {boolean} rayIsCurrent Whether to ray is current.
     * @param {number} [otherMin=0] Other min used by the operation.
     * @returns {{ pos1: number, pos2: number, u1: unknown, u2: unknown, kind: string }|null} Value, or null when unavailable.
     */
    const pointResult = (clipped, cur, other, otherMax, otherTol, rayIsCurrent, otherMin = 0) => {
        let chosen = Math.abs(clipped.hi - cur) > Math.abs(clipped.lo - cur) ? clipped.lo : clipped.hi
        let otherValue = other + (chosen - cur) * cosine
        if (otherValue < otherMin - otherTol || otherValue > otherMax + otherTol) {
            return null
        }
        const curMin = rayIsCurrent ? rayFirst : edgeFirst,
            curMax = rayIsCurrent ? rayLast : edgeLast
        const chosenPosition = position(chosen, curMax, rayIsCurrent ? firstTol : edgeTol, curMin)
        const otherPosition = position(otherValue, otherMax, otherTol, otherMin)
        if (chosenPosition !== 1) {
            chosen = chosenPosition === 0 ? curMin : curMax
        }
        if (otherPosition !== 1) {
            otherValue = otherPosition === 0 ? otherMin : otherMax
        }
        const insideRay = p1 >= rayFirst && p1 <= rayLast,
            insideEdge = p2 >= edgeFirst && p2 <= edgeLast
        if (
            !insideRay &&
            !insideEdge &&
            (p1 < rayFirst - firstTol || p1 > rayLast + firstTol || p2 < edgeFirst - edgeTol || p2 > edgeLast + edgeTol)
        ) {
            return null
        }
        const insideCur = rayIsCurrent ? insideRay : insideEdge,
            insideOther = rayIsCurrent ? insideEdge : insideRay
        const curOrigin = rayIsCurrent ? origin : edgeOrigin,
            otherOrigin = rayIsCurrent ? edgeOrigin : origin,
            curDir = rayIsCurrent ? [ray.dx, ray.dy] : [edge.dx, edge.dy],
            otherDir = rayIsCurrent ? [edge.dx, edge.dy] : [ray.dx, ray.dy]
        let curResult = cur,
            otherResult = other
        if (!insideCur || !insideOther) {
            if (insideCur) {
                otherResult = otherValue
                const point = otherOrigin.map((value, axis) => value + otherValue * otherDir[axis])
                const projected = (point[0] - curOrigin[0]) * curDir[0] + (point[1] - curOrigin[1]) * curDir[1]
                curResult = projected >= curMin && projected <= curMax ? projected : chosen
            } else if (insideOther) {
                curResult = chosen
                const point = curOrigin.map((value, axis) => value + chosen * curDir[axis])
                const projected = (point[0] - otherOrigin[0]) * otherDir[0] + (point[1] - otherOrigin[1]) * otherDir[1]
                otherResult = projected >= otherMin && projected <= otherMax ? projected : otherValue
            } else {
                curResult = chosen
                otherResult = otherValue
            }
        }
        return rayIsCurrent
            ? { pos1: chosenPosition, pos2: otherPosition, u1: curResult, u2: otherResult, kind: 'point' }
            : { pos1: otherPosition, pos2: chosenPosition, u1: otherResult, u2: curResult, kind: 'point' }
    }
    const first = clip(lo, hi, rayLast, firstTol, rayFirst)
    if (!first) {
        return null
    }
    if (first.hi - first.lo <= tol || (first.lp === first.hp && first.lp !== 1)) {
        return pointResult(first, p1, p2, edgeLast, edgeTol, true, edgeFirst)
    }
    const lo2 = opposite ? p1 + p2 - first.hi : first.lo - (p1 - p2)
    const hi2 = opposite ? p1 + p2 - first.lo : first.hi - (p1 - p2)
    const second = clip(lo2, hi2, edgeLast, edgeTol, edgeFirst)
    if (!second) {
        return null
    }
    if (second.hi - second.lo <= tol && !(second.lp === second.hp && second.lp !== 1)) {
        return pointResult(second, p2, p1, rayLast, firstTol, false, rayFirst)
    }
    let s1 = opposite ? second.hi : second.lo,
        s2 = opposite ? second.lo : second.hi
    let b1 = opposite ? second.hp : second.lp,
        b2 = opposite ? second.lp : second.hp
    let a = opposite ? p1 + p2 - second.hi : p1 - p2 + second.lo,
        b = opposite ? p1 + p2 - second.lo : p1 - p2 + second.hi
    let a1 = position(a, rayLast, firstTol, rayFirst),
        a2 = position(b, rayLast, firstTol, rayFirst)
    if (a1 !== 1) {
        a = a1 === 0 ? rayFirst : rayLast
    }
    if (a2 !== 1) {
        b = a2 === 0 ? rayFirst : rayLast
    }
    let single = b - a <= tol || Math.abs(s2 - s1) <= tol
    if (!single) {
        if (a1 === 0 && a2 !== 2 && p1 < a) {
            single = true
            p1 = a
            p2 = s1
        }
        if (a2 === 2 && a1 !== 0 && p1 > b) {
            single = true
            p1 = b
            p2 = s2
        }
        if (b1 === 0 && b2 !== 2 && p2 < s1) {
            single = true
            p2 = s1
            p1 = a
        } else if (b1 === 2 && b2 !== 0 && p2 > s1) {
            single = true
            p2 = s1
            p1 = a
        }
        if (b2 === 0 && b1 !== 2 && p2 < s2) {
            single = true
            p2 = s2
            p1 = b
        } else if (b2 === 2 && b1 !== 0 && p2 > s2) {
            single = true
            p2 = s2
            p1 = b
        }
    }
    /**
     * Snaps a parameter to its endpoint when within tolerance.
     * @param {number} value Input value to evaluate or validate.
     * @param {unknown} max Max used by the operation.
     * @param {number} t T used by the operation.
     * @param {number} [min=0] Min used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    const snap = (value, max, t, min = 0) => {
        const pos = position(value, max, t, min)
        return pos === 0 ? min : pos === 2 ? max : value
    }
    /**
     * Evaluates a point on the classifier ray.
     * @param {number} t T used by the operation.
     * @returns {number[]} Value.
     */
    const fromFirst = (t) => [origin[0] + t * ray.dx, origin[1] + t * ray.dy]
    /**
     * Evaluates a point on the retained line.
     * @param {number} t T used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    const fromSecond = (t) => [edgeOrigin[0] + t * edge.dx, edgeOrigin[1] + t * edge.dy]
    /**
     * Projects a point onto the classifier ray.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {number} Value.
     */
    const onFirst = (point) => (point[0] - origin[0]) * ray.dx + (point[1] - origin[1]) * ray.dy
    /**
     * Projects a point onto the retained line.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {number} Value.
     */
    const onSecond = (point) => (point[0] - edgeOrigin[0]) * edge.dx + (point[1] - edgeOrigin[1]) * edge.dy
    /**
     * Combines endpoint transitions for a collapsed intersection.
     * @param {object} x Input x supplying `pos1`, `pos2`, `u1`.
     * @param {{ pos1: number, pos2: number, u1: unknown, u2: unknown }} y Input y supplying `pos1`, `pos2`, `u1`.
     * @returns {unknown} Value produced by the current operation.
     */
    const combine = (x, y) =>
        x.pos1 === 1 && x.pos2 === 1
            ? y
            : y.pos1 === 1 && y.pos2 === 1
              ? x
              : {
                    pos1: x.pos1 === 1 ? y.pos1 : x.pos1,
                    pos2: x.pos2 === 1 ? y.pos2 : x.pos2,
                    u1: x.pos1 === 1 ? y.u1 : x.u1,
                    u2: x.pos2 === 1 ? y.u2 : x.u2
                }
    if (!single && (a1 !== 1 || b1 !== 1)) {
        if (a1 === 1) {
            const t = opposite ? (b1 === 0 ? s2 : s1) : b1 === 0 ? s1 : s2
            a = onFirst(fromSecond(t))
        } else {
            s1 = onSecond(fromFirst(a1 === 0 ? a : b))
        }
        const start = { pos1: a1, pos2: b1, u1: a, u2: s1 }
        if (a2 !== 1 || b2 !== 1) {
            if (a2 === 1) {
                b = onFirst(fromSecond(s2))
            } else {
                s2 = onSecond(fromFirst(b))
            }
            return { ...start, kind: 'segment', last: { pos1: a2, pos2: b2, u1: b, u2: s2 } }
        }
        const c1 = position(p1, rayLast, firstTol, rayFirst),
            c2 = position(p2, edgeLast, edgeTol, edgeFirst)
        const snap1 = c1 === 0 ? rayFirst : c1 === 2 ? rayLast : p1,
            snap2 = c2 === 0 ? edgeFirst : c2 === 2 ? edgeLast : p2
        if (Math.abs(a - snap1) > tol && Math.abs(s1 - snap2) > tol) {
            return { ...start, kind: 'segment', last: { pos1: c1, pos2: c2, u1: snap1, u2: snap2 } }
        }
        return { ...combine(start, { pos1: c1, pos2: c2, u1: snap1, u2: snap2 }), kind: 'point' }
    }
    if (a2 === 1) {
        a2 = a1
    }
    if (b2 === 1) {
        b2 = b1
    }
    if (single && (a2 !== 1 || b2 !== 1)) {
        if (a2 === 1) {
            const t = opposite ? (b2 === 0 ? s2 : s1) : b2 === 0 ? s1 : s2
            b = onFirst(fromSecond(t))
            a2 = position(b, rayLast, firstTol, rayFirst)
            b = snap(b, rayLast, firstTol, rayFirst)
        } else {
            s2 = onSecond(fromFirst(a2 === 0 ? a : b))
            b2 = position(s2, edgeLast, edgeTol, edgeFirst)
            s2 = snap(s2, edgeLast, edgeTol, edgeFirst)
        }
        return { pos1: a2, pos2: b2, u1: b, u2: s2, kind: 'point' }
    }
    if (single) {
        return {
            pos1: position(p1, rayLast, firstTol, rayFirst),
            pos2: position(p2, edgeLast, edgeTol, edgeFirst),
            u1: snap(p1, rayLast, firstTol, rayFirst),
            u2: snap(p2, edgeLast, edgeTol, edgeFirst),
            kind: 'point'
        }
    }
    if (a2 !== 1 || b2 !== 1) {
        if (a2 === 1) {
            b = onFirst(fromSecond(s2))
        } else {
            s2 = onSecond(fromFirst(b))
        }
        const start = { pos1: a1, pos2: b1, u1: p1, u2: p2 }
        if (Math.abs(p1 - b) > tol || Math.abs(p2 - s2) > tol) {
            return { ...start, kind: 'segment', last: { pos1: a2, pos2: b2, u1: b, u2: s2 } }
        }
        return { ...combine(start, { pos1: a2, pos2: b2, u1: b, u2: s2 }), kind: 'point' }
    }
    return { pos1: a1, pos2: b1, u1: p1, u2: p2, kind: 'point' }
}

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
