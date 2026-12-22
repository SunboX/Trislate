import { InverseTrigonometry } from '../../../../../brep/surfaces/analytic/numeric/inverse-trigonometry.mjs'
import { SphericalCircleTransfer } from './circle-transfer.mjs'
import { WorkingPoint } from '../../../geometry/working-point.mjs'
import { SphericalCircleProjection } from './projected-circle-pcurves.mjs'
import { AffineTransform } from '../../../../../brep/placement/transforms.mjs'
import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { SphericalTriangles } from '../triangles.mjs'
import { BsplineRangeScale } from '../../../bspline/refinement/range-scale.mjs'
import { PlanarGeometry } from '../../../planar/geometry-utils.mjs'
import { DelaunayTriangles } from '../../../bspline/polygons/triangle-cleanup.mjs'
import { StructuredBsplinePolygon } from '../../../bspline/polygons/sample.mjs'
import { buildPeriodicSphericalWire } from '../periodic-wire.mjs'
import { allocateSurfaceFrontier } from '../../../triangulation/surface-frontier-allocation.mjs'

/** Prepares periodic seam samples and boundaries for spherical patches. */
export class SphericalSeam {
    /**
     * Samples a spherical patch whose classifier expands a periodic U seam through the pole.
     *
     * The mesher does not connect a trim jump from `2*pi` back to `0` directly in classifier space. It inserts
     * a pole-side seam walk, then accepts the usual shifted sphere range-splitter nodes inside that
     * expanded UV polygon.
     *
     * @param {object} face Face descriptor.
     * @param {{type: string, radius: number}} surface Spherical surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number, minimumCurveLength: number}} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Ordered sample or an empty sample.
     * @internal
     */
    static sampleSeamPatch(face, surface, settings) {
        if (surface?.type !== 'sphere' || (face?.bounds?.length ?? 0) !== 1) {
            return PlanarGeometry.createEmptySample()
        }

        const edges = face.bounds[0].edges ?? []
        if (edges.length < 1 || edges.some((edge) => edge.curveType !== 'CIRCLE')) {
            return PlanarGeometry.createEmptySample()
        }

        const boundaryLoop = SphericalSeam.#buildSeamBoundaryLoop(face, surface, settings)
        if (boundaryLoop.length < 4) {
            return PlanarGeometry.createEmptySample()
        }

        surface = boundaryLoop.surfaceDomain ? { ...surface, ...boundaryLoop.surfaceDomain } : surface
        const boundaryUvs = boundaryLoop.map((sample) => sample.uv)
        const interiorUvs = SphericalTriangles.resolveSurfaceNodeSourceUvs(boundaryUvs, surface, settings)
        if (!interiorUvs) {
            return PlanarGeometry.createEmptySample()
        }

        const geometryScale = SphericalSeam.resolveSeamGeometryScale(surface, boundaryUvs, settings)
        const allocated = allocateSurfaceFrontier(boundaryLoop.computedFrontierChains, geometryScale)
        const computedBoundary = allocated?.samples ?? boundaryLoop
        const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(
            computedBoundary.map((sample) => sample.uv),
            interiorUvs,
            {
                constraintMode: 'replay',
                retainReplayState: false,
                constraintEdges: allocated?.links,
                constraintBoundaryEdges: allocated?.links,
                boundaryInsertionOrder: 'sum',
                interiorInsertionOrder: 'sum',
                preserveReplayTriangleOrder: true,
                geometryScale
            }
        )
        // The mesher drops rejected range candidates when collecting the final node table.
        // Allocating a candidate does not require the constrained triangulator to accept it.
        const retained = SphericalTriangles.collectReplayNodes(triangulation, computedBoundary.length)
        const scale = Number(settings.lengthUnitScale) || 1
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const workingUnitPositions = retained.positions.map((uv, index) =>
            computedBoundary[index]
                ? (WorkingPoint.read(computedBoundary[index].position, scale) ??
                  computedBoundary[index].position.map((value) => value * scale))
                : AnalyticGeometry.evaluateSurface(workingSurface, uv).position
        )
        if (globalThis.process?.env?.TRACE_CAD_SPHERICAL_PERIODIC_FACE_ID === String(face.id)) {
            console.error(
                'TRACE_SPHERICAL_PERIODIC',
                JSON.stringify({
                    faceId: face.id,
                    surface,
                    settings,
                    boundaryLoop,
                    computedBoundary,
                    interiorUvs,
                    geometryScale,
                    retained,
                    workingUnitPositions,
                    pcurves: boundaryLoop.computedFrontierChains?.map((chain) => chain.samples[0]?.projectedUvEvaluator?.surfacePcurve)
                })
            )
        }
        const sample = DelaunayTriangles.buildTrimmedSurfacePolygonSample(surface, face.sameSense, computedBoundary, retained, null, {
            triangleOrientation: 'parametric-winding',
            preserveVertices: true
        })
        return { ...sample, workingUnitPositions, retainedBoundaryVertexCount: computedBoundary.length }
    }

    /**
     * Builds the expanded spherical seam classifier loop.
     *
     * @param {object} face Circular trim with source face and bound orientations.
     * @param {{type: string, radius: number}} surface Spherical surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {{position: number[], uv: number[]}[]} Expanded boundary loop, or an empty loop for other shapes.
     * @private
     */
    static #buildSeamBoundaryLoop(face, surface, settings) {
        const wire = SphericalCircleTransfer.buildProjectedSphericalCircleWire(face, surface, settings, SphericalCircleProjection.sampleProjectedCircleEdgeSamples)
        if (!wire) {
            return []
        }
        // Wire validation and shell assembly consume the forward face's wire. The
        // shared replay retains that orientation when selecting the pole and
        // registering each stored circular edge and generated seam occurrence.
        return buildPeriodicSphericalWire(wire.face, surface, settings, wire.chains)
    }

    /**
     * Resolves the range-splitter scale used for spherical seam Delaunay predicates.
     *
     * surface parameter subdivision inserts nodes in a face-basis coordinate system where each UV
     * axis is divided by a chord-length delta. Replaying that scale keeps spherical pole-seam diagonal
     * choices aligned with the mesh while still exporting raw surface UVs.
     *
     * @param {object} surface Spherical surface descriptor.
     * @param {number[][]} boundaryUvs Boundary UV coordinates.
     * @param {object} [settings={}] Surface placement used by face surface adaptor.
     * @returns {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number, toleranceU: number, toleranceV: number, replaySquaredTolerance: number}|null} Splitter scale and UV tolerances, or `null` for an invalid domain.
     * @internal
     */
    static resolveSeamGeometryScale(surface, boundaryUvs, settings = {}) {
        if (surface?.type !== 'sphere' || (boundaryUvs?.length ?? 0) < 3) {
            return null
        }

        // Face surface adaptor measures the transferred geometry in the requested working unit,
        // before applying the occurrence placement used by its chord-length samples.
        const scale = Number(settings.lengthUnitScale) || 1
        surface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }

        // Mesh face constructs an unrestricted face surface adaptor. The
        // default splitter limits periodic spans and intersects nonperiodic ranges
        // with that natural domain before generating or normalizing any nodes.
        const rangeU = BsplineRangeScale.resolveSurfaceRange(surface, boundaryUvs, 0)
        const rangeV = BsplineRangeScale.resolveSurfaceRange(surface, boundaryUvs, 1)
        const lengthU = SphericalSeam.#computeSphericalRangeSplitterLengthU(
            surface,
            rangeU,
            rangeV,
            settings.workingSurfaceTransform ?? settings.supportTransform
        )
        const lengthV = SphericalSeam.#computeSphericalRangeSplitterLengthV(
            surface,
            rangeU,
            rangeV,
            settings.workingSurfaceTransform ?? settings.supportTransform
        )
        const diffU = rangeU[1] - rangeU[0]
        const diffV = rangeV[1] - rangeV[0]
        if (
            !Number.isFinite(lengthU) ||
            !Number.isFinite(lengthV) ||
            !Number.isFinite(diffU) ||
            !Number.isFinite(diffV) ||
            lengthU <= SPHERICAL_RANGE_COINCIDENCE_TOLERANCE ||
            lengthV <= SPHERICAL_RANGE_COINCIDENCE_TOLERANCE ||
            diffU <= SPHERICAL_RANGE_COINCIDENCE_TOLERANCE ||
            diffV <= SPHERICAL_RANGE_COINCIDENCE_TOLERANCE
        ) {
            return null
        }

        const [toleranceU, toleranceV] = SphericalSeam.resolveRangeTolerance(surface.radius, settings.faceTolerance, rangeU, rangeV)
        const deltaU = diffU / (lengthU < toleranceU ? 1 : lengthU)
        const deltaV = diffV / (lengthV < toleranceV ? 1 : lengthV)
        return {
            rangeU,
            rangeV,
            deltaU,
            deltaV,
            toleranceU,
            toleranceV,
            replaySquaredTolerance: (toleranceU / deltaU) ** 2 + (toleranceV / deltaV) ** 2
        }
    }

    /**
     * Resolves parameter tolerance calculation for a spherical adaptor.
     * The classifier uses these angular tolerances in the unscaled UV domain, and the
     * Delaunay node registry uses the same values divided by the splitter's deltas.
     * @param {number} workingRadius Sphere radius in the mesher's working length unit.
     * @param {number|undefined} faceTolerance Face tolerance in that unit, defaulting to linear tolerance.
     * @param {number[]} rangeU Adjusted longitude limits in radians.
     * @param {number[]} rangeV Adjusted latitude limits in radians.
     * @returns {number[]} U and V tolerances in radians.
     */
    static resolveRangeTolerance(workingRadius, faceTolerance, rangeU, rangeV) {
        const tolerance = Number(faceTolerance) > 0 ? Number(faceTolerance) : 1e-7
        const ratio = workingRadius > 1e-7 ? tolerance / (2 * workingRadius) : 0
        const resolution = ratio <= 1 ? 2 * InverseTrigonometry.asin(ratio) : Math.PI * 2
        const angularTolerance = Math.min(1e-5, resolution * 1.1)
        return [Math.max(angularTolerance, 1e-7 * (rangeU[1] - rangeU[0])), Math.max(angularTolerance, 1e-7 * (rangeV[1] - rangeV[0]))]
    }

    /**
     * Computes the default range-splitter chord length along U.
     *
     * @param {object} surface Spherical surface descriptor.
     * @param {number[]} rangeU U range.
     * @param {number[]} rangeV V range.
     * @param {number[][]} transform Surface placement.
     * @returns {number} Average U chord length.
     * @private
     */
    static #computeSphericalRangeSplitterLengthU(surface, rangeU, rangeV, transform) {
        let length = 0
        const du = 0.05 * (rangeU[1] - rangeU[0])
        const averageV = 0.5 * (rangeV[1] + rangeV[0])
        let first = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [rangeU[0], rangeV[0]], transform)
        let middle = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [rangeU[0], averageV], transform)
        let last = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [rangeU[0], rangeV[1]], transform)

        for (let index = 1, u = rangeU[0] + du; index <= 20; index += 1, u += du) {
            const nextFirst = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [u, rangeV[0]], transform)
            const nextMiddle = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [u, averageV], transform)
            const nextLast = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [u, rangeV[1]], transform)
            length += SphericalSeam.#pointDistance3d(first, nextFirst) + SphericalSeam.#pointDistance3d(middle, nextMiddle) + SphericalSeam.#pointDistance3d(last, nextLast)
            first = nextFirst
            middle = nextMiddle
            last = nextLast
        }

        return length / 3
    }

    /**
     * Computes the default range-splitter chord length along V.
     *
     * @param {object} surface Spherical surface descriptor.
     * @param {number[]} rangeU U range.
     * @param {number[]} rangeV V range.
     * @param {number[][]} transform Surface placement.
     * @returns {number} Average V chord length.
     * @private
     */
    static #computeSphericalRangeSplitterLengthV(surface, rangeU, rangeV, transform) {
        let length = 0
        const dv = 0.05 * (rangeV[1] - rangeV[0])
        const averageU = 0.5 * (rangeU[1] + rangeU[0])
        let first = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [rangeU[0], rangeV[0]], transform)
        let middle = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [averageU, rangeV[0]], transform)
        let last = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [rangeU[1], rangeV[0]], transform)

        for (let index = 1, v = rangeV[0] + dv; index <= 20; index += 1, v += dv) {
            const nextFirst = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [rangeU[0], v], transform)
            const nextMiddle = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [averageU, v], transform)
            const nextLast = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [rangeU[1], v], transform)
            length += SphericalSeam.#pointDistance3d(first, nextFirst) + SphericalSeam.#pointDistance3d(middle, nextMiddle) + SphericalSeam.#pointDistance3d(last, nextLast)
            first = nextFirst
            middle = nextMiddle
            last = nextLast
        }

        return length / 3
    }

    /**
     * Computes the Euclidean distance between two 3D points.
     *
     * @param {number[]} first First point.
     * @param {number[]} second Second point.
     * @returns {number} 3D distance.
     * @private
     */
    static #pointDistance3d(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return Math.sqrt(x * x + y * y + z * z)
    }

    /**
     * Evaluates the located face surface adaptor point used by the range splitter.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @param {number[][]} transform Transform used by the operation.
     * @returns {number[]} Located spherical range point.
     */
    static #evaluateLocatedSphericalRangePoint(surface, uv, transform) {
        const point = AnalyticGeometry.evaluateSurface(surface, uv).position
        return Array.isArray(transform) ? AffineTransform.point(point, transform) : point
    }
}

export const SPHERICAL_RANGE_COINCIDENCE_TOLERANCE = 1e-7
