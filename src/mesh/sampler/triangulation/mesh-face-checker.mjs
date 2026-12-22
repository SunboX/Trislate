import { ReplayFrontierCuts } from '../bspline/polygons/replay-polygon-frontier-cuts.mjs'
import { ReplayPolygonPredicates } from '../bspline/polygons/simple-polygon-predicates.mjs'

/** Finds intersecting pcurve discretizations that require edge amplification. */
export class MeshFaceChecker {
    /**
     * Selects segments for face boundary validation. Segments remain in each pcurve's
     * stored parameter order; reversing them into a polygon changes the loop-area test.
     * @param {{edgeId: number, points: number[][]}[][]} wires Per-wire pcurve chains.
     * @param {number} faceDeflection Face deflection in the coordinate units of the wires.
     * @returns {Set<number>} Edges whose intersecting discretization requires amplification.
     */
    static collectIntersectingEdges(wires, faceDeflection) {
        const segments = wires.map((wire) =>
            wire.flatMap(({ edgeId, points }) =>
                points.slice(1).map((last, index) => {
                    const first = points[index]
                    // Segment insertion and 2D bounding box tree query both enlarge each UV
                    // 2D bounding box by linear tolerance before segment intersection is called.
                    return {
                        edgeId,
                        first,
                        last,
                        minU: Math.min(first[0], last[0]) - 1e-7,
                        maxU: Math.max(first[0], last[0]) + 1e-7,
                        minV: Math.min(first[1], last[1]) - 1e-7,
                        maxV: Math.max(first[1], last[1]) + 1e-7
                    }
                })
            )
        )
        const trees = segments.map((wire) => {
            const tree = []
            if (wire.length > 0) {
                MeshFaceChecker.#appendBounds(tree, wire, 0, wire.length)
            }
            return tree
        })
        const result = new Set()
        const tolerance = 2 * faceDeflection
        const maximumLoopArea = Math.PI * tolerance * tolerance
        for (let wire = 0; wire < segments.length; wire += 1) {
            for (let otherWire = wire; otherWire < segments.length; otherWire += 1) {
                const tree = trees[otherWire]
                if (tree.length === 0 || trees[wire].length === 0 || MeshFaceChecker.#disjointSegmentBounds(trees[wire][0], tree[0])) {
                    continue
                }
                // The wire checker sums the loop from the first index up to the second. Earlier
                // same-wire segments enclose exactly zero area, including the segment itself.
                const forwardOnly = wire === otherWire && maximumLoopArea > 0
                MeshFaceChecker.#collectWirePairCrossings(segments[wire], segments[otherWire], tree, forwardOnly, maximumLoopArea, result)
            }
        }
        return result
    }

    /**
     * Selects the crossings of every segment of one wire with the segments of another wire, or of the same wire.
     *
     * Each function below runs a single loop, so on-stack replacement never enters an inner loop that it must
     * leave for an outer one; the segments are visited in the same order as by nested loops.
     * @param {object[]} wireSegments Segments of the selecting wire in stored order.
     * @param {object[]} otherSegments Segments of the wire whose tree is searched.
     * @param {object[]} tree Box hierarchy of `otherSegments` from #appendBounds.
     * @param {boolean} forwardOnly Whether only same-wire segments after each selecting one are visited.
     * @param {number} maximumLoopArea Largest same-wire loop area that still ignores a crossing.
     * @param {Set<number>} result Amplified edge IDs, extended in visit order.
     * @returns {void}
     */
    static #collectWirePairCrossings(wireSegments, otherSegments, tree, forwardOnly, maximumLoopArea, result) {
        for (let firstIndex = 0; firstIndex < wireSegments.length; firstIndex += 1) {
            MeshFaceChecker.#collectSegmentCrossings(wireSegments, otherSegments, tree, firstIndex, forwardOnly, maximumLoopArea, result)
        }
    }

    /**
     * Selects the segments of one wire tree that cross one segment, in tree order, and records both edges of each crossing.
     *
     * The tree walk is the only loop here; the per-pair tests and the loop-area sum run in helpers.
     * @param {object[]} wireSegments Segments of the selecting wire in stored order.
     * @param {object[]} otherSegments Segments of the wire whose tree is searched.
     * @param {object[]} tree Box hierarchy of `otherSegments` from #appendBounds.
     * @param {number} firstIndex Index of the selecting segment in `wireSegments`.
     * @param {boolean} forwardOnly Whether only same-wire segments after the selecting one are visited.
     * @param {number} maximumLoopArea Largest same-wire loop area that still ignores a crossing.
     * @param {Set<number>} result Amplified edge IDs, extended in visit order.
     * @returns {void}
     */
    static #collectSegmentCrossings(wireSegments, otherSegments, tree, firstIndex, forwardOnly, maximumLoopArea, result) {
        const first = wireSegments[firstIndex]
        for (let position = forwardOnly ? first.end : 0; position < tree.length;) {
            const node = tree[position]
            if (MeshFaceChecker.#disjointSegmentBounds(first, node)) {
                position = node.end
                continue
            }
            position += 1
            const lastIndex = node.index
            if (lastIndex >= 0 && MeshFaceChecker.#crosses(wireSegments, otherSegments, firstIndex, lastIndex, maximumLoopArea)) {
                result.add(first.edgeId)
                result.add(otherSegments[lastIndex].edgeId)
            }
        }
    }

    /**
     * Applies face boundary validation's segment intersection, angle and same-wire loop-area tests to one segment pair.
     * @param {object[]} wireSegments Segments of the selecting wire in stored order.
     * @param {object[]} otherSegments Segments of the searched wire; the same array as `wireSegments` for one wire.
     * @param {number} firstIndex Index of the selecting segment.
     * @param {number} lastIndex Index of the selected segment.
     * @param {number} maximumLoopArea Largest same-wire loop area that still ignores a crossing.
     * @returns {boolean} Whether the pair is a crossing that requires amplification.
     */
    static #crosses(wireSegments, otherSegments, firstIndex, lastIndex, maximumLoopArea) {
        const first = wireSegments[firstIndex]
        const last = otherSegments[lastIndex]
        // Segment intersection classifies an exactly shared UV endpoint as
        // No intersection or Glued. Neither outcome reaches the Cross test.
        if (
            MeshFaceChecker.#equalEndpoint(first.first, last.first) ||
            MeshFaceChecker.#equalEndpoint(first.last, last.first) ||
            MeshFaceChecker.#equalEndpoint(first.first, last.last) ||
            MeshFaceChecker.#equalEndpoint(first.last, last.last)
        ) {
            return false
        }
        const intersection = ReplayFrontierCuts.describeFrontierIntersection(first.first, first.last, last.first, last.last)
        if (intersection?.kind !== 'cross') {
            return false
        }
        const firstDirection = [first.last[0] - first.first[0], first.last[1] - first.first[1]]
        const lastDirection = [last.last[0] - last.first[0], last.last[1] - last.first[1]]
        if (Math.abs(ReplayPolygonPredicates.signedAngle(firstDirection, lastDirection)) < (5 * Math.PI) / 180) {
            return false
        }
        if (wireSegments === otherSegments) {
            // Negated rather than inverted: a NaN area, like the former `< maximumLoopArea` skip test, keeps the crossing.
            return !(
                Math.abs(MeshFaceChecker.#loopDoubleArea(wireSegments, firstIndex, lastIndex, intersection.point) / 2) < maximumLoopArea
            )
        }
        return true
    }

    /**
     * Sums twice the signed area of the same-wire loop from the selecting segment to the selected one.
     * The wire checker skips displacements whose squared 2D norm is below 2^-1022 and pairs each kept
     * displacement with the previous kept one, starting from the zero vector.
     * @param {object[]} wireSegments Segments of the wire in stored order.
     * @param {number} firstIndex First segment whose end point joins the loop.
     * @param {number} lastIndex Exclusive end of the joined segments.
     * @param {number[]} point Crossing point the displacements are measured from.
     * @returns {number} Twice the signed loop area.
     */
    static #loopDoubleArea(wireSegments, firstIndex, lastIndex, point) {
        let previousU = 0
        let previousV = 0
        let doubleArea = 0
        for (let index = firstIndex; index < lastIndex; index += 1) {
            const end = wireSegments[index].last
            const currentU = end[0] - point[0]
            const currentV = end[1] - point[1]
            if (currentU * currentU + currentV * currentV < 2 ** -1022) {
                continue
            }
            if (previousU * previousU + previousV * previousV > 2 ** -1022) {
                doubleArea += previousU * currentV - previousV * currentU
            }
            previousU = currentU
            previousV = currentV
        }
        return doubleArea
    }

    /**
     * Builds the wire checker's hierarchy of segment bounds in stored pcurve order. An enclosing
     * box can only reject segments which the leaf selector would also reject.
     * A forward jump past each rejected subtree retains segment order without sorting.
     * @param {unknown[]} tree Tree used by the operation.
     * @param {{ edgeId: number, first: number[], last: number[], minU: number, maxU: number, minV: number, maxV: number }[]} segments Segments used by the operation.
     * @param {number} begin Begin used by the operation.
     * @param {number} end End used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #appendBounds(tree, segments, begin, end) {
        const position = tree.length
        if (end - begin === 1) {
            const bounds = segments[begin]
            bounds.end = position + 1
            bounds.index = begin
            tree.push(bounds)
            return bounds
        }
        tree.push(null)
        const middle = begin + Math.floor((end - begin) / 2)
        const left = MeshFaceChecker.#appendBounds(tree, segments, begin, middle)
        const right = MeshFaceChecker.#appendBounds(tree, segments, middle, end)
        const node = {
            minU: Math.min(left.minU, right.minU),
            maxU: Math.max(left.maxU, right.maxU),
            minV: Math.min(left.minV, right.minV),
            maxV: Math.max(left.maxV, right.maxV),
            end: tree.length,
            index: -1
        }
        tree[position] = node
        return node
    }

    /**
     * Tests the same inclusive, enlarged boxes for wires, subtree nodes and individual segments.
     * @param {{ edgeId: number, first: number[], last: number[], minU: number, maxU: number, minV: number, maxV: number }} first First sequence with `maxU`, `minU`, `maxV`.
     * @param {object} last Last operand with `minU`, `maxU`, `minV`.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #disjointSegmentBounds(first, last) {
        return first.maxU < last.minU || last.maxU < first.minU || first.maxV < last.minV || last.maxV < first.minV
    }

    /**
     * Finite identical coordinates always yield -1 in point classification.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} other Other used by the operation.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #equalEndpoint(first, other) {
        return first[0] === other[0] && first[1] === other[1] && Number.isFinite(first[0]) && Number.isFinite(first[1])
    }
}
