import { AnalyticCurveTessellation } from './analytic-curve-tessellation.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineRailSampling } from '../../bspline/rails/sampling-core.mjs'
import { EdgePointAccess } from '../../sampling/overrides/edge-point-access.mjs'
import {
    SharedEdgeSampling,
    sampleNonperiodicConicWithTangentialDeflection,
    sampleAnalyticLineOwnerPoints
} from '../../sampling/projected-line-samples.mjs'
import { EdgeSamplingSettings, hasCallbackSetting, resolveEdgeEndpointDeflectionSettings } from '../../sampling/edge-settings.mjs'
import {
    samplePeriodicMissingSeamEllipseEdge,
    PeriodicCircleSeam,
    retainTransferredCircularPolygon
} from '../../periodic/seam-edge-sampling.mjs'
import { BsplineSurfaceWire, sampleLineCurveOnSurfaceEdgePoints } from './bspline-surface-wire.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { sampleTransferredPlanarWire } from '../../planar/transferred-tolerances.mjs'
import { StepMeshingScope } from '../../../../brep/transfer/step-meshing-scope.mjs'
import { StraightPcurve } from '../../bspline/projected-pcurves/straight-pcurve.mjs'
import { CircularOwnerSplits, refineEllipseEdgeSamplesByOwnerSurfaces } from '../../pcurves/owner-pcurves.mjs'
import { DegenerateMeshingEdge } from '../../wires/shape-tolerances.mjs'
import { TransferredEdgeRange } from '../../../../brep/transfer/edge-ranges.mjs'
import { CircleSampleParameters } from '../../sampling/edge-sample-parameters.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { AnalyticPcurveProjection } from '../../pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { findClosestBsplineParameter } from '../../bspline/segment-sampling.mjs'
import { LongLists } from '../../../../runtime/data-utils.mjs'

/** Samples ordered ruled boundary loops and their initial edge points. */
export class RuledBoundarySampling {
    /**
     * Samples an ordered boundary loop into a 3D point sequence.
     *
     * @param {object} bound Face bound descriptor.
     * @param {object|null} surface Analytic surface descriptor.
     * @param {object} settings Meshing settings.
     * @returns {number[][]} Loop points in world space.
     * @internal
     */
    static sampleLoopPoints(bound, surface, settings) {
        if (surface?.type === 'torus') {
            const torusLoop = RuledWireLoops.sampleToroidalLoopPoints(bound, surface, settings)
            if (torusLoop.length >= 3) {
                return torusLoop
            }
        }

        // 3D edge sampling keeps the physical vertex at each end
        // and samples the edge curve adaptor interval for every interior node.
        return RuledWireLoops.sampleBoundaryEdgeLoopPoints(bound?.edges ?? [], surface, settings)
    }

    /**
     * Samples a single topological edge into a point sequence.
     *
     * @param {object} edge Edge descriptor.
     * @param {object} surface Analytic surface descriptor.
     * @param {object} settings Meshing settings.
     * @param {{settings: object, owners: {preparedOwners: WeakMap}}|null} [edgeWalk=null] Shared circle preparations at this wire's edge budget.
     * @returns {number[][]} Sampled 3D points in edge traversal order.
     * @internal
     */
    static sampleInitialEdgePoints(edge, surface, settings, edgeWalk = null) {
        const analyticPoints = RuledEdgeSampling.sampleAnalyticEdgePoints(edge, surface, settings, edgeWalk)
        if (analyticPoints !== null) {
            return analyticPoints
        }

        if (edge.curveType === 'ELLIPSE') {
            const ellipse = AnalyticGeometry.describeCurve(edge.curve)
            if (ellipse?.type !== 'ellipse') {
                return []
            }

            const ownerSeamSplitPoints = samplePeriodicMissingSeamEllipseEdge(edge, ellipse, settings)
            if (ownerSeamSplitPoints) {
                return ownerSeamSplitPoints
            }

            return AnalyticCurveTessellation.sampleEllipseWithTangentialDeflection(edge, ellipse, EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings))
        }

        if (edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS') {
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            if (curve?.type !== 'bspline_curve') {
                return []
            }

            if (RuledEdgeSampling.isLinearTwoPoleBsplineCurve(curve)) {
                return [edge.start, edge.end]
            }

            if (edge.sourceKind === 'curve_bounded_surface') {
                return RuledEdgeSampling.sampleCurveBoundedSurfaceBsplineEdgePoints(edge, curve, settings)
            }

            const edgePolygon = EdgePointAccess.resolveEdgePointOverride(edge, settings)
            const edgeOverride = RuledEdgeSampling.canReuseBsplineSurfaceEdgeOverride(edge, surface, settings) ? edgePolygon : null
            if (edgeOverride) {
                return edgeOverride
            }

            const sharedPlaneCylinderPoints = SharedEdgeSampling.sampleSharedPlaneCylinderBsplineClassifierEdgePoints(edge, surface, settings)
            if (sharedPlaneCylinderPoints.length >= 2) {
                return sharedPlaneCylinderPoints
            }

            // Curve tessellation uses the transferred edge and pcurve deflection,
            // independently of support-family or wire-edge counts.
            return BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgePoints(edge, surface, settings)
        }

        return []
    }

}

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

/** Samples the edges of ruled faces in the active meshing context. */
export class RuledEdgeSampling {
    /**
     * Polygons sampled so far for the face that is being meshed, by edge occurrence, and the settings records of this face.
     * @type {{records: Set<object>, polygons: Map<object, {surface: object|null, points: number[][]}>}|null}
     */
    static #face = null

    /**
     * Keeps the edge polygons that one face samples with its own settings record until the face is complete.
     * Nothing changes the edges or the settings of a face while it is meshed, so a later step can read these
     * polygons with `recallEdgePoints`. A settings record with a callback can run foreign code in between.
     * Its polygons are not kept.
     * @template T
     * @param {object} settings Settings record created for this face.
     * @param {function(): T} operation Synchronous meshing of the face.
     * @returns {T} Result of the operation.
     */
    static withFacePolygons(settings, operation) {
        const outer = RuledEdgeSampling.#face
        RuledEdgeSampling.#face = hasCallbackSetting(settings) ? null : { records: new Set([settings]), polygons: new Map() }
        try {
            return operation()
        } finally {
            RuledEdgeSampling.#face = outer
        }
    }

    /**
     * Lets the polygons sampled with a copy of the face settings count as polygons of the current face.
     *
     * A meshing step copies the settings when it needs its own cache or the healed parameter curves of the wire. The mesh ends at the
     * polygons of this step, so a later step has to read these.
     * @template {object} T
     * @param {object} settings Settings record of the face or an earlier copy of it.
     * @param {T} copy Settings with which a step samples the final polygons of the same face.
     * @returns {T} The same copy.
     */
    static shareFacePolygons(settings, copy) {
        const face = RuledEdgeSampling.#face
        if (face?.records.has(settings)) {
            face.records.add(copy)
        }
        return copy
    }

    /**
     * Keeps the polygon of an edge when it was sampled for the current face.
     * @param {object} edge Topological edge descriptor.
     * @param {object|null} surface Current surface descriptor.
     * @param {object} settings Meshing settings with which the edge was sampled.
     * @param {number[][]|{position: number[]}[]} points Points or samples in edge direction. A later polygon replaces an earlier one.
     * @returns {void}
     */
    static keepEdgePoints(edge, surface, settings, points) {
        const face = RuledEdgeSampling.#face
        if (face?.records.has(settings)) {
            face.polygons.set(edge, { surface, points })
        }
    }

    /**
     * Keeps the samples of a spline edge when they are the polygon at which the mesh of the current face ends. The end points of a
     * shape repair, the samples of another owner and samples in curve order or with a requested number of points are not.
     * @param {object} edge Topological edge descriptor.
     * @param {object} surface Support surface of the face.
     * @param {object} settings Meshing settings with which the edge was sampled.
     * @param {object} options Options with which `BsplineRailSampling` sampled the edge.
     * @param {{position: number[]}[]} samples Samples of the whole edge.
     * @returns {void}
     */
    static keepSplineSamples(edge, surface, settings, options, samples) {
        const isPartial = options.repairOnly || options.retainedSamples || options.ownerSamplingSettings || options.minimumPointCount
        if (!isPartial && options.parameterOrder !== 'curve' && samples.length >= 2) {
            RuledEdgeSampling.keepEdgePoints(edge, surface, settings, samples)
        }
    }

    /**
     * Returns the polygon of an edge that the current face already sampled, or samples the edge now.
     * @param {object} edge Topological edge descriptor.
     * @param {object|null} surface Current surface descriptor.
     * @param {object} settings Meshing settings.
     * @returns {number[][]} Retained 3D edge points in edge direction. They are shared and must not be changed.
     */
    static recallEdgePoints(edge, surface, settings) {
        const face = RuledEdgeSampling.#face
        const sampled = face?.records.has(settings) ? face.polygons.get(edge) : undefined
        if (!sampled || sampled.surface !== surface) {
            return RuledEdgeSampling.sampleEdgePoints(edge, surface, settings)
        }
        // The samples of a spline also carry its parameters.
        if (sampled.points[0]?.position) {
            sampled.points = sampled.points.map(({ position }) => position)
        }
        return sampled.points
    }

    /**
     * Binds edge discretization's circle queries to one read-only wire traversal. A different occurrence
     * budget receives its own repaired owners. An individual edge can still raise its deflection.
     * @param {object} settings Face or occurrence meshing parameters.
     * @param {{preparedOwners: WeakMap}|undefined} ownerWalk Private preparations for the face budget.
     * @returns {{settings: object, owners: {preparedOwners: WeakMap}}|null} Edge query context, or null for ordinary reads.
     */
    static createCircleWireWalk(settings, ownerWalk) {
        if (!ownerWalk) {
            return null
        }
        const edgeGate = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        return { settings: edgeGate, owners: EdgeSamplingSettings.matchesEdgeGate(settings, edgeGate) ? ownerWalk : { preparedOwners: new WeakMap() } }
    }

    /**
     * Reports whether one B-spline surface edge may consume a shared override.
     *
     * The mesher reuses topological-edge tessellation across neighboring faces. On B-spline surfaces
     * we still avoid self-referential overrides by requiring a non-B-spline co-owner before reusing a
     * sampled frontier from another face.
     *
     * @param {object} edge Edge descriptor.
     * @param {object|null} surface Hosting surface descriptor.
     * @param {{edgeOwnerSurfaceTypes?: Map<number, Set<string>>}} settings Meshing settings.
     * @returns {boolean} `true` when the shared override should be reused.
     * @internal
     */
    static canReuseBsplineSurfaceEdgeOverride(edge, surface, settings) {
        if (surface?.type !== 'bspline_surface') {
            return true
        }

        for (const owner of settings?.edgeOwnerSurfaceTypes?.get(edge.id) ?? []) {
            if (owner !== 'bspline_surface') {
                return true
            }
        }

        return false
    }

    /**
     * Samples an edge and shares circular pcurve refinement from every supported owner surface.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} surface Current surface descriptor.
     * @param {object} settings Meshing settings.
     * @param {{settings: object, owners: {preparedOwners: WeakMap}}|null} [edgeWalk=null] Circle preparation shared by this wire.
     * @param {object|null} [pcurve=null] Curve that the current face keeps for a part of an edge on its spline surface.
     * @returns {number[][]} Retained 3D edge points.
     */
    static sampleEdgePoints(edge, surface, settings, edgeWalk = null, pcurve = null) {
        const points = RuledEdgeSampling.#sampleOccurrence(edge, surface, settings, edgeWalk, pcurve)
        RuledEdgeSampling.keepEdgePoints(edge, surface, settings, points)
        return points
    }

    /**
     * Samples one edge occurrence without looking for an earlier polygon.
     * @param {object} edge Topological edge descriptor.
     * @param {object} surface Current surface descriptor.
     * @param {object} settings Meshing settings.
     * @param {{settings: object, owners: {preparedOwners: WeakMap}}|null} edgeWalk Circle preparation shared by this wire.
     * @param {object|null} pcurve Curve that the current face keeps for a part of an edge on its spline surface.
     * @returns {number[][]} Retained 3D edge points.
     */
    static #sampleOccurrence(edge, surface, settings, edgeWalk, pcurve) {
        if (edge?.curveType === 'ELLIPSE') {
            const override = EdgePointAccess.resolveEdgePointOverride(edge, EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings))
            if (override?.length >= 2) {
                return override
            }
        }
        const degenerated = edge.curveType === 'CIRCLE' ? DegenerateMeshingEdge.sampleDegeneratedCircle(edge, AnalyticGeometry.describeCurve(edge.curve), settings) : null
        if (degenerated) {
            return degenerated
        }
        // Meshing uses the retained topology access interval after topology repair cuts an edge. Its shared
        // topological vertices may lie far from those parameters and cannot recover the interval.
        const retainedRange = TransferredEdgeRange.resolveEdgeParameterRange(edge)
        if (retainedRange) {
            const curve = AnalyticGeometry.describeCurve(edge?.curve)
            if (curve?.type === 'bspline_curve') {
                return BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgePoints(edge, surface, EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings))
            }
            if (curve?.type === 'circle') {
                // The curve of a part behind the closing point of the circle has been corrected, so it needs fewer points than the
                // projection of the whole edge. Other faces on the edge only know the projection, and all of them need the same points.
                const isShared = settings.edgeOwnerSamplingInputs?.get(edge.id)?.length > 1
                const ownPcurve = isShared || surface?.type !== 'bspline_surface' ? null : pcurve
                const baseSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
                // Edge validation measures the retained edge range against its topological vertices.
                const edgeSettings = resolveEdgeEndpointDeflectionSettings(edge, curve, baseSettings, retainedRange)
                // Mesh repair can retessellate a trimmed edge after topology repair retains its
                // Topology access range. Its shared polygon supersedes the initial range walk.
                const override = EdgePointAccess.resolveEdgePointOverride(edge, edgeSettings)
                // The seam of any of its faces divides a retained interval like a whole edge.
                const shared = override ?? PeriodicCircleSeam.sampleMissingSeamEdge(edge, curve, edgeSettings)
                if (shared) {
                    // An earlier polygon can still lack the points for the other faces, like the one of a whole circle.
                    const refined = CircularOwnerSplits.refineCircularEdgeSamplesByOwnerSurfaces(edge, edgeSettings, shared, ownPcurve)
                    return retainTransferredCircularPolygon(edge, refined, settings)
                }
                const sweep = retainedRange[1] - retainedRange[0]
                const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(curve.radius, Math.abs(sweep), edgeSettings)
                const points = AnalyticCurveTessellation.sampleCircleWithCount(
                    curve,
                    edge.start,
                    count,
                    false,
                    edge.end,
                    sweep,
                    count,
                    retainedRange[0],
                    retainedRange[1]
                )
                const refined = CircularOwnerSplits.refineCircularEdgeSamplesByOwnerSurfaces(edge, edgeSettings, points, ownPcurve)
                return retainTransferredCircularPolygon(edge, refined, settings)
            }
            if (curve?.type === 'ellipse') {
                const edgeSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
                return refineEllipseEdgeSamplesByOwnerSurfaces(
                    edge,
                    edgeSettings,
                    AnalyticCurveTessellation.sampleEllipseWithTangentialDeflection(edge, curve, edgeSettings)
                )
            }
        }
        if (edge?.curveType !== 'CIRCLE') {
            const points = RuledBoundarySampling.sampleInitialEdgePoints(edge, surface, settings, edgeWalk)
            return edge?.curveType === 'ELLIPSE' ? refineEllipseEdgeSamplesByOwnerSurfaces(edge, settings, points) : points
        }
        const circle = AnalyticGeometry.describeCurve(edge.curve)
        if (circle?.type !== 'circle') {
            return []
        }
        const initial = RuledEdgeSampling.#sampleCircle(edge, circle, surface, settings, edgeWalk)
        const closed = PlanarGeometry.pointsEqual(edge.start, edge.end)
        const privateCircle = StepMeshingScope.getUnobservedGeometryState(circle) !== null && !hasCallbackSetting(settings)
        // Deflection calculation measures the endpoint gaps once before
        // Curve tessellator uses the budget for both curve sampling and pcurve deflection refinement.
        // An open wire can supply a different budget for its owner pass.
        let baseSettings = settings
        if (closed) {
            baseSettings =
                privateCircle && !edgeWalk ? initial.baseSettings : EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        }
        let edgeSettings
        if (privateCircle && initial.baseSettings === baseSettings) {
            edgeSettings = initial.edgeSettings
        } else if (
            privateCircle &&
            initial.edgeSettings === initial.baseSettings &&
            Object.is(initial.baseSettings.linearDeflection, baseSettings.linearDeflection) &&
            Object.is(initial.baseSettings.lengthUnitScale, baseSettings.lengthUnitScale) &&
            Object.is(initial.baseSettings.modelPrecision, baseSettings.modelPrecision)
        ) {
            // The same domain and tolerance leave the owner budget unchanged.
            edgeSettings = baseSettings
        } else {
            const current = AnalyticGeometry.describeCurve(edge.curve)
            const range =
                current?.type === 'circle' ? CircularRailSampling.resolveTransferredEdgeRange(edge, current, baseSettings) : null
            const endParameter =
                range && Number.isFinite(edge.trimmedSweep) ? range.startParameter + edge.trimmedSweep : range?.endParameter
            edgeSettings = range
                ? resolveEdgeEndpointDeflectionSettings(edge, current, baseSettings, [range.startParameter, endParameter])
                : baseSettings
        }
        const refined = CircularOwnerSplits.refineCircularEdgeSamplesByOwnerSurfaces(edge, edgeSettings, initial.points)
        // 3D edge sampling preserves interior curve points and the topological endpoints.
        // A new owner midpoint or a supplied polygon needs its own transfer.
        return privateCircle && initial.transferred && refined === initial.points && StepMeshingScope.hasUnobservedMeshingInput()
            ? refined
            : retainTransferredCircularPolygon(edge, refined, settings)
    }

    /**
     * Samples one synthetic curve-bounded-surface B-spline edge with curve-level deflection.
     *
     * STEP `CURVE_BOUNDED_SURFACE` loops do not provide topological pcurves or shared-edge
     * adjacency. The mesher samples their 3D boundary curves directly with tangential deflection sampling;
     * replay that curve-level walk instead of the B-Rep owner-specific cylinder and planar budgets.
     *
     * @param {object} edge Synthetic curve-bounded-surface edge descriptor.
     * @param {object} curve B-spline curve descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {number[][]} Sampled B-spline edge points.
     * @internal
     */
    static sampleCurveBoundedSurfaceBsplineEdgePoints(edge, curve, settings) {
        const startParameter = findClosestBsplineParameter(curve, edge.start)
        const endParameter = findClosestBsplineParameter(curve, edge.end)
        const parameters = TangentialDeflection.resolveBsplineParameters(curve, startParameter, endParameter, settings)
        const points = parameters.map((parameter) => BsplineCurve.evaluatePoint(curve, parameter))
        if (points.length === 0) {
            return [edge.start, edge.end]
        }

        points[0] = edge.start
        points[points.length - 1] = edge.end
        return points
    }

    /**
     * Reports whether a B-spline curve is a straight two-pole segment.
     *
     * @param {object} curve B-spline curve descriptor.
     * @returns {boolean} `true` for degree-one curves with exactly two control points.
     * @internal
     */
    static isLinearTwoPoleBsplineCurve(curve) {
        return curve?.degree === 1 && (curve?.controlPoints?.length ?? 0) === 2
    }

    /**
     * Samples lines, circles and nonperiodic conics through their edge walks.
     * @param {object} edge Topological edge descriptor.
     * @param {object|null} surface Hosting surface descriptor.
     * @param {object} settings Meshing and owner context.
     * @param {{settings: object, owners: {preparedOwners: WeakMap}}|null} [edgeWalk=null] Fixed edge budget and repaired owners for this wire.
     * @returns {number[][]|null} Samples, or null for another curve family.
     */
    static sampleAnalyticEdgePoints(edge, surface, settings, edgeWalk = null) {
        if (edge?.curveType === 'ELLIPSE') {
            const override = EdgePointAccess.resolveEdgePointOverride(edge, EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings))
            if (override?.length >= 2) {
                return override
            }
        }
        const degenerated = edge.curveType === 'CIRCLE' ? DegenerateMeshingEdge.sampleDegeneratedCircle(edge, AnalyticGeometry.describeCurve(edge.curve), settings) : null
        if (degenerated) {
            return degenerated
        }
        if (edge.curveType === 'LINE') {
            const analytic = sampleAnalyticLineOwnerPoints(edge, settings)
            if (analytic) {
                return analytic
            }
            if (surface?.type === 'bspline_surface' && !settings?.directTrimmedBsplineBoundarySampling) {
                const curve = AnalyticGeometry.describeCurve(edge.curve)
                const points = sampleLineCurveOnSurfaceEdgePoints(edge, curve, surface, settings)
                if (points.length >= 2) {
                    return points
                }
            }
            return EdgePointAccess.resolveEdgePointOverride(edge, settings) ?? [edge.start, edge.end]
        }

        if (edge.curveType === 'CIRCLE') {
            const circle = AnalyticGeometry.describeCurve(edge.curve)
            if (circle?.type !== 'circle') {
                return []
            }
            return RuledEdgeSampling.#sampleCircle(edge, circle, surface, settings, edgeWalk).points
        }

        if (edge.curveType === 'HYPERBOLA' || edge.curveType === 'PARABOLA') {
            const conic = AnalyticGeometry.describeCurve(edge.curve)
            return conic?.type === 'hyperbola' || conic?.type === 'parabola'
                ? sampleNonperiodicConicWithTangentialDeflection(edge, conic, EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings))
                : []
        }

        return null
    }

    /**
     * Samples an ordinary curve sampling circular interval or its topology repair replacements.
     * @param {object} edge Circular edge occurrence.
     * @param {object} circle Source circle descriptor.
     * @param {object|null} surface Supporting surface.
     * @param {object} settings Meshing parameters.
     * @param {{settings: object, owners: {preparedOwners: WeakMap}}|null} edgeWalk Optional prepared wire walk.
     * @returns {{points: number[][], baseSettings: object, edgeSettings: object, transferred: boolean}} Polygon,
     *     initial and endpoint-adjusted settings, and whether every station already owns its working XYZ.
     */
    static #sampleCircle(edge, circle, surface, settings, edgeWalk) {
        const baseSettings = edgeWalk?.settings ?? EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        const range = CircularRailSampling.resolveTransferredEdgeRange(edge, circle, baseSettings)
        const sweep = Number.isFinite(edge.trimmedSweep) ? edge.trimmedSweep : range.sweep
        // Mesh deflection raises the edge budget before 3D and owner-pcurve tessellation.
        const edgeSettings = resolveEdgeEndpointDeflectionSettings(
            edge,
            circle,
            baseSettings,
            [range.startParameter, Number.isFinite(edge.trimmedSweep) ? range.startParameter + sweep : range.endParameter]
        )
        // Only a shared polygon with explicit parameters preserves the original
        // edge discretization. A segment count alone cannot represent pcurve splits.
        const override = EdgePointAccess.resolveEdgePointOverride(edge, edgeSettings)
        if (
            override?.length >= 2 &&
            override.every((point) => Number.isFinite(CircleSampleParameters.getRetainedParameter(point, circle)))
        ) {
            return { points: override, baseSettings, edgeSettings, transferred: false }
        }
        // Topology repair replacement edges are tessellated independently. Their retained
        // seam parameters supply the intervals; connector lengths and host wire
        // edge counts cannot select a complementary arc or a different point floor.
        const owners = edgeSettings === baseSettings ? edgeWalk?.owners : undefined
        const seamPoints = PeriodicCircleSeam.sampleMissingSeamEdge(edge, circle, edgeSettings, owners)
        if (seamPoints) {
            return { points: retainTransferredCircularPolygon(edge, seamPoints, settings), baseSettings, edgeSettings, transferred: true }
        }
        const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(circle.radius, Math.abs(sweep), edgeSettings)
        const samplingScale = Number(edgeSettings.lengthUnitScale) || 1
        const points = AnalyticCurveTessellation.sampleCircleWithCount(
            circle,
            edge.start,
            count,
            false,
            edge.end,
            sweep,
            count,
            range.startParameter,
            Number.isFinite(edge.trimmedSweep) ? range.startParameter + sweep : range.endParameter,
            samplingScale
        )
        const bsplineOwner = RuledEdgeSampling.#resolveCirclePcurveSplitBsplineOwner(edge, surface, edgeSettings)
        if (!bsplineOwner) {
            // Curve sampling already produced point evaluation and its working-unit position at every station;
            // Edge discretization substituted the physical endpoints in sampleCircleWithCount.
            return {
                points:
                    samplingScale === (Number(settings.lengthUnitScale) || 1)
                        ? points
                        : retainTransferredCircularPolygon(edge, points, settings),
                baseSettings,
                edgeSettings,
                transferred: true
            }
        }
        const closed = PlanarGeometry.pointsEqual(edge.start, edge.end)
        const refined = RuledEdgeSampling.#splitBsplineSurfaceCircleByPcurveDeflection(
            edge, circle, surface, edgeSettings, closed ? points.slice(0, -1) : points, closed, bsplineOwner
        )
        return {
            points: retainTransferredCircularPolygon(edge, closed ? [...refined, points.at(-1)] : refined, settings),
            baseSettings,
            edgeSettings,
            transferred: true
        }
    }

    /**
     * Splits circular edge segments whose B-spline-surface pcurve midpoint exceeds the 2D deflection gate.
     *
     * Curve tessellator first samples the 3D curve and then, for non-planar faces,
     * recursively checks each pcurve segment by evaluating the surface at the UV midpoint. When that
     * midpoint falls outside the precise edge deflection from the 3D chord, the mesher inserts the curve
     * midpoint. Replaying the same generic gate preserves boundary node counts on trimmed NURBS
     * faces without using fixture-specific coordinates.
     *
     * @param {object} edge Edge descriptor.
     * @param {object} circle Analytic circle descriptor.
     * @param {object|null} surface Hosting surface descriptor.
     * @param {{linearDeflection?: number, minimumCurveLength?: number}|null} settings Meshing settings.
     * @param {number[][]} points Initial sampled circle points.
     * @param {boolean} closed Whether the sampled circle is closed.
     * @param {{edge: object, surface: object}} bsplineOwner Incident B-spline surface and its oriented edge occurrence.
     * @returns {number[][]} Split point sequence.
     * @private
     */
    static #splitBsplineSurfaceCircleByPcurveDeflection(edge, circle, surface, settings, points, closed, bsplineOwner) {
        if (closed) {
            return RuledEdgeSampling.#splitClosedBsplineSurfaceCircleByPcurveDeflection(
                bsplineOwner.edge,
                circle,
                bsplineOwner.surface,
                settings,
                points
            )
        }

        if (surface?.type !== 'bspline_surface') {
            return points
        }

        // Segment subdivision evaluates the retained 2D curve at
        // the original edge parameters. Independent inverse projection can select a
        // different surface branch near a singularity and invent extra subdivisions.
        const projectedSamples = AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(edge, surface, settings, points, {
            endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface),
            reverseProjectionWalk: BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(edge, settings, surface)
        })
        const pcurve = projectedSamples[0]?.pcurve
        if (!pcurve) {
            return points
        }
        const parameters = projectedSamples.map((sample) => sample.parameter)
        const splitParameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, circle, surface, settings, {
            evaluation: {
                /**
                 * Evaluates UV.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
                 */
                evaluateUv: (parameter) =>
                    pcurve.type === 'line'
                        ? StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)
                        : BsplineCurve.evaluatePoint(pcurve, parameter).slice(0, 2)
            }
        })
        const retainedPoints = new Map(points.map((point, index) => [parameters[index], point]))
        return splitParameters.map(
            (parameter) =>
                retainedPoints.get(parameter) ?? CircleSampleParameters.retainParameter(AnalyticGeometry.evaluateCirclePoint(circle, parameter), circle, parameter)
        )
    }

    /**
     * Resolves the B-spline owner whose pcurve can add nodes to a shared circular edge polygon.
     *
     * The mesher stores one 3D polygon per topological edge and lets every owning face's pcurve midpoint
     * checks refine it. An analytic neighbor must therefore consume insertions introduced by a
     * B-spline owner even though evaluating the same circle on the analytic surface would not request
     * those nodes itself.
     *
     * @param {object} edge Circular edge occurrence.
     * @param {object|null} surface Current owner surface.
     * @param {{edgeOwnerSamplingInputs?: Map<number, object[]>}} settings Meshing settings.
     * @returns {{edge: object, surface: object}|null} B-spline owner input, or `null`.
     * @private
     */
    static #resolveCirclePcurveSplitBsplineOwner(edge, surface, settings) {
        if (surface?.type === 'bspline_surface') {
            return { edge, surface }
        }

        for (const owner of settings?.edgeOwnerSamplingInputs?.get(edge?.id) ?? []) {
            if (owner?.surface?.type === 'bspline_surface' && owner?.edge) {
                return { edge: owner.edge, surface: owner.surface }
            }
        }
        return null
    }

    /**
     * Splits a closed circle through its generated continuous B-spline-surface pcurve.
     *
     * Projecting the two endpoints of the segment that crosses a periodic UV cut independently makes
     * their arithmetic midpoint land on the opposite side of the surface. The mesher avoids that because
     * curve projection onto a surface stores one continuous cubic pcurve for the entire closed
     * edge before curve tessellator performs its midpoint checks.
     *
     * @param {object} edge Closed circular edge descriptor.
     * @param {object} circle Circle descriptor.
     * @param {object} surface Hosting B-spline surface descriptor.
     * @param {{linearDeflection?: number}} settings Meshing settings.
     * @param {number[][]} points Initial closed-circle polygon without a duplicate endpoint.
     * @returns {number[][]} Pcurve-refined polygon without a duplicate endpoint.
     * @private
     */
    static #splitClosedBsplineSurfaceCircleByPcurveDeflection(edge, circle, surface, settings, points) {
        const closedPositions = [...points, edge.start]
        const projectedSamples = AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(edge, surface, settings, closedPositions)
        const pcurve = projectedSamples.find((sample) => sample?.pcurve)?.pcurve
        const pcurveDomain = pcurve?.domain ?? [0, Math.PI * 2]
        const parameterStep = (pcurveDomain[1] - pcurveDomain[0]) / points.length
        const parameters = [pcurveDomain[0]]
        let parameter = pcurveDomain[0]
        for (let index = 1; index < points.length; index += 1) {
            // Curve sampling advances its retained parameter accumulator by the fixed step. Recomputing each
            // point as `start + index * step` changes later midpoint gates by a few ULPs.
            parameter += parameterStep
            parameters.push(parameter)
        }
        parameters.push(pcurveDomain[1])
        if (!pcurve || parameters.length !== closedPositions.length) {
            return points
        }

        const healedPcurve = RuledEdgeSampling.#shiftClosedProjectedPcurveIntoPeriodicRange(pcurve, surface)
        const tracesClosedBsplineCircle = String(globalThis.process?.env?.TRACE_CAD_CIRCLE_EDGE_IDS ?? '')
            .split(',')
            .map((value) => Number.parseInt(value, 10))
            .includes(Number(edge?.id))
        const splitParameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, circle, surface, settings, {
            evaluation: {
                /**
                 * Evaluates UV.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
                 */
                evaluateUv: (parameter) => BsplineCurve.evaluatePoint(healedPcurve, parameter).slice(0, 2)
            },
            ...(tracesClosedBsplineCircle
                ? {
                      /**
                       * Computes on segment evaluation for edge point sampling.
                       * @param {object} trace Evaluated curve segment.
                       * @returns {void} Writes the segment to the console.
                       */
                      onSegmentEvaluation: (trace) => {
                          console.error(
                              'TRACE_CLOSED_BSPLINE_CIRCLE_GATE',
                              JSON.stringify({
                                  edgeId: edge.id,
                                  uPeriodic: surface.uPeriodic,
                                  uClosed: surface.uClosed,
                                  vPeriodic: surface.vPeriodic,
                                  vClosed: surface.vClosed,
                                  uDomain: surface.uDomain,
                                  vDomain: surface.vDomain,
                                  ...trace
                              })
                          )
                      }
                  }
                : {})
        })
        if (tracesClosedBsplineCircle) {
            console.error('TRACE_CLOSED_BSPLINE_CIRCLE_SPLIT', JSON.stringify({ edgeId: edge.id, parameters, splitParameters }))
        }
        if (splitParameters.length <= parameters.length) {
            return points
        }

        return splitParameters.slice(0, -1).map((parameter, index) => {
            if (index === 0) {
                return CircleSampleParameters.retainParameter(edge.start, circle, parameter)
            }
            return CircleSampleParameters.retainParameter(AnalyticGeometry.evaluateCirclePoint(circle, parameter), circle, parameter)
        })
    }

    /**
     * Places a continuous closed-edge pcurve on the non-negative periodic branch retained by healing.
     *
     * missing seam repair translates a winding pcurve by whole surface periods until the
     * healed classifier wire occupies one continuous range beside the principal surface domain. The
     * translation is geometrically neutral, but retaining its floating-point operation order matters
     * to the subsequent midpoint-deflection test at the periodic boundary.
     *
     * @param {object} pcurve Continuous projected B-spline pcurve.
     * @param {object} surface Hosting periodic B-spline surface.
     * @returns {object} Pcurve translated by integral surface periods where necessary.
     * @private
     */
    static #shiftClosedProjectedPcurveIntoPeriodicRange(pcurve, surface) {
        const controlPoints = pcurve?.controlPoints?.map((point) => point.slice()) ?? []
        if (controlPoints.length === 0) {
            return pcurve
        }

        for (let axis = 0; axis < 2; axis += 1) {
            const periodic =
                axis === 0 ? surface?.uPeriodic === true || surface?.uClosed === true : surface?.vPeriodic === true || surface?.vClosed === true
            const domain = axis === 0 ? surface?.uDomain : surface?.vDomain
            const period = Number(domain?.[1]) - Number(domain?.[0])
            if (!periodic || !Number.isFinite(period) || period <= 1e-12) {
                continue
            }

            let minimum = LongLists.minimum(controlPoints.map((point) => Number(point?.[axis])).filter(Number.isFinite))
            while (minimum < Number(domain[0]) - period * 1e-12) {
                for (const point of controlPoints) {
                    point[axis] += period
                }
                minimum += period
            }
        }
        return { ...pcurve, controlPoints }
    }
}
