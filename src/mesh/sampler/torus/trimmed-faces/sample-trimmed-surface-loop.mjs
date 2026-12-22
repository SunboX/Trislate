import { PlanarMesher } from '../../planar-mesher.mjs'
import { BoundaryRangeSplitter } from '../../bands/boundary-params-range-splitter.mjs'
import { SphericalCaps } from '../../sphere/patches/single-circle-caps.mjs'
import { TorusStoredWire } from './pcurves/stored-pcurve-wire.mjs'
import { AnalyticWireReplay } from '../../ruled-surfaces/boundaries/analytic-wire-replay.mjs'
import { RuledWireLoops } from '../../ruled-surfaces/boundaries/wire-loop-sampling.mjs'
import { BsplineSurfaceWire } from '../../ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { SphericalSeam } from '../../sphere/patches/boundaries/periodic-seams.mjs'
import { SphericalTriangles } from '../../sphere/patches/triangles.mjs'
import { BsplineRangeScale } from '../../bspline/refinement/range-scale.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { PeriodicUv } from '../../periodic/uv-coordinates.mjs'
import { DelaunayTriangles } from '../../bspline/polygons/triangle-cleanup.mjs'
import { StructuredBsplinePolygon } from '../../bspline/polygons/sample.mjs'
import { TriangleRefinement } from '../../triangulation/triangle-refinement.mjs'
import { sampleRevolutionTrimFrontier } from '../../bands/revolution-trim-frontier.mjs'
import { sampleBsplineTrimControlReplay } from '../../bspline/trim-control-replay.mjs'

import {
    sampleMixedBoundarySphericalCapPatch
} from '../../sphere/patches/index.mjs'

import { sampleTrimmedSurfaceUvGrid } from '../../bspline/trimmed-uv-grids.mjs'

/** Samples trimmed toroidal loops, rectangular patches, and boundary polygons. */
export class TrimmedTorusPatches {
    /**
     * Samples the trimmed surface loop.
     * @param {object} face Transferred face or face occurrence being processed with `bounds`, `sameSense`.
     * @param {object} surface Support surface descriptor for this operation with `sourceKind`, `radius`.
     * @param {object} settings Meshing settings for the current face or occurrence with `supportTransform`.
     * @returns {unknown} Value produced by the current trimmed surface loop.
     */
    static sampleTrimmedSurfaceLoop(face, surface, settings) {
        if (surface?.type === 'sphere') {
            const singleCircleCapSample = SphericalCaps.sampleSingleCircleCap(face, surface, settings)
            if (singleCircleCapSample.indices.length > 0) {
                return singleCircleCapSample
            }
        }

        if (surface?.type === 'bspline_surface') {
            const bsplineSample = sampleBsplineTrimControlReplay(face, surface, settings)
            if (bsplineSample.indices.length > 0 || bsplineSample.replayComplete === true) {
                return bsplineSample
            }
        }

        // A straight 3D curve trim can have a curved pcurve enclosing material on a
        // revolution. Transfer that pcurve before testing the 3D curve polygon size.
        const computedRevolutionSample = TrimmedTorusPatches.#sampleBoundaryParamsRangeRevolutionPatch(face, surface, [], settings)
        if (computedRevolutionSample.indices.length > 0) {
            return computedRevolutionSample
        }

        const bsplineWireReplay = BsplineSurfaceWire.sampleWireReplay(face.bounds[0], surface, settings)
        const loopSamples = bsplineWireReplay?.classifierLoop ?? RuledWireLoops.sampleLoop(face.bounds[0], surface, settings)
        if (loopSamples.length < 3) {
            return PlanarGeometry.createEmptySample()
        }

        const loopUvs = PeriodicUv.unwrapLoopUvs(surface, loopSamples)
        const orientedLoop = PlanarGeometry.orientLoopSamples(
            loopSamples.map((sample, index) => ({
                position: sample.position,
                uv: loopUvs[index]
            })),
            1
        )

        const revolutionBoundaryGridSample = TrimmedTorusPatches.#sampleBoundaryParamsRangeRevolutionPatch(face, surface, orientedLoop, settings)
        if (revolutionBoundaryGridSample.indices.length > 0) {
            return revolutionBoundaryGridSample
        }

        if (surface?.type === 'torus') {
            const toroidalSample = TrimmedTorusPatches.sampleRectangularPatch(face, surface, settings)
            if (toroidalSample.indices.length > 0) {
                return toroidalSample
            }
        }

        if (surface?.type === 'sphere') {
            const mixedBoundarySphereCapSample = sampleMixedBoundarySphericalCapPatch(face, surface, settings)
            if (mixedBoundarySphereCapSample.indices.length > 0) {
                return mixedBoundarySphereCapSample
            }

            const sphericalSeamSample = SphericalSeam.sampleSeamPatch(face, surface, settings)
            if (sphericalSeamSample.indices.length > 0) {
                return sphericalSeamSample
            }

            const sphericalTriangleSample = SphericalTriangles.sampleTriangularPatch(face, surface, orientedLoop, settings)
            if (sphericalTriangleSample.indices.length > 0) {
                return sphericalTriangleSample
            }
        }

        if (surface?.type === 'torus' || surface?.type === 'sphere') {
            const uvGridSample = sampleTrimmedSurfaceUvGrid(surface, face.sameSense, orientedLoop, settings)
            if (uvGridSample.indices.length > 0) {
                return uvGridSample
            }
        }

        const orientedLoopUvs = orientedLoop.map((sample) => sample.uv)
        const indices = PlanarMesher.triangulate(orientedLoopUvs.map((uv) => [uv[0], uv[1], 0])).indices
        if (indices.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        return TriangleRefinement.refineTrimmedSurfaceTriangles(surface, face.sameSense, orientedLoop, orientedLoopUvs, indices, settings)
    }

    /**
     * Samples a torus wire through stored pcurves and range-node insertion.
     * @param {object} face Face descriptor.
     * @param {object} surface Toroidal support surface.
     * @param {object} settings Meshing settings.
     * @returns {object} Sampled geometry, or an empty sample for unsupported pcurves.
     */
    static sampleRectangularPatch(face, surface, settings) {
        return TorusStoredWire.sampleStoredPcurveTorusWire(face, surface, settings) ?? PlanarGeometry.createEmptySample()
    }

    /**
     * Samples a non-canonical surface of revolution with the boundary-parameter range splitter.
     *
     * boundary parameter subdivision registers every discretized frontier U/V coordinate,
     * applies the NURBS analytical filter to both series, and inserts the retained Cartesian product.
     * This applies to the general surface class regardless of the basis-curve shape; canonical cones,
     * cylinders, spheres, and tori are described separately and keep their dedicated splitters.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Analytic surface descriptor.
     * @param {{position: number[], uv: number[]}[]} boundaryLoop Projected trim frontier.
     * @param {{linearDeflection: number, minimumCurveLength?: number, angularDeflection?: number}} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Ordered sampled patch.
     * @private
     */
    static #sampleBoundaryParamsRangeRevolutionPatch(face, surface, boundaryLoop, settings) {
        if (surface?.type !== 'surface_of_revolution' || (face?.bounds?.length ?? 0) !== 1) {
            return PlanarGeometry.createEmptySample()
        }

        if (['circle', 'bspline_curve'].includes(surface.basisCurve?.type)) {
            const replay = AnalyticWireReplay.buildWireReplay(face.bounds[0], surface, settings, face.sameSense)
            const revolvedMesh = replay && sampleRevolutionTrimFrontier(face, surface, settings, replay)
            if (revolvedMesh?.indices.length) {
                return revolvedMesh
            }
        }

        if (boundaryLoop.length < 4) {
            return PlanarGeometry.createEmptySample()
        }

        const normalizedLoop = PlanarGeometry.orientLoopSamples(BoundaryRangeSplitter.normalizeLoop(surface, boundaryLoop), 1)
        if (normalizedLoop.length !== boundaryLoop.length) {
            return PlanarGeometry.createEmptySample()
        }

        const interiorUvs = BoundaryRangeSplitter.collectInteriorUvs(surface, settings, normalizedLoop)
        if (!Array.isArray(interiorUvs) || interiorUvs.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        const boundaryUvs = normalizedLoop.map((sample) => sample.uv)
        const rangeScale = BsplineRangeScale.buildSurfaceRangeScale(surface, boundaryUvs, settings)
        const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundaryUvs, interiorUvs, {
            computedCircleSelection: true,
            ...(rangeScale
                ? {
                      geometryScale: {
                          rangeU: rangeScale.rangeU,
                          rangeV: rangeScale.rangeV,
                          deltaU: rangeScale.gridStepU,
                          deltaV: rangeScale.gridStepV
                      }
                  }
                : {})
        })
        if (triangulation.indices.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        return DelaunayTriangles.buildTrimmedSurfacePolygonSample(surface, face.sameSense, normalizedLoop, triangulation)
    }
}
