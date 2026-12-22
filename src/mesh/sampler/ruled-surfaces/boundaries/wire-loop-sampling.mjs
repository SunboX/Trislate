import { BsplineSurfaceWire } from './bspline-surface-wire.mjs'
import { RuledBoundarySampling } from './loop-and-edge-sampling.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { RuledEdgeSampling } from './edge-point-sampling.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { sampleTransferredPlanarWire } from '../../planar/transferred-wire.mjs'

/** Samples wire loops on ruled support, including toroidal boundaries. */
export class RuledWireLoops {
    /**
     * Samples a transferred wire or its retained edge chains in boundary traversal order.
     * @param {object} bound Source face bound.
     * @param {object} surface Supporting surface.
     * @param {object} settings Meshing and owner context.
     * @returns {object[]} Samples carrying 3D positions and surface parameters.
     */
    static sampleLoop(bound, surface, settings) {
        const transferredWire = sampleTransferredPlanarWire(bound, surface, settings)
        if (transferredWire) {
            return transferredWire
        }
        const bsplineWireReplay = BsplineSurfaceWire.sampleWireReplay(bound, surface, settings)
        if (bsplineWireReplay) {
            return bsplineWireReplay.classifierLoop
        }

        return RuledBoundarySampling.sampleLoopPoints(bound, surface, settings).map((point) => ({
            position: point,
            uv: AnalyticGeometry.projectToSurface(surface, point)
        }))
    }

    /**
     * Samples a toroidal wire from its transferred edge polygons in topological traversal order.
     *
     * @param {object} bound Face bound descriptor.
     * @param {object} surface Toroidal surface descriptor.
     * @param {object} settings Meshing settings.
     * @returns {number[][]} Loop points in world space.
     * @internal
     */
    static sampleToroidalLoopPoints(bound, surface, settings) {
        // Edge discretization creates one polygon for the transferred circular interval. Every
        // torus owner consumes that same oriented polygon; choosing its complementary diametric
        // half from projected area can reverse wire validation's periodic direction during seam healing.
        const samples = []
        for (const edge of bound?.edges ?? []) {
            for (const point of RuledEdgeSampling.sampleEdgePoints(edge, surface, settings)) {
                if (samples.length === 0 || !PlanarGeometry.pointsEqual(samples.at(-1), point)) {
                    samples.push(point)
                }
            }
        }
        if (samples.length > 1 && PlanarGeometry.pointsEqual(samples[0], samples.at(-1))) {
            samples.pop()
        }
        return samples
    }

    /**
     * Accumulates edge polygons in boundary order with shared endpoints retained once.
     * @param {object[]} boundEdges Ordered boundary edges.
     * @param {object|null} surface Supporting surface descriptor.
     * @param {object} settings Meshing and owner context.
     * @returns {number[][]} Boundary points with consecutive shared endpoints merged.
     */
    static sampleBoundaryEdgeLoopPoints(boundEdges, surface, settings) {
        const samples = []
        for (const edge of boundEdges) {
            const points = RuledEdgeSampling.sampleEdgePoints(edge, surface, settings)
            for (const point of points) {
                if (samples.length > 0 && PlanarGeometry.pointsEqual(samples[samples.length - 1], point)) {
                    continue
                }
                samples.push(point)
            }
        }

        if (samples.length > 1 && PlanarGeometry.pointsEqual(samples[0], samples[samples.length - 1])) {
            samples.pop()
        }

        return samples
    }
}
