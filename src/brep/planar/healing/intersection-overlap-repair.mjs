/** Repairs overlapping planar intersection pieces. */
export class PlanarOverlapRepair {
    /**
     * Replaces a short overlap by subdividing both incident edges.
     * The solver constructs the new vertex at the first curve's midpoint, measures
     * all four segment-end distances, and retains the original projection ranges.
     * Edge trimming cannot trim a shared parameterization=false untrimmed B-spline, so its two
     * child intervals remain those published by edge splitting in this branch.
     * @param {number[]} segment First/last parameters on both curves.
     * @param {object} first First working edge.
     * @param {object} second Second working edge.
     * @param {object} context Point, split and tolerance operations.
     * @returns {object|null} Split outcomes, or another overlap branch.
     */
    static #repairPlanarShortOverlap(segment, first, second, context) {
        const [p11, p12, p21, p22] = segment
        if (
            Math.abs(p12 - p11) > Math.abs(first.range[1] - first.range[0]) / 2 ||
            Math.abs(p22 - p21) > Math.abs(second.range[1] - second.range[0]) / 2
        ) {
            return null
        }
        const firstPoints = [p11, p12].map((parameter) => context.pointOnEdge(first, parameter))
        const secondPoints = [p21, p22].map((parameter) => context.pointOnEdge(second, parameter))
        const average = firstPoints[0].map((value, axis) => (value + firstPoints[1][axis]) / 2)
        const firstParameter = (p11 + p12) / 2,
            secondParameter = (p21 + p22) / 2
        const firstMid = context.pointOnEdge(first, firstParameter),
            secondMid = context.pointOnEdge(second, secondParameter)
        const distance1 = Math.max(PlanarOverlapRepair.#distance(firstPoints[0], average), PlanarOverlapRepair.#distance(firstPoints[1], firstMid))
        const distance2 = Math.max(PlanarOverlapRepair.#distance(secondPoints[0], average), PlanarOverlapRepair.#distance(secondPoints[1], firstMid))
        const tolerance = Math.max(distance1, distance2, PlanarOverlapRepair.#distance(firstMid, secondMid)) * 1.00001
        const vertex = { id: context.allocateIdentity(), point: firstMid, tolerance }
        context.includeVertexTolerance(tolerance)
        const splitSecond = context.splitSecond(secondParameter, vertex)
        const splitFirst = context.splitFirst(firstParameter, vertex)
        return { splitFirst, splitSecond }
    }

    /**
     * Handles endpoint cuts and selects the repair for long or short overlaps.
     * @param {unknown[]} segment Segment used by the operation.
     * @param {object} first First operand with `range`, `vertices`.
     * @param {object} second Second operand with `vertices`, `range`.
     * @param {object} context Context retained across evaluations of this operation with `secondWire`, `maximumVertexTolerance`, `firstWire`.
     * @returns {object} Value.
     */
    static repairPlanarOverlap(segment, first, second, context) {
        const parameters = [
            [segment[0], segment[1]],
            [segment[2], segment[3]]
        ]
        const edges = [first, second]
        const points = edges.map((edge, index) => parameters[index].map((parameter) => context.pointOnEdge(edge, parameter)))
        let cut = false
        for (let index = 0; index < 2; index++) {
            const edge = edges[index],
                pair = parameters[index]
            let vertex = null,
                tolerance = 0
            for (let end = 0; end < 2; end++) {
                const candidate = edge.vertices[end]
                const maximum = Math.max(...points[index].map((point) => PlanarOverlapRepair.#distance(point, candidate.point)))
                const parameter = edge.range[edge.reversed ? 1 - end : end]
                const delta = Math.max(Math.abs(parameter - pair[0]), Math.abs(parameter - pair[1]))
                if (
                    (maximum < context.maximumVertexTolerance() || delta < Math.abs(edge.range[1] - edge.range[0]) * 0.01) &&
                    (!vertex || maximum < tolerance)
                ) {
                    vertex = candidate
                    tolerance = maximum
                }
            }
            if (!vertex) {
                continue
            }
            const firstDistance = Math.abs(edge.range[0] - pair[0]) + Math.abs(edge.range[0] - pair[1])
            const lastDistance = Math.abs(edge.range[1] - pair[0]) + Math.abs(edge.range[1] - pair[1])
            const keep = firstDistance > lastDistance ? edge.range[0] : edge.range[1]
            const limit = Math.abs(keep - pair[0]) > Math.abs(keep - pair[1]) ? pair[1] : pair[0]
            if (!context.cutEdge(edge, keep, limit)) {
                return { skipped: true }
            }
            if (tolerance > vertex.tolerance) {
                vertex.tolerance = tolerance * 1.00001
            }
            cut = true
        }
        if (cut) {
            return { retrySecond: true }
        }
        const large =
            Math.abs(segment[1] - segment[0]) > Math.abs(first.range[1] - first.range[0]) / 2 ||
            Math.abs(segment[3] - segment[2]) > Math.abs(second.range[1] - second.range[0]) / 2
        if (!large) {
            return PlanarOverlapRepair.#repairPlanarShortOverlap(segment, first, second, context)
        }
        const averages = [0, 1].map((end) => points[0][end].map((value, axis) => (value + points[1][end][axis]) / 2))
        const tolerances = averages.map(
            (average, end) => Math.max(PlanarOverlapRepair.#distance(points[0][end], average), PlanarOverlapRepair.#distance(points[1][end], average), 1e-7) * 1.00001
        )
        if (tolerances.some((value) => value > context.maximumVertexTolerance())) {
            return { skipped: true }
        }
        const matches = averages.map((point, end) =>
            first.vertices.filter((vertex) => PlanarOverlapRepair.#distance(point, vertex.point) < Math.max(tolerances[end], vertex.tolerance))
        )
        if (matches.some((vertices) => vertices.length > 1)) {
            return { skipped: true }
        }
        const vertices = matches.map((matched, end) => {
            if (matched.length) {
                matched[0].tolerance = Math.max(matched[0].tolerance, tolerances[end])
                return matched[0]
            }
            return { id: context.allocateIdentity(), point: averages[end], tolerance: tolerances[end] }
        })
        let modifications = 0
        const firstSegment = PlanarOverlapRepair.#isolateFirstSegment(
            context.firstWire,
            context.firstIndex,
            parameters[0],
            vertices,
            matches.map((x) => x.length),
            context
        )
        modifications += firstSegment.modifications
        const secondMatches = [0, 0]
        for (let end = 0; end < 2; end++) {
            for (let endpoint = 0; endpoint < 2; endpoint++) {
                const oldVertex = second.vertices[endpoint]
                const d = PlanarOverlapRepair.#distance(averages[end], oldVertex.point)
                if (!(d < tolerances[end])) {
                    continue
                }
                tolerances[end] += d
                vertices[end].tolerance = Math.max(vertices[end].tolerance, tolerances[end])
                second.vertices[endpoint] = vertices[end]
                context.replaceVertices(context.secondWire, context.secondIndex, second.vertices)
                secondMatches[end] = endpoint + 1
            }
        }
        const secondSegment = PlanarOverlapRepair.#isolateSecondSegment(context.secondWire, context.secondIndex, parameters[1], vertices, secondMatches, context)
        modifications += secondSegment.modifications
        const source = context.firstWire[firstSegment.index]
        const target = context.secondWire[secondSegment.index]
        context.shareEdge(context.secondWire, secondSegment.index, target, source)
        return { retryFirst: true, modifications }
    }

    /**
     * Isolates the first edge's segment while retaining split-child order.
     * @param {unknown[]} wire Wire with edge occurrences in traversal order.
     * @param {number} index Zero-based index in the current sequence.
     * @param {number[]} parameters Parameters used by the operation.
     * @param {object[]} vertices Vertices used by the operation.
     * @param {unknown[]} matches Matches used by the operation.
     * @param {object} context Context retained across evaluations of this operation with `splitAt`.
     * @returns {{ index: unknown, modifications: number }} Value.
     */
    static #isolateFirstSegment(wire, index, parameters, vertices, matches, context) {
        let segment = index,
            modifications = 0
        if (!matches[0] && matches[1]) {
            if (context.splitAt(wire, index, parameters[0], vertices[0])) {
                modifications++
                segment = index + 1
            }
        } else if (matches[0] && !matches[1]) {
            if (context.splitAt(wire, index, parameters[1], vertices[1])) {
                modifications++
            }
        } else if (!matches[0] && !matches[1]) {
            let next = index
            if (context.splitAt(wire, index, parameters[0], vertices[0])) {
                modifications++
                const [a, b] = wire[index].range
                if ((a - parameters[1]) * (b - parameters[1]) > 0) {
                    next++
                }
            }
            if (context.splitAt(wire, next, parameters[1], vertices[1])) {
                modifications++
                segment = index + 1
            }
        }
        return { index: segment, modifications }
    }

    /**
     * Isolates the second edge's segment, including its first-split index update.
     * @param {unknown[]} wire Wire with edge occurrences in traversal order.
     * @param {number} index Zero-based index in the current sequence.
     * @param {number[]} parameters Parameters used by the operation.
     * @param {object[]} vertices Vertices used by the operation.
     * @param {number[]} matches Matches used by the operation.
     * @param {object} context Context retained across evaluations of this operation with `splitAt`.
     * @returns {{ index: unknown, modifications: number }} Value.
     */
    static #isolateSecondSegment(wire, index, parameters, vertices, matches, context) {
        if (matches[0] || matches[1]) {
            return PlanarOverlapRepair.#isolateFirstSegment(wire, index, parameters, vertices, matches, context)
        }
        let segment = index,
            next = index,
            modifications = 0
        if (context.splitAt(wire, index, parameters[0], vertices[0])) {
            modifications++
            segment = index + 1
            const [a, b] = wire[index].range
            if ((a - parameters[1]) * (b - parameters[1]) > 0) {
                next++
            }
        }
        if (context.splitAt(wire, next, parameters[1], vertices[1])) {
            modifications++
            segment = index + 1
        }
        return { index: segment, modifications }
    }

    /**
     * Computes 3D point distance.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #distance(first, second) {
        const x = first[0] - second[0],
            y = first[1] - second[1],
            z = first[2] - second[2]
        return Math.sqrt(x * x + y * y + z * z)
    }
}
