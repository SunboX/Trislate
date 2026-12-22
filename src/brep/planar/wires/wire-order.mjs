/** Orders planar wire segments by connected endpoints. */
export class PlanarWireOrder {
    static #SQUARED_COINCIDENCE_TOLERANCE = 1e-14

    /**
     * Reorders planar edge occurrences by 3D endpoint proximity.
     * The solver compares four possible joins, closes nearer loops, then inserts those
     * loops into one traversal using their endpoint gaps. Ties retain scan order.
     *
     * @param {object[]} edges Ordered graph edges with working-unit start/end points.
     * @returns {object[]} Reordered and, where required, reversed occurrences.
     */
    static reorderPlanarWire(edges) {
        if (edges.length < 2) {
            return edges
        }
        const used = new Set([0])
        const loops = []
        let sequence = [1]
        let first = edges[0].start
        let last = edges[0].end
        while (used.size < edges.length) {
            let selected = null
            for (let index = 0; index < edges.length; index += 1) {
                if (used.has(index)) {
                    continue
                }
                const edge = edges[index]
                const gaps = [PlanarWireOrder.#distanceSquared(last, edge.start), PlanarWireOrder.#distanceSquared(first, edge.end),
                    PlanarWireOrder.#distanceSquared(last, edge.end), PlanarWireOrder.#distanceSquared(first, edge.start)]
                const tail = gaps[0] <= gaps[2] ? 0 : 2
                const head = gaps[1] <= gaps[3] ? 1 : 3
                const join = Math.abs(gaps[tail] - gaps[head]) < PlanarWireOrder.#SQUARED_COINCIDENCE_TOLERANCE
                    ? Math.min(tail, head)
                    : gaps[tail] <= gaps[head] ? tail : head
                if (!selected || (selected.distance > PlanarWireOrder.#SQUARED_COINCIDENCE_TOLERANCE || join < selected.join) &&
                    (gaps[join] < selected.distance || (gaps[join] === selected.distance || gaps[join] < PlanarWireOrder.#SQUARED_COINCIDENCE_TOLERANCE) && join < selected.join)) {
                    selected = { index, join, distance: gaps[join] }
                }
            }
            const { index, join, distance } = selected
            const edge = edges[index]
            if (distance <= 2.2250738585072014e-308 || distance < PlanarWireOrder.#distanceSquared(first, last)) {
                if (join === 0 || join === 2) {
                    sequence.push((index + 1) * (join === 0 ? 1 : -1))
                    last = join === 0 ? edge.end : edge.start
                } else {
                    sequence.unshift((index + 1) * (join === 1 ? 1 : -1))
                    first = join === 1 ? edge.start : edge.end
                }
            } else {
                loops.push(sequence)
                sequence = [index + 1]
                first = edge.start
                last = edge.end
            }
            used.add(index)
        }
        loops.push(sequence)
        const order = PlanarWireOrder.#joinLoops(loops, edges)
        return order.map((index) => index > 0 ? edges[index - 1] : PlanarWireOrder.#reverseEdge(edges[-index - 1]))
    }

    /**
     * Inserts each remaining loop at the closest ordered pair of gaps.
     * @param {number[][]} loops Input loops supplying `shift`, `splice`.
     * @param {unknown} edges Edges used by the operation.
     * @returns {number[]|undefined} Value produced by the current operation.
     */
    static #joinLoops(loops, edges) {
        const main = loops.shift()
        while (loops.length) {
            let selected = null
            for (let loopIndex = 0; loopIndex < loops.length; loopIndex += 1) {
                const loop = loops[loopIndex]
                let loopChoice = null
                for (let current = 0; current < loop.length; current += 1) {
                    const start = PlanarWireOrder.#endpoint(loop[current], false, edges)
                    const end = PlanarWireOrder.#endpoint(loop[(current + loop.length - 1) % loop.length], true, edges)
                    let edgeChoice = null
                    for (let target = 0; target < main.length && edgeChoice?.distance !== 0; target += 1) {
                        const mainStart = PlanarWireOrder.#endpoint(main[target], true, edges)
                        const mainEnd = PlanarWireOrder.#endpoint(main[(target + 1) % main.length], false, edges)
                        const directDistance = PlanarWireOrder.#distanceSquared(start, mainStart) + PlanarWireOrder.#distanceSquared(end, mainEnd)
                        let reverseDistance = PlanarWireOrder.#distanceSquared(start, mainEnd) + PlanarWireOrder.#distanceSquared(end, mainStart)
                        if (directDistance < PlanarWireOrder.#SQUARED_COINCIDENCE_TOLERANCE || directDistance < 2 * reverseDistance) {
                            reverseDistance = directDistance
                        }
                        const distance = Math.min(directDistance, reverseDistance)
                        if (!edgeChoice || distance < edgeChoice.distance && Math.abs(edgeChoice.distance - distance) > PlanarWireOrder.#SQUARED_COINCIDENCE_TOLERANCE) {
                            edgeChoice = { distance, direct: directDistance <= reverseDistance, target }
                        }
                    }
                    if (!loopChoice || edgeChoice.distance < loopChoice.distance && Math.abs(loopChoice.distance - edgeChoice.distance) > PlanarWireOrder.#SQUARED_COINCIDENCE_TOLERANCE) {
                        loopChoice = { ...edgeChoice, current }
                    }
                }
                if (!selected || loopChoice.distance < selected.distance && Math.abs(selected.distance - loopChoice.distance) > PlanarWireOrder.#SQUARED_COINCIDENCE_TOLERANCE) {
                    selected = { ...loopChoice, loopIndex }
                }
            }
            const loop = loops.splice(selected.loopIndex, 1)[0]
            const insertion = loop.map((_edge, index) => loop[(selected.current + index) % loop.length] * (selected.direct ? 1 : -1))
            main.splice(selected.target + 1, 0, ...insertion)
        }
        return main
    }

    /**
     * Resolves an endpoint of one signed, one-based edge occurrence.
     * @param {number} index Zero-based index in the current sequence.
     * @param {boolean} last Last flag in the calculation.
     * @param {object[]} edges Edges used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #endpoint(index, last, edges) {
        const edge = edges[Math.abs(index) - 1]
        return last === (index > 0) ? edge.end : edge.start
    }

    /**
     * Reverses one topological occurrence without altering the retained source curve range.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `vertexTolerances`, `transferredVertexTolerances`, `sameSense`.
     * @returns {object} Value.
     */
    static #reverseEdge(edge) {
        return {
            ...edge,
            sameSense: !edge.sameSense,
            curveMatchesEdgeOrientation: !edge.curveMatchesEdgeOrientation,
            startVertexId: edge.endVertexId,
            endVertexId: edge.startVertexId,
            start: edge.end,
            end: edge.start,
            ...(edge.vertexTolerances ? { vertexTolerances: edge.vertexTolerances.toReversed() } : {}),
            ...(edge.transferredVertexTolerances ? { transferredVertexTolerances: edge.transferredVertexTolerances.toReversed() } : {})
        }
    }

    /**
     * Computes squared point distance.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #distanceSquared(first, second) {
        return first.reduce((sum, value, axis) => sum + (value - second[axis]) * (value - second[axis]), 0)
    }
}
