import { transferPolyloopLine } from '../../../brep/curves/line-segments.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/step-meshing-scope.mjs'
import { ReplayFrontierCuts } from '../bspline/polygons/sample.mjs'
import { ReplayPolygonPredicates } from '../bspline/polygons/polygon-predicates.mjs'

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

/**
 * Proves for planar faces that the polygons of their edges cannot cross, before any polygon exists.
 *
 * A line keeps its two ends. The nodes of a circle all lie on the circle, in curve order and never farther apart than the
 * angular deflection. Later steps only move the first and the last node of an edge onto the end of its neighbour, or add
 * nodes on the same circle. Two edges are therefore free of crossings when their curves keep a distance that exceeds
 * these displacements. Neighbours share the node at their vertex. There the directions from the vertex to all other points
 * of the two curves have to differ, so that the polygons diverge from that node on.
 *
 * The proof covers lines and circles between the projections of their vertices. It fails for any other edge and
 * for a face that comes close to a crossing. A failed proof says nothing; `MeshFaceChecker` then has to decide.
 */
export class UncrossedPlanarFace {
    // Bounds the difference between a projected vertex and the end of the edge polygon, in working units.
    static #END_TOLERANCE = 1e-6
    // Supports which can divide an open circle edge at their seam or refine it by the deflection of their pcurve.
    static #DIVIDING_SURFACES = new Set(['sphere', 'torus', 'bspline_surface', 'linear_extrusion'])

    /**
     * Tests a face with its transferred wires.
     * @param {{surface: object, faceBoundEdges: object[][]}} face Checked face with the edge occurrences of each wire in wire order.
     * @param {Map<number, object[]>} owners Face incidences by edge identity.
     * @param {{lengthUnitScale?: number, linearDeflection: number, angularDeflection: number}} settings Budget of the edge polygons.
     * @returns {boolean} Whether no tessellation within this budget has a crossing or a wire of only two segments.
     */
    static isProven(face, owners, settings) {
        const angularDeflection = Number(settings.angularDeflection)
        if (face.surface.type !== 'plane' || !(angularDeflection > 0 && angularDeflection <= 1)) {
            return false
        }
        const scale = Number(settings.lengthUnitScale) || 1
        const curves = []
        let gap = 0
        for (const wire of face.faceBoundEdges) {
            const first = curves.length
            for (const edge of wire) {
                const curve = UncrossedPlanarFace.#describe(edge, face.surface, scale, owners)
                if (curve === null) {
                    return false
                }
                curves.push(curve)
            }
            for (let index = 0; index < wire.length; index += 1) {
                const following = index + 1 < wire.length ? index + 1 : 0
                const vertexId = wire[index].endVertexId
                // Boundary repair joins only edges with a common vertex. An open joint keeps two different nodes.
                if (!Number.isFinite(vertexId) || vertexId !== wire[following].startVertexId) {
                    return false
                }
                const curve = curves[first + index]
                curve.next = curves[first + following]
                gap = Math.max(gap, Math.hypot(curve.endU - curve.next.startU, curve.endV - curve.next.startV))
            }
        }
        const margin = 8 * gap + UncrossedPlanarFace.#END_TOLERANCE
        const deflection = Number(settings.linearDeflection) * scale
        for (const curve of curves) {
            if (!UncrossedPlanarFace.#isRegular(curve, margin, deflection, angularDeflection)) {
                return false
            }
        }
        return UncrossedPlanarFace.#keepsDistance(curves, margin, Math.cos(angularDeflection / 2))
    }

    /**
     * Describes the curve of one edge occurrence in the plane, between the projections of its vertices.
     * @param {object} edge Edge occurrence.
     * @param {object} plane Supporting plane in source units.
     * @param {number} scale Working units per source unit.
     * @param {Map<number, object[]>} owners Face incidences by edge identity.
     * @returns {import('./types.mjs').UncrossedCurve|null} Description in working units, or null when the proof does not cover the edge.
     */
    static #describe(edge, plane, scale, owners) {
        const curve = edge.curveDescriptor ?? AnalyticGeometry.describeCurve(edge.curve)
        if (!curve) {
            const line = transferPolyloopLine(edge, plane, scale)
            return line === null ? null : UncrossedPlanarFace.#describeLine(line.pcurve, line.range[0], line.range[1], line.reversed)
        }
        // A retained interval may end anywhere on the curve, independently of the vertices.
        if (edge.transferredParameterRange || edge.workingParameterRange) {
            return null
        }
        if (curve.type === 'circle') {
            return UncrossedPlanarFace.#describeCircle(edge, curve, plane, scale, owners)
        }
        const direction = curve.type === 'line' ? resolveTransferredLineDirection(curve, scale) : null
        if (direction === null) {
            return null
        }
        const u = UncrossedPlanarFace.#dot(direction, plane.xAxis)
        const v = UncrossedPlanarFace.#dot(direction, plane.yAxis)
        const length = Math.sqrt(u * u + v * v)
        // The pcurve of a line that leaves the plane further has another parameterization.
        if (!(length > 1 - 1e-7)) {
            return null
        }
        const pcurve = {
            origin: [
                UncrossedPlanarFace.#coordinate(curve.origin, plane.origin, plane.xAxis, scale),
                UncrossedPlanarFace.#coordinate(curve.origin, plane.origin, plane.yAxis, scale)
            ],
            direction: [u / length, v / length]
        }
        return UncrossedPlanarFace.#describeLine(
            pcurve,
            UncrossedPlanarFace.#coordinate(edge.start, curve.origin, direction, scale),
            UncrossedPlanarFace.#coordinate(edge.end, curve.origin, direction, scale),
            false
        )
    }

    /**
     * Describes a line edge by the ends of its only segment.
     * @param {{origin: number[], direction: number[]}} pcurve Line in the plane.
     * @param {number} from First parameter.
     * @param {number} to Second parameter.
     * @param {boolean} reversed Whether the wire visits the second parameter first.
     * @returns {import('./types.mjs').UncrossedCurve} Description in wire direction.
     */
    static #describeLine(pcurve, from, to, reversed) {
        const start = reversed ? to : from
        const end = reversed ? from : to
        const startU = pcurve.origin[0] + start * pcurve.direction[0]
        const startV = pcurve.origin[1] + start * pcurve.direction[1]
        const endU = pcurve.origin[0] + end * pcurve.direction[0]
        const endV = pcurve.origin[1] + end * pcurve.direction[1]
        return UncrossedPlanarFace.#complete(startU, startV, endU, endV, 0, 0, 0, 0, 0)
    }

    /**
     * Describes a circle edge that lies in the plane.
     * @param {object} edge Edge occurrence.
     * @param {object} circle Circle in source units.
     * @param {object} plane Supporting plane in source units.
     * @param {number} scale Working units per source unit.
     * @param {Map<number, object[]>} owners Face incidences by edge identity.
     * @returns {import('./types.mjs').UncrossedCurve|null} Description in wire direction, or null when the proof does not cover the edge.
     */
    static #describeCircle(edge, circle, plane, scale, owners) {
        const cosine = UncrossedPlanarFace.#dot(circle.zAxis, plane.zAxis)
        const radius = circle.radius * scale
        if (!(Math.abs(cosine) > 1 - 1e-9) || !(radius > 0)) {
            return null
        }
        const centerU = UncrossedPlanarFace.#coordinate(circle.origin, plane.origin, plane.xAxis, scale)
        const centerV = UncrossedPlanarFace.#coordinate(circle.origin, plane.origin, plane.yAxis, scale)
        const fromU = UncrossedPlanarFace.#coordinate(edge.start, circle.origin, plane.xAxis, scale)
        const fromV = UncrossedPlanarFace.#coordinate(edge.start, circle.origin, plane.yAxis, scale)
        const toU = UncrossedPlanarFace.#coordinate(edge.end, circle.origin, plane.xAxis, scale)
        const toV = UncrossedPlanarFace.#coordinate(edge.end, circle.origin, plane.yAxis, scale)
        const fromFactor = radius / Math.sqrt(fromU * fromU + fromV * fromV)
        const toFactor = radius / Math.sqrt(toU * toU + toV * toV)
        const turn = cosine > 0 === (edge.curveMatchesEdgeOrientation !== false) ? 1 : -1
        let sweep = 2 * Math.PI
        if (edge.startVertexId !== edge.endVertexId) {
            sweep = turn * Math.atan2(fromU * toV - fromV * toU, fromU * toU + fromV * toV)
            if (sweep < 0) {
                sweep += 2 * Math.PI
            }
            // Transfer could have read such an interval as a full circle, or a full circle as such an interval.
            if (!(sweep > 1e-6 && sweep < 2 * Math.PI - 1e-6)) {
                return null
            }
            if (owners.get(edge.id)?.some(UncrossedPlanarFace.#dividesCircle)) {
                return null
            }
        }
        return UncrossedPlanarFace.#complete(
            centerU + fromU * fromFactor,
            centerV + fromV * fromFactor,
            centerU + toU * toFactor,
            centerV + toV * toFactor,
            centerU,
            centerV,
            radius,
            turn,
            sweep
        )
    }

    /**
     * Tests whether an incident face can insert nodes at any place of an open circle edge.
     * @param {{surface?: {type?: string}, faceBoundCount: number}} owner Face incidence of the edge.
     * @returns {boolean} Whether the face has a seam that may cross the edge, or a pcurve that refines it.
     */
    static #dividesCircle(owner) {
        const type = owner.surface?.type
        return UncrossedPlanarFace.#DIVIDING_SURFACES.has(type) || ((type === 'cylinder' || type === 'cone') && owner.faceBoundCount !== 1)
    }

    /**
     * Creates the record of a curve with its bounds.
     * @param {number} startU First coordinate of the start in wire direction.
     * @param {number} startV Second coordinate of the start.
     * @param {number} endU First coordinate of the end.
     * @param {number} endV Second coordinate of the end.
     * @param {number} centerU First coordinate of the circle center, 0 for a line.
     * @param {number} centerV Second coordinate of the circle center, 0 for a line.
     * @param {number} radius Circle radius, 0 for a line.
     * @param {number} turn 1 for a circle that turns to the left in wire direction, -1 to the right, 0 for a line.
     * @param {number} sweep Positive angle between start and end, 0 for a line.
     * @returns {import('./types.mjs').UncrossedCurve} Complete record without a following curve.
     */
    static #complete(startU, startV, endU, endV, centerU, centerV, radius, turn, sweep) {
        const curve = {
            startU,
            startV,
            endU,
            endV,
            centerU,
            centerV,
            radius,
            turn,
            sweep,
            minU: 0,
            maxU: 0,
            minV: 0,
            maxV: 0,
            next: null
        }
        curve.minU = -UncrossedPlanarFace.#reach(curve, -1, 0)
        curve.maxU = UncrossedPlanarFace.#reach(curve, 1, 0)
        curve.minV = -UncrossedPlanarFace.#reach(curve, 0, -1)
        curve.maxV = UncrossedPlanarFace.#reach(curve, 0, 1)
        return curve
    }

    /**
     * Tests that an edge polygon is far larger than the displacement of its end nodes, so that it cannot cross itself
     * and each end is joined to the correct neighbour.
     * @param {import('./types.mjs').UncrossedCurve} curve Edge curve with its following curve; receives `step`.
     * @param {number} margin Distance that covers all displacements.
     * @param {number} deflection Linear deflection in working units.
     * @param {number} angularDeflection Angular deflection in radians.
     * @returns {boolean} Whether the edge allows the proof.
     */
    static #isRegular(curve, margin, deflection, angularDeflection) {
        const length = Math.hypot(curve.endU - curve.startU, curve.endV - curve.startV)
        if (curve.radius === 0) {
            // Mesh repair also refines a wire of only two segments.
            return length > 4 * margin && !(curve.next.radius === 0 && curve.next.next === curve)
        }
        if (curve.next === curve ? curve.sweep !== 2 * Math.PI : !(length > 4 * margin)) {
            return false
        }
        // Half of the edge budget and the rounded number of at least three steps bound each step from below.
        const angle = Math.min(curve.sweep / 3, Math.sqrt(deflection / curve.radius), angularDeflection / 4)
        curve.step = 0.9 * curve.radius * angle
        return curve.step > 4 * margin
    }

    /**
     * Tests all pairs of edges whose bounds overlap.
     * @param {import('./types.mjs').UncrossedCurve[]} curves Edge curves of all wires; sorted here.
     * @param {number} margin Distance that covers all displacements.
     * @param {number} chordFactor Smallest distance of a chord from its circle center, as a fraction of the radius.
     * @returns {boolean} Whether no pair can have a crossing.
     */
    static #keepsDistance(curves, margin, chordFactor) {
        curves.sort(UncrossedPlanarFace.#compareBounds)
        for (let index = 0; index < curves.length; index += 1) {
            const first = curves[index]
            const limit = first.maxU + margin
            for (let other = index + 1; other < curves.length && curves[other].minU <= limit; other += 1) {
                const second = curves[other]
                const follows = first.next === second
                const precedes = second.next === first
                if (follows && precedes) {
                    if (!UncrossedPlanarFace.#enclosesArea(first, second, margin)) {
                        return false
                    }
                } else if (follows || precedes) {
                    const before = follows ? first : second
                    if (!UncrossedPlanarFace.#leavesVertex(before, before.next, margin, chordFactor)) {
                        return false
                    }
                } else if (
                    second.minV <= first.maxV + margin &&
                    first.minV <= second.maxV + margin &&
                    !UncrossedPlanarFace.#isApart(first, second, margin, chordFactor)
                ) {
                    return false
                }
            }
        }
        return true
    }

    /**
     * Orders curves by their lower bound.
     * @param {import('./types.mjs').UncrossedCurve} first First curve.
     * @param {import('./types.mjs').UncrossedCurve} second Second curve.
     * @returns {number} Negative when the first curve begins before the second one.
     */
    static #compareBounds(first, second) {
        return first.minU - second.minU
    }

    /**
     * Tests the only two edges of a wire. The straight line between their vertices separates them, or is one of them.
     * @param {import('./types.mjs').UncrossedCurve} first First edge.
     * @param {import('./types.mjs').UncrossedCurve} second Second edge.
     * @param {number} margin Distance that covers all displacements.
     * @returns {boolean} Whether all inner nodes keep their distance from that line, on different sides.
     */
    static #enclosesArea(first, second, margin) {
        // Two circles bulge to different sides of the line when they turn in the same direction along the wire.
        return first.turn * second.turn >= 0 && UncrossedPlanarFace.#bulges(first, margin) && UncrossedPlanarFace.#bulges(second, margin)
    }

    /**
     * Tests the distance between the inner nodes of a circle edge and the line through its ends.
     * @param {import('./types.mjs').UncrossedCurve} curve Edge curve; a line passes the test.
     * @param {number} margin Required distance.
     * @returns {boolean} Whether the nodes next to the ends, which are the nearest ones, keep the distance.
     */
    static #bulges(curve, margin) {
        return curve.radius === 0 || curve.step * Math.sin((curve.sweep - curve.step / curve.radius) / 2) > margin
    }

    /**
     * Tests two neighbours that share one vertex.
     * @param {import('./types.mjs').UncrossedCurve} before Edge that ends at the vertex.
     * @param {import('./types.mjs').UncrossedCurve} after Edge that starts at the vertex.
     * @param {number} margin Distance that covers all displacements.
     * @param {number} chordFactor Smallest distance of a chord from its circle center, as a fraction of the radius.
     * @returns {boolean} Whether the polygons cannot meet beyond the shared node.
     */
    static #leavesVertex(before, after, margin, chordFactor) {
        if (before.radius === 0 && after.radius === 0) {
            return true
        }
        // A line that ends inside the polygon of a circle leaves a corner of this convex polygon and never meets it again.
        if (before.radius === 0 && UncrossedPlanarFace.#isInside(before.startU, before.startV, after, margin, chordFactor)) {
            return true
        }
        if (after.radius === 0 && UncrossedPlanarFace.#isInside(after.endU, after.endV, before, margin, chordFactor)) {
            return true
        }
        // Seen from a point of a circle, the other nodes cover the angles between half of a step and half of the sweep.
        const firstU = before.radius === 0 ? before.startU - before.endU : before.turn * (before.endV - before.centerV)
        const firstV = before.radius === 0 ? before.startV - before.endV : before.turn * (before.centerU - before.endU)
        const secondU = after.radius === 0 ? after.endU - after.startU : after.turn * (after.centerV - after.startV)
        const secondV = after.radius === 0 ? after.endV - after.startV : after.turn * (after.startU - after.centerU)
        const firstOffset = before.radius === 0 ? 0 : before.step / (2 * before.radius)
        const secondOffset = after.radius === 0 ? 0 : after.step / (2 * after.radius)
        // Measured to the side to which the first edge turns when it is followed backwards from the vertex.
        const side = before.turn > 0 ? -1 : 1
        const angle = side * Math.atan2(firstU * secondV - firstV * secondU, firstU * secondU + firstV * secondV)
        let nearest = angle + (after.turn * side < 0 ? -after.sweep / 2 : secondOffset)
        while (nearest < firstOffset) {
            nearest += 2 * Math.PI
        }
        const furthest = nearest + (after.radius === 0 ? 0 : after.sweep / 2 - secondOffset)
        const opening = Math.min(nearest - before.sweep / 2, 2 * Math.PI + firstOffset - furthest)
        const step = Math.min(before.radius === 0 ? Infinity : before.step, after.radius === 0 ? Infinity : after.step)
        return opening > 0 && step * Math.sin(Math.min(opening, Math.PI / 2)) > margin
    }

    /**
     * Tests two edges without a common vertex whose bounds overlap.
     * @param {import('./types.mjs').UncrossedCurve} first First edge.
     * @param {import('./types.mjs').UncrossedCurve} second Second edge.
     * @param {number} margin Distance that covers all displacements.
     * @param {number} chordFactor Smallest distance of a chord from its circle center, as a fraction of the radius.
     * @returns {boolean} Whether a straight line separates the edges, or one of them lies inside a circle polygon.
     */
    static #isApart(first, second, margin, chordFactor) {
        if (UncrossedPlanarFace.#separates(first, first, second, margin) || UncrossedPlanarFace.#separates(second, first, second, margin)) {
            return true
        }
        return (
            (first.radius > 0 && UncrossedPlanarFace.#missesCircle(second, first, margin, chordFactor)) ||
            (second.radius > 0 && UncrossedPlanarFace.#missesCircle(first, second, margin, chordFactor))
        )
    }

    /**
     * Tests whether a parallel to the line through the ends of a curve separates two edges.
     * @param {import('./types.mjs').UncrossedCurve} curve One of the two edges, which gives the direction.
     * @param {import('./types.mjs').UncrossedCurve} first First edge.
     * @param {import('./types.mjs').UncrossedCurve} second Second edge.
     * @param {number} margin Required distance.
     * @returns {boolean} Whether the edges lie on different sides of such a line.
     */
    static #separates(curve, first, second, margin) {
        const deltaU = curve.endU - curve.startU
        const deltaV = curve.endV - curve.startV
        const length = Math.sqrt(deltaU * deltaU + deltaV * deltaV)
        if (!(length > margin)) {
            return false
        }
        const u = -deltaV / length
        const v = deltaU / length
        return (
            UncrossedPlanarFace.#reach(first, u, v) + UncrossedPlanarFace.#reach(second, -u, -v) < -margin ||
            UncrossedPlanarFace.#reach(first, -u, -v) + UncrossedPlanarFace.#reach(second, u, v) < -margin
        )
    }

    /**
     * Tests an edge against a complete circle.
     * @param {import('./types.mjs').UncrossedCurve} curve Line or circle edge.
     * @param {import('./types.mjs').UncrossedCurve} circle Circle edge.
     * @param {number} margin Required distance.
     * @param {number} chordFactor Smallest distance of a chord from the center, as a fraction of the radius.
     * @returns {boolean} Whether the edge lies outside the circle, or inside all of its chords.
     */
    static #missesCircle(curve, circle, margin, chordFactor) {
        if (curve.radius > 0) {
            const distance = Math.hypot(curve.centerU - circle.centerU, curve.centerV - circle.centerV)
            return distance > curve.radius + circle.radius + margin || distance + curve.radius + margin < chordFactor * circle.radius
        }
        const deltaU = curve.endU - curve.startU
        const deltaV = curve.endV - curve.startV
        const fromU = circle.centerU - curve.startU
        const fromV = circle.centerV - curve.startV
        const share = Math.max(0, Math.min(1, (fromU * deltaU + fromV * deltaV) / (deltaU * deltaU + deltaV * deltaV)))
        return (
            Math.hypot(fromU - share * deltaU, fromV - share * deltaV) > circle.radius + margin ||
            (UncrossedPlanarFace.#isInside(curve.startU, curve.startV, circle, margin, chordFactor) &&
                UncrossedPlanarFace.#isInside(curve.endU, curve.endV, circle, margin, chordFactor))
        )
    }

    /**
     * Tests whether a point lies inside every polygon of a circle edge.
     * @param {number} u First coordinate.
     * @param {number} v Second coordinate.
     * @param {import('./types.mjs').UncrossedCurve} circle Circle edge.
     * @param {number} margin Required distance.
     * @param {number} chordFactor Smallest distance of a chord from the center, as a fraction of the radius.
     * @returns {boolean} Whether the point is closer to the center than any chord.
     */
    static #isInside(u, v, circle, margin, chordFactor) {
        return Math.hypot(u - circle.centerU, v - circle.centerV) + margin < chordFactor * circle.radius
    }

    /**
     * Resolves how far a curve reaches in one direction.
     * @param {import('./types.mjs').UncrossedCurve} curve Edge curve.
     * @param {number} u First component of the unit direction.
     * @param {number} v Second component of the unit direction.
     * @returns {number} Largest projection of a curve point onto the direction.
     */
    static #reach(curve, u, v) {
        const ends = Math.max(curve.startU * u + curve.startV * v, curve.endU * u + curve.endV * v)
        if (curve.radius === 0) {
            return ends
        }
        // The circle passes its outermost point when the direction lies between start and end, followed to the left.
        const left = curve.turn > 0
        const firstU = (left ? curve.startU : curve.endU) - curve.centerU
        const firstV = (left ? curve.startV : curve.endV) - curve.centerV
        const lastU = (left ? curve.endU : curve.startU) - curve.centerU
        const lastV = (left ? curve.endV : curve.startV) - curve.centerV
        const passes =
            curve.sweep > Math.PI
                ? !(lastU * v - lastV * u > 0 && u * firstV - v * firstU > 0)
                : firstU * v - firstV * u >= 0 && u * lastV - v * lastU >= 0
        return passes ? curve.centerU * u + curve.centerV * v + curve.radius : ends
    }

    /**
     * Multiplies two directions.
     * @param {number[]} first First direction.
     * @param {number[]} second Second direction.
     * @returns {number} Scalar product.
     */
    static #dot(first, second) {
        return first[0] * second[0] + first[1] * second[1] + first[2] * second[2]
    }

    /**
     * Resolves the working coordinate of a source point along a unit direction.
     * @param {number[]} point Point in source units.
     * @param {number[]} origin Origin in source units.
     * @param {number[]} axis Unit direction.
     * @param {number} scale Working units per source unit.
     * @returns {number} Signed distance from the origin in working units.
     */
    static #coordinate(point, origin, axis, scale) {
        return ((point[0] - origin[0]) * axis[0] + (point[1] - origin[1]) * axis[1] + (point[2] - origin[2]) * axis[2]) * scale
    }
}
