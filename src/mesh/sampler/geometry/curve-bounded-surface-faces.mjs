import { CompositeWireVertices } from '../../../brep/topology/wires/composite-wire-vertices.mjs'
import { PlanarDelaunay } from '../planar/holed-delaunay.mjs'
import { AnalyticWireReplay } from '../ruled-surfaces/boundaries/analytic-wire-replay.mjs'
import { RuledWireLoops } from '../ruled-surfaces/boundaries/wire-loop-sampling.mjs'
import { ConeRangeSplitter } from '../bands/conical/range-splitter.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { PlanarLoopTriangulation } from '../planar/loops/loop-triangulation.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { PeriodicUv } from '../periodic/uv-coordinates.mjs'
import { TriangleRefinement } from '../triangulation/triangle-refinement.mjs'
import { sampleConicalTrimFrontier } from '../bands/conical/trim-frontier.mjs'
import { sampleCylinderMultiwireFrontier } from '../cylinder/multiwire-frontier.mjs'

/** Samples and triangulates trimmed parametric surfaces. */
export class BoundedSurfaceSampling {
    /**
     * Samples STEP `CURVE_BOUNDED_SURFACE` faces using only their boundary curves.
     *
     * Geometric-set curve-bounded surfaces do not carry B-Rep edge sharing or stored pcurves. For
     * singly-periodic analytic supports, the mesher projects the boundary curves into the support UV domain
     * and runs the constrained classifier without interior surface nodes. This keeps boundary
     * sampling independent of the shared-edge data required for ruled strips.
     *
     * @param {object} face Face descriptor.
     * @param {object|null} surface Analytic surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sampled face geometry.
     */
    static sampleCurveBoundedSurfaceFace(face, surface, settings) {
        if (face?.sourceKind !== 'curve_bounded_surface' || !BoundedSurfaceSampling.#canSampleCurveBoundedSurfaceWithBoundaryLoops(surface)) {
            return PlanarGeometry.createEmptySample()
        }
        CompositeWireVertices.restoreWorkingVertices(face, Number(settings.lengthUnitScale) || 1)

        if (surface.type === 'cylinder') {
            // STEP transfer builds an ordinary topological face for this surface too.
            // Shape traversal's physical polygons, rather than a reconstructed classifier
            // loop, determine node allocation, link identities and triangle history.
            return sampleCylinderMultiwireFrontier(face, surface, settings) ?? PlanarGeometry.createEmptySample()
        }
        if (surface.type === 'cone' && face.bounds.length === 1) {
            const wire = AnalyticWireReplay.buildWireReplay(face.bounds[0], surface, settings, face.sameSense)
            if (!wire) {
                return PlanarGeometry.createEmptySample()
            }
            // Wire orientation correction reverses a bounded outer wire before
            // Mesh repair joins its endpoint arrays. Fixing only final triangle
            // winding preserves the wrong shared UV owner and range-splitter metric.
            const repairedFace = PlanarGeometry.signedArea2D(wire.classifierLoop.map((sample) => sample.uv)) < 0
                ? { ...face, bounds: [{ ...face.bounds[0], sameSense: face.bounds[0].sameSense === false }] }
                : face
            return sampleConicalTrimFrontier(repairedFace, surface, settings)
        }

        const loops = (face.bounds ?? []).map((bound) => BoundedSurfaceSampling.#sampleCurveBoundedLoop(bound, surface, settings))
        if (loops.length === 0 || loops.some((loop) => loop.length < 3)) {
            return PlanarGeometry.createEmptySample()
        }

        const outerIndex = Math.max(
            (face.bounds ?? []).findIndex((bound) => bound?.type === 'outer'),
            0
        )
        const outerLoop = PlanarGeometry.orientLoopSamples(loops[outerIndex], 1)
        const referenceU = BoundedSurfaceSampling.#averageLoopU(outerLoop)
        const innerLoops = loops
            .filter((_, index) => index !== outerIndex)
            .map((loop) => PlanarGeometry.orientLoopSamples(BoundedSurfaceSampling.#alignPeriodicLoopU(surface, loop, referenceU), -1))
        const triangulation = BoundedSurfaceSampling.#triangulateCurveBoundedLoops(outerLoop, innerLoops, surface, settings)
        if (triangulation.positions.length === 0 || triangulation.indices.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        const normals = triangulation.positions.map((position) => AnalyticGeometry.evaluateSurface(surface, AnalyticGeometry.projectToSurface(surface, position)).normal)
        return {
            positions: triangulation.positions,
            normals,
            indices: TriangleRefinement.orientStripTrianglesLocally(triangulation.indices, triangulation.positions, normals)
        }
    }

    /**
     * Triangulates curve-bounded classifier loops with a method chosen for their domain shape.
     *
     * @param {{position: number[], uv: number[]}[]} outerLoop Counter-clockwise outer loop.
     * @param {Array<{position: number[], uv: number[]}[]>} innerLoops Clockwise inner loops.
     * @param {object} surface Analytic support surface.
     * @param {{lengthUnitScale?: number}} settings Meshing settings.
     * @returns {{positions: number[][], indices: number[]}} Triangulated classifier domain.
     * @private
     */
    static #triangulateCurveBoundedLoops(outerLoop, innerLoops, surface, settings) {
        if (innerLoops.length > 0 && surface?.type === 'cone') {
            const geometryScale = ConeRangeSplitter.resolveOpenConicalBandGeometryScale(
                surface,
                settings,
                [...outerLoop, ...innerLoops.flat()].map((sample) => sample.uv)
            )
            return PlanarDelaunay.triangulateWithHoles(outerLoop, innerLoops, { geometryScale, replayBoundaryFrontier: true })
        }

        const scaledOuterLoop = BoundedSurfaceSampling.#scaleCurveBoundedTriangulationLoopUvs(outerLoop, surface, settings)
        const scaledInnerLoops = innerLoops.map((loop) => BoundedSurfaceSampling.#scaleCurveBoundedTriangulationLoopUvs(loop, surface, settings))
        return scaledInnerLoops.length === 0
            ? PlanarDelaunay.triangulateLoop(scaledOuterLoop)
            : PlanarLoopTriangulation.triangulateFaceLoops(scaledOuterLoop, scaledInnerLoops)
    }

    /**
     * Scales classifier UVs into the mesher's length basis while preserving emitted 3D vertices.
     *
     * @param {{position: number[], uv: number[]}[]} loop Curve-bounded support-surface loop.
     * @param {object} surface Analytic support surface.
     * @param {{lengthUnitScale?: number}} settings Meshing settings.
     * @returns {{position: number[], uv: number[]}[]} Loop with scaled triangulation UVs.
     * @private
     */
    static #scaleCurveBoundedTriangulationLoopUvs(loop, surface, settings) {
        const lengthScale = Number(settings?.lengthUnitScale) || 1
        if (Math.abs(lengthScale - 1) < 1e-12 || surface?.type === 'sphere' || surface?.type === 'torus') {
            return loop
        }

        return loop.map((sample) => ({
            position: sample.position,
            uv: BoundedSurfaceSampling.#scaleCurveBoundedTriangulationUv(sample.uv, surface, lengthScale)
        }))
    }

    /**
     * Converts one surface UV into the classifier scale for triangulation.
     *
     * @param {number[]} uv Surface parameters in document units.
     * @param {object} surface Analytic support surface.
     * @param {number} lengthScale Document-unit scale relative to millimeters.
     * @returns {number[]} Scaled triangulation UV.
     * @private
     */
    static #scaleCurveBoundedTriangulationUv(uv, surface, lengthScale) {
        if (surface?.type === 'cylinder' || surface?.type === 'cone') {
            return [uv[0], uv[1] * lengthScale]
        }

        return [uv[0] * lengthScale, uv[1] * lengthScale]
    }

    /**
     * Reports whether a curve-bounded surface can use direct boundary-loop triangulation.
     *
     * @param {object|null} surface Analytic surface descriptor.
     * @returns {boolean} `true` when the surface has a stable planar or singly-periodic UV domain.
     * @private
     */
    static #canSampleCurveBoundedSurfaceWithBoundaryLoops(surface) {
        return surface?.type === 'cylinder' || surface?.type === 'cone'
    }

    /**
     * Samples one face bound and attaches continuous UVs from the owning support surface.
     *
     * @param {object} bound Face bound descriptor.
     * @param {object} surface Analytic surface descriptor.
     * @param {object} settings Meshing settings.
     * @returns {{position: number[], uv: number[]}[]} Boundary loop samples.
     * @private
     */
    static #sampleCurveBoundedLoop(bound, surface, settings) {
        const loop = RuledWireLoops.sampleLoop(bound, surface, settings)
        const uvs = PeriodicUv.unwrapLoopUvs(surface, loop)
        return loop.map((sample, index) => ({
            position: sample.position,
            uv: uvs[index]
        }))
    }

    /**
     * Aligns an inner loop to the same periodic U branch as its outer loop.
     *
     * @param {object} surface Analytic surface descriptor.
     * @param {{position: number[], uv: number[]}[]} loop Boundary loop samples.
     * @param {number} referenceU Outer-loop average U coordinate.
     * @returns {{position: number[], uv: number[]}[]} Aligned loop samples.
     * @private
     */
    static #alignPeriodicLoopU(surface, loop, referenceU) {
        if (surface?.type !== 'cylinder' && surface?.type !== 'cone') {
            return loop
        }

        const period = Math.PI * 2
        const offset = Math.round((referenceU - BoundedSurfaceSampling.#averageLoopU(loop)) / period) * period
        if (Math.abs(offset) < 1e-12) {
            return loop
        }

        return loop.map((sample) => ({
            ...sample,
            uv: [sample.uv[0] + offset, sample.uv[1]]
        }))
    }

    /**
     * Computes the average U coordinate for one loop.
     *
     * @param {{uv: number[]}[]} loop Boundary loop samples.
     * @returns {number} Average U coordinate.
     * @private
     */
    static #averageLoopU(loop) {
        if ((loop?.length ?? 0) === 0) {
            return 0
        }

        return loop.reduce((sum, sample) => sum + sample.uv[0], 0) / loop.length
    }
}
