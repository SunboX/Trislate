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
