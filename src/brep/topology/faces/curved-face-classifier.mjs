import { BoundedLineCircleIntersection } from '../../intersections/bounded-line-circle.mjs'
import { PlanarClassifierGeometry } from '../../planar/geometry/classifier-geometry.mjs'
import { PlanarCircleGeometry } from '../../planar/geometry/circle-geometry.mjs'
import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { planarCircularExtrema } from '../../planar/geometry/circular-extrema.mjs'
import { boundedLineResults } from '../../intersections/bounded-line-results.mjs'
import { intersectPlanarLineBspline } from '../../planar/healing/line-bspline-intersections.mjs'
import { tracePlanarBsplineExtrema } from '../../planar/geometry/bspline-extrema.mjs'

/**
 * Applies face boundary traversal and 2D point classifier for supported lines, circles and polynomial spline pcurves.
 * The bounded intersector retains tangent transitions, overlap intervals and endpoint flags.
 * @param {number[]} point UV query.
 * @param {object[]} edges Ordered transferred pcurve adaptors.
 * @returns {number|null} topology state or unsupported branch.
 */
export function classifyCurvedFace(point, edges) {
    const tol = 1e-9,
        tol2 = tol * tol
    const curves = edges.map((edge) => ({ ...edge, pc: edge.pcurve ?? edge.curve }))
    if (curves.some((edge) => !edge.pc || !['line', 'bspline_curve', 'circle'].includes(edge.pc.type))) {
        return null
    }
    if (curves.some((edge) => edge.pc.type === 'bspline_curve' && (edge.pc.degree < 1 || edge.pc.weights || edge.pc.periodic))) {
        return null
    }
    /**
     * Evaluates direct 2D curve first derivative used by alternate classification ray selection.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `pc`.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {unknown[]|null} Value, or null when unavailable.
     */
    function direct(edge, parameter) {
        if (edge.pc.type === 'line') {
            return [edge.pc.origin.map((v, i) => v + parameter * edge.pc.direction[i]), edge.pc.direction]
        }
        if (edge.pc.type === 'circle') {
            const { point, tangent } = PlanarCircleGeometry.derivatives(edge.pc, parameter)
            return [point, tangent]
        }
        const result = BsplineCurve.evaluateLocalDerivatives(edge.pc, parameter, 1, { clampParameter: false })
        return result ? [result[0], result[1]] : null
    }
    let hadRay = false,
        lastState = 3
    for (const owner of curves) {
        for (const par of [0.123, 0.3341, 0.5452]) {
            const [first, last] = owner.range,
                parameter = par * first + (1 - par) * last,
                evaluated = direct(owner, parameter)
            if (!evaluated) {
                return null
            }
            const [p, tangent] = evaluated,
                px = p[0] - point[0],
                py = p[1] - point[1],
                tan2 = tangent[0] * tangent[0] + tangent[1] * tangent[1]
            let lengthSquared = px * px + py * py,
                length = Math.sqrt(lengthSquared)
            if (!(lengthSquared > tol2) || tan2 < tol2) {
                continue
            }
            let dx = px / length,
                dy = py / length
            const ts = Math.sqrt(tan2),
                small = Math.abs((tangent[0] / ts) * dy - (tangent[1] / ts) * dx) < 0.001
            if (small && par + 0.2111 < 0.7) {
                continue
            }
            const ends = [first, last].map((t) => direct(owner, t)?.[0])
            if (ends.some((p) => !p)) {
                return null
            }
            const d0 = Math.abs((ends[0][0] - point[0]) * dy - (ends[0][1] - point[1]) * dx),
                d1 = Math.abs((ends[1][0] - point[0]) * dy - (ends[1][1] - point[1]) * dx)
            if (d0 * d0 <= tol2 || d1 * d1 <= tol2) {
                continue
            }
            // Alternate classification ray selection checks endpoint collinearity before its small-angle projector.
            if (small) {
                let candidates
                if (owner.pc.type === 'line') {
                    const q =
                        (point[0] - owner.pc.origin[0]) * owner.pc.direction[0] + (point[1] - owner.pc.origin[1]) * owner.pc.direction[1]
                    candidates = q >= first - 1e-7 && q <= last + 1e-7 ? [direct(owner, q)[0]] : []
                } else if (owner.pc.type === 'circle') {
                    candidates = planarCircularExtrema(owner.pc, point, owner.range).map((e) => [e[1], e[2]])
                } else {
                    const extrema = tracePlanarBsplineExtrema(owner.pc, point, owner.range)
                    if (extrema === null) {
                        return null
                    }
                    candidates = extrema.map((e) => [e[1], e[2]])
                }
                if (candidates.length) {
                    /**
                     * Computes squared point distance in XY.
                     * @param {unknown[]} q Q used by the operation.
                     * @returns {number} Value.
                     */
                    const square = (q) => (q[0] - point[0]) * (q[0] - point[0]) + (q[1] - point[1]) * (q[1] - point[1])
                    let nearest = candidates[0],
                        minimum = square(nearest)
                    for (const candidate of candidates.slice(1)) {
                        const d = square(candidate)
                        if (d < minimum) {
                            minimum = d
                            nearest = candidate
                        }
                    }
                    minimum = Math.sqrt(minimum)
                    minimum *= minimum
                    for (const end of ends) {
                        const d = square(end)
                        if (minimum > d) {
                            minimum = d
                            nearest = end
                        }
                    }
                    if (minimum < lengthSquared) {
                        lengthSquared = minimum
                        if (lengthSquared < tol2) {
                            continue
                        }
                        const x = nearest[0] - point[0],
                            y = nearest[1] - point[1],
                            norm = Math.sqrt(x * x + y * y)
                        dx = x / norm
                        dy = y / norm
                    }
                }
                length = Math.sqrt(lengthSquared)
            }
            hadRay = true
            let state = 3,
                closest = length,
                firstCompare = true,
                firstTransition = true,
                headOrEnd = false,
                cosFirst = 0,
                firstNormal = null,
                firstCurvature = 0,
                firstCross = null
            for (const edge of curves) {
                let hits
                if (edge.pc.type === 'line') {
                    const [first, last] = edge.range,
                        [ex, ey] = edge.pc.direction,
                        [ox, oy] = edge.pc.origin
                    const projection = (point[0] - ox) * ex + (point[1] - oy) * ey,
                        x = point[0] - (ox + projection * ex),
                        y = point[1] - (oy + projection * ey)
                    if (projection >= first - 1e-7 && projection <= last + 1e-7 && Math.sqrt(x * x + y * y) <= tol) {
                        return 2
                    }
                    const line = {
                        origin: edge.pc.origin,
                        dx: ex,
                        dy: ey,
                        first,
                        last,
                        start: [ox + first * ex, oy + first * ey],
                        end: [ox + last * ex, oy + last * ey]
                    }
                    const hit = boundedLineResults(point, { dx, dy, length: closest }, line)
                    hits = hit ? [[hit.u1, hit.u2, hit.pos1, hit.pos2]] : []
                } else if (edge.pc.type === 'circle') {
                    // Boundary membership test first measures distance to the
                    // bounded circular extrema. The ray may still hit its head when
                    // Boundary membership test fails, using independent line and edge endpoint tolerances.
                    const extrema = planarCircularExtrema(edge.pc, point, edge.range)
                    if (extrema.some((hit) => Math.sqrt(hit[3]) <= tol)) {
                        return 2
                    }
                    const result = BoundedLineCircleIntersection.intersect(
                        { origin: point, direction: [dx, dy] }, [0, closest], edge.pc, edge.range,
                        { lineTolerance: tol, circleTolerance: 1e-5, coincidenceTolerance: tol, intersection: tol * 0.01 }
                    )
                    hits = [...result.points, ...result.segments.map((segment) => segment.first)].map(({parameters, transitions}) =>
                        [parameters[0], parameters[1], transitions[0][0], transitions[1][0], transitions[0][1], transitions[1][1], transitions[0][3]]
                    )
                } else {
                    const extrema = tracePlanarBsplineExtrema(edge.pc, point, edge.range)
                    if (extrema === null) {
                        return null
                    }
                    if (extrema.some((e) => e[3] <= tol2)) {
                        return 2
                    }
                    hits = intersectPlanarLineBspline({ origin: point, direction: [dx, dy] }, [0, closest], edge.pc, edge.range, {
                        lineTolerance: tol,
                        curveTolerance: 1e-5,
                        coincidenceTolerance: tol,
                        adaptorBounds: edge.range,
                        allowNonMonotone: true,
                        includeSegmentFirstPoints: true,
                        includeTransitions: true
                    })
                    if (hits === null) {
                        return null
                    }
                }
                // Compare checks ON across every intersection before selecting the first
                // strictly closest point of this edge. Only the first point of each
                // overlap segment participates (2D boundary crossing comparison).
                if (hits.some((hit) => hit[2] === 0)) {
                    return 2
                }
                let closestHit = null
                for (const hit of hits) {
                    if (!closestHit || hit[0] < closestHit[0]) {
                        closestHit = hit
                    }
                }
                for (const [u, v, pos1, pos2, transitionType, , situation] of closestHit ? [closestHit] : []) {
                    if (!firstCompare && u > closest) {
                        continue
                    }
                    firstCompare = false
                    if (closest > u) {
                        firstTransition = true
                    }
                    closest = u
                    headOrEnd = pos2 !== 1
                    const tangent = direct(edge, v)?.[1]
                    if (!tangent) {
                        return null
                    }
                    const mag = Math.sqrt(tangent[0] * tangent[0] + tangent[1] * tangent[1])
                    if (!(mag > tol)) {
                        return null
                    }
                    const tx = tangent[0] / mag,
                        ty = tangent[1] / mag,
                        cross = dx * ty - dy * tx
                    // The parallelism threshold for two lines differs from
                    // the spline tangency threshold. A small transverse line
                    // crossing still participates in edge classification.
                    if (edge.pc.type === 'line') {
                        if (Math.abs(cross) < 1e-15) {
                            continue
                        }
                    }
                    if (transitionType === 3 || (transitionType === 2 && situation === 2)) {
                        continue
                    }
                    const enters = edge.pc.type === 'circle' ? transitionType === 0 : cross < 0
                    let transition = enters !== Boolean(edge.reversed) ? 1 : 0
                    const internal = transitionType === 2 && (situation === 0) !== Boolean(edge.reversed)
                    if (transitionType === 2) {
                        transition = internal ? 0 : 1
                    }
                    if (!headOrEnd) {
                        state = transition
                        continue
                    }
                    const geometry = PlanarClassifierGeometry.resolvePlanarClassifierGeometry(edge.pc, v)
                    if (!geometry) {
                        return null
                    }
                    const rayDirection = PlanarClassifierGeometry.normalizeDirection3d([dx, dy])
                    const orient = pos2 === 2 ? -1 : 1,
                        cosine = (rayDirection[0] * geometry.tangent[0] + rayDirection[1] * geometry.tangent[1] + 0) * orient,
                        normal = geometry.normal
                    // Topological transition classification adjusts INTERNAL by endpoint orientation and the
                    // un-reversed tangent's dot product with the reference ray.
                    if (internal) {
                        const along = rayDirection[0] * geometry.tangent[0] + rayDirection[1] * geometry.tangent[1] + 0
                        const reversedTransition = (pos2 === 2) !== along < 0
                        transition = reversedTransition ? 0 : 1
                    }
                    if (firstTransition) {
                        cosFirst = cosine
                        firstNormal = normal
                        firstCurvature = geometry.curvature
                        firstCross = transition
                        firstTransition = false
                    } else {
                        const delta = cosine - cosFirst,
                            epsilon = Number.EPSILON
                        let before = delta < -epsilon
                        if (Math.abs(delta) <= epsilon) {
                            before = PlanarClassifierGeometry.isPlanarTransitionBefore(rayDirection, cosine, geometry, {
                                normal: firstNormal,
                                curvature: firstCurvature
                            })
                        }
                        if (before) {
                            cosFirst = cosine
                            firstNormal = normal
                            firstCurvature = geometry.curvature
                            firstCross = transition
                        }
                    }
                    state = firstCross
                }
            }
            lastState = state
            if (state === 1 || (!headOrEnd && state !== 3)) {
                return state
            }
        }
    }
    return hadRay ? lastState : 0
}
