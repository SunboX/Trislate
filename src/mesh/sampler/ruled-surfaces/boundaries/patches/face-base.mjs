import { FallbackBandRings } from '../../../bands/fallback-band-rings-and-counts.mjs'
import { RuledWireLoops } from '../wire-loop-sampling.mjs'
import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { PlanarGeometry } from '../../../planar/geometry-utils.mjs'
import { TriangleRefinement } from '../../../triangulation/triangle-refinement.mjs'
import { sampleCylinderFaceFrontier } from '../../../cylinder/face-frontier.mjs'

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

        const apexRailConeSample = RuledFaceSampling.#sampleVertexLoopClosedRailConicalFan(face, surface, settings)
        if (apexRailConeSample.indices.length > 0) {
            return apexRailConeSample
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
     * Samples a conical face bounded by an apex `VERTEX_LOOP` and one closed arbitrary rail loop.
     *
     * The mesher treats the vertex loop as the singular cone apex instead of triangulating the rail loop as a
     * flat classifier polygon. For non-circular rails the exact cone generators are straight segments
     * from the apex to the sampled trim rail, so a fan preserves the conical surface without inventing
     * fixture-specific rail templates.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Conical surface descriptor.
     * @param {{linearDeflection: number}} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sampled cone patch.
     * @private
     */
    static #sampleVertexLoopClosedRailConicalFan(face, surface, settings) {
        if (surface?.type !== 'cone' || (face?.bounds?.length ?? 0) !== 2) {
            return PlanarGeometry.createEmptySample()
        }

        const apexBound = face.bounds.find((bound) => bound?.loopType === 'vertex' && Array.isArray(bound.vertex))
        const railBound = face.bounds.find((bound) => (bound?.edges?.length ?? 0) > 0)
        if (!apexBound || !railBound || !RuledFaceSampling.#isTopologicallyClosedRailBound(railBound)) {
            return PlanarGeometry.createEmptySample()
        }

        if (
            railBound.edges.length === 1 &&
            railBound.edges[0]?.curveType === 'CIRCLE' &&
            PlanarGeometry.pointsEqual(railBound.edges[0].start, railBound.edges[0].end)
        ) {
            return PlanarGeometry.createEmptySample()
        }

        const apexUv = AnalyticGeometry.projectToSurface(surface, apexBound.vertex)
        const apexRadius = Math.abs((Number(surface.radius) || 0) + Math.tan(Number(surface.semiAngle) || 0) * apexUv[1])
        const apexTolerance = Math.max((Number(settings?.linearDeflection) || 0) * 0.1, 1e-7)
        if (!Number.isFinite(apexRadius) || apexRadius > apexTolerance) {
            return PlanarGeometry.createEmptySample()
        }

        const railLoop = RuledWireLoops.sampleLoop(railBound, surface, settings)
        if (railLoop.length < 3) {
            return PlanarGeometry.createEmptySample()
        }

        const positions = [apexBound.vertex.slice(), ...railLoop.map((sample) => sample.position.slice())]
        const normals = positions.map((position, index) => {
            const reference = index === 0 ? railLoop[0].position : position
            const normal = AnalyticGeometry.evaluateSurface(surface, AnalyticGeometry.projectToSurface(surface, reference)).normal
            return face.sameSense ? normal : normal.map((value) => -value)
        })
        const indices = []
        for (let index = 0; index < railLoop.length; index += 1) {
            const first = index + 1
            const second = ((index + 1) % railLoop.length) + 1
            indices.push(0, first, second)
        }

        return {
            positions,
            normals,
            indices: TriangleRefinement.orientStripTrianglesLocally(indices, positions, normals)
        }
    }

    /**
     * Reports whether a rail bound's ordered edge endpoints form a closed topological loop.
     *
     * @param {object} bound Face bound descriptor.
     * @returns {boolean} `true` when consecutive edge endpoints close back to the first edge start.
     * @private
     */
    static #isTopologicallyClosedRailBound(bound) {
        const edges = bound?.edges ?? []
        if (edges.length === 0) {
            return false
        }

        for (let index = 0; index < edges.length; index += 1) {
            const current = edges[index]
            const next = edges[(index + 1) % edges.length]
            if (!PlanarGeometry.pointsEqual(current?.end, next?.start)) {
                return false
            }
        }

        return true
    }
}
