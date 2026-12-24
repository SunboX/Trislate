import { Hyperbola, Parabola } from '../../brep/surfaces/analytic/conics.mjs'
import { PlacementTransform, AffineTransform, transformDirection } from '../../brep/placement/transforms.mjs'
import {
    CylinderSupportBounds,
    BoundsMath,
    CurveBounds,
    resolveClampedBsplineSupport,
    resolveConicalRangeSupportBounds
} from '../sampler/geometry/bounds/curve-geometry-bounds.mjs'
import { Vector3 } from '../../brep/placement/vector3-utils.mjs'
import { AnalyticGeometry } from '../../brep/surfaces/analytic/core.mjs'
import { CircularRailSampling } from '../sampler/bands/circular-rail-parameters.mjs'
import { resolveStepNonperiodicConicWorkingRange, resolveStepLineEdgeEndpoints } from '../../brep/transfer/edge-ranges.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../sampler/periodic/wire-domain.mjs'
import { SphericalFaceBounds, BsplineFaceBounds } from '../sampler/geometry/bounds/bounds.mjs'
import { NaturalRange } from '../sampler/geometry/bounds/natural-bound-intervals.mjs'
import { ExtrusionParameterTransfer } from '../../brep/surfaces/analytic/adaptors/swept-surfaces.mjs'
import { BsplineCurveGrid } from '../../brep/surfaces/bspline/evaluation/surface-grid-evaluation.mjs'
import { WorkingExtrusionGeometry } from '../sampler/extrusion/working-geometry.mjs'
import { StraightPcurve } from '../sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { EdgePointAccess } from '../sampler/sampling/overrides/edge-point-access.mjs'
import { LineRevolutionGeometry } from '../../brep/surfaces/analytic/adaptors/revolution-parameters.mjs'
import {
    TorusFaceBounds,
    resolveNonperiodicExtrusionPcurveBounds,
    resolveAnalyticExtrusionPcurveBounds,
    resolvePeriodicBsplineExtrusionPcurveBounds
} from '../sampler/geometry/bounds/toroidal-and-extrusion-bounds.mjs'
import { Trigonometry } from '../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { isConicalApexVertex } from '../sampler/cone/wire-pcurves.mjs'
import { createExactDataTupleKey, LongLists } from '../../runtime/data-utils.mjs'
import { resolveCylinderFaceWireBoundingUvs, resolveCylinderFacePcurveBoundingUvs } from '../sampler/cylinder/boundary-pcurves.mjs'
import { MeshingProgress } from '../../brep/transfer/step-meshing-scope.mjs'
import { resolveTrimmedRuledAnalyticFaceBoundingUvs } from '../sampler/ruled-surfaces/face-bounds.mjs'
import { buildRevolutionWirePcurveContext } from '../sampler/bands/revolution-wire-pcurve-context.mjs'
import { resolvePlanarBsplineBounds } from '../../brep/planar/geometry/bspline-bounds.mjs'
import { resolveNaturalRectangle } from '../../brep/surfaces/analytic/descriptors/trims-and-offsets.mjs'

/**
 * Bounds a planar face using its retained edge curves. Transfer each curve into working units,
 * apply the occurrence placement, then evaluate the extrema of the placed geometry.
 * @param {object} face Transferred planar topology.
 * @param {number} scale Source-to-length factor.
 * @param {number[][]} matrix Placement with working translation.
 * @param {object} [options={}] Projection precision and transfer caches.
 * @returns {{min:number[],max:number[]}|null} Complete raw box, or unsupported curve scope.
 */
function resolveWorkingPlanarBounds(face, scale, matrix, options = {}) {
    const edges = face.bounds.flatMap((bound) => bound.edges)
    if (!edges.length) {
        if (face.bounds.some((bound) => bound.loopType === 'vertex')) {
            return null
        }
        const surface = AnalyticGeometry.describeSurface(face.surface?.entity)
        if (surface?.type !== 'plane') {
            return null
        }
        const origin = AffineTransform.point(surface.origin.map((coordinate) => coordinate * scale), matrix)
        const normal = transformDirection(surface.zAxis, matrix)
        // Test parallelism against machine epsilon when bounding an infinite plane.
        let parallelAxis = -1
        for (let axis = 0; axis < 3; axis += 1) {
            const cosine = normal[axis]
            const sine = Math.sqrt(normal[(axis + 1) % 3] ** 2 + normal[(axis + 2) % 3] ** 2)
            const angle =
                cosine > -0.70710678118655 && cosine < 0.70710678118655
                    ? Math.acos(cosine)
                    : cosine < 0
                      ? Math.PI - Math.asin(sine)
                      : Math.asin(sine)
            if (angle <= Number.EPSILON || Math.PI - angle <= Number.EPSILON) {
                parallelAxis = axis
                break
            }
        }
        return {
            ...(parallelAxis === -1 ? { computedZeroGap: true } : {}),
            min: origin.map((value, axis) => (axis === parallelAxis ? value : -1e100)),
            max: origin.map((value, axis) => (axis === parallelAxis ? value : 1e100))
        }
    }
    const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
    /**
     * Transfers and places one geometric point before bounding it.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {number[]} Value.
     */
    const place = (point) =>
        PlacementTransform.transformPlacedPoint(
            point.map((value) => value * scale),
            matrix
        )
    for (const edge of edges) {
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        if (curve?.type === 'line' || (edge.sourceCurveType === 'POLY_LOOP' && edge.curveType === 'LINE')) {
            const endpoints = resolveStepLineEdgeEndpoints(
                edge,
                curve,
                { workingLengthScale: scale, workingGeometryOutput: true },
                matrix
            )
            if (!endpoints) {
                return null
            }
            for (const point of endpoints) {
                BoundsMath.accumulatePoint(point, box.min, box.max)
            }
        } else if (curve?.type === 'circle' || curve?.type === 'ellipse') {
            const settings = { lengthUnitScale: scale }
            const range = curve.type === 'circle' ? CircularRailSampling.resolveTransferredEdgeRange(edge, curve, settings) : null
            const domain = range
                ? [range.startParameter, range.endParameter]
                : resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
            if (!domain) {
                return null
            }
            const accumulate = curve.type === 'circle' ? CylinderSupportBounds.accumulateCircleBounds : CylinderSupportBounds.accumulateEllipseBounds
            const radiusScale = Math.abs(matrix.uniformScale ?? 1)
            accumulate(
                {
                    ...curve,
                    origin: place(curve.origin),
                    ...(curve.type === 'circle'
                        ? { radius: curve.radius * scale * radiusScale }
                        : { majorRadius: curve.majorRadius * scale * radiusScale, minorRadius: curve.minorRadius * scale * radiusScale }),
                    xAxis: transformDirection(curve.xAxis, matrix),
                    yAxis: transformDirection(curve.yAxis, matrix)
                },
                Math.min(...domain),
                Math.max(...domain),
                box
            )
        } else if (curve?.type === 'hyperbola' || curve?.type === 'parabola') {
            // The edge stores its trim independently of the placement. Bound the placed conic over that interval.
            const [first, last] = resolveStepNonperiodicConicWorkingRange(edge, curve, scale)
            const radiusScale = Math.abs(matrix.uniformScale ?? 1)
            const placed = {
                ...curve,
                origin: place(curve.origin),
                xAxis: transformDirection(curve.xAxis, matrix),
                yAxis: transformDirection(curve.yAxis, matrix),
                ...(curve.type === 'parabola'
                    ? { focalLength: curve.focalLength * scale * radiusScale }
                    : { majorRadius: curve.majorRadius * scale * radiusScale, minorRadius: curve.minorRadius * scale * radiusScale })
            }
            const points = curve.type === 'parabola' ? Parabola.boundingPoints(placed, first, last) : Hyperbola.boundingPoints(placed, first, last)
            for (const point of points) {
                BoundsMath.accumulatePoint(point, box.min, box.max)
            }
        } else if (curve?.type === 'bspline_curve') {
            const placedCurve = { ...curve, controlPoints: curve.controlPoints.map(place) }
            const support = resolveClampedBsplineSupport(edge, curve, placedCurve, scale, options) ??
                CurveBounds.resolveBsplineEdgeBounds({ ...edge, start: place(edge.start), end: place(edge.end) }, placedCurve)
            if (!support) {
                return null
            }
            BoundsMath.accumulatePoint(support.min, box.min, box.max)
            BoundsMath.accumulatePoint(support.max, box.min, box.max)
        } else {
            return null
        }
    }
    return box
}

/**
 * Encloses faces in simple boxes, so that a face inside of the box of a shape needs no exact bounds.
 *
 * The exact bounds of a curved face follow from its repaired pcurves. Wherever these run, a sphere or torus face stays on
 * its complete surface, a cylinder or cone face between the heights of its edges, and a B-spline face in the hull of its
 * control points, whose weights are positive. A face on a surface of revolution stays between the circles that the control
 * points of its meridian describe. Only the faces that reach the outside of a shape determine its box.
 */
class FaceEnclosure {
    // The bounds of a torus follow the tangents of its circles at intervals of 45 degrees.
    static #TORUS_TANGENT_FACTOR = 1 / Math.cos(Math.PI / 8)
    static #CLOSED_SURFACES = new Set(['sphere', 'torus', 'bspline_surface'])

    /**
     * Arranges the faces of a shape so that the ones which determine its box come first.
     * @param {object[]} faces Topology faces.
     * @param {number} scale Source-to-working length factor.
     * @param {number[][]|null} matrix Rigid placement with working translation, or null when every face needs exact bounds.
     * @returns {{face: object, surface: object|null, reach: number[]|null}[]} All faces with their support. `reach` holds the
     * upper bounds of the face along +X, +Y, +Z, -X, -Y and -Z in placed working units.
     */
    static arrange(faces, scale, matrix) {
        const open = []
        const enclosed = []
        for (const face of faces) {
            const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
            const reach = matrix && surface && face.bounds?.length ? FaceEnclosure.#resolveReach(face, surface, scale, matrix) : null
            const target = reach ? enclosed : open
            target.push({ face, surface, reach })
        }
        for (let side = 0; side < 6 && side < enclosed.length; side += 1) {
            let furthest = side
            for (let index = side + 1; index < enclosed.length; index += 1) {
                if (enclosed[index].reach[side] > enclosed[furthest].reach[side]) {
                    furthest = index
                }
            }
            const entry = enclosed[furthest]
            enclosed[furthest] = enclosed[side]
            enclosed[side] = entry
        }
        return open.concat(enclosed)
    }

    /**
     * Tests whether a face cannot extend a box.
     * @param {number[]} reach Upper bounds of the face in the six directions.
     * @param {{min: number[], max: number[]}} box Box of other faces in the same coordinates.
     * @returns {boolean} Whether the face keeps a distance from all sides that exceeds the rounding of its exact bounds.
     */
    static isInside(reach, box) {
        for (let axis = 0; axis < 3; axis += 1) {
            const rounding = 1e-9 * Math.max(Math.abs(box.min[axis]), Math.abs(box.max[axis]))
            if (!(reach[axis] < box.max[axis] - rounding && reach[axis + 3] < -box.min[axis] - rounding)) {
                return false
            }
        }
        return true
    }

    /**
     * Bounds a curved face without its pcurves.
     * @param {object} face Transferred face with at least one wire.
     * @param {object} surface Support in source units.
     * @param {number} scale Source-to-working length factor.
     * @param {number[][]} matrix Rigid placement with working translation.
     * @returns {number[]|null} Upper bounds in the six directions, or null for a face whose extent does not follow from its support.
     */
    static #resolveReach(face, surface, scale, matrix) {
        if (face.unboundedFace || face.computedNaturalBoundary || face.storedTriangulation || surface.sourceSurfaceOfRevolution) {
            return null
        }
        const circles = FaceEnclosure.#resolveCircles(face, surface)
        // The two sheets of a spindle torus have bounds of their own.
        if ((!circles && !FaceEnclosure.#CLOSED_SURFACES.has(surface.type)) || surface.majorRadius < surface.minorRadius) {
            return null
        }
        const reach = [0, 0, 0, 0, 0, 0]
        let margin = 0
        for (let axis = 0; axis < 3; axis += 1) {
            const row = matrix[axis]
            let lowest = Infinity
            let highest = -Infinity
            if (surface.type === 'bspline_surface') {
                for (const poles of surface.controlPoints) {
                    for (const pole of poles) {
                        const value = Vector3.dot(row, pole)
                        lowest = Math.min(lowest, value)
                        highest = Math.max(highest, value)
                    }
                }
            } else {
                const center = Vector3.dot(row, surface.origin)
                const cosine = Vector3.dot(row, surface.zAxis)
                const sine = Math.sqrt(Math.max(0, 1 - cosine * cosine))
                if (surface.type === 'sphere') {
                    lowest = center - Math.abs(surface.radius)
                    highest = center + Math.abs(surface.radius)
                } else if (surface.type === 'torus') {
                    const minor = Math.abs(surface.minorRadius)
                    const extent =
                        (Math.abs(surface.majorRadius) + minor) * FaceEnclosure.#TORUS_TANGENT_FACTOR * sine + minor * Math.abs(cosine)
                    lowest = center - extent
                    highest = center + extent
                } else {
                    for (const [height, radius] of circles) {
                        lowest = Math.min(lowest, center + height * cosine - radius * sine)
                        highest = Math.max(highest, center + height * cosine + radius * sine)
                    }
                }
            }
            if (surface.type === 'bspline_surface' || surface.type === 'surface_of_revolution') {
                // A projected trim can leave the domain of the surface within its precision. The exact bounds then follow
                // the continuation of the surface. A tenth of the size of the face exceeds any such step by far.
                margin = Math.max(margin, 0.1 * (highest - lowest))
            }
            reach[axis] = highest * scale + row[3]
            reach[axis + 3] = -lowest * scale - row[3]
        }
        return margin > 0 ? reach.map((value) => value + margin * scale) : reach
    }

    /**
     * Tests whether the exact bounds of a face on a surface of revolution are supported. They need a single wire and project its edges.
     * @param {object} face Transferred face.
     * @returns {boolean} Whether the face has exactly one wire with edges and none of them has a stored pcurve.
     */
    static hasProjectedWire(face) {
        const edges = face.bounds.length === 1 ? face.bounds[0].edges : null
        return Boolean(edges?.length) && !edges.some((edge) => edge.pcurve)
    }

    /**
     * Encloses a face around an axis between circles. The face lies in the convex hull of these circles.
     * @param {object} face Transferred face.
     * @param {object} surface Support in source units.
     * @returns {number[][]|null} Height above the origin of the support and radius of each circle, or null for a surface without an
     *     axis and for a face whose extent does not follow from its support.
     */
    static #resolveCircles(face, surface) {
        if (surface.type === 'surface_of_revolution') {
            return FaceEnclosure.hasProjectedWire(face) ? FaceEnclosure.#resolveMeridianCircles(surface) : null
        }
        if (surface.type !== 'cylinder' && surface.type !== 'cone') {
            return null
        }
        const slope = surface.type === 'cone' ? Math.tan(surface.semiAngle) : 0
        return FaceEnclosure.#resolveHeights(face, surface)?.map((height) => [height, Math.abs(surface.radius + height * slope)]) ?? null
    }

    /**
     * Turns points around the axis of a surface of revolution, whose convex hull contains the meridian.
     * @param {{basisCurve: object, origin: number[], zAxis: number[]}} surface Surface of revolution in source units.
     * @returns {number[][]|null} Height above the origin and radius of the circle of each point, or null for an unlimited meridian.
     */
    static #resolveMeridianCircles({ basisCurve, origin, zAxis }) {
        let points = null
        if (basisCurve.type === 'bspline_curve') {
            points = basisCurve.controlPoints
        } else if (basisCurve.type === 'circle') {
            // The corners of the square around a circle enclose it.
            const { origin: center, xAxis, yAxis, radius } = basisCurve
            points = [1, -1].flatMap((x) =>
                [1, -1].map((y) => center.map((value, axis) => value + radius * (x * xAxis[axis] + y * yAxis[axis])))
            )
        }
        if (!points) {
            return null
        }
        return points.map((point) => {
            const offset = Vector3.subtract(point, origin)
            return [Vector3.dot(offset, zAxis), Math.hypot(...Vector3.cross(offset, zAxis))]
        })
    }

    /**
     * Bounds the edges of a cylinder or cone face along its axis.
     * @param {object} face Transferred face.
     * @param {object} surface Cylinder or cone in source units.
     * @returns {number[]|null} Lowest and highest height above the origin of the support, or null for a face without edges or with
     *     other edge curves.
     */
    static #resolveHeights(face, surface) {
        // Repair removes a vertex beside the apex. Without any edge, the face then covers its complete unlimited surface.
        if (face.bounds.every((bound) => bound.edges.length === 0)) {
            return null
        }
        const base = Vector3.dot(surface.origin, surface.zAxis)
        let lowest = Infinity
        let highest = -Infinity
        let approximated = false
        /**
         * Adds a point or a curve around it.
         * @param {number[]} point Point or center in source units.
         * @param {number} [extent=0] Extent of the curve along the axis.
         * @returns {void}
         */
        const add = (point, extent = 0) => {
            const height = Vector3.dot(point, surface.zAxis) - base
            lowest = Math.min(lowest, height - extent)
            highest = Math.max(highest, height + extent)
        }
        for (const bound of face.bounds) {
            if (bound.loopType === 'vertex') {
                if (!bound.vertex) {
                    return null
                }
                add(bound.vertex)
            }
            for (const edge of bound.edges) {
                add(edge.start)
                add(edge.end)
                const curve = AnalyticGeometry.describeCurve(edge.curve)
                if (curve?.type === 'circle' || curve?.type === 'ellipse') {
                    const major = curve.type === 'circle' ? curve.radius : curve.majorRadius
                    const minor = curve.type === 'circle' ? curve.radius : curve.minorRadius
                    add(
                        curve.origin,
                        Math.hypot(major * Vector3.dot(curve.xAxis, surface.zAxis), minor * Vector3.dot(curve.yAxis, surface.zAxis))
                    )
                } else if (curve?.type === 'bspline_curve') {
                    curve.controlPoints.forEach((pole) => add(pole))
                } else if (curve && curve.type !== 'line') {
                    return null
                }
                approximated ||= curve?.type === 'ellipse' || curve?.type === 'bspline_curve'
            }
        }
        // The control points of a projected ellipse or spline can lie outside of the curve. The other edges follow the
        // surface within the precision of the file.
        const margin = (highest - lowest) * (approximated ? 1 : 0.01) + 0.01 * Math.abs(surface.radius)
        return [lowest - margin, highest + margin]
    }
}

/** Scopes cached working-space bounds for transferred support. */
export class WorkingSurfaceBounds {
    static #activeWorkingBoundsCaches = new WeakMap()

    /**
     * Shares read-only bounds while an import prepares root and document meshing settings.
     * The caller owns the topology and options for this synchronous preparation; the
     * cache is discarded before any face sampling can mutate their associated state.
     * @template T
     * @param {object} options Private preparation options.
     * @param {function(): T} callback Synchronous scope construction.
     * @returns {T} Prepared scopes.
     */
    static withBoundsCache(options, callback) {
        if (WorkingSurfaceBounds.#activeWorkingBoundsCaches.has(options)) {
            return callback()
        }
        WorkingSurfaceBounds.#activeWorkingBoundsCaches.set(options, {
            placements: new WeakMap(),
            restrictions: new WeakMap(),
            unplaced: new WeakMap()
        })
        try {
            return EdgePointAccess.withSharedEdgeOwners(options.pcurveBoundingFaces, callback)
        } finally {
            WorkingSurfaceBounds.#activeWorkingBoundsCaches.delete(options)
        }
    }

    /**
     * Bounds supported analytic and B-spline surfaces after length transfer and occurrence placement.
     *
     * Scaling a source box after computing extrema can shift the relative deflection by one ULP.
     * Compute a separate box in working units only when all faces support bounds in that coordinate system.
     * Other surface families retain the original coordinate bounds.
     * @param {object[]} faces Topology faces.
     * @param {number} scale Source geometry to document length scale.
     * @param {number[][]} [matrix=identityMatrix4()] Placement with working translation.
     * @param {object} [options={}] Projection precision and caches.
     * @returns {{min:number[],max:number[]}|null} Working raw support box, or unsupported scope.
     */
    static resolveBounds(faces, scale, matrix = AffineTransform.identity(), options = {}) {
        const cache = WorkingSurfaceBounds.#activeWorkingBoundsCaches.get(options)
        if (!cache || !faces || typeof faces !== 'object') {
            return WorkingSurfaceBounds.#computeWorkingSurfaceBounds(faces, scale, matrix, options)
        }
        let byPlacement = cache.placements.get(faces)
        if (!byPlacement) {
            byPlacement = new Map()
            cache.placements.set(faces, byPlacement)
        }
        const key = createExactDataTupleKey(scale, matrix)
        if (key === null) {
            return WorkingSurfaceBounds.#computeWorkingSurfaceBounds(faces, scale, matrix, options)
        }
        if (!byPlacement.has(key)) {
            byPlacement.set(key, WorkingSurfaceBounds.#computeWorkingSurfaceBounds(faces, scale, matrix, options))
        }
        const value = byPlacement.get(key)
        return value ? { ...value, min: value.min.slice(), max: value.max.slice() } : null
    }

    /**
     * Retains face restrictions for one immutable set of transferred pcurve owners and working length unit.
     * The underlying surface determines the UV bounds. Retain the occurrence transform separately
     * so each placement can apply its own transformation to the same surface.
     * @param {object[]} ownerFaces All faces whose physical edge replacements can affect the restriction.
     * @param {number} scale Source-to-working length factor.
     * @param {object} options Private preparation and projection state.
     * @returns {WeakMap|null} Restrictions shared by placements in this preparation.
     */
    static #workingFaceRanges(ownerFaces, scale, options) {
        const byOwners = WorkingSurfaceBounds.#activeWorkingBoundsCaches.get(options)?.restrictions
        if (!byOwners || !Array.isArray(ownerFaces)) {
            return null
        }
        let byScale = byOwners.get(ownerFaces)
        if (!byScale) {
            byOwners.set(ownerFaces, (byScale = new Map()))
        }
        if (!byScale.has(scale)) {
            byScale.set(scale, new WeakMap())
        }
        return byScale.get(scale)
    }

    /**
     * Returns local support data that one face contributes before any occurrence placement.
     * Each occurrence applies its placement to the same evaluated surface points. The face, options
     * and length scale determine these points within one preparation. The placement loops read them
     * without modifying the cached values.
     * @template T
     * @param {object} face Transferred face, unchanged during the preparation.
     * @param {number} scale Source-to-working length factor.
     * @param {object} options Private preparation options that own the cache.
     * @param {string} kind Support algorithm whose result is requested.
     * @param {function(): T} build Pure computation of the local support data.
     * @returns {T} The retained or newly computed local support data.
     */
    static #unplacedSupport(face, scale, options, kind, build) {
        const byFace = WorkingSurfaceBounds.#activeWorkingBoundsCaches.get(options)?.unplaced
        if (!byFace || !face || typeof face !== 'object') {
            return build()
        }
        let entries = byFace.get(face)
        if (!entries) {
            byFace.set(face, (entries = new Map()))
        }
        // Scale is a finite positive number here, so its string form identifies it exactly.
        const key = kind + ':' + scale
        if (entries.has(key)) {
            return entries.get(key)
        }
        const value = build()
        entries.set(key, value)
        return value
    }

    /**
     * Computes one uncached support box for the current preparation.
     * @param {object} faces Faces used by the operation.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @param {number[][]} matrix Input matrix supplying `uniformScale`, `homogeneousRotation`.
     * @param {object} options Optional overrides for this operation with `pcurveBoundingFaces`, `edgeOwnerSamplingInputs`, `modelPrecision`.
     * @returns {{ min: number[], max: number[] }|null} Working surface bounds, or null when unavailable.
     */
    static #computeWorkingSurfaceBounds(faces, scale, matrix, options) {
        if (!Array.isArray(faces) || !Number.isFinite(scale) || scale <= 0) {
            return null
        }
        // An empty shape contributes no face bounds. Keep the empty box so auxiliary geometry
        // can still expand it without disabling bounds for other shapes.
        if (faces.length === 0) {
            return { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
        }
        // STEP 3D transformation preserves the proper rotation separately from its signed scale.
        // A general affine matrix cannot supply those rounding operations.
        const rotation = matrix.homogeneousRotation ?? matrix
        const scaledPlacement = matrix.homogeneousRotation && matrix.uniformScale !== 1
        if (scaledPlacement && (!Number.isFinite(matrix.uniformScale) || matrix.uniformScale === 0)) {
            return null
        }
        for (let first = 0; first < 3; first++) {
            for (let second = first; second < 3; second++) {
                const product = rotation[first].slice(0, 3).reduce((sum, value, axis) => sum + value * rotation[second][axis], 0)
                if (Math.abs(product - Number(first === second)) > 1e-12) {
                    return null
                }
            }
        }
        const isIdentity = matrix.every((row, i) => row.every((value, j) => value === Number(i === j)))
        const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
        const ownerFaces = options.pcurveBoundingFaces ?? faces
        const ranges = WorkingSurfaceBounds.#workingFaceRanges(ownerFaces, scale, options)
        const owners = { faces: ownerFaces, inputs: options.edgeOwnerSamplingInputs }
        let computedZeroGap = true
        for (const { face, surface, reach } of FaceEnclosure.arrange(faces, scale, scaledPlacement ? null : matrix)) {
            MeshingProgress.advance()
            if (reach && FaceEnclosure.isInside(reach, box)) {
                computedZeroGap = false
                continue
            }
            let apexRange
            if (surface?.type === 'cone' && !surface.vDomain && face.bounds.length &&
                face.bounds.every((bound) => bound.loopType === 'vertex' && !bound.edges.length)) {
                const settings = { ...options, lengthUnitScale: scale, modelPrecision: face.representationPrecision ?? options.modelPrecision }
                if (face.bounds.every((bound) => !isConicalApexVertex(bound, surface, settings))) {
                    // Repair removed the degenerate wires away from the cone apex.
                    // The remaining surface has an infinite V range, so set the full extent without enlarging the gap.
                    box.min.fill(-1e100)
                    box.max.fill(1e100)
                    continue
                }
                // At the cone apex the entire pcurve has one slant parameter V. Bound its constant-V circle
                // even when the transferred vertex lies slightly off the apex within tolerance.
                const slant = -(surface.radius * scale) / Trigonometry.sin(surface.semiAngle)
                const axial = slant * Trigonometry.cos(surface.semiAngle)
                apexRange = { uMin: 0, uMax: 2 * Math.PI, vMin: axial, vMax: axial, slantDomain: [slant, slant] }
            }
            // A face without wires uses its natural parameter range. An infinite nonplanar support opens every axis.
            if (face.unboundedFace && surface?.type !== 'plane') {
                box.min.fill(-1e100)
                box.max.fill(1e100)
                continue
            }
            const grid = WorkingSurfaceBounds.#evaluateNaturalGrid(face, surface, scale, options)
            if (grid) {
                for (const point of grid) {
                    BoundsMath.accumulatePoint(AffineTransform.point(point, matrix), box.min, box.max)
                }
                computedZeroGap = false
                continue
            }
            // Scaling is supported here for planes with explicit edge curves. Other supports use the placement fallback.
            if (scaledPlacement && (surface?.type !== 'plane' || !face.bounds.some((bound) => bound.edges?.length))) {
                return null
            }
            if (surface?.type !== 'plane') {
                computedZeroGap = false
            }
            if (surface?.type === 'bspline_surface') {
                const points = WorkingSurfaceBounds.#unplacedSupport(face, scale, options, 'bspline', () =>
                    BsplineFaceBounds.resolveFaceBoundingBoxSupportPoints(face, surface, {
                        ...options,
                        workingLengthScale: scale,
                        workingGeometryOutput: true
                    })
                )
                if (!points.length) {
                    return null
                }
                for (const point of points) {
                    BoundsMath.accumulatePoint(isIdentity ? point : AffineTransform.point(point, matrix), box.min, box.max)
                }
                continue
            }
            if (surface?.type === 'plane') {
                const support = resolveWorkingPlanarBounds(face, scale, matrix, options)
                if (!support) {
                    return null
                }
                if (!support.computedZeroGap) {
                    computedZeroGap = false
                }
                BoundsMath.accumulatePoint(support.min, box.min, box.max)
                BoundsMath.accumulatePoint(support.max, box.min, box.max)
                continue
            }
            if (surface?.type === 'linear_extrusion') {
                const support = WorkingSurfaceBounds.#resolveWorkingExtrusionBounds(face, surface, scale, matrix, options)
                if (!support) {
                    return null
                }
                BoundsMath.accumulatePoint(support.min, box.min, box.max)
                BoundsMath.accumulatePoint(support.max, box.min, box.max)
                continue
            }
            if (surface?.sourceSurfaceOfRevolution || surface?.type === 'surface_of_revolution') {
                const support = WorkingSurfaceBounds.#resolveWorkingRevolutionBounds(face, surface, scale, matrix, options)
                if (!support) {
                    return null
                }
                BoundsMath.accumulatePoint(support.min, box.min, box.max)
                BoundsMath.accumulatePoint(support.max, box.min, box.max)
                continue
            }
            if (!['torus', 'sphere', 'cylinder', 'cone'].includes(surface?.type)) {
                return null
            }
            const working = {
                ...surface,
                origin: surface.origin.map((value) => value * scale),
                ...(surface.type === 'torus'
                    ? { majorRadius: surface.majorRadius * scale, minorRadius: surface.minorRadius * scale }
                    : { radius: surface.radius * scale })
            }
            let range = apexRange ?? ranges?.get(face)
            if (!range) {
                range = WorkingSurfaceBounds.#resolveWorkingAnalyticFaceRange(face, surface, working, scale, options, owners)
                if (!range) {
                    return null
                }
                ranges?.set(face, range)
            }
            let support
            if (surface.type === 'sphere') {
                support = SphericalFaceBounds.resolveSphericalRangeBoundingBox(working, range, isIdentity ? null : matrix)
            } else {
                const placed = isIdentity
                    ? working
                    : {
                          ...working,
                          origin: AffineTransform.point(working.origin, matrix),
                          xAxis: transformDirection(working.xAxis, matrix),
                          yAxis: transformDirection(working.yAxis, matrix),
                          zAxis: transformDirection(working.zAxis, matrix)
                      }
                if (surface.type === 'torus') {
                    support = TorusFaceBounds.resolveRangeBoundingBox(placed, range.uMin, range.uMax, range.vMin, range.vMax)
                } else {
                    const minimum = [range.uMin, range.vMin]
                    const maximum = [range.uMax, range.vMax]
                    support =
                        surface.type === 'cylinder'
                            ? CylinderSupportBounds.resolveCylinderRangeSupportBounds(placed, minimum, maximum)
                            : resolveConicalRangeSupportBounds(placed, minimum, maximum, 1, range.slantDomain)
                }
            }
            if (!support) {
                return null
            }
            BoundsMath.accumulatePoint(support.min, box.min, box.max)
            BoundsMath.accumulatePoint(support.max, box.min, box.max)
        }
        if (computedZeroGap) {
            box.computedZeroGap = true
        }
        return box
    }

    /**
     * Evaluates a face without edges on a grid of its parameter rectangle.
     * @param {object} face Transferred face.
     * @param {object|null} surface Support in source units.
     * @param {number} scale Source-to-working length factor.
     * @param {object} options Private preparation options that own the cache.
     * @returns {number[][]|null} Points in working units before the occurrence placement, or null for a face with wires, for an unlimited
     *     support and for a support with bounds of its own.
     */
    static #evaluateNaturalGrid(face, surface, scale, options) {
        const isWhole = face.computedNaturalBoundary && ['sphere', 'torus'].includes(surface?.type) && !surface.rectangularTrimmed
        if (face.bounds.length > 0 || isWhole || ['bspline_surface', 'linear_extrusion'].includes(surface?.type)) {
            return null
        }
        return WorkingSurfaceBounds.#unplacedSupport(face, scale, options, 'rectangle', () => {
            const rectangle = resolveNaturalRectangle(surface)
            if (!rectangle) {
                return null
            }
            const [us, vs] = rectangle.domains.map(([first, last]) =>
                Array.from({ length: 33 }, (_, index) => first + ((last - first) * index) / 32)
            )
            return us.flatMap((u) =>
                vs.map((v) => AnalyticGeometry.evaluateSurface(rectangle.surface, [u, v]).position.map((value) => value * scale))
            )
        })
    }

    /**
     * Bounds the pcurves in the transferred surface parameter space, before applying the occurrence location.
     * @param {object} face Transferred face.
     * @param {object} surface Local support in source units.
     * @param {object} working Local support in working units.
     * @param {number} scale Source-to-working length factor.
     * @param {object} options Projection and healing settings.
     * @param {{faces:object[],inputs:Map|undefined}} owners Source faces and their shared edge information for this bounds pass.
     * @returns {{uMin:number,uMax:number,vMin:number,vMax:number}|null} Finite usable restriction, or unavailable.
     */
    static #resolveWorkingAnalyticFaceRange(face, surface, working, scale, options, owners) {
        if (surface.type === 'torus') {
            return TorusFaceBounds.resolveTrimmedUvRange(face, surface, { ...options, workingLengthScale: scale })
        }
        if (surface.type === 'sphere') {
            return BoundsMath.isVertexLoopOnlyFace(face)
                ? { uMin: 0, uMax: Math.PI * 2, vMin: -Math.PI / 2, vMax: Math.PI / 2 }
                : SphericalFaceBounds.resolveFacePcurveRange(face, surface, {
                      ...options,
                      workingLengthScale: scale,
                      pcurveBoundingFaces: owners.faces
                  })
        }
        if (surface.type === 'cylinder') {
            // Resolving a missing seam can change shared edges between two open periodic wires.
            // Each owner uses the replacements available at its own transfer.
            if (face.bounds.length > 1 && !owners.inputs) {
                owners.inputs = EdgePointAccess.resolveEdgeOwners(owners.faces)
            }
            const periodic = resolveCylinderFacePcurveBoundingUvs(face, surface, {
                ...options,
                edgeOwnerSamplingInputs: face.bounds.length > 1 ? owners.inputs : options.edgeOwnerSamplingInputs,
                workingLengthScale: scale
            })
            const uvWires = periodic
                ? [periodic]
                : resolveCylinderFaceWireBoundingUvs(face, surface, { ...options, workingLengthScale: scale, workingUvOutput: true })
            if (uvWires.some((wire) => !wire?.length)) {
                return null
            }
            let uMin = Infinity
            let uMax = -Infinity
            let vMin = Infinity
            let vMax = -Infinity
            for (const wire of uvWires) {
                for (const [u, v] of wire) {
                    uMin = Math.min(uMin, u)
                    uMax = Math.max(uMax, u)
                    vMin = Math.min(vMin, v)
                    vMax = Math.max(vMax, v)
                }
            }
            return { uMin, uMax, vMin, vMax }
        }
        const range = resolveTrimmedRuledAnalyticFaceBoundingUvs(face, surface, { ...options, workingLengthScale: scale })
        if (!range) {
            return null
        }
        const minimum = [range.uvMin[0], range.uvMin[1] * scale]
        const maximum = [range.uvMax[0], range.uvMax[1] * scale]
        for (const bound of face.bounds.filter((bound) => bound.loopType === 'vertex')) {
            // Surface singularity detection supplies the degenerate
            // full-U pcurve at -reference radius/sin(cone half-angle). Edge-only ranges omit it.
            const apexV = -working.radius / Trigonometry.sin(surface.semiAngle)
            const axialV = apexV * Trigonometry.cos(surface.semiAngle)
            const apexOffset = -working.radius / Math.tan(surface.semiAngle)
            const apex = working.origin.map((value, axis) => value + apexOffset * working.zAxis[axis])
            const precision = Math.max(1e-7, (Number(options.repairPrecision ?? options.modelPrecision) || 0) * scale)
            if (!bound.vertex) {
                return null
            }
            const delta = apex.map((value, axis) => value - bound.vertex[axis] * scale)
            if (Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]) > precision) {
                return null
            }
            minimum[0] = Math.min(minimum[0], 0)
            maximum[0] = Math.max(maximum[0], Math.PI * 2)
            minimum[1] = Math.min(minimum[1], axialV)
            maximum[1] = Math.max(maximum[1], axialV)
        }
        return { uMin: minimum[0], uMax: maximum[0], vMin: minimum[1], vMax: maximum[1] }
    }

    /**
     * Bounds a surface of revolution on the UV grid selected by the repaired pcurves.
     * Keep their periodic branch. Extrapolation beyond the meridian domain can leave the control hull
     * even when all weights are positive.
     * @param {object} face Source revolution face.
     * @param {object} surface Revolution descriptor or recognized analytic support.
     * @param {number} scale Length transfer.
     * @param {number[][]} matrix Rigid occurrence placement.
     * @param {object} options Projection context.
     * @returns {object|null} Working grid bounds, or unsupported stored trims.
     */
    static #resolveWorkingRevolutionBounds(face, surface, scale, matrix, options) {
        const grid = WorkingSurfaceBounds.#unplacedSupport(face, scale, options, 'revolution', () =>
            WorkingSurfaceBounds.#evaluateWorkingRevolutionGrid(face, surface, scale, options)
        )
        if (!grid) {
            return null
        }
        const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
        for (const row of grid) {
            for (const point of row) {
                BoundsMath.accumulatePoint(AffineTransform.point(point, matrix), box.min, box.max)
            }
        }
        return box
    }

    /**
     * Evaluates the local surface bounds grid of a revolution face before its occurrence placement.
     * @param {object} face Source revolution face.
     * @param {object} surface Revolution descriptor or recognized analytic support.
     * @param {number} scale Length transfer.
     * @param {object} options Projection context.
     * @returns {number[][][]|null} 33 rows of rotated meridian points in U order, or null for unsupported stored trims.
     */
    static #evaluateWorkingRevolutionGrid(face, surface, scale, options) {
        if (!FaceEnclosure.hasProjectedWire(face)) {
            return null
        }
        const copy = { ...face, bounds: face.bounds.map((bound) => ({ ...bound, edges: bound.edges.map((edge) => ({ ...edge })) })) }
        const context = buildRevolutionWirePcurveContext(copy, surface, { ...options, lengthUnitScale: scale })
        if (!context) {
            return null
        }
        const source = surface.sourceSurfaceOfRevolution ?? surface
        const [first, last] = source.basisCurve.domain ?? [-Infinity, Infinity]
        const range = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] }
        for (const samples of context.aligned) {
            const pcurve = samples[0]?.pcurve
            const parameters = samples.map((sample) => sample.parameter).sort((a, b) => a - b)
            if (!parameters.every(Number.isFinite)) {
                return null
            }
            let box
            if (pcurve?.type === 'bspline_curve') {
                box = resolvePlanarBsplineBounds(pcurve, parameters[0], parameters.at(-1), 0)
            } else if (pcurve?.type === 'line') {
                const points = [parameters[0], parameters.at(-1)].map((parameter) => StraightPcurve.evaluateSurfaceCurve(pcurve, parameter))
                box = {
                    min: [0, 1].map((axis) => LongLists.minimum(points.map((point) => point[axis]))),
                    max: [0, 1].map((axis) => LongLists.maximum(points.map((point) => point[axis])))
                }
            }
            if (!box) {
                return null
            }
            // Clip a nonperiodic trim only when it crosses a natural bound. Keep wholly extrapolated trims.
            if (!source.basisCurve.periodic) {
                if (box.min[1] < first && first < box.max[1]) {
                    box.min[1] = first
                }
                if (box.min[1] < last && last < box.max[1]) {
                    box.max[1] = last
                }
            }
            for (let axis = 0; axis < 2; axis++) {
                range.min[axis] = Math.min(range.min[axis], box.min[axis])
                range.max[axis] = Math.max(range.max[axis], box.max[axis])
            }
        }
        const working = context.workingSurface
        const [rangeU, rangeV] = NaturalRange.resolve(
            [0, 1].map((axis) => [range.min[axis], range.max[axis]]),
            [{ chains: context.aligned, isReversed: false }],
            working,
            (Number(options.repairPrecision ?? options.modelPrecision) || 1e-7) * scale
        )
        const parameters = Array.from({ length: 33 }, (_, index) => rangeV[0] + ((rangeV[1] - rangeV[0]) * index) / 32)
        const basis = working.basisCurve
        // Evaluate the meridian in a batch before rotation. Consecutive B-spline samples in the
        // same knot span share polynomial coefficients.
        const meridian =
            basis.type === 'bspline_curve'
                ? BsplineCurveGrid.evaluateBsplineCurveGridPoints(basis, parameters)
                : parameters.map((v) => {
                      if (basis.type === 'line') {
                          return basis.origin.map((value, axis) => value + v * basis.direction[axis])
                      }
                      // Combine the trigonometric terms before multiplying by the circle radius.
                      const cosine = Trigonometry.cos(v)
                      const sine = Trigonometry.sin(v)
                      return basis.origin.map((value, axis) => value + basis.radius * (cosine * basis.xAxis[axis] + sine * basis.yAxis[axis]))
                  })
        if (!meridian.length) {
            return null
        }
        const grid = []
        for (let index = 0; index < 33; index++) {
            const u = rangeU[0] + ((rangeU[1] - rangeU[0]) * index) / 32
            grid.push(LineRevolutionGeometry.rotateRevolutionMeridian(working, meridian, u))
        }
        return grid
    }

    /**
     * Bounds a linear extrusion on a 33-by-33 grid in working units.
     * Add V times the extrusion direction to the local curve point before placing each sample.
     * @param {object} face Extrusion topology with a supported finite UV range.
     * @param {object} surface Extrusion descriptor in source units.
     * @param {number} scale Source-to-working length factor.
     * @param {number[][]} matrix Working-coordinate occurrence placement.
     * @param {object} options Transfer precision and complete owner scope.
     * @returns {{min:number[],max:number[]}|null} Raw placed grid box, or unsupported range.
     */
    static #resolveWorkingExtrusionBounds(face, surface, scale, matrix, options) {
        // Standalone finite surfaces have natural edges. Center the repaired pcurves before selecting the grid interval.
        const natural = face.sourceKind === 'geometric_set_surface' && !face.bounds.length
        const workingOptions = { ...options, workingLengthScale: scale, workingUvOutput: true }
        const working = WorkingExtrusionGeometry.buildWorkingExtrusionSurface(surface, scale)
        const uShift = natural ? ExtrusionParameterTransfer.naturalExtrusionPcurveUShift(working) : 0
        const range =
            natural && working.uDomain?.every(Number.isFinite) && working.vDomain?.every(Number.isFinite)
                ? {
                      uMin: uShift ? working.uDomain[0] + uShift : working.uDomain[0],
                      uMax: uShift ? working.uDomain[1] + uShift : working.uDomain[1],
                      vMin: working.vDomain[0],
                      vMax: working.vDomain[1]
                  }
                : (resolveAnalyticExtrusionPcurveBounds(face, surface, workingOptions) ??
                  resolvePeriodicBsplineExtrusionPcurveBounds(face, surface, workingOptions) ??
                  resolveNonperiodicExtrusionPcurveBounds(face, surface, workingOptions))
        if (!range) {
            return null
        }
        const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
        const firstV = range.vMin
        const lastV = range.vMax
        const uParameters = Array.from({ length: 33 }, (_, i) => range.uMin + ((range.uMax - range.uMin) * i) / 32)
        const basisPoints = WorkingSurfaceBounds.#evaluateExtrusionBasisGrid(working.basisCurve, uParameters)
        for (let i = 0; i < uParameters.length; i++) {
            const u = uParameters[i]
            const basisPoint = basisPoints?.[i] ?? null
            for (let j = 0; j < 33; j++) {
                const v = firstV + ((lastV - firstV) * j) / 32
                const point = basisPoint
                    ? basisPoint.map((value, axis) => value + v * working.extrusionVector[axis])
                    : AnalyticGeometry.evaluateSurface(working, [u, v]).position
                BoundsMath.accumulatePoint(AffineTransform.point(point, matrix), box.min, box.max)
            }
        }
        return box
    }

    /**
     * Evaluates an extrusion profile at the grid's U coordinates. Factor out the common radius
     * for a circle. For an ellipse, add the two scaled axis contributions to the origin in order.
     * @param {object} basis Transferred curve in working units.
     * @param {number[]} parameters U coordinates of the bounding grid.
     * @returns {number[][]|null} Basis points, or null for the scalar surface evaluator.
     */
    static #evaluateExtrusionBasisGrid(basis, parameters) {
        if (basis.type === 'bspline_curve') {
            return BsplineCurveGrid.evaluateBsplineCurveGridPoints(basis, parameters)
        }
        if (basis.type !== 'circle' && basis.type !== 'ellipse') {
            return null
        }
        return parameters.map((parameter) => {
            const cosine = Trigonometry.cos(parameter)
            const sine = Trigonometry.sin(parameter)
            if (basis.type === 'circle') {
                return basis.origin.map((value, axis) => value + basis.radius * (cosine * basis.xAxis[axis] + sine * basis.yAxis[axis]))
            }
            return basis.origin.map(
                (value, axis) => value + basis.majorRadius * cosine * basis.xAxis[axis] + basis.minorRadius * sine * basis.yAxis[axis]
            )
        })
    }
}
