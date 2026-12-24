import { CylinderSupportBounds, BoundsMath, CurveBounds } from './curve-geometry-bounds.mjs'
import { AffineTransform, transformDirection } from '../../../../brep/placement/transforms.mjs'
import { MeshingProgress } from '../../../../brep/transfer/step-meshing-scope.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'
import { projectSphericalParameters } from '../../../../brep/surfaces/analytic/adaptors/revolution-parameters.mjs'
import { StraightPcurve } from '../../bspline/projected-pcurves/straight-pcurve.mjs'
import { SphericalCircleOwnerCuts } from '../../sphere/patches/boundaries/periodic-seams.mjs'
import { SphericalWirePcurves, SphericalWireHealing } from '../../sphere/patches/wire-pcurves.mjs'
import { EdgePointAccess } from '../../sampling/overrides/edge-point-access.mjs'
import { SphericalCircleProjection } from '../../sphere/patches/boundaries/circle-transfer.mjs'
import { resolvePlanarBsplineBounds } from '../../../../brep/planar/geometry/bspline-bounds.mjs'
import { wireArea } from '../../planar/loops/wire-area.mjs'
import { resolveFaceRepairSettings } from '../../wires/shape-tolerances.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { MeshingBoundingGap } from './meshing-geometry-bounding-gap.mjs'
import { NaturalRange } from './natural-bound-intervals.mjs'
import {
    TorusFaceBounds,
    DEFAULT_BOUNDING_BOX_GAP,
    GEOMETRY_DEFAULT_BOUNDING_BOX_RATIO,
    faceBoundingBoxCache,
    planarBoundaryEdgeToleranceGapCache,
    bsplineSurfaceBoundingBoxCache
} from './toroidal-and-extrusion-bounds.mjs'
import { resolveTrimmedRuledAnalyticFaceBoundingBox } from '../../ruled-surfaces/face-bounds.mjs'
import { resolvePlanarLineEdgeBoundingGap } from '../closed-circles.mjs'
import { resolveStepLineEdgeEndpoints } from '../../../../brep/transfer/edge-ranges.mjs'
import { BsplinePcurveBounds } from '../../bspline/trim-control-replay.mjs'
import { evaluateBsplineSurfaceGrid } from '../../../../brep/surfaces/bspline/evaluation/surface-grid-evaluation.mjs'

const TAU = Math.PI * 2

/**
 * Applies sphere bounds calculation with global extrema and four analytic surface evaluation boundary circles.
 * The bounding routine adds the center coordinate plus or minus the radius directly when that Cartesian extremum belongs to
 * the restricted patch. Re-evaluating its UV coordinates loses the exact support
 * value and changes the shape's relative deflection after occurrence placement.
 * @param {object} surface Spherical support in the bounding coordinate unit.
 * @param {object} range Retained pcurve U/V bounds.
 * @param {number[][]|null} [matrix=null] Optional rigid placement in that unit.
 * @returns {{min:number[],max:number[]}} Raw support box.
 */
function resolveSphericalRangeSupportBounds(surface, range, matrix = null) {
    const placed = matrix
        ? {
              ...surface,
              origin: AffineTransform.point(surface.origin, matrix),
              xAxis: transformDirection(surface.xAxis, matrix),
              yAxis: transformDirection(surface.yAxis, matrix),
              zAxis: transformDirection(surface.zAxis, matrix)
          }
        : surface
    const minimum = placed.origin.map((value) => value - placed.radius)
    const maximum = placed.origin.map((value) => value + placed.radius)
    // These are sphere bounds calculation's parameter tolerance period tests.
    if (range.uMax - range.uMin >= TAU - 1e-9 && range.vMax - range.vMin >= Math.PI - 1e-9) {
        return { min: minimum, max: maximum }
    }
    const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
    for (let axis = 0; axis < 3; axis++) {
        for (const coordinate of [minimum[axis], maximum[axis]]) {
            const point = placed.origin.slice()
            point[axis] = coordinate
            let [u, v] = projectSphericalParameters(placed, point)
            const period = range.uMin + TAU - range.uMin
            u = Math.max(range.uMin, u + period * Math.ceil((range.uMin - u) / period))
            if (u >= range.uMin && u <= range.uMax && v >= range.vMin && v <= range.vMax) {
                BoundsMath.accumulatePoint(point, box.min, box.max)
            }
        }
    }
    for (const u of [range.uMin, range.uMax]) {
        const radial = CylinderSupportBounds.normalizedUnitDirection(
            placed.xAxis.map((value, axis) => Trigonometry.cos(u) * value + Trigonometry.sin(u) * placed.yAxis[axis])
        )
        const direction = CylinderSupportBounds.normalizedUnitDirection(Vector3.cross(radial, placed.zAxis))
        const frame = buildAxisFrame({ ...placed, xAxis: radial, zAxis: direction, yAxis: Vector3.cross(direction, radial) })
        CylinderSupportBounds.accumulateCircleBounds({ ...frame, radius: placed.radius }, range.vMin, range.vMax, box)
    }
    for (const v of [range.vMin, range.vMax]) {
        let frame = buildAxisFrame(placed)
        const displacement = placed.radius * Trigonometry.sin(v)
        frame.origin = frame.origin.map((value, axis) => value + displacement * placed.zAxis[axis])
        let radius = placed.radius * Trigonometry.cos(v)
        if (radius < 0) {
            frame = buildAxisFrame({ ...frame, zAxis: frame.zAxis.map((value) => -value), yAxis: frame.yAxis.map((value) => -value) })
            radius = -radius
        }
        CylinderSupportBounds.accumulateCircleBounds({ ...frame, radius }, range.uMin, range.uMax, box)
    }
    return box
}

/**
 * Builds a right-handed frame by orienting Z, orthogonalizing X and deriving Y.
 * @param {{ zAxis: unknown, yAxis: unknown, origin: unknown, xAxis: unknown }} frame Input frame supplying `zAxis`, `xAxis`, `yAxis`.
 * @returns {{ origin: unknown, xAxis: unknown, yAxis: unknown, zAxis: unknown }} axis frame.
 */
function buildAxisFrame(frame) {
    const zAxis = Vector3.dot(frame.zAxis, Vector3.cross(frame.xAxis, frame.yAxis)) > 0 ? frame.zAxis.slice() : frame.zAxis.map((value) => -value)
    const xAxis = CylinderSupportBounds.normalizedUnitDirection(Vector3.cross(zAxis, Vector3.cross(frame.xAxis, zAxis)))
    return { origin: frame.origin.slice(), xAxis, yAxis: CylinderSupportBounds.normalizedUnitDirection(Vector3.cross(zAxis, xAxis)), zAxis }
}

/** Resolves pcurve ranges and enclosing boxes for spherical faces. */
export class SphericalFaceBounds {
    static #LINEAR_COINCIDENCE_TOLERANCE = 1e-7

    /**
     * Bounds retained spherical pcurves and their inserted pole/seam edges before mesh endpoint healing.
     *
     * UV bounding box expansion bounds each transferred edge's stored pcurve and physical range
     * after wire repair has placed the pcurves in their continuous period.
     * Boundary vertex projection loses both the cubic overshoot and that period.
     * @param {object} face Topology face.
     * @param {object} surface Spherical support.
     * @param {object} [options={}] STEP transfer scale, precision and complete edge-owner scope.
     * @returns {object|null} Stored UV rectangle, or null when a wire has no pcurves.
     */
    static resolveFacePcurveRange(face, surface, options = {}) {
        if (surface?.type !== 'sphere' || !face?.bounds?.length) {
            return null
        }
        const wires = []
        const scale = Number(options.workingLengthScale) || 1
        const settings = resolveFaceRepairSettings(face, {
            ...options,
            lengthUnitScale: scale,
            repairPrecision: options.repairPrecision ?? SphericalFaceBounds.#LINEAR_COINCIDENCE_TOLERANCE / scale,
            sphericalProjectionContext: { endpoints: [], evaluators: new WeakMap() }
        })
        for (const bound of face.bounds) {
            const chains = SphericalWirePcurves.buildWirePcurves(face, bound, surface, settings)
            if (!chains) {
                return null
            }
            const points = []
            // Wire validation detects a missing seam within ten percent
            // of a complete support period in either parameter direction.
            const periods = [Math.PI * 2, Math.PI]
            const displacement = [0, 1].map((axis) => chains.reduce((sum, chain) => sum + chain.at(-1).uv[axis] - chain[0].uv[axis], 0))
            const open = periods.map((period, axis) => Math.abs(Math.abs(displacement[axis]) - period) < 0.1 * period)
            if (face.bounds.length === 1 && open.some(Boolean)) {
                // Missing seam repair's single spherical wire branch adds the pole edge
                // at latitude +π/2 or −π/2, then connects its endpoints by two meridians.
                // UV bounding box expansion bounds those retained edges together with the trim.
                if (!open[0] || open[1]) {
                    return null
                }
                const physical = SphericalFaceBounds.#resolveTransferredSphericalBounds(face, bound, settings)
                if (physical) {
                    return physical
                }
                const reverse = (face.sameSense !== false) !== (bound.sameSense !== false)
                const pole = (Math.sign(displacement[0]) * (reverse ? -1 : 1) * Math.PI) / 2
                points.push([0, pole], [Math.PI * 2, pole])
            }
            const analyticEdges = chains.map((chain, index) => ({
                pcurve: { ...chain[0].projectedUvEvaluator.surfacePcurve, evaluateUv: chain[0].projectedUvEvaluator },
                first: Math.min(chain[0].parameter, chain.at(-1).parameter),
                last: Math.max(chain[0].parameter, chain.at(-1).parameter),
                reversed: bound.edges[index].curveMatchesEdgeOrientation === false
            }))
            // The sign of the wire area determines whether an outer boundary is needed.
            // A negative isolated wire on a closed sphere removes a hole; its added
            // natural outer wire spans the complete sphere, independently of the trim.
            const hasPole = chains.some((chain) =>
                chain.some((sample) => SphericalCircleProjection.isSphericalSingularPoint(surface, sample.position, SphericalFaceBounds.#LINEAR_COINCIDENCE_TOLERANCE / scale))
            )
            const ids = bound.edges.map((edge) => edge.id)
            const hasSeam = ids.some((id, index) => id && ids.indexOf(id) !== index)
            if (
                face.bounds.length === 1 &&
                !open[0] &&
                !hasPole &&
                !hasSeam &&
                wireArea({ face: { ...face, bounds: [bound] }, analyticEdges }) < 0
            ) {
                return { uMin: 0, uMax: Math.PI * 2, vMin: -Math.PI / 2, vMax: Math.PI / 2 }
            }
            const hulls = []
            const reverse = (face.sameSense !== false) !== (bound.sameSense !== false)
            const wire = reverse ? chains.toReversed().map((chain) => chain.toReversed()) : chains
            for (const [index, chain] of wire.entries()) {
                const first = wire[(index + wire.length - 1) % wire.length].at(-1)
                const last = chain[0]
                if (hasPole && SphericalWireHealing.shouldInsertDegeneratedEdge(surface, first, last, settings)) {
                    // Degenerate edge repair stores a 2D line with the UV chord's
                    // length as its last parameter. UV bounding box expansion evaluates that line at its range
                    // ends; normalized-direction arithmetic can extend beyond either trim pole hull.
                    const du = last.uv[0] - first.uv[0]
                    const dv = last.uv[1] - first.uv[1]
                    const length = Math.sqrt(du * du + dv * dv)
                    hulls.push([first.uv, [first.uv[0] + (du / length) * length, first.uv[1] + (dv / length) * length]])
                }
                const pcurve = chain[0].projectedUvEvaluator.surfacePcurve
                if (pcurve?.type === 'line') {
                    hulls.push(chain[0].parameter > chain.at(-1).parameter ? [chain.at(-1).uv, chain[0].uv] : [chain[0].uv, chain.at(-1).uv])
                } else {
                    hulls.push(pcurve?.controlPoints)
                }
            }
            for (const hull of hulls) {
                if (!hull?.length) {
                    return null
                }
                SphericalFaceBounds.#addSphericalPcurveBounds(points, SphericalFaceBounds.#boundUvPoints(hull))
            }
            const range = SphericalFaceBounds.#sphericalUvRange(points)
            if (face.bounds.length === 1) {
                return range
            }
            wires.push({
                range: [
                    [range.uMin, range.uMax],
                    [range.vMin, range.vMax]
                ],
                chains: chains.map((chain) => chain.map((sample) => ({ ...sample, pcurve: sample.projectedUvEvaluator.surfacePcurve }))),
                isReversed: reverse
            })
        }
        // Two circles enclose the zone between them, and holes leave the rest of the sphere.
        const [[uMin, uMax], [vMin, vMax]] = NaturalRange.unite(wires, surface, settings.repairPrecision)
        return { uMin, uMax, vMin, vMax }
    }

    /**
     * Bounds a spherical UV rectangle, including its boundary isocurves and Cartesian extrema.
     * This is sphere bounds calculation's restricted support contract, with placement before bounding.
     * @param {object} surface Spherical support.
     * @param {object} range Stored UV bounds.
     * @param {number[][]|null} [matrix=null] Optional support placement.
     * @returns {{min: number[], max: number[]}} Raw support box without topological tolerance.
     */
    static resolveSphericalRangeBoundingBox(surface, range, matrix = null) {
        return resolveSphericalRangeSupportBounds(surface, range, matrix)
    }

    /**
     * Bounds the constructed pole wire and the final curve on a surface of each physical circle.
     * Topology replacement can split an edge before or after this face projects its wire. Its copied
     * 2D curve and edge interval must both survive into planar B-spline bounds calculation.
     * @param {object} face Single-wire sphere requiring a U seam.
     * @param {object} bound Original trim wire.
     * @param {object} settings Transfer precision, scale and owning topology.
     * @returns {object|null} Complete physical UV bounds when the circle transfer is available.
     */
    static #resolveTransferredSphericalBounds(face, bound, settings) {
        if (!bound.edges.every((edge) => edge.curveType === 'CIRCLE')) {
            return null
        }
        const owners = settings.edgeOwnerSamplingInputs ?? EdgePointAccess.resolveEdgeOwners(settings.pcurveBoundingFaces ?? [face])
        const owner = owners.get(bound.edges[0].id)?.find((candidate) => candidate.faceId === face.id)
        const transfer = owner && SphericalCircleOwnerCuts.resolveOwnerTransfer(owner, { ...settings, edgeOwnerSamplingInputs: owners })
        if (!transfer) {
            return null
        }
        const points = transfer.seamRange.map((u) => [u, transfer.pole])
        for (const { pieces } of transfer.edges.values()) {
            for (const { pcurve, domain } of pieces) {
                const box = pcurve.type === 'line'
                    ? SphericalFaceBounds.#boundUvPoints(domain.map((parameter) => StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)))
                    : resolvePlanarBsplineBounds(pcurve, domain[0], domain[1], 0)
                if (!box) {
                    return null
                }
                SphericalFaceBounds.#addSphericalPcurveBounds(points, box)
            }
        }
        return SphericalFaceBounds.#sphericalUvRange(points)
    }

    /**
     * UV bounding box expansion clips each edge box at either straddled nonperiodic V boundary.
     * @param {number[][]} points Points used by the operation.
     * @param {{min: number[], max: number[]}} bounds Mutable edge UV box whose latitude limits are clipped to the spherical domain.
     * @returns {void} Appends the two clamped bound corners to the supplied list.
     */
    static #addSphericalPcurveBounds(points, { min, max }) {
        if (min[1] < -Math.PI / 2 && max[1] > -Math.PI / 2) {
            min[1] = -Math.PI / 2
        }
        if (min[1] < Math.PI / 2 && max[1] > Math.PI / 2) {
            max[1] = Math.PI / 2
        }
        points.push(min, max)
    }

    /**
     * Reads the ordered union of the wire bounds as a face surface adaptor UV rectangle.
     * @param {number[][]} points Points used by the operation.
     * @returns {{ uMin: unknown, uMax: unknown, vMin: unknown, vMax: unknown }} Value.
     */
    static #sphericalUvRange(points) {
        const { min, max } = SphericalFaceBounds.#boundUvPoints(points)
        return { uMin: min[0], uMax: max[0], vMin: min[1], vMax: max[1] }
    }

    /**
     * 2D bounding box initializes from its first pole and retains the current signed zero on an equal extremum.
     * @param {number[][]} points Points used by the operation.
     * @returns {{ min: unknown, max: unknown }} Value.
     */
    static #boundUvPoints(points) {
        const min = points[0].slice(0, 2)
        const max = min.slice()
        for (const point of points) {
            for (let axis = 0; axis < 2; axis++) {
                if (point[axis] < min[axis]) {
                    min[axis] = point[axis]
                }
                if (point[axis] > max[axis]) {
                    max[axis] = point[axis]
                }
            }
        }
        return { min, max }
    }
}

/** Computes bounds and meshing tolerances from geometry and topology. */
export class MeshingBounds {
    /**
     * Resolves the model-space bounding box spanned by the supplied faces.
     *
     * @param {object[]} faces Topology faces.
     * @param {{computedPointProjectionCache?: Map<string, number[]>}} [options={}] Caller-owned exact point-projection cache.
     * @returns {{min: number[], max: number[]}} Bounding-box extrema.
     * @internal
     */
    static resolveFacesBox(faces, options = {}) {
        let min = [Infinity, Infinity, Infinity]
        let max = [-Infinity, -Infinity, -Infinity]

        const transferOptions = options?.pcurveBoundingFaces ? options : { ...options, pcurveBoundingFaces: faces }
        for (const face of faces ?? []) {
            MeshingProgress.advance()
            const surfaceBoundingBox = MeshingBounds.resolveFaceBox(face, transferOptions)
            if (surfaceBoundingBox) {
                BoundsMath.accumulatePoint(surfaceBoundingBox.min, min, max)
                BoundsMath.accumulatePoint(surfaceBoundingBox.max, min, max)
            }

            for (const bound of face.bounds ?? []) {
                // Transfer turns a VERTEX_LOOP at a surface singularity into a degenerate
                // pcurve. Its support point still bounds the face even without a 3D edge.
                if (bound.loopType === 'vertex') {
                    BoundsMath.accumulatePoint(bound.vertex, min, max)
                }
                // Shape bounding box expansion bounds non-planar faces through their trimmed
                // surface adaptor. Only planar faces union their 3D edge boxes.
                if (surfaceBoundingBox) {
                    continue
                }
                for (const edge of bound.edges ?? []) {
                    const lineEndpoints = resolveStepLineEdgeEndpoints(edge, null, options)
                    if (lineEndpoints) {
                        for (const point of lineEndpoints) {
                            BoundsMath.accumulatePoint(point, min, max)
                        }
                    } else {
                        BoundsMath.accumulatePoint(edge.start, min, max)
                        BoundsMath.accumulatePoint(edge.end, min, max)
                        CurveBounds.accumulateBoundsCurvePoints(edge, min, max, options)
                    }
                }
            }
        }

        return {
            min,
            max
        }
    }

    /**
     * Collects the unexpanded shape extrema and the gap of that same 3D bounding box.
     * @param {unknown} faces Faces used by the operation.
     * @param {{ toleranceCache?: Map<string, { edgeTolerance: number, shapeTolerance: number }>, projectionGapCache?: Map<string, number> }|null|undefined} [options={}] Optional overrides for this operation.
     * @returns {{ box: { min: number[], max: number[] }, gap: number }} Faces bounding box and gap.
     */
    static resolveFacesBoxAndGap(faces, options = {}) {
        const box = MeshingBounds.resolveFacesBox(faces, options)
        return { box, gap: MeshingBounds.resolveFacesBoxGap(faces, options, box) }
    }

    /**
     * Resolves the ordered 3D bounding box gap added after the raw shape box has been accumulated.
     *
     * The importer stores one topological edge tolerance across all owner pcurves, then uses it to widen
     * planar face boxes. Replaying that owner-wide same-parameter deviation scan recovers the missing
     * shape-box gap without relying on fixture-specific model data.
     *
     * @param {object[]} faces Topology faces.
     * @param {{toleranceCache?: Map<string, {edgeTolerance: number, shapeTolerance: number}>, projectionGapCache?: Map<string, number>}} [options={}]
     * Optional caller-scoped tolerance cache.
     * @param {{min: number[], max: number[]}|null} [box=null] Raw bounds of the same faces, if already collected.
     * @param {boolean} [withSourceEstimate=true] Keep the standalone source-extent estimate for its caller-owned tolerance cache.
     * @returns {number} Ordered bounding-box gap.
     */
    static resolveFacesBoxGap(faces, options = {}, box = null, withSourceEstimate = true) {
        let gap = (faces?.length ?? 0) > 0 ? DEFAULT_BOUNDING_BOX_GAP : 0
        const planarEdgeIds = MeshingBounds.#collectPlanarFaceEdgeIds(faces)
        // A transferred topology access edge tolerance is independent of subsequent mesh deflection.
        // Standalone source queries retain the original estimate in their caller-owned cache keys.
        const sourceEstimate =
            withSourceEstimate && planarEdgeIds.size ? MeshingBounds.#resolveBoxLinearDeflectionEstimate(faces, options, box) : undefined
        const edgeToleranceGaps = MeshingBounds.#resolvePlanarBoundaryEdgeToleranceGaps(faces, planarEdgeIds, {
            linearDeflection: sourceEstimate,
            toleranceCache: options?.toleranceCache,
            projectionGapCache: options?.projectionGapCache,
            computedPointProjectionCache: options?.computedPointProjectionCache,
            modelPrecision: options?.modelPrecision,
            workingLengthScale: options?.workingLengthScale
        })
        if (globalThis.process?.env?.TRACE_CAD_BOUNDING_GAPS === '1') {
            console.error(
                'TRACE_BOUNDING_GAPS',
                JSON.stringify({
                    faceCount: faces?.length ?? 0,
                    surfaceTypes: (faces ?? []).map((face) => AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)?.type ?? null),
                    planarEdgeCount: planarEdgeIds.size,
                    gaps: [...edgeToleranceGaps.entries()]
                        .map(([edgeId, edgeGap]) => ({ edgeId, edgeGap }))
                        .sort((left, right) => right.edgeGap - left.edgeGap)
                        .slice(0, 20)
                })
            )
        }

        for (const face of faces ?? []) {
            const faceGap = MeshingBounds.#resolveFaceBoxGap(face, edgeToleranceGaps)
            if (faceGap > gap) {
                gap = faceGap
            }
        }

        return gap
    }

    /**
     * Collects planar boundary edge ids widened by edge tolerance.
     * @param {unknown} faces Faces used by the operation.
     * @returns {Set<unknown>} Planar face edge IDs.
     */
    static #collectPlanarFaceEdgeIds(faces) {
        const edgeIds = new Set()

        for (const face of faces ?? []) {
            const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
            if (surface?.type !== 'plane') {
                continue
            }

            for (const bound of face?.bounds ?? []) {
                for (const edge of bound?.edges ?? []) {
                    if (Number.isFinite(edge?.id)) {
                        edgeIds.add(edge.id)
                    }
                }
            }
        }

        return edgeIds
    }

    /**
     * Resolves same-parameter tolerances for planar boundary edges.
     *
     * @param {object[]} faces Topology faces.
     * @param {Set<number>} planarEdgeIds Boundary edge ids used by planar faces.
     * @param {{linearDeflection?: number, toleranceCache?: Map<string, {edgeTolerance: number, shapeTolerance: number}>, projectionGapCache?: Map<string, number>}} [options={}]
     * Shape-level meshing estimates.
     * @returns {Map<number, number>} Estimated tolerance by edge id.
     */
    static #resolvePlanarBoundaryEdgeToleranceGaps(faces, planarEdgeIds, options = {}) {
        const gaps = new Map()
        const polygonLineOrigins = new Map()
        if ((planarEdgeIds?.size ?? 0) === 0) {
            return gaps
        }

        for (const face of faces ?? []) {
            const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
            if (!surface) {
                continue
            }

            let faceOptions
            for (const bound of face?.bounds ?? []) {
                for (const edge of bound?.edges ?? []) {
                    if (!planarEdgeIds.has(edge?.id)) {
                        continue
                    }

                    // Face repair sets the wire projection precision once for the face.
                    faceOptions ??= { ...resolveFaceRepairSettings(face, options), owningFace: face }
                    let edgeOptions = faceOptions
                    if (edge.sourceCurveType === 'POLY_LOOP' && Number.isFinite(edge.startVertexId) && Number.isFinite(edge.endVertexId)) {
                        // Polygon loop transfer shares a 3D line by its endpoint pair. A
                        // later reversed face keeps the first line's origin and arc-length direction.
                        const pairKey =
                            edge.startVertexId < edge.endVertexId
                                ? `${edge.startVertexId}:${edge.endVertexId}`
                                : `${edge.endVertexId}:${edge.startVertexId}`
                        if (!polygonLineOrigins.has(pairKey)) {
                            polygonLineOrigins.set(pairKey, edge.startVertexId)
                        }
                        edgeOptions = { ...edgeOptions, polylineCurveForward: polygonLineOrigins.get(pairKey) === edge.startVertexId }
                    }
                    const gap = Math.max(Number(edge.healedEdgeTolerance) || 0,
                        MeshingBounds.#resolveCachedPlanarBoundaryEdgeToleranceGap(edge, face?.surface?.entity ?? null, surface, edgeOptions))
                    if (gap > (gaps.get(edge.id) ?? 0)) {
                        gaps.set(edge.id, gap)
                    }
                }
            }
        }

        return gaps
    }

    /**
     * Computes the unexpanded source-box estimate used by standalone tolerance cache keys.
     * Physical edge tolerance comes from transfer. Shape triangulation calculates the requested
     * deflection after shape bounding box expansion has accumulated both geometric support and that tolerance.
     *
     * @param {object[]} faces Topology faces.
     * @param {object} [options={}] Caller-owned projection and precision settings.
     * @param {{min: number[], max: number[]}|null} [box=null] Unexpanded extrema of the same faces, if already collected.
     * @returns {number} Raw-box linear deflection estimate.
     * @private
     */
    static #resolveBoxLinearDeflectionEstimate(faces, options = {}, box = null) {
        const { min, max } = box ?? MeshingBounds.resolveFacesBox(faces, options)
        if (!Number.isFinite(min[0])) {
            return 1 * GEOMETRY_DEFAULT_BOUNDING_BOX_RATIO
        }

        const averageDimension = Math.max((max[0] - min[0] + (max[1] - min[1]) + (max[2] - min[2])) / 3, 1)
        return averageDimension * GEOMETRY_DEFAULT_BOUNDING_BOX_RATIO
    }

    /**
     * Resolves the raw ordered face box used by the global meshing settings.
     *
     * shape bounding box expansion does not union every face-owned edge into non-planar face bounds. Trimmed
     * B-spline faces instead use surface bounds, which narrows the convex-hull box to the poles
     * whose basis support overlaps the trimmed UV range. Replaying that pole-window keeps the global
     * shape box aligned with the face bounds that drive incremental meshing.
     *
     * @param {object} face Topology face descriptor.
     * @param {{computedPointProjectionCache?: Map<string, number[]>}} [options={}] Caller-owned exact point-projection cache.
     * @returns {{min: number[], max: number[], source: string}|null} Ordered raw face box or `null`.
     */
    static resolveFaceBox(face, options = {}) {
        if (face && faceBoundingBoxCache.has(face)) {
            const cached = faceBoundingBoxCache.get(face)
            if (cached?.source !== 'sphere_surface' || !MeshingBounds.#hasCircularTrimWire(face)) {
                return BoundsMath.cloneWithSource(cached)
            }
        }

        const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
        if (!surface) {
            if (face) {
                faceBoundingBoxCache.set(face, null)
            }
            return null
        }

        let boundingBox = null
        if (surface.type === 'bspline_surface') {
            const bsplineBoundingBox = BsplineFaceBounds.resolveSurfaceBoundingBox(face, surface, options)
            boundingBox = bsplineBoundingBox ? { ...bsplineBoundingBox, source: 'bspline_surface' } : null
        } else if (surface.type === 'torus' && face?.sourceKind !== 'curve_bounded_surface') {
            const torusBoundingBox = TorusFaceBounds.resolveTrimmedBoundingBox(face, surface)
            boundingBox = torusBoundingBox ? { ...torusBoundingBox, source: 'torus_surface' } : null
        } else if (surface.type === 'sphere' && BoundsMath.isVertexLoopOnlyFace(face)) {
            boundingBox = { ...MeshingBounds.#resolveFullSphereFaceBoundingBox(surface), source: 'sphere_surface' }
        } else if (surface.type === 'sphere') {
            const range = SphericalFaceBounds.resolveFacePcurveRange(face, surface, options)
            boundingBox = range ? { ...SphericalFaceBounds.resolveSphericalRangeBoundingBox(surface, range), source: 'sphere_surface' } : null
        } else if (surface.type === 'cylinder' || surface.type === 'cone' || surface.type === 'surface_of_revolution') {
            const ruledBoundingBox = resolveTrimmedRuledAnalyticFaceBoundingBox(face, surface, options)
            boundingBox = ruledBoundingBox ? { ...ruledBoundingBox, source: `${surface.type}_surface` } : null
        }

        // A circular sphere wire can acquire different physical pcurves in different
        // shells, including a caller-owned graph changed between two bounds queries.
        if (face && (surface.type !== 'sphere' || !MeshingBounds.#hasCircularTrimWire(face))) {
            faceBoundingBoxCache.set(face, BoundsMath.cloneWithSource(boundingBox))
        }
        return boundingBox
    }

    /**
     * Resolves the ordered topological gap contributed by one face to the global shape box.
     *
     * @param {object} face Topology face descriptor.
     * @param {Map<number, number>|null} [edgeToleranceGaps=null] Shared edge tolerances keyed by edge id.
     * @returns {number} Face-level gap contribution.
     * @private
     */
    static #resolveFaceBoxGap(face, edgeToleranceGaps = null) {
        const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
        if (!surface) {
            return 0
        }

        let gap = DEFAULT_BOUNDING_BOX_GAP
        if (surface.type !== 'plane') {
            return gap
        }

        for (const bound of face?.bounds ?? []) {
            for (const edge of bound?.edges ?? []) {
                gap = Math.max(gap, edgeToleranceGaps?.get(edge?.id) ?? MeshingBoundingGap.resolvePlanarBsplineEdgeBoundingGap(edge, surface))
            }
        }

        return gap
    }

    /**
     * Resolves an owner-surface edge tolerance with cache reuse across repeated 3D bounding box passes.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object|null} surfaceEntity STEP surface entity that owns this pcurve.
     * @param {object} surface Resolved owner surface descriptor.
     * @param {{linearDeflection?: number, toleranceCache?: Map<string, object>, projectionGapCache?: Map<string, number>}} options Shape-level meshing estimates.
     * @returns {number} Cached same-parameter edge tolerance.
     * @private
     */
    static #resolveCachedPlanarBoundaryEdgeToleranceGap(edge, surfaceEntity, surface, options) {
        if (edge?.curveType === 'LINE' && surface?.type === 'plane' && !edge?.pcurve) {
            return resolvePlanarLineEdgeBoundingGap(edge, surface, options)
        }
        if (!edge || typeof edge !== 'object' || !surfaceEntity || typeof surfaceEntity !== 'object') {
            return MeshingBoundingGap.resolveCurveOnSurfaceBsplineEdgeBoundingGap(edge, surface, options)
        }

        const deflection = MeshingBounds.#finiteOrNull(options?.linearDeflection)
        const precision = MeshingBounds.#finiteOrNull(options?.modelPrecision)
        const workingScale = MeshingBounds.#finiteOrNull(options?.workingLengthScale)
        const ownerId = options?.owningFace?.id ?? null
        const first = planarBoundaryEdgeToleranceGapCache.get(edge)
        for (let entry = first; entry; entry = entry.next) {
            if (
                entry.surfaceEntity === surfaceEntity &&
                entry.deflection === deflection &&
                entry.precision === precision &&
                entry.workingScale === workingScale &&
                entry.ownerId === ownerId
            ) {
                return entry.gap
            }
        }

        const gap = MeshingBoundingGap.resolveCurveOnSurfaceEdgeTolerance(edge, surface, options, BoundsMath.resolveSurfaceEntityCacheKey(surfaceEntity))
        planarBoundaryEdgeToleranceGapCache.set(edge, { surfaceEntity, deflection, precision, workingScale, ownerId, gap, next: first })
        return gap
    }

    /**
     * Normalizes one numeric cache input. Every value that is not finite selects the same measurement.
     * @param {unknown} value Optional budget, precision or scale.
     * @returns {number|null} Finite number, or null.
     */
    static #finiteOrNull(value) {
        const number = Number(value)
        return Number.isFinite(number) ? number : null
    }

    /**
     * Reports whether this sphere's trim can receive a circular missing-seam transfer.
     * @param {object} face Transferred face or face occurrence being processed with `bounds`.
     * @returns {boolean} Whether the input meets the circular trim wire condition.
     */
    static #hasCircularTrimWire(face) {
        const bounds = face.bounds
        return bounds?.length === 1 && bounds[0].edges?.length > 0 && bounds[0].edges.every((edge) => edge.curveType === 'CIRCLE')
    }

    /**
     * Resolves the full support box for an untrimmed spherical face.
     *
     * @param {{origin: number[], radius: number}} surface Spherical surface descriptor.
     * @returns {{min: number[], max: number[]}} Full sphere bounding box.
     * @private
     */
    static #resolveFullSphereFaceBoundingBox(surface) {
        const radius = Math.max(Number(surface?.radius) || 0, 0)
        return {
            min: [surface.origin[0] - radius, surface.origin[1] - radius, surface.origin[2] - radius],
            max: [surface.origin[0] + radius, surface.origin[1] + radius, surface.origin[2] + radius]
        }
    }
}

/** Resolves trimmed B-spline UV bounds and the control support for the spatial box. */
export class BsplineFaceBounds {
    // Surface bounding box expansion uses parameter tolerance conversion(linear tolerance),
    // which precision defines as 0.01 * 1e-7 rather than the 3D coincidenceTolerance.
    static #SURFACE_PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

    /**
     * Resolves the raw ordered box for one trimmed B-spline face.
     *
     * The bounding routine restricts trimmed B-spline surface bounds to the poles whose basis support overlaps the
     * trimmed UV window. Using the full control net makes the JavaScript shape box too wide on the
     * compact shoulder faces and shifts the global deflection that controls retained donor steps.
     *
     * @param {object} face Topology face descriptor.
     * @param {object|null} [resolvedSurface=null] Optional pre-resolved B-spline surface descriptor.
     * @param {object} [options={}] Transfer precision, working units and complete face scope.
     * @returns {{min: number[], max: number[]}|null} Ordered raw B-spline face box or `null`.
     */
    static resolveSurfaceBoundingBox(face, resolvedSurface = null, options = {}) {
        if (face && bsplineSurfaceBoundingBoxCache.has(face)) {
            return BoundsMath.clone(bsplineSurfaceBoundingBoxCache.get(face))
        }

        const surface = resolvedSurface ?? AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
        if (surface?.type !== 'bspline_surface') {
            if (face) {
                bsplineSurfaceBoundingBoxCache.set(face, null)
            }
            return null
        }

        if ((surface.controlPoints?.length ?? 0) === 0 || (surface.controlPoints?.[0]?.length ?? 0) === 0) {
            if (face) {
                bsplineSurfaceBoundingBoxCache.set(face, null)
            }
            return null
        }

        const points = BsplineFaceBounds.#resolveBsplineSurfaceBoundingPoints(face, surface, options)
        const boundingBox = {
            min: [Infinity, Infinity, Infinity],
            max: [-Infinity, -Infinity, -Infinity]
        }

        for (const point of points) {
            BoundsMath.accumulatePoint(point, boundingBox.min, boundingBox.max)
        }

        const result = Number.isFinite(boundingBox.min[0]) ? boundingBox : null
        if (face) {
            bsplineSurfaceBoundingBoxCache.set(face, BoundsMath.clone(result))
        }
        return result
    }

    /**
     * Returns the ordered support points that drive one face's raw bounding box.
     *
     * shape bounding box expansion applies placement before the final axis-aligned box is computed. Transforming
     * an already axis-aligned local box overestimates rotated B-spline labels, so callers that apply a
     * placement need the actual support poles instead of only the local min/max pair.
     *
     * @param {object} face Topology face descriptor.
     * @param {object|null} [resolvedSurface=null] Optional pre-resolved surface descriptor.
     * @param {object} [options={}] Transfer precision, working units and complete face scope.
     * @returns {number[][]} Local support points for placed bounding-box accumulation.
     */
    static resolveFaceBoundingBoxSupportPoints(face, resolvedSurface = null, options = {}) {
        if (face?.storedTriangulation) {
            return face.storedTriangulation.positions
        }
        const surface = resolvedSurface ?? AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
        if (surface?.type !== 'bspline_surface') {
            return []
        }

        if ((surface.controlPoints?.length ?? 0) === 0 || (surface.controlPoints?.[0]?.length ?? 0) === 0) {
            return []
        }

        return BsplineFaceBounds.#resolveBsplineSurfaceBoundingPoints(face, surface, options)
    }

    /**
     * Resolves the trimmed UV range of one B-spline face from its boundary pcurves.
     *
     * UV bounding box expansion bounds the stored pcurve of every edge, clips it against the natural
     * surface domain and unites the boxes. Only a face without edges or without pcurves gets the
     * natural bounds of its surface.
     *
     * @param {object} face Topology face descriptor.
     * @param {object} surface B-spline surface descriptor.
     * @param {object} [options={}] Transfer precision, working units and complete face scope.
     * @returns {{uMin: number, uMax: number, vMin: number, vMax: number}} Face-local UV range.
     * @internal
     */
    static resolveSurfaceTrimmedUvBounds(face, surface, options = {}) {
        return (
            BsplinePcurveBounds.resolve(face, surface, options) ?? {
                uMin: surface.uDomain?.[0] ?? 0,
                uMax: surface.uDomain?.[1] ?? 0,
                vMin: surface.vDomain?.[0] ?? 0,
                vMax: surface.vDomain?.[1] ?? 0
            }
        )
    }

    /**
     * Applies active control point range calculation for one trimmed parameter interval.
     *
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} degree Spline degree for the axis.
     * @param {number} poleCount Number of poles on the axis.
     * @param {number} firstParameter Trimmed interval start.
     * @param {number} lastParameter Trimmed interval end.
     * @param {{periodic?:boolean,knots?:number[],multiplicities?:number[]}} [options={}] Unique-knot storage.
     * @returns {number[]} Pole indices whose basis support overlaps the trimmed range.
     * @internal
     */
    static resolveSurfaceSupportPoleIndices(knotVector, degree, poleCount, firstParameter, lastParameter, options = {}) {
        const domainStart = knotVector[degree]
        const domainEnd = knotVector[knotVector.length - degree - 1]
        if (firstParameter <= domainStart && lastParameter >= domainEnd) {
            return Array.from({ length: poleCount }, (_, index) => index)
        }
        const periodic = options.periodic === true
        const knots = options.knots ?? [...new Set(knotVector)].filter((knot) => !periodic || (knot >= domainStart && knot <= domainEnd))
        const multiplicities = options.multiplicities ?? knots.map((knot) => knotVector.filter((value) => value === knot).length)
        let firstKnot = -1
        let lastKnot = -1
        for (let index = 0; index < knots.length; index += 1) {
            // Knot interval search's dichotomy uses strict <, retaining the preceding
            // interval when a trim parameter equals an interior unique knot.
            if (knots[index] < firstParameter) {
                firstKnot = index
            }
            if (knots[index] < lastParameter) {
                lastKnot = index
            }
        }
        firstKnot = Math.max(0, Math.min(knots.length - 1, firstKnot))
        lastKnot = Math.max(0, Math.min(knots.length - 1, lastKnot + 1))
        // Control point index subtracts the first multiplicity for periodic
        // storage, and degree+1 for a nonperiodic control net.
        const shift = periodic ? multiplicities[0] : degree + 1
        const firstPole = Math.max(0, multiplicities.slice(0, firstKnot + 1).reduce((sum, value) => sum + value, 0) - shift)
        let lastPole = multiplicities.slice(0, lastKnot + 1).reduce((sum, value) => sum + value, 0) - shift + degree - multiplicities[lastKnot]
        if (!periodic) {
            lastPole = Math.min(lastPole, poleCount - 1)
        }
        return Array.from({ length: Math.max(0, lastPole - firstPole + 1) }, (_, index) => (firstPole + index) % poleCount)
    }

    /**
     * Resolves the exact point set used by to bound one trimmed B-spline surface.
     *
     * surface bounds uses a support-pole convex hull while all trim parameters stay inside the
     * underlying surface bounds. If any trim parameter lies outside those bounds, it evaluates a
     * uniform grid on the analytic continuation instead. Keeping this branch shared between local and
     * placed boxes avoids transforming an already axis-aligned box.
     *
     * @param {object} face Topology face descriptor.
     * @param {object} surface B-spline surface descriptor.
     * @param {object} [options={}] Transfer precision, working units and complete face scope.
     * @returns {number[][]} Surface points accumulated into the ordered bounding box.
     * @private
     */
    static #resolveBsplineSurfaceBoundingPoints(face, surface, options = {}) {
        const trimmedUvBounds = BsplineFaceBounds.resolveSurfaceTrimmedUvBounds(face, surface, options)
        if (options.workingGeometryOutput) {
            const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
            if (scale !== 1) {
                surface = {
                    ...surface,
                    controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * scale)))
                }
            }
        }
        if (BsplineFaceBounds.#bsplineTrimBoundsUseGrid(surface, trimmedUvBounds)) {
            return BsplineFaceBounds.#sampleBsplineSurfaceBoundingGrid(surface, trimmedUvBounds)
        }

        const uPoleCount = surface.controlPoints?.length ?? 0
        const vPoleCount = surface.controlPoints?.[0]?.length ?? 0
        const uIndices = BsplineFaceBounds.resolveSurfaceSupportPoleIndices(
            surface.uKnotVector,
            surface.uDegree,
            uPoleCount,
            trimmedUvBounds.uMin,
            trimmedUvBounds.uMax,
            { periodic: surface.uPeriodic, knots: surface.uKnots, multiplicities: surface.uMultiplicities }
        )
        const vIndices = BsplineFaceBounds.resolveSurfaceSupportPoleIndices(
            surface.vKnotVector,
            surface.vDegree,
            vPoleCount,
            trimmedUvBounds.vMin,
            trimmedUvBounds.vMax,
            { periodic: surface.vPeriodic, knots: surface.vKnots, multiplicities: surface.vMultiplicities }
        )
        const points = []
        for (const uIndex of uIndices) {
            for (const vIndex of vIndices) {
                const point = surface.controlPoints?.[uIndex]?.[vIndex]
                if (Array.isArray(point) && point.length >= 3) {
                    points.push(point)
                }
            }
        }

        return points
    }

    /**
     * Reports whether the solver falls back from its B-spline convex hull to continuation-grid evaluation.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {{uMin: number, uMax: number, vMin: number, vMax: number}} bounds Trimmed adaptor range.
     * @returns {boolean} Whether any trim limit lies outside the underlying geometry domain.
     * @private
     */
    static #bsplineTrimBoundsUseGrid(surface, bounds) {
        const uDomain = surface?.uDomain ?? [0, 0]
        const vDomain = surface?.vDomain ?? [0, 0]
        return (
            bounds.uMin < uDomain[0] - BsplineFaceBounds.#SURFACE_PARAMETRIC_COINCIDENCE_TOLERANCE ||
            bounds.uMax > uDomain[1] + BsplineFaceBounds.#SURFACE_PARAMETRIC_COINCIDENCE_TOLERANCE ||
            bounds.vMin < vDomain[0] - BsplineFaceBounds.#SURFACE_PARAMETRIC_COINCIDENCE_TOLERANCE ||
            bounds.vMax > vDomain[1] + BsplineFaceBounds.#SURFACE_PARAMETRIC_COINCIDENCE_TOLERANCE
        )
    }

    /**
     * Samples the uniform B-spline continuation grid used by surface bounds.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {{uMin: number, uMax: number, vMin: number, vMax: number}} bounds Trimmed adaptor range.
     * @returns {number[][]} Evaluated continuation-grid points.
     * @private
     */
    static #sampleBsplineSurfaceBoundingGrid(surface, bounds) {
        const uSampleCount = BsplineFaceBounds.#resolveBsplineSurfaceBoundingSampleCount(surface.uDegree, surface.uKnots?.length ?? 0)
        const vSampleCount = BsplineFaceBounds.#resolveBsplineSurfaceBoundingSampleCount(surface.vDegree, surface.vKnots?.length ?? 0)
        const uParameters = Array.from(
            { length: uSampleCount },
            (_, index) => bounds.uMin + ((bounds.uMax - bounds.uMin) * index) / (uSampleCount - 1)
        )
        const vParameters = Array.from(
            { length: vSampleCount },
            (_, index) => bounds.vMin + ((bounds.vMax - bounds.vMin) * index) / (vSampleCount - 1)
        )
        // Surface bounds delegates continuation bounds to surface grid evaluator;
        // basis summation changes the relative meshing budget even at identical UVs.
        return evaluateBsplineSurfaceGrid(surface, uParameters, vParameters).flat()
    }

    /**
     * Resolves the bounded grid size for one B-spline surface axis.
     *
     * @param {number} degree B-spline degree on the axis.
     * @param {number} uniqueKnotCount Number of unique knots on the axis.
     * @returns {number} Uniform grid sample count, capped like surface bounds.
     * @private
     */
    static #resolveBsplineSurfaceBoundingSampleCount(degree, uniqueKnotCount) {
        return Math.max(2, Math.min(50, 2 * (degree + 1) * Math.max(uniqueKnotCount - 1, 1)))
    }
}
