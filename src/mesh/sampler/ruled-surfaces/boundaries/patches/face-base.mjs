import { FallbackBandRings } from '../../../bands/fallback-bands.mjs'
import { RuledWireLoops } from '../edge-point-sampling.mjs'
import { Vector3 } from '../../../../../brep/placement/vector3-utils.mjs'
import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { GeometryMath } from '../../../../../brep/surfaces/analytic/vector-utils.mjs'
import { PlanarGeometry } from '../../../planar/geometry-utils.mjs'
import { sampleCylinderFaceFrontier } from '../../../cylinder/multiwire-frontier.mjs'

const TAU = 2 * Math.PI
const ANGLE_TOLERANCE = 1e-9

/** Selects and samples structured patches on ruled surfaces. */
export class RuledFaceSampling {
    /**
     * Samples a ruled face using its retained boundary and surface range.
     * @param {object} face Topological face.
     * @param {object} surface Support surface.
     * @param {object} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sampled mesh.
     */
    static sample(face, surface, settings) {
        const cylinderFrontierSample = sampleCylinderFaceFrontier(face, surface, settings)
        if (cylinderFrontierSample.indices.length > 0) {
            RuledFaceSampling.#traceRuledFacePath(face, 'ordered-cylinder-face-frontier')
            return cylinderFrontierSample
        }
        // A completed cylinder frontier owns its accepted domain, including
        // an empty triangulation. Previous rail-count/row-layout fallbacks cannot refill it.
        if (surface?.type === 'cylinder') {
            return cylinderFrontierSample
        }

        const apexFanSample = RuledFaceSampling.#sampleApexFan(face, surface, settings)
        if (apexFanSample.indices.length > 0) {
            return apexFanSample
        }

        const loop = face.bounds[0]
        const circleEdges = loop.edges.filter((edge) => edge.curveType === 'CIRCLE')
        if (circleEdges.length !== 2) {
            return PlanarGeometry.createEmptySample()
        }

        const firstCircle = AnalyticGeometry.describeCurve(circleEdges[0].curve)
        const secondCircle = AnalyticGeometry.describeCurve(circleEdges[1].curve)
        if (firstCircle?.type !== 'circle' || secondCircle?.type !== 'circle') {
            return PlanarGeometry.createEmptySample()
        }

        const firstClosed = PlanarGeometry.pointsEqual(circleEdges[0].start, circleEdges[0].end)
        const secondClosed = PlanarGeometry.pointsEqual(circleEdges[1].start, circleEdges[1].end)
        const closed = firstClosed && secondClosed
        if (!closed || surface.type === 'cone') {
            return PlanarGeometry.createEmptySample()
        }

        return FallbackBandRings.sampleClosedSurfaceBand(face, surface, settings, firstCircle, secondCircle, circleEdges[0], circleEdges[1])
    }

    /**
     * Emits the selected ruled-face candidate while diagnosing sampler dispatch.
     *
     * @param {object} face Face descriptor.
     * @param {string} path Selected sampler path.
     * @returns {void}
     * @private
     */
    static #traceRuledFacePath(face, path) {
        if (globalThis.process?.env?.TRACE_CAD_RULED_FACE_PATH !== '1') {
            return
        }
        console.error(JSON.stringify({ faceId: face?.id ?? null, path }))
    }

    /**
     * Samples a cone between its apex and one closed wire around it.
     *
     * The lines of a cone through its apex are straight. So triangles between two such lines follow the surface, whatever curves the wire
     * has, as long as it never turns back around the axis. The apex gets its own node for every two lines, because the surface has
     * another normal there on each of them.
     * @param {object} face Face with a vertex loop at the apex and one wire.
     * @param {object} surface Support surface.
     * @param {{linearDeflection: number}} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sampled mesh, without triangles for any other face.
     */
    static #sampleApexFan(face, surface, settings) {
        const apex = face.bounds.find((bound) => bound.loopType === 'vertex')?.vertex
        const wire = face.bounds.find((bound) => bound.edges?.length > 0)
        if (surface?.type !== 'cone' || face.bounds.length !== 2 || !apex || !wire || !RuledFaceSampling.#isConnected(wire)) {
            return PlanarGeometry.createEmptySample()
        }
        const isCircle = wire.edges.length === 1 && wire.edges[0].curveType === 'CIRCLE'
        const radius = Math.abs(surface.radius + Math.tan(surface.semiAngle) * AnalyticGeometry.projectToSurface(surface, apex)[1])
        if (isCircle || !(radius <= Math.max(0.1 * settings.linearDeflection, 1e-7))) {
            return PlanarGeometry.createEmptySample()
        }
        const positions = RuledWireLoops.sampleLoop(wire, surface, settings).map(({ position }) => position.slice())
        const places = positions.map((position) => AnalyticGeometry.projectToSurface(surface, position))
        const lines = RuledFaceSampling.#groupByAngle(places.map(([angle]) => angle))
        const distances = positions.map((position) => GeometryMath.vectorLength(Vector3.subtract(position, apex)))
        const direction = face.sameSense === false ? -1 : 1
        /**
         * Reads the direction of the face.
         * @param {number[]} place Surface parameters.
         * @returns {number[]} Unit normal.
         */
        const readNormal = (place) => Vector3.scale(AnalyticGeometry.evaluateSurface(surface, place).normal, direction)
        const normals = places.map(readNormal)
        const indices = []
        for (const [index, line] of lines.entries()) {
            const next = lines[(index + 1) % lines.length]
            // The wire can run along a line. Its node closest to the apex belongs to the triangles on both sides, the others to one side.
            const near = line.nodes.slice(RuledFaceSampling.#findClosest(line.nodes, distances))
            const far = next.nodes.slice(0, RuledFaceSampling.#findClosest(next.nodes, distances) + 1).toReversed()
            const normal = readNormal([places[near[0]][0] + 0.5 * line.step, places[near[0]][1]])
            const triangles = [positions.length, near[0], far[0]]
            let [left, right] = [1, 1]
            while (left < near.length || right < far.length) {
                const isLeft = right === far.length || (left < near.length && distances[near[left]] <= distances[far[right]])
                triangles.push(near[left - 1], isLeft ? near[left] : far[right], far[right - 1])
                left += isLeft ? 1 : 0
                right += isLeft ? 0 : 1
            }
            const [side, other] = [near[0], far[0]].map((node) => Vector3.subtract(positions[node], apex))
            const isAhead = Vector3.dot(Vector3.cross(side, other), normal) > 0
            for (let corner = 0; corner < triangles.length; corner += 3) {
                const [first, second, third] = triangles.slice(corner, corner + 3)
                indices.push(first, ...(isAhead ? [second, third] : [third, second]))
            }
            positions.push(apex.slice())
            normals.push(normal)
        }
        return { positions, normals, indices }
    }

    /**
     * Groups the nodes of a wire that lie on the same line of a cone.
     * @param {number[]} angles Angle around the axis for every node, in any period.
     * @returns {{nodes: number[], step: number}[]} Node indexes on every line with the angle to the next line. The list is empty when the
     *     wire turns back or does not run around the axis.
     */
    static #groupByAngle(angles) {
        const steps = angles.map((angle, index) => {
            const step = angles[(index + 1) % angles.length] - angle
            return step - Math.round(step / TAU) * TAU
        })
        const turn = Math.sign(Math.round(steps.reduce((sum, step) => sum + step, 0) / TAU))
        if (turn === 0 || steps.some((step) => step * turn < -ANGLE_TOLERANCE)) {
            return []
        }
        const lines = []
        // The first line starts behind a side that leads to another line.
        const start = steps.findIndex((step) => Math.abs(step) > ANGLE_TOLERANCE) + 1
        let nodes = []
        for (let offset = 0; offset < angles.length; offset += 1) {
            const index = (start + offset) % angles.length
            nodes.push(index)
            if (Math.abs(steps[index]) > ANGLE_TOLERANCE) {
                lines.push({ nodes, step: steps[index] })
                nodes = []
            }
        }
        return lines
    }

    /**
     * Finds the node closest to the apex.
     * @param {number[]} nodes Node indexes on one line.
     * @param {number[]} distances Distance from the apex for every node.
     * @returns {number} Its place in the list.
     */
    static #findClosest(nodes, distances) {
        return nodes.reduce((closest, node, place) => (distances[node] < distances[nodes[closest]] ? place : closest), 0)
    }

    /**
     * Tests whether every edge of a wire starts where the previous one ends.
     * @param {{edges: {start: number[], end: number[]}[]}} wire Face bound with its edges in traversal order.
     * @returns {boolean} Whether the wire has no gap.
     */
    static #isConnected({ edges }) {
        return edges.every((edge, index) => PlanarGeometry.pointsEqual(edge.end, edges[(index + 1) % edges.length].start))
    }
}
