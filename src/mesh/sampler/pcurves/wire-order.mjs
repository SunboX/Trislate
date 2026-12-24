/** Resolves a wire's traversal order in parameter or spatial coordinates. */
export class PcurveWireOrder {
    /**
     * Orders wire edges by the distances between their 2D endpoints.
     * Wire ordering closes the current chain when that gap is shorter than its next join,
     * then stitches the resulting loops by their best pair of endpoint gaps.
     * @param {number[][]} begins Oriented pcurve start points.
     * @param {number[][]} ends Oriented pcurve end points.
     * @param {boolean} [keepLoops=false] loop preservation option.
     * @returns {number[]} Signed one-based edge order.
     */
    static resolvePcurveWireOrder(begins, ends, keepLoops = false) {
        if (!begins.length) {
            return []
        }
        const used = begins.map(() => false)
        const loops = []
        let sequence = [1]
        used[0] = true
        let first = begins[0]
        let last = ends[0]
        let firstUnused = 1
        for (let usedCount = 1; usedCount < begins.length; usedCount += 1) {
            while (used[firstUnused]) {
                firstUnused += 1
            }
            const candidate = PcurveWireOrder.#resolveWireOrderCandidate(begins, ends, used, first, last, firstUnused)
            if (!candidate) {
                return []
            }
            const edge = candidate.index + 1
            // An edge that starts where the sequence ends continues it, even when the sequence is closed already. Rounded parameters must not
            // decide this: a loop that is cut off here and turns around a periodic surface finds no place with a small gap any more.
            if (
                candidate.distance <= SQUARED_LINEAR_COINCIDENCE_TOLERANCE ||
                candidate.distance < PcurveWireOrder.#squareUvDistance(first, last)
            ) {
                if (candidate.jointType === 0) {
                    sequence.push(edge)
                    last = ends[candidate.index]
                } else if (candidate.jointType === 1) {
                    sequence.unshift(edge)
                    first = begins[candidate.index]
                } else if (candidate.jointType === 2) {
                    sequence.push(-edge)
                    last = begins[candidate.index]
                } else {
                    sequence.unshift(-edge)
                    first = ends[candidate.index]
                }
            } else {
                loops.push(sequence)
                sequence = [edge]
                first = begins[candidate.index]
                last = ends[candidate.index]
            }
            used[candidate.index] = true
        }
        loops.push(sequence)
        if (keepLoops) {
            return loops.flat()
        }
        const main = loops.shift()
        while (loops.length) {
            const join = PcurveWireOrder.#findLoopJoin(main, loops, begins, ends)
            const loop = loops.splice(join.loop, 1)[0]
            const inserted = loop.map((unused, index) => loop[(join.current + index) % loop.length] * (join.direct ? 1 : -1))
            main.splice(join.main + 1, 0, ...inserted)
        }
        return main
    }

    /**
     * Runs the same wire ordering walk on three-dimensional curve endpoints.
     * Mode2D stores coordinate triple points with zero Z; Mode3D uses the identical distance walk.
     * @param {number[][]} begins Oriented 3D starts in working units.
     * @param {number[][]} ends Oriented 3D ends in working units.
     * @param {boolean} [keepLoops=false] loop preservation option.
     * @returns {number[]} Signed one-based edge order.
     */
    static resolveSpatialWireOrder(begins, ends, keepLoops = false) {
        return PcurveWireOrder.resolvePcurveWireOrder(begins, ends, keepLoops)
    }

    /**
     * Orders edges that keep their direction. Each one is followed by the remaining edge that starts closest to its end, the first of the
     * list where several do.
     * @param {number[][]} begins Start points. The order begins with the first edge.
     * @param {number[][]} ends End points.
     * @param {number} axis Coordinate that differs between most start points. The search leaves an end in both directions of it.
     * @returns {number[]} Indexes of all edges.
     */
    static resolveNearestOrder(begins, ends, axis) {
        const count = begins.length
        const sorted = [...begins.keys()].sort((first, second) => begins[first][axis] - begins[second][axis])
        // Places in the sorted list count from one. Each leads to the nearest one in its direction whose edge is still available, or
        // behind an end of the list.
        const places = new Int32Array(count)
        for (const [index, edge] of sorted.entries()) {
            places[edge] = index + 1
        }
        const lower = Int32Array.from({ length: count + 2 }, (unused, place) => place)
        const upper = lower.slice()
        const order = [0]
        while (order.length < count) {
            const last = order.at(-1)
            lower[places[last]] -= 1
            upper[places[last]] += 1
            const end = ends[last]
            let above = 1
            for (let limit = count + 1; above < limit;) {
                const middle = (above + limit) >>> 1
                if (begins[sorted[middle - 1]][axis] < end[axis]) {
                    above = middle + 1
                } else {
                    limit = middle
                }
            }
            let below = PcurveWireOrder.#availablePlace(lower, above - 1)
            above = PcurveWireOrder.#availablePlace(upper, above)
            let nearest = sorted[(below > 0 ? below : above) - 1]
            let distance = Infinity
            while (below > 0 || above <= count) {
                const belowGap = below > 0 ? end[axis] - begins[sorted[below - 1]][axis] : Infinity
                const aboveGap = above <= count ? begins[sorted[above - 1]][axis] - end[axis] : Infinity
                // From here on, this coordinate alone is farther away than the best start.
                if (Math.min(belowGap, aboveGap) > distance) {
                    break
                }
                const isBelow = above > count || belowGap < aboveGap
                const edge = sorted[(isBelow ? below : above) - 1]
                const gap = Math.hypot(begins[edge][0] - end[0], begins[edge][1] - end[1])
                if (gap < distance || (gap === distance && edge < nearest)) {
                    distance = gap
                    nearest = edge
                }
                if (isBelow) {
                    below = PcurveWireOrder.#availablePlace(lower, below - 1)
                } else {
                    above = PcurveWireOrder.#availablePlace(upper, above + 1)
                }
            }
            order.push(nearest)
        }
        return order
    }

    /**
     * Follows the links over used places, and shortens them for the next search.
     * @param {Int32Array} links Links of one direction. A place whose edge is available leads to itself.
     * @param {number} place Place at which the search starts.
     * @returns {number} Nearest such place in this direction, or the place behind the end of the list.
     */
    static #availablePlace(links, place) {
        let current = place
        while (links[current] !== current) {
            links[current] = links[links[current]]
            current = links[current]
        }
        return current
    }

    /**
     * Resolves nested loop/edge gap selection, preserving its strict tie rules.
     * @param {number[]} main Signed edge sequence of the current main loop.
     * @param {number[][]} loops Remaining signed loops.
     * @param {number[][]} begins Pcurve start points.
     * @param {number[][]} ends Pcurve end points.
     * @returns {{loop: number, current: number, main: number, direct: boolean}} Selected splice.
     */
    static #findLoopJoin(main, loops, begins, ends) {
        let bestDistance = Number.MAX_VALUE
        let best = null
        for (let loopIndex = 0; loopIndex < loops.length; loopIndex += 1) {
            const loop = loops[loopIndex]
            let loopDistance = Number.MAX_VALUE
            let loopJoin = null
            for (let current = 0; current < loop.length; current += 1) {
                const currentFirst = PcurveWireOrder.#signedEndpoint(loop[current], false, begins, ends)
                const currentLast = PcurveWireOrder.#signedEndpoint(loop[(current + loop.length - 1) % loop.length], true, begins, ends)
                let gapDistance = Number.MAX_VALUE
                let gapJoin = null
                for (let mainIndex = 0; mainIndex < main.length && gapDistance !== 0; mainIndex += 1) {
                    const mainFirst = PcurveWireOrder.#signedEndpoint(main[mainIndex], true, begins, ends)
                    const mainLast = PcurveWireOrder.#signedEndpoint(main[(mainIndex + 1) % main.length], false, begins, ends)
                    const directDistance = PcurveWireOrder.#squareUvDistance(currentFirst, mainFirst) + PcurveWireOrder.#squareUvDistance(currentLast, mainLast)
                    let reverseDistance = PcurveWireOrder.#squareUvDistance(currentFirst, mainLast) + PcurveWireOrder.#squareUvDistance(currentLast, mainFirst)
                    let distance
                    if (directDistance < SQUARED_LINEAR_COINCIDENCE_TOLERANCE || directDistance < 2 * reverseDistance) {
                        distance = directDistance
                        reverseDistance = directDistance
                    } else {
                        distance = reverseDistance
                    }
                    if (distance < gapDistance && Math.abs(gapDistance - distance) > SQUARED_LINEAR_COINCIDENCE_TOLERANCE) {
                        gapDistance = distance
                        gapJoin = { main: mainIndex, direct: directDistance <= reverseDistance }
                    }
                }
                if (gapDistance < loopDistance && Math.abs(loopDistance - gapDistance) > SQUARED_LINEAR_COINCIDENCE_TOLERANCE) {
                    loopDistance = gapDistance
                    loopJoin = { ...gapJoin, current }
                }
            }
            if (loopDistance < bestDistance && Math.abs(bestDistance - loopDistance) > SQUARED_LINEAR_COINCIDENCE_TOLERANCE) {
                bestDistance = loopDistance
                best = { ...loopJoin, loop: loopIndex }
            }
        }
        return best
    }

    /**
     * Resolves a signed edge's oriented start or end point.
     * @param {number} edge Topological edge occurrence, including its retained orientation and curve.
     * @param {boolean} last Last flag in the calculation.
     * @param {number[][]} begins Begins used by the operation.
     * @param {number[][]} ends Ends used by the operation.
     * @returns {number[]} Value produced by the current operation.
     */
    static #signedEndpoint(edge, last, begins, ends) {
        return (last === edge > 0 ? ends : begins)[Math.abs(edge) - 1]
    }

    /**
     * Selects the next edge and joint direction using the pcurve-order tie rules.
     *
     * @param {number[][]} begins Oriented pcurve starts.
     * @param {number[][]} ends Oriented pcurve ends.
     * @param {boolean[]} used Used-edge flags.
     * @param {number[]} firstUv Current sequence head.
     * @param {number[]} lastUv Current sequence tail.
     * @param {number} firstUnused Index of the first unused edge.
     * @returns {{index: number, jointType: number, distance: number}|null} Best unused edge.
     * @private
     */
    static #resolveWireOrderCandidate(begins, ends, used, firstUv, lastUv, firstUnused) {
        let bestJointType = 3
        let bestDistance = Number.MAX_VALUE
        let bestIndex = -1

        for (let index = firstUnused; index < begins.length; index += 1) {
            if (used[index]) {
                continue
            }

            const tailToHead = PcurveWireOrder.#squareUvDistance(lastUv, begins[index])
            const tailToTail = PcurveWireOrder.#squareUvDistance(lastUv, ends[index])
            const headToTail = PcurveWireOrder.#squareUvDistance(firstUv, ends[index])
            const headToHead = PcurveWireOrder.#squareUvDistance(firstUv, begins[index])
            const tailJointType = tailToHead <= tailToTail ? 0 : 2
            const tailDistance = tailJointType === 0 ? tailToHead : tailToTail
            const headJointType = headToTail <= headToHead ? 1 : 3
            const headDistance = headJointType === 1 ? headToTail : headToHead
            const candidate = PcurveWireOrder.#resolveWireJoint(tailJointType, tailDistance, headJointType, headDistance)

            if (bestDistance > SQUARED_LINEAR_COINCIDENCE_TOLERANCE || candidate.jointType < bestJointType) {
                const winsByDistance = candidate.distance < bestDistance
                const winsConnectedTie =
                    (candidate.distance === bestDistance || candidate.distance < SQUARED_LINEAR_COINCIDENCE_TOLERANCE) && candidate.jointType < bestJointType
                if (winsByDistance || winsConnectedTie) {
                    bestJointType = candidate.jointType
                    bestDistance = candidate.distance
                    bestIndex = index
                    if (bestJointType === 0 && bestDistance <= SQUARED_LINEAR_COINCIDENCE_TOLERANCE) {
                        // No later edge can replace a coincident continuation of the tail.
                        break
                    }
                }
            }
        }

        return bestIndex >= 0
            ? {
                  index: bestIndex,
                  jointType: bestJointType,
                  distance: bestDistance
              }
            : null
    }

    /**
     * Resolves whether an unused edge joins the sequence head or tail.
     *
     * @param {number} tailJointType Tail joint type.
     * @param {number} tailDistance Squared tail distance.
     * @param {number} headJointType Head joint type.
     * @param {number} headDistance Squared head distance.
     * @returns {{jointType: number, distance: number}} Selected joint.
     * @private
     */
    static #resolveWireJoint(tailJointType, tailDistance, headJointType, headDistance) {
        if (Math.abs(tailDistance - headDistance) < SQUARED_LINEAR_COINCIDENCE_TOLERANCE) {
            return tailJointType < headJointType
                ? { jointType: tailJointType, distance: tailDistance }
                : { jointType: headJointType, distance: headDistance }
        }
        return tailDistance <= headDistance
            ? { jointType: tailJointType, distance: tailDistance }
            : { jointType: headJointType, distance: headDistance }
    }

    /**
     * Computes coordinate pair squared distance in evaluation order.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squareUvDistance(first, second) {
        const du = first[0] - second[0]
        const dv = first[1] - second[1]
        const distance = du * du + dv * dv
        const dz = first.length > 2 && second.length > 2 ? first[2] - second[2] : 0
        return dz === 0 ? distance : distance + dz * dz
    }
}

const SQUARED_LINEAR_COINCIDENCE_TOLERANCE = 1e-7 * 1e-7
