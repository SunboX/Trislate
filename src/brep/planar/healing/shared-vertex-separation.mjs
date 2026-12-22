/**
 * Proves that neighbouring wire edges cross at most within the tolerance of their shared vertex.
 *
 * Almost all neighbours only touch at that vertex, so the wire repair can skip their complete curve
 * intersection. The test looks for a straight UV line through the joint that keeps the two pcurves on
 * opposite sides. A clamped B-spline starts at its first control point. If the second control point has
 * the distance D from the line and no later one is closer, the curve has at least the distance
 * D * (1 - B) there, where B is the first basis function. B only decreases with the distance from the
 * joint, so its value at a probe parameter next to the vertex bounds the complete rest of the curve. If
 * that bound exceeds the gap at the joint and the error of a computed crossing, every crossing lies
 * between vertex and probe.
 */
export class SharedVertexSeparation {
    // The probe is placed about half the permitted 3D deviation away from the vertex. Both ends of the
    // probed interval must stay clearly inside that deviation.
    static #PROBE_FRACTION = 0.5
    static #PERMITTED_FRACTION = 0.9
    // Edges whose ends are not farther apart than this multiple of the deviation may be nearly closed.
    // The distance of their ends then says nothing about the length of the probed interval.
    static #SMALLEST_CHORD = 10
    // The intersectors accept curve points up to 1e-10 apart and roots with a parameter error of 1e-10.
    // The distance includes a margin for the endpoints of short tangent intervals.
    static #CROSSING_DISTANCE = 3e-10
    static #CROSSING_PARAMETER = 1e-10
    // The wire repair accepts crossings up to this distance beyond the ends of a line.
    static #LINE_EXTENSION = 1e-9

    /**
     * Tests whether a pair needs the complete intersection of a B-spline pcurve with a line or another B-spline.
     * Lines meet other lines and circles in closed form, and the repair does not intersect any other pair.
     * @param {{pcurve?: {type?: string}}} first Edge that ends at the joint.
     * @param {{pcurve?: {type?: string}}} second Edge that starts at the joint.
     * @returns {boolean} Whether `isIsolated` can replace the intersection of this pair.
     */
    static supports(first, second) {
        const firstType = first.pcurve?.type
        const secondType = second.pcurve?.type
        return firstType === 'bspline_curve'
            ? secondType === 'bspline_curve' || secondType === 'line'
            : firstType === 'line' && secondType === 'bspline_curve'
    }

    /**
     * Tests whether all crossings of two neighbouring pcurves lie within a 3D distance of their shared vertex.
     * @param {object} first Edge that ends at the joint, with `pcurve`, `range`, `vertices`, `value2d` and `value3d`.
     * @param {number} end Parameter of the joint on the first edge.
     * @param {object} second Edge that starts at the joint, with the same fields.
     * @param {number} start Parameter of the joint on the second edge.
     * @param {number[]} vertex Working XYZ position of the shared vertex.
     * @param {number} deviation Permitted distance of a crossing from the vertex, in working units.
     * @returns {boolean} True only when no crossing can lie farther away. False leaves the question open.
     */
    static isIsolated(first, end, second, start, vertex, deviation) {
        const a = SharedVertexSeparation.#probe(first, end, deviation)
        if (a === null) {
            return false
        }
        const b = SharedVertexSeparation.#probe(second, start, deviation)
        // The pcurves alone decide about the separation. Only a separated pair needs points of its 3D curves.
        return (
            b !== null &&
            SharedVertexSeparation.#areSeparated(a, b) &&
            SharedVertexSeparation.#staysNear(first, end, a.parameter, vertex, deviation) &&
            SharedVertexSeparation.#staysNear(second, start, b.parameter, vertex, deviation)
        )
    }

    /**
     * Tests whether a line through the joint separates two edges from their probe parameters on.
     * @param {import('./types.mjs').VertexProbe} a Description of the first edge.
     * @param {import('./types.mjs').VertexProbe} b Description of the second edge.
     * @returns {boolean} Whether every crossing of the pcurves lies between joint and probe on both edges.
     */
    static #areSeparated(a, b) {
        const gapU = a.u - b.u
        const gapV = a.v - b.v
        const error =
            Math.sqrt(gapU * gapU + gapV * gapV) +
            SharedVertexSeparation.#CROSSING_DISTANCE +
            SharedVertexSeparation.#CROSSING_PARAMETER * Math.max(a.speed, b.speed)
        if (a.spline === null || b.spline === null) {
            const line = a.spline === null ? a : b
            const spline = a.spline === null ? b : a
            // The normal of the line, pointing to the side of the spline. An extension of the line stays on it.
            const sine = line.directionU * spline.directionV - line.directionV * spline.directionU
            const u = sine < 0 ? line.directionV : -line.directionV
            const v = sine < 0 ? -line.directionU : line.directionU
            if (SharedVertexSeparation.#staysBeyond(spline, u, v, error, line.distance - error)) {
                return true
            }
        }
        // The difference of the two unit directions separates a corner evenly and also a smooth joint.
        const u = a.directionU - b.directionU
        const v = a.directionV - b.directionV
        const length = Math.sqrt(u * u + v * v)
        const extended = a.spline === null || b.spline === null ? error + SharedVertexSeparation.#LINE_EXTENSION : error
        return (
            length > 0 &&
            SharedVertexSeparation.#staysBeyond(a, u / length, v / length, extended, Infinity) &&
            SharedVertexSeparation.#staysBeyond(b, -u / length, -v / length, extended, Infinity)
        )
    }

    /**
     * Tests whether joint and probe are clearly within the permitted 3D distance of the shared vertex.
     * @param {object} edge Edge occurrence with `value3d`.
     * @param {number} joint Parameter of the shared vertex.
     * @param {number} parameter Probe parameter.
     * @param {number[]} vertex Working XYZ position of the shared vertex.
     * @param {number} deviation Permitted distance from the vertex, in working units.
     * @returns {boolean} Whether both curve points lie within the reduced distance.
     */
    static #staysNear(edge, joint, parameter, vertex, deviation) {
        const limit = SharedVertexSeparation.#PERMITTED_FRACTION * deviation
        return (
            SharedVertexSeparation.#squaredDistance(edge.value3d(joint), vertex) <= limit * limit &&
            SharedVertexSeparation.#squaredDistance(edge.value3d(parameter), vertex) <= limit * limit
        )
    }

    /**
     * Describes one edge at the joint and at a probe parameter shortly beyond it.
     * @param {object} edge Edge occurrence with `pcurve`, `range`, `vertices` and `value2d`.
     * @param {number} joint Parameter of the shared vertex, one of the two range limits.
     * @param {number} deviation Permitted distance from the vertex, in working units.
     * @returns {import('./types.mjs').VertexProbe|null} Description, or null when the edge does not allow the test.
     */
    static #probe(edge, joint, deviation) {
        const { pcurve, range, vertices } = edge
        const chord = Math.sqrt(SharedVertexSeparation.#squaredDistance(vertices[0].point, vertices[1].point))
        if (!(chord > SharedVertexSeparation.#SMALLEST_CHORD * deviation)) {
            return null
        }
        const forward = joint === range[0]
        const step = (SharedVertexSeparation.#PROBE_FRACTION * deviation * (range[1] - range[0])) / chord
        const parameter = forward ? joint + step : joint - step
        if (pcurve.type !== 'line') {
            return SharedVertexSeparation.#probeSpline(edge, forward, joint, parameter, step)
        }
        const [u, v] = edge.value2d(joint)
        const point = edge.value2d(parameter)
        const distance = Math.sqrt((point[0] - u) * (point[0] - u) + (point[1] - v) * (point[1] - v))
        // The stored direction is exact along the whole line, unlike the difference of two close points.
        const [directionU, directionV] = pcurve.direction
        const length = Math.sqrt(directionU * directionU + directionV * directionV)
        const divisor = forward ? length : -length
        return distance > 0 && length > 0
            ? {
                  spline: null,
                  forward,
                  parameter,
                  u,
                  v,
                  directionU: directionU / divisor,
                  directionV: directionV / divisor,
                  distance,
                  share: 1,
                  speed: distance / step
              }
            : null
    }

    /**
     * Describes the end of a B-spline from its first two control points and its first basis function.
     * @param {object} edge Edge occurrence with `value2d` and a `pcurve` that has `controlPoints`, `knotVector`, `degree` and optional `weights`.
     * @param {boolean} forward Whether the joint is the lower limit of the edge range.
     * @param {number} joint Parameter of the shared vertex.
     * @param {number} parameter Probe parameter.
     * @param {number} step Parameter distance between joint and probe.
     * @returns {import('./types.mjs').VertexProbe|null} Description, or null when the convex hull property does not apply to this end.
     */
    static #probeSpline(edge, forward, joint, parameter, step) {
        const spline = edge.pcurve
        const { controlPoints, knotVector, degree, weights } = spline
        const lastKnot = knotVector.length - 1
        // Only at a clamped domain limit does the curve start at a control point.
        if (joint !== knotVector[forward ? 0 : lastKnot] || joint !== knotVector[forward ? degree : lastKnot - degree]) {
            return null
        }
        const span = Math.abs(knotVector[forward ? degree + 1 : lastKnot - degree - 1] - joint)
        const lastPoint = controlPoints.length - 1
        const origin = controlPoints[forward ? 0 : lastPoint]
        const next = controlPoints[forward ? 1 : lastPoint - 1]
        const legU = next[0] - origin[0]
        const legV = next[1] - origin[1]
        const distance = Math.sqrt(legU * legU + legV * legV)
        if (!(span > 0) || !(distance > 0)) {
            return null
        }
        // In the first knot span the first basis function is a power of the remaining fraction. It is zero afterwards.
        const remaining = Math.max(0, 1 - step / span)
        let basis = 1
        for (let index = 0; index < degree; index += 1) {
            basis *= remaining
        }
        let share = 1 - basis
        let speed = (degree * distance) / span
        if (weights) {
            const own = weights[forward ? 0 : lastPoint]
            let smallest = Infinity
            for (let index = forward ? 1 : 0; index < (forward ? lastPoint + 1 : lastPoint); index += 1) {
                smallest = Math.min(smallest, weights[index])
            }
            if (!(own > 0) || !(smallest > 0)) {
                return null
            }
            // The smallest weight of all other control points gives the largest rational value of that function.
            share = (smallest * share) / (own * basis + smallest * share)
            speed *= weights[forward ? 1 : lastPoint - 1] / own
        }
        const [u, v] = edge.value2d(joint)
        return { spline, forward, parameter, u, v, directionU: legU / distance, directionV: legV / distance, distance, share, speed }
    }

    /**
     * Tests whether an edge can only meet the separating line between joint and probe.
     * @param {import('./types.mjs').VertexProbe} probe Description of the edge.
     * @param {number} u First component of the unit normal, pointing to the side of this edge.
     * @param {number} v Second component of that normal.
     * @param {number} error Distance that a computed crossing may have from the separating line.
     * @param {number} reach Permitted distance along the separating line between the joint and a point of the
     *     edge no farther than `error` from that line. Infinity when it does not matter.
     * @returns {boolean} Whether the edge crosses nothing on the other side of the line beyond its probe parameter.
     */
    static #staysBeyond(probe, u, v, error, reach) {
        const nearest = probe.distance * (probe.directionU * u + probe.directionV * v)
        if (!(nearest * probe.share > error)) {
            return false
        }
        if (probe.spline === null) {
            return true
        }
        // A curve point is a weighted mean of the control points. If no control point is displaced along the line
        // by more than a multiple of its distance from the line, the same multiple bounds every curve point.
        const { controlPoints } = probe.spline
        const last = controlPoints.length - 1
        const origin = controlPoints[probe.forward ? 0 : last]
        for (let index = 1; index <= last; index += 1) {
            const point = controlPoints[probe.forward ? index : last - index]
            const deltaU = point[0] - origin[0]
            const deltaV = point[1] - origin[1]
            const distance = index === 1 ? nearest : u * deltaU + v * deltaV
            if (!(distance >= nearest) || !(Math.abs(u * deltaV - v * deltaU) * error <= reach * distance)) {
                return false
            }
        }
        return true
    }

    /**
     * Computes the squared distance of two XYZ points.
     * @param {number[]} first First point.
     * @param {number[]} second Second point.
     * @returns {number} Squared distance.
     */
    static #squaredDistance(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return x * x + y * y + z * z
    }
}
