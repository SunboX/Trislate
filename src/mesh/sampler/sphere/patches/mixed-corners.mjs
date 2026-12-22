import { SphericalWireHealing } from './wire-healing.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { AnalyticCurveTessellation } from '../../ruled-surfaces/boundaries/analytic-curve-tessellation.mjs'
import { SphericalCircleProjection } from './boundaries/projected-circle-pcurves.mjs'
import { SphericalProjectionContext } from './boundaries/projection-context.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'

/** Applies spherical mixed corner samples and mesh connectivity. */
export class SphericalMixedCorners {
    /**
     * Rebuilds one spherical-triangle trim loop from arc-aware circular edge samples.
     *
     * The generic circle sampler uses a face-agnostic fixed segment bucket that over-samples very small
     * spherical corner caps. The mesher tracks the actual trim sweep and projected-pcurve
     * deflection on sphere-only triangular faces, so short arcs retain only their required points while
     * quarter-sphere corners still keep their denser frontier.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Spherical surface descriptor.
     * @param {{angularDeflection: number}} settings Meshing settings.
     * @returns {{position: number[], uv: number[]}[]} Oriented spherical trim loop.
     * @internal
     */
    static sampleTriangularBoundaryLoop(face, surface, settings) {
        const edges = face?.bounds?.[0]?.edges ?? []
        if (face?.bounds?.length !== 1 || edges.length < 2 || edges.some((edge) => edge.curveType !== 'CIRCLE')) {
            return []
        }

        const projectionSettings = { ...settings, sphericalProjectionContext: { endpoints: [], evaluators: new WeakMap() } }
        const chains = []
        // STEP transfer generates pcurves in the translated wire's traversal order.
        // Pcurve construction's endpoint cache affects subsequent periodic projections.
        const projectionOrder = edges.map((unused, index) => index)
        if ((face.sameSense !== false) !== (face.bounds[0].sameSense !== false)) {
            projectionOrder.reverse()
        }
        for (const edgeIndex of projectionOrder) {
            const edge = edges[edgeIndex]
            const circle = AnalyticGeometry.describeCurve(edge.curve)
            if (circle?.type !== 'circle') {
                return []
            }

            const edgeSamples =
                surface?.type === 'sphere'
                    ? SphericalCircleProjection.sampleProjectedCircleEdgeSamples(edge, circle, surface, projectionSettings)
                    : AnalyticCurveTessellation.sampleCircleWithCount(
                          circle,
                          edge.start,
                          SphericalMixedCorners.#resolveTriangularCircleSegmentCount(edge, circle, settings, surface),
                          false,
                          edge.end
                      ).map((position) => ({ position, uv: AnalyticGeometry.projectToSurface(surface, position) }))
            chains[edgeIndex] = edgeSamples
        }
        // Topology repair visits the wire on the forward face. Its traversal determines
        // the sequence of whole-pcurve translations; opposite translations still
        // leave observable rounding in the stored B-spline poles.
        const forwardChains = (face.sameSense !== false) !== (face.bounds[0].sameSense !== false)
            ? chains.toReversed().map((chain) => chain.toReversed())
            : chains
        SphericalProjectionContext.alignSphericalPcurveWire(forwardChains, surface, settings)
        const healedChains = SphericalWireHealing.healWire(chains, face, surface, settings)
        const samples = []
        for (const edgeSamples of healedChains) {
            for (let pointIndex = 0; pointIndex < edgeSamples.length; pointIndex += 1) {
                const sample = edgeSamples[pointIndex]
                if (
                    samples.length > 0 &&
                    PlanarGeometry.pointsEqual(samples.at(-1).position, sample.position) &&
                    !SphericalMixedCorners.#shouldPreserveAdjacentSphericalSingularUvBranches(surface, samples.at(-1), sample, settings)
                ) {
                    continue
                }
                samples.push(sample)
            }
        }

        if (
            samples.length > 1 &&
            PlanarGeometry.pointsEqual(samples[0].position, samples.at(-1).position) &&
            !SphericalMixedCorners.#shouldPreserveAdjacentSphericalSingularUvBranches(surface, samples.at(-1), samples[0], settings)
        ) {
            samples.pop()
        }
        const boundary = PlanarGeometry.orientLoopSamples(samples, 1)
        boundary.projectedChains = chains
        boundary.retainedPhysicalChains = healedChains
        boundary.computedFrontierChains = healedChains.computedFrontierChains
        boundary.computedRangeUvs = healedChains.flatMap((chain) => chain.map((sample) => sample.uv.slice()))
        return boundary
    }

    /**
     * Resolves the ordered segment count for one spherical triangle trim arc.
     *
     * @param {object} edge Circular trim edge.
     * @param {{radius: number}} circle Circle descriptor.
     * @param {{angularDeflection: number}} settings Meshing settings.
     * @param {object|null} [surface=null] Spherical support surface descriptor.
     * @returns {number} Arc segment count.
     * @private
     */
    static #resolveTriangularCircleSegmentCount(edge, circle, settings, surface = null) {
        const arcAngle = Math.abs(CircularRailSampling.estimateArcAngle(edge, circle))
        const baseCount = CircularRailSampling.resolveCurveLevelCircleSegmentCount(circle.radius, arcAngle, settings)
        if (edge?.sourceKind !== 'curve_bounded_surface' || surface?.type !== 'sphere') {
            return baseCount
        }

        return Math.max(baseCount, SphericalMixedCorners.#resolveProjectedSphericalCircleSegmentCount(edge, circle, surface, settings, baseCount))
    }

    /**
     * Reports whether adjacent pcurves reach one spherical pole through distinct UV branches.
     *
     * The solver inserts a degenerate-on-surface boundary segment between those branches. Ordinary shared
     * edge endpoints continue to collapse to the first vertex inserted into the face data structure.
     *
     * @param {object} surface Spherical support surface.
     * @param {{position: number[], uv: number[]}} first First endpoint sample.
     * @param {{position: number[], uv: number[]}} second Second endpoint sample.
     * @param {{modelPrecision?: number}} settings Meshing settings.
     * @returns {boolean} Whether both UV representatives must remain in the boundary.
     * @private
     */
    static #shouldPreserveAdjacentSphericalSingularUvBranches(surface, first, second, settings) {
        return SphericalWireHealing.shouldInsertDegeneratedEdge(surface, first, second, settings)
    }

    /**
     * Resolves the projected-pcurve boundary count for a curve-bounded spherical arc.
     *
     * Curve-bounded surface triangles do not arrive with stored topological pcurves. The solver starts
     * from the 3D circular arc split, then applies the curve-on-surface midpoint deflection test on the
     * projected spherical pcurve. Counting the retained parameters from that generic split keeps both
     * the point budget and non-uniform boundary distribution aligned with the solver.
     *
     * @param {object} edge Circular trim edge.
     * @param {object} circle Circle descriptor.
     * @param {object} surface Spherical surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number, minimumCurveLength?: number}} settings Meshing settings.
     * @param {number} baseCount Angular fallback segment count.
     * @returns {number} Segment count for the projected spherical boundary.
     * @private
     */
    static #resolveProjectedSphericalCircleSegmentCount(edge, circle, surface, settings, baseCount) {
        return Math.max(baseCount, SphericalCircleProjection.resolveProjectedCircleParameters(edge, circle, surface, settings).length - 1)
    }
}
