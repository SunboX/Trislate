import { boundedLineResults } from '../../intersections/bounded-line-results.mjs'

/**
 * Applies face boundary traversal and 2D point classifier for retained line pcurves.
 * @param {number[]} point Query in face parameter space.
 * @param {object[]} edges Ordered transferred line adaptors.
 * @returns {number} topology state.
 */
export function classifyLineFace(point, edges) {
    const tol = 1e-9,
        tol2 = tol * tol
    /**
     * Computes the 2D vector magnitude without Math.hypot scaling.
     * @param {number} x X used by the operation.
     * @param {number} y Y used by the operation.
     * @returns {number} Value.
     */
    const magnitude = (x, y) => Math.sqrt(x * x + y * y)
    const lines = edges.map((edge) => {
        const pcurve = edge.pcurve ?? edge.curve
        const origin = pcurve.origin,
            [dx, dy] = pcurve.direction,
            [first, last] = edge.range
        return {
            origin,
            dx,
            dy,
            first,
            last,
            start: [origin[0] + first * dx, origin[1] + first * dy],
            end: [origin[0] + last * dx, origin[1] + last * dy],
            reversed: edge.reversed
        }
    })
    let hadRay = false,
        lastState = 3
    for (const owner of lines) {
        for (const par of [0.123, 0.3341, 0.5452]) {
            const parameter = par * owner.first + (1 - par) * owner.last
            let px = owner.origin[0] + parameter * owner.dx - point[0]
            let py = owner.origin[1] + parameter * owner.dy - point[1]
            let length = magnitude(px, py)
            if (!(length * length > tol2)) {
                continue
            }
            let dx = px / length,
                dy = py / length
            const small = Math.abs(owner.dx * dy - owner.dy * dx) < 0.001
            if (small && par + 0.2111 < 0.7) {
                continue
            }
            const d0 = Math.abs((owner.start[0] - point[0]) * dy - (owner.start[1] - point[1]) * dx)
            const d1 = Math.abs((owner.end[0] - point[0]) * dy - (owner.end[1] - point[1]) * dx)
            if (d0 * d0 <= tol2 || d1 * d1 <= tol2) {
                continue
            }
            if (small) {
                const projected = (point[0] - owner.origin[0]) * owner.dx + (point[1] - owner.origin[1]) * owner.dy
                if (projected >= owner.first - 1e-7 && projected <= owner.last + 1e-7) {
                    // Alternate classification ray selection compares the extrema result with both endpoints;
                    // analytic extrema allow linear tolerance beyond the trim.
                    let t = projected
                    let dist = magnitude(owner.origin[0] + t * owner.dx - point[0], owner.origin[1] + t * owner.dy - point[1])
                    const firstDistance = magnitude(owner.start[0] - point[0], owner.start[1] - point[1])
                    const lastDistance = magnitude(owner.end[0] - point[0], owner.end[1] - point[1])
                    if (dist > firstDistance) {
                        t = owner.first
                        dist = firstDistance
                    }
                    if (dist > lastDistance) {
                        t = owner.last
                        dist = lastDistance
                    }
                    px = owner.origin[0] + t * owner.dx - point[0]
                    py = owner.origin[1] + t * owner.dy - point[1]
                    if (dist < length) {
                        if (dist * dist < tol2) {
                            continue
                        }
                        dx = px / dist
                        dy = py / dist
                        length = dist
                    }
                }
            }
            hadRay = true
            let state = 3,
                closest = length,
                firstCompare = true,
                firstTransition = true,
                headOrEnd = false
            let cosFirst = 0,
                firstNormal = null,
                firstCross = null
            for (const edge of lines) {
                const qx = point[0] - edge.origin[0],
                    qy = point[1] - edge.origin[1]
                const projection = qx * edge.dx + qy * edge.dy
                // 2D point-to-curve distance extrema admits analytic-line minima within the adaptor's
                // Linear tolerance parameter tolerance around both endpoints.
                const ex = point[0] - (edge.origin[0] + projection * edge.dx),
                    ey = point[1] - (edge.origin[1] + projection * edge.dy)
                if (projection >= edge.first - 1e-7 && projection <= edge.last + 1e-7 && Math.sqrt(ex * ex + ey * ey) <= tol) {
                    return 2
                }
                const result = boundedLineResults(point, { dx, dy, length: closest }, edge)
                if (!result) {
                    continue
                }
                if (result.pos1 === 0) {
                    return 2
                }
                if (!firstCompare && result.u1 > closest) {
                    continue
                }
                firstCompare = false
                if (closest > result.u1) {
                    firstTransition = true
                }
                closest = result.u1
                headOrEnd = result.pos2 !== 1
                const cross = dx * edge.dy - dy * edge.dx
                if (Math.abs(cross) < 1e-15) {
                    continue
                }
                const transition = cross < 0 !== Boolean(edge.reversed) ? 1 : 0
                if (!headOrEnd) {
                    state = transition
                    continue
                }
                const orient = result.pos2 === 2 ? -1 : 1
                const cosine = (dx * edge.dx + dy * edge.dy) * orient
                const normal = [edge.dy, -edge.dx]
                if (firstTransition) {
                    cosFirst = cosine
                    firstNormal = normal
                    firstCross = transition
                    firstTransition = false
                } else {
                    const delta = cosine - cosFirst,
                        epsilon = Number.EPSILON
                    let before = delta < -epsilon
                    if (Math.abs(delta) <= epsilon) {
                        const n1 = dx * normal[0] + dy * normal[1],
                            n2 = dx * firstNormal[0] + dy * firstNormal[1]
                        before = Math.abs(n1) <= epsilon || Math.abs(n2) <= epsilon ? cosine > 0 : n1 < 0 && n2 > 0
                    }
                    if (before) {
                        cosFirst = cosine
                        firstNormal = normal
                        firstCross = transition
                    }
                }
                state = firstCross
            }
            lastState = state
            if (state === 1 || (!headOrEnd && state !== 3)) {
                return state
            }
        }
    }
    return hadRay ? lastState : 0
}
