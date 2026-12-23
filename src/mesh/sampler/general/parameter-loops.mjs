import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { Vector3 } from '../../../brep/placement/vector3-utils.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { sampleTransferredPlanarWire } from '../planar/transferred-wire.mjs'
import { BsplineSurfaceWire } from '../ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { RuledEdgeSampling } from '../ruled-surfaces/boundaries/edge-point-sampling.mjs'

/** Reads the wires of a face and unrolls them into the parameter plane of its surface. */
export class ParameterLoops {
    /**
     * Reads every wire from its shared edge polygons, so that the face fits its neighbors.
     * @param {object} face Face topology.
     * @param {object} surface Support surface.
     * @param {import('./surface-chart.mjs').SurfaceChart} chart Parameter plane of the surface.
     * @param {{faceChordTolerance: number}} settings Meshing settings with the deflection of the face in document units.
     * @returns {import('./types.mjs').ParameterLoop[]|null} Loops with the material on their left, or null when a wire is open or
     *     has no usable polygon.
     */
    static resolve(face, surface, chart, settings) {
        const loops = []
        for (const bound of face.bounds) {
            // A single point bounds no area. The pole on which it lies closes the face.
            if (bound.loopType === 'vertex') {
                continue
            }
            if (!ParameterLoops.#isClosed(bound, settings.faceChordTolerance)) {
                return null
            }
            const samples = ParameterLoops.#sampleWire(bound, surface, chart, settings)
            const loop = samples.length >= 3 ? ParameterLoops.#unroll(samples, chart) : null
            if (!loop || !ParameterLoops.#followsSurface(loop, chart, settings.faceChordTolerance)) {
                return null
            }
            // A bound runs with the material on its left when seen against the face normal. The parameter
            // plane is seen against the surface normal.
            const materialOnLeft = (bound.sameSense !== false) === (face.sameSense !== false)
            loops.push(materialOnLeft ? loop : ParameterLoops.reverse(loop))
        }
        return loops
    }

    /**
     * Turns the direction of a loop around.
     * @param {import('./types.mjs').ParameterLoop} loop Unrolled wire.
     * @returns {import('./types.mjs').ParameterLoop} New loop with the same nodes in the opposite order.
     */
    static reverse(loop) {
        return { nodes: loop.nodes.toReversed(), turns: loop.turns.map((turn) => -turn) }
    }

    /**
     * Tests whether each edge of a wire starts where the previous one ends.
     * @param {{edges: {start: number[], end: number[]}[]}} bound Face bound with its edges in traversal order.
     * @param {number} tolerance Largest gap in document units that stays invisible.
     * @returns {boolean} Whether the wire has edges and no gap.
     */
    static #isClosed(bound, tolerance) {
        return (
            bound.edges.length > 0 &&
            bound.edges.every((edge, index) => {
                const { start } = bound.edges[(index + 1) % bound.edges.length]
                return Math.hypot(...edge.end.map((value, axis) => value - start[axis])) <= tolerance
            })
        )
    }

    /**
     * Joins the shared polygons of all edges of a wire.
     * @param {object} bound Face bound with its edges in traversal order.
     * @param {object} surface Support surface.
     * @param {object} settings Meshing settings.
     * @returns {number[][]} Positions in the direction of the wire without the repeated end of each edge.
     */
    static samplePolygon(bound, surface, settings) {
        const positions = []
        for (const edge of bound.edges) {
            const polygon = RuledEdgeSampling.sampleEdgePoints(edge, surface, settings)
            for (const position of ParameterLoops.#runsBackward(polygon, edge) ? polygon.toReversed() : polygon) {
                if (positions.length === 0 || !PlanarGeometry.pointsEqual(positions.at(-1), position)) {
                    positions.push(position)
                }
            }
        }
        while (positions.length > 1 && PlanarGeometry.pointsEqual(positions[0], positions.at(-1))) {
            positions.pop()
        }
        return positions
    }

    /**
     * Samples a wire in its own direction.
     * @param {object} bound Closed face bound.
     * @param {object} surface Support surface.
     * @param {import('./surface-chart.mjs').SurfaceChart} chart Parameter plane of the surface.
     * @param {object} settings Meshing settings.
     * @returns {{position: number[], uv: number[]}[]} Nodes without the repeated end.
     */
    static #sampleWire(bound, surface, chart, settings) {
        const positions = ParameterLoops.samplePolygon(bound, surface, settings)
        // The stored parameter curves give more exact parameters than a projection of the nodes.
        const samples =
            sampleTransferredPlanarWire(bound, surface, settings) ??
            BsplineSurfaceWire.sampleWireReplay(bound, surface, settings)?.classifierLoop
        if (samples?.length >= 3 && positions.length >= 3) {
            return ParameterLoops.#runsAlong(samples, positions) ? samples : samples.toReversed()
        }
        return positions.map((position) => ({ position, uv: chart.project(position) }))
    }

    /**
     * Compares the direction of two polygons of the same wire. Stored parameter curves follow the direction of the forward face.
     * @param {{position: number[]}[]} samples Closed polygon to test.
     * @param {number[][]} positions Closed polygon in the direction of the wire.
     * @returns {boolean} Whether both run in the same direction.
     */
    static #runsAlong(samples, positions) {
        const [first, second, third] = [0, 1, 2].map((part) => {
            const target = positions[Math.floor((part * positions.length) / 3)]
            const distances = samples.map(({ position }) => Math.hypot(...position.map((value, axis) => value - target[axis])))
            return distances.indexOf(Math.min(...distances))
        })
        const { length } = samples
        return (second - first + length) % length <= (third - first + length) % length
    }

    /**
     * Tests whether the polygon of a closed edge runs against the edge. Such an edge starts and ends at one vertex, and some
     * polygons of closed curves keep the direction of the curve.
     * @param {number[][]} polygon Sampled edge points.
     * @param {object} edge Edge occurrence with its curve.
     * @returns {boolean} Whether the polygon has to be reversed.
     */
    static #runsBackward(polygon, edge) {
        if (polygon.length < 3 || !PlanarGeometry.pointsEqual(polygon[0], polygon.at(-1))) {
            return false
        }
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        // The curve can have a corner at the vertex, so the middle of the polygon is compared.
        const middle = polygon[polygon.length >> 1]
        const chord = Vector3.subtract(polygon[(polygon.length >> 1) + 1], middle)
        const tangent = CurveGeometry.evaluateTangent(curve, CurveGeometry.findClosestParameter(curve, middle))
        return Vector3.dot(tangent, chord) > 0 === (edge.curveMatchesEdgeOrientation === false)
    }

    /**
     * Removes the period jumps between the nodes of a wire.
     * @param {{position: number[], uv: number[]}[]} samples Wire samples without the repeated end.
     * @param {import('./surface-chart.mjs').SurfaceChart} chart Parameter plane of the surface.
     * @returns {import('./types.mjs').ParameterLoop|null} Unrolled loop, or null when all nodes lie on a pole.
     */
    static #unroll(samples, chart) {
        const poles = samples.map(({ position }) => chart.poleAt(position))
        const start = poles.indexOf(null)
        if (start < 0) {
            return null
        }
        const first = { position: samples[start].position, uv: samples[start].uv.slice() }
        const nodes = [first]
        let departure = -1
        for (let step = 1; step <= samples.length; step += 1) {
            const index = (start + step) % samples.length
            const { position, uv } = samples[index]
            const previous = nodes.at(-1)
            const pole = poles[index]
            if (pole) {
                // The parameter along a collapsed line is free. The wire arrives with that of its previous node.
                if (!previous.pole) {
                    nodes.push({ position: pole.position, uv: ParameterLoops.#onPole(previous.uv, pole), pole: true })
                }
                continue
            }
            const next = { position, uv: ParameterLoops.#continue(previous, { position, uv }, chart) }
            if (previous.pole) {
                // It leaves with the parameter of its next node.
                departure = nodes.length
                nodes.push({
                    position: previous.position,
                    uv: ParameterLoops.#onPole(next.uv, poles[(index + samples.length - 1) % samples.length]),
                    pole: true
                })
            }
            nodes.push(next)
        }

        const end = nodes.pop()
        const turns = chart.periods.map((period, axis) => (period ? Math.round((end.uv[axis] - first.uv[axis]) / period) : 0))
        if (departure > 0 && turns.some(Boolean)) {
            // A wire through a pole does not run around it. The collapsed line takes the way in the other direction.
            for (const node of nodes.slice(departure)) {
                node.uv = node.uv.map((value, axis) => value - turns[axis] * (chart.periods[axis] ?? 0))
            }
            return { nodes, turns: [0, 0] }
        }
        return { nodes, turns }
    }

    /**
     * Tests whether the sides of a loop run along the wire on the surface as well. When a surface comes close to itself, a node can
     * get the parameters of the wrong part.
     * @param {import('./types.mjs').ParameterLoop} loop Unrolled wire.
     * @param {import('./surface-chart.mjs').SurfaceChart} chart Parameter plane of the surface.
     * @param {number} tolerance Deflection of the face in document units.
     * @returns {boolean} Whether the surface point halfway along each side is no farther from the chord than the length of the chord.
     */
    static #followsSurface({ nodes, turns }, chart, tolerance) {
        return nodes.every((node, index) => {
            const next = nodes[(index + 1) % nodes.length]
            const isLast = index === nodes.length - 1
            const uv = isLast ? next.uv.map((value, axis) => value + turns[axis] * (chart.periods[axis] ?? 0)) : next.uv
            const length = Math.hypot(...next.position.map((value, axis) => value - node.position[axis]))
            return ParameterLoops.#chordGap(node, next.position, uv, chart) <= length + 2 * tolerance
        })
    }

    /**
     * Moves parameters onto a collapsed line.
     * @param {number[]} uv Parameters of a neighboring node.
     * @param {import('./types.mjs').SurfacePole} pole Collapsed line.
     * @returns {number[]} Parameters on the line.
     */
    static #onPole(uv, pole) {
        return uv.map((value, axis) => (axis === pole.axis ? pole.value : value))
    }

    /**
     * Finds the period of a node in which the wire continues. A long step can be shorter in space when it takes the other way
     * around the surface, so the surface point halfway decides.
     * @param {import('./types.mjs').ChartNode} previous Previous node of the wire.
     * @param {{position: number[], uv: number[]}} sample Next sample in any period.
     * @param {import('./surface-chart.mjs').SurfaceChart} chart Parameter plane of the surface.
     * @returns {number[]} Parameters next to those of the previous node.
     */
    static #continue(previous, sample, chart) {
        let uv = chart.continueFrom(sample.uv, previous.uv)
        for (const [axis, period] of chart.periods.entries()) {
            const step = uv[axis] - previous.uv[axis]
            if (!period || previous.pole || Math.abs(step) <= period / 4) {
                continue
            }
            const other = uv.slice()
            other[axis] -= Math.sign(step) * period
            if (
                ParameterLoops.#chordGap(previous, sample.position, other, chart) <
                ParameterLoops.#chordGap(previous, sample.position, uv, chart)
            ) {
                uv = other
            }
        }
        return uv
    }

    /**
     * Measures how far the surface is from the middle of a chord.
     * @param {import('./types.mjs').ChartNode} previous Start of the chord.
     * @param {number[]} position End of the chord.
     * @param {number[]} uv Assumed parameters of the end.
     * @param {import('./surface-chart.mjs').SurfaceChart} chart Parameter plane of the surface.
     * @returns {number} Distance in document units.
     */
    static #chordGap(previous, position, uv, chart) {
        const middle = chart.evaluate(uv.map((value, axis) => 0.5 * (value + previous.uv[axis]))).position
        return Math.hypot(...middle.map((value, axis) => value - 0.5 * (position[axis] + previous.position[axis])))
    }
}
