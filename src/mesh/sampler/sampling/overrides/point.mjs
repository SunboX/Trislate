import { TransferredEdgeRange } from '../../../../brep/transfer/edge-ranges.mjs'
import { MeshingProgress } from '../../../../brep/transfer/step-meshing-scope.mjs'
import { BsplineSampleParameters } from '../../bspline/sample-parameters.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { WorkingTangentialCurve } from '../../bspline/rails/working-tangential-curve.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { RuledEdgeSampling } from '../../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { CircleSampleParameters } from '../edge-sample-parameters.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { PcurveEvaluation } from '../../bspline/rails/curve-on-surface-evaluation.mjs'
import { BsplineRailSampling } from '../../bspline/rails/sampling-core.mjs'
import { EdgeSamplingSettings, resolveEdgeEndpointDeflectionSettings } from '../edge-settings.mjs'
import { TorusEdgePolygons } from '../../torus/trimmed-faces/missing-seam.mjs'
import { EdgePointAccess, appendSharedBsplineOwnerPointOverrides, retainSharedOwnerVertexEndpoints } from './edge-point-access.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { PeriodicCircleSeam, retainTransferredCircularPolygon } from '../../periodic/seam-edge-sampling.mjs'
import { sampleMixedSphericalBoundaryEdges } from '../../sphere/edge-amplification.mjs'

/** Collects shared edge point overrides and prepares their owner inputs. */
export class EdgePointOverrides {
    /**
     * Builds the shared point chains consumed by all incident face samplers.
     * @param {unknown} faces Faces used by the operation.
     * @param {object|null|undefined} settings Meshing settings for the current face or occurrence with `lengthUnitScale`.
     * @returns {Map<unknown, unknown>} Edge point overrides.
     */
    static build(faces, settings) {
        const overrides = new Map()

        EdgePointOverrides.#publish(faces, settings, overrides)
        EdgePointOverrides.#enforceTangentialBsplinePointFloors(faces, settings, overrides)
        // Retained parameters belong to the shared topological polygon and must survive worker cloning.
        for (const face of faces ?? []) {
            for (const edge of (face.bounds ?? []).flatMap((bound) => bound.edges ?? [])) {
                const override = overrides.get(edge.id)
                if (!override) {
                    continue
                }
                override.initialNodeCount ??= BsplineSampleParameters.getRetainedInitialNodeCount(override.points[0], edge.curve)
                if (!override.parameters) {
                    const parameters = BsplineSampleParameters.buildRetainedBsplineOverrideParameters(edge, override.points)
                    if (parameters) {
                        override.parameters = parameters
                    }
                }
                if (edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS' && override.parameters && !override.storedWorkingPoints) {
                    EdgePointOverrides.#retainTransferredBsplinePolygon(edge, override, Number(settings?.lengthUnitScale) || 1)
                }
                if (edge.curveType === 'CIRCLE' && !override.storedWorkingPoints) {
                    const circle = AnalyticGeometry.describeCurve(edge.curve)
                    const scale = Number(settings?.lengthUnitScale) || 1
                    retainTransferredCircularPolygon({ ...edge, start: override.start, end: override.end }, override.points, settings)
                    override.circularParameters = override.points.map((point) => CircleSampleParameters.getRetainedParameter(point, circle))
                    override.storedWorkingPoints = override.points.map((point) => WorkingPoint.read(point, scale)
                        ?? point.map((value) => value * scale))
                    override.workingPointScale = scale
                    const physicalVertices = []
                    override.points.forEach((point, index) => {
                        if (WorkingPoint.isRetainedPhysicalVertex(point, scale)) {
                            physicalVertices.push(index)
                        }
                    })
                    if (physicalVertices.length) {
                        override.physicalVertexIndices = physicalVertices
                    }
                }
            }
        }
        return overrides
    }

    /**
     * Finds out whether a shape retains any shared polygon, for callers that rebuild all of them at an occurrence placement.
     * Every producer visits the faces one by one and reads the co-owners from the settings, so a face publishes
     * its first polygon alone as it does beside the others. Later stages of `build` only complete or replace
     * published polygons. The result is therefore empty exactly when `build` returns an empty Map.
     * @param {object[]|null|undefined} faces Supported topology faces.
     * @param {object} settings Meshing settings with the edge owners of the whole shape.
     * @returns {Map<number, object>} Empty Map, or the unfinished polygons of the first face that retains any.
     */
    static findFirst(faces, settings) {
        const overrides = new Map()
        for (const face of faces ?? []) {
            EdgePointOverrides.#publish([face], settings, overrides)
            if (overrides.size > 0) {
                break
            }
        }
        return overrides
    }

    /**
     * Runs the producers of shared polygons in publication order; a polygon already published keeps its edge.
     * @param {object[]|null|undefined} faces Supported topology faces.
     * @param {object|null|undefined} settings Meshing settings and edge owners.
     * @param {Map<number, object>} overrides Shared edge polygons under construction.
     * @returns {void}
     */
    static #publish(faces, settings, overrides) {
        EdgePointOverrides.#appendSharedToroidalCornerCirclePointOverrides(faces, settings, overrides)
        EdgePointOverrides.#appendSharedToroidalCylinderCirclePointOverrides(faces, settings, overrides)
        EdgePointOverrides.#appendSharedSphericalCornerCirclePointOverrides(faces, settings, overrides)
        EdgePointOverrides.#appendSharedSphericalCirclePointOverrides(faces, settings, overrides)
        EdgePointOverrides.#appendSharedPlanarBsplinePointOverrides(faces, settings, overrides)
        appendSharedBsplineOwnerPointOverrides(faces, settings, overrides)
        // Do not preselect a cylinder as the donor for every shared spline: the solver
        // Reverse face ordering visits B-spline, toroidal and conical owners before it.
        // The common edge sampler retains the ordered pcurve-owner walk instead.
        EdgePointOverrides.#appendSharedAnalyticBsplinePointOverrides(faces, settings, overrides)
    }

    /**
     * Reuses analytic donor rail samples on neighboring B-spline faces.
     *
     * The mesher tessellates a shared topological edge once and lets both owners reference that same
     * retained polyline. The linear-extrusion and cylinder donors already reproduce the exact working
     * retained parameters on their shared B-spline rails, so promoting those sampled polylines into
     * the shared-edge override map lets adjacent B-spline faces reuse the donor frontier verbatim.
     *
     * @param {object[]} faces Supported topology faces.
     * @param {{edgeOwnerSurfaceTypes?: Map<number, Set<string>>}} settings Meshing settings.
     * @param {Map<number, {start: number[], end: number[], points: number[][]}>} overrides Shared edge overrides under construction.
     * @returns {void}
     * @private
     */
    static #appendSharedAnalyticBsplinePointOverrides(faces, settings, overrides) {
        for (const face of faces ?? []) {
            const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
            if ((face?.bounds?.length ?? 0) !== 1 || !EdgePointOverrides.#isSharedAnalyticBsplineDonorSurface(surface)) {
                continue
            }

            for (const edge of face.bounds[0]?.edges ?? []) {
                if (
                    edge.curveType !== 'B_SPLINE_CURVE_WITH_KNOTS' ||
                    overrides.has(edge.id) ||
                    !settings?.edgeOwnerSurfaceTypes?.get(edge.id)?.has('bspline_surface')
                ) {
                    continue
                }

                const donorPoints =
                    surface?.type === 'linear_extrusion'
                        ? BsplineRailSampling.sampleLinearExtrusionSurfaceRailEdgePoints(edge, surface, settings)
                        : BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgePoints(edge, surface, settings)
                const curve = AnalyticGeometry.describeCurve(edge.curve)
                const tangentialPoints = EdgePointOverrides.#sampleTangentialBsplineEdgePoints(edge, curve, settings)
                const sampledPoints = tangentialPoints.length > donorPoints.length ? tangentialPoints : donorPoints
                const points = EdgePointOverrides.#normalizeSharedAnalyticBsplineOverridePoints(edge, sampledPoints)
                if (points.length < 2) {
                    continue
                }

                overrides.set(edge.id, {
                    start: edge.start.slice(),
                    end: edge.end.slice(),
                    points
                })
            }
        }
    }

    /**
     * Reports whether one analytic surface can donate exact shared B-spline rail samples.
     *
     * @param {object|null} surface Surface descriptor.
     * @returns {boolean} `true` when the surface preserves the shared rail points.
     * @private
     */
    static #isSharedAnalyticBsplineDonorSurface(surface) {
        return surface?.type === 'linear_extrusion' || surface?.type === 'cylinder'
    }

    /**
     * Normalizes one sampled donor rail into a reusable shared-edge override.
     *
     * Shared topological-edge overrides must start and end on the exact edge endpoints so both owners
     * can reuse the same point chain regardless of rounding drift in the donor sampler.
     *
     * @param {object} edge Edge descriptor.
     * @param {number[][]} points Sampled donor points in edge orientation.
     * @returns {number[][]} Normalized override points or an empty array when the donor sample does not align.
     * @private
     */
    static #normalizeSharedAnalyticBsplineOverridePoints(edge, points) {
        if ((points?.length ?? 0) < 2) {
            return []
        }

        if (CircularRailSampling.pointDistance(points[0], edge.start) > 1e-5 || CircularRailSampling.pointDistance(points[points.length - 1], edge.end) > 1e-5) {
            return []
        }

        const circle = edge.curveType === 'CIRCLE' ? AnalyticGeometry.describeCurve(edge.curve) : null
        return points.map((point, index) => {
            const copy = BsplineSampleParameters.copyRetainedParameter(
                point,
                index === 0 ? edge.start.slice() : index === points.length - 1 ? edge.end.slice() : point.slice()
            )
            const parameter = circle ? CircleSampleParameters.getRetainedParameter(point, circle) : null
            if (parameter !== null && copy.every((value, axis) => value === point[axis])) {
                CircleSampleParameters.retainParameter(copy, circle, parameter)
            }
            return copy
        })
    }

    /**
     * Publishes one physical B-spline edge polygon for its planar and non-planar owners.
     * 3D edge sampling takes the topological vertices and the
     * curve tessellator's retained parameters. Curve tessellation checks each
     * non-planar pcurve before 2D tessellation uses that same polygon on every face.
     * @param {object[]} faces Supported topology faces.
     * @param {object} settings Meshing settings and edge owners.
     * @param {Map<number,object>} overrides Shared edge polygons under construction.
     * @returns {void}
     */
    static #appendSharedPlanarBsplinePointOverrides(faces, settings, overrides) {
        let edgeSettings
        for (const face of faces ?? []) {
            MeshingProgress.advance(0.5)
            const surface = AnalyticGeometry.describeSurface(face?.surface?.entity)
            if (surface?.type !== 'plane') {
                continue
            }
            for (const bound of face.bounds ?? []) {
                for (const edge of bound.edges ?? []) {
                    if (edge.curveType !== 'B_SPLINE_CURVE_WITH_KNOTS' || overrides.has(edge.id)) {
                        continue
                    }
                    const owners = settings?.edgeOwnerSurfaceTypes?.get(edge.id)
                    // Cylindrical owners read their retained polygon after mesh repair's possible edge amplification.
                    if (!owners || owners.size < 2 || owners.has('cylinder')) {
                        continue
                    }
                    edgeSettings ??= { ...EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings), edgePointOverrides: null }
                    const samples = BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, edgeSettings)
                    // Topology replacement substitutes each physical child on every incident face. Its
                    // separate parameter range cannot be published as the original edge.
                    if (samples.computedSplitSampleChains) {
                        continue
                    }
                    const points = retainSharedOwnerVertexEndpoints(
                        edge,
                        samples.map((sample) => BsplineSampleParameters.retainParameter(sample.position, edge.curve, sample.parameter))
                    )
                    if (points.length >= 2) {
                        overrides.set(edge.id, { start: edge.start.slice(), end: edge.end.slice(), points })
                    }
                }
            }
        }
    }

    /**
     * Reuses the exact torus-circle points on neighboring B-spline trims.
     *
     * The mesher tessellates these torus-owned circle trims once and lets the adjacent B-spline cap
     * faces reference that same retained point chain. Feeding the live torus replay into the shared
     * override map keeps both owners on the same frontier instead of rebuilding the circle locally.
     *
     * @param {object[]} faces Supported topology faces.
     * @param {{edgeOwnerSurfaceTypes?: Map<number, Set<string>>}} settings Meshing settings.
     * @param {Map<number, {start: number[], end: number[], points: number[][]}>} overrides Shared edge overrides under construction.
     * @returns {void}
     * @private
     */
    static #appendSharedToroidalCornerCirclePointOverrides(faces, settings, overrides) {
        for (const face of faces ?? []) {
            const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
            if (surface?.type !== 'torus') {
                continue
            }

            for (const edge of face?.bounds?.[0]?.edges ?? []) {
                if (
                    edge.curveType !== 'CIRCLE' ||
                    overrides.has(edge.id) ||
                    !settings?.edgeOwnerSurfaceTypes?.get(edge.id)?.has('bspline_surface')
                ) {
                    continue
                }

                // The seams of the two faces can divide the circle. Its parts then have points of their own.
                if (PeriodicCircleSeam.resolveMissingSeamCuts(edge, AnalyticGeometry.describeCurve(edge.curve), settings)) {
                    continue
                }
                const points = EdgePointAccess.orientEdgeOverridePoints(edge, TorusEdgePolygons.resolveCornerSharedEdgePoints(edge, surface, settings))
                if (points.length < 2) {
                    continue
                }

                overrides.set(edge.id, {
                    start: edge.start.slice(),
                    end: edge.end.slice(),
                    points
                })
            }
        }
    }

    /**
     * Publishes circular edge polygons shared by torus and cylinder faces.
     *
     * Curve tessellation setup uses tangential deflection sampling on the original 3D curve.
     * Both owners reference that polygon; the torus surface-node lattice never supplies edge points.
     * Retaining the curve parameters also avoids projecting those points back onto the cylinder.
     *
     * @param {object[]} faces Supported topology faces.
     * @param {{edgeOwnerSurfaceTypes?: Map<number, Set<string>>}} settings Meshing settings.
     * @param {Map<number, {start: number[], end: number[], points: number[][]}>} overrides Shared edge overrides under construction.
     * @returns {void}
     * @private
     */
    static #appendSharedToroidalCylinderCirclePointOverrides(faces, settings, overrides) {
        for (const face of faces ?? []) {
            const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
            if (surface?.type !== 'torus') {
                continue
            }

            for (const edge of face?.bounds?.[0]?.edges ?? []) {
                if (edge.curveType !== 'CIRCLE' || overrides.has(edge.id) || !settings?.edgeOwnerSurfaceTypes?.get(edge.id)?.has('cylinder')) {
                    continue
                }

                const points = EdgePointAccess.orientEdgeOverridePoints(edge, TorusEdgePolygons.resolveCornerEdgePoints(edge, surface, settings))
                if (points.length < 2) {
                    continue
                }

                overrides.set(edge.id, {
                    start: edge.start.slice(),
                    end: edge.end.slice(),
                    points
                })
            }
        }
    }

    /**
     * Publishes spherical pcurve edge sampling for neighboring cylindrical faces.
     *
     * The mesher tessellates each topological edge once. A sphere's non-planar pcurve may add
     * subdivisions to the initial 3D curve polygon; neighboring faces reuse those points.
     *
     * @param {object[]} faces Supported topology faces.
     * @param {object} settings Meshing settings and edge owner types.
     * @param {Map<number, object>} overrides Shared edge point overrides.
     * @returns {void}
     */
    static #appendSharedSphericalCornerCirclePointOverrides(faces, settings, overrides) {
        for (const face of faces ?? []) {
            const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
            if (surface?.type !== 'sphere') {
                continue
            }
            const chains = sampleMixedSphericalBoundaryEdges(face, surface, settings)
            for (const [index, points] of chains.entries()) {
                const edge = face.bounds[0].edges[index]
                if (edge.curveType !== 'CIRCLE' || !settings?.edgeOwnerSurfaceTypes?.get(edge.id)?.has('cylinder') || points.length < 2) {
                    continue
                }
                overrides.set(edge.id, { start: edge.start.slice(), end: edge.end.slice(), points })
            }
        }
    }

    /**
     * Reuses pcurve-split spherical circle points on adjacent cylindrical faces.
     *
     * The mesher tessellates one topological edge once, then pcurve deflection refinement
     * can add extra points for each non-planar pcurve owner. Publish the resulting shared edge chain
     * before adjacent cylindrical faces sample the same topological edge.
     *
     * @param {object[]} faces Supported topology faces.
     * @param {{edgeOwnerSurfaceTypes?: Map<number, Set<string>>, linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @param {Map<number, {start: number[], end: number[], points: number[][]}>} overrides Shared edge overrides under construction.
     * @returns {void}
     * @private
     */
    static #appendSharedSphericalCirclePointOverrides(faces, settings, overrides) {
        for (const face of faces ?? []) {
            const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
            const edges = face?.bounds?.[0]?.edges ?? []
            if (surface?.type !== 'sphere' || (face?.bounds?.length ?? 0) !== 1) {
                continue
            }

            for (const edge of edges) {
                if (overrides.has(edge.id) || !settings?.edgeOwnerSurfaceTypes?.get(edge.id)?.has('cylinder')) {
                    continue
                }

                const circle = AnalyticGeometry.describeCurve(edge.curve)
                if (circle?.type !== 'circle') {
                    continue
                }

                const sampled = EdgePointOverrides.#sampleSphericalCircleEdgePoints(edge, circle, surface, settings)
                const children = sampled.computedSplitSampleChains
                const points = children ? sampled : EdgePointOverrides.#normalizeSharedAnalyticBsplineOverridePoints(edge, sampled)
                if (points.length < 2) {
                    continue
                }

                const override = { start: edge.start.slice(), end: edge.end.slice(), points }
                if (children) {
                    // Worker clones retain plain data. Physical child parameters increase
                    // along 3D curve even when the topological occurrence reverses its polygon.
                    override.circularPolygons = children.map((chain) => chain.map((sample) => sample.parameter))
                    override.reversedCircularPolygons = points[0] !== children[0][0].position
                }
                overrides.set(edge.id, override)
            }
        }
    }

    /**
     * Retains edge discretization's transferred 3D curve points at the shared polygon parameters.
     * The mesher overwrites the polygon endpoints with topological vertices; interior points
     * come from curve point evaluation, after STEP scales the curve poles.
     * @param {object} edge Shared B-spline edge occurrence.
     * @param {object} override Parameter-bearing polygon, updated in place.
     * @param {number} scale Working units per source length unit.
     * @returns {void}
     */
    static #retainTransferredBsplinePolygon(edge, override, scale) {
        const curve = WorkingTangentialCurve.buildOrderedCurve(AnalyticGeometry.describeCurve(edge.curve), scale)
        const parameters = override.parameters
        const domain = [Math.min(parameters[0], parameters.at(-1)), Math.max(parameters[0], parameters.at(-1))]
        override.storedWorkingPoints = parameters.map((parameter, index) =>
            index === 0 ? override.start.map((value) => value * scale) :
                index === parameters.length - 1 ? override.end.map((value) => value * scale) :
                    BsplineCurve.evaluateAdaptorPoint(curve, parameter, domain)
        )
        override.workingPointScale = scale
        override.points = override.storedWorkingPoints.map((point, index) => BsplineSampleParameters.retainParameter(
            WorkingPoint.retain(point.map((value) => value / scale), point, scale), edge.curve, parameters[index]
        ))
    }

    /**
     * Enforces the initial 3D tessellation on existing shared B-spline overrides.
     *
     * Override producers model different pcurve owners, but every face consumes the same topological
     * edge polygon. The mesher builds that polygon from the 3D tangential-deflection walk before visiting
     * faces and permits owner pcurves only to add nodes. Existing shared overrides therefore retain
     * this floor. Edges without overrides use the common 3D/pcurve tessellator directly;
     * their host face's edge count or control-net shape must not select another polygon.
     *
     * @param {object[]} faces Supported topology faces.
     * @param {{linearDeflection?: number, angularDeflection?: number}} settings Meshing settings.
     * @param {Map<number, {start: number[], end: number[], points: number[][]}>} overrides Shared edge overrides.
     * @returns {void}
     * @private
     */
    static #enforceTangentialBsplinePointFloors(faces, settings, overrides) {
        const visitedEdgeIds = new Set()
        for (const face of faces ?? []) {
            for (const bound of face?.bounds ?? []) {
                for (const edge of bound?.edges ?? []) {
                    const override = overrides.get(edge.id)
                    if (edge.curveType !== 'B_SPLINE_CURVE_WITH_KNOTS' || visitedEdgeIds.has(edge.id) || !override) {
                        continue
                    }
                    visitedEdgeIds.add(edge.id)

                    const curve = AnalyticGeometry.describeCurve(edge.curve)
                    const tangentialPoints = EdgePointOverrides.#sampleTangentialBsplineEdgePoints(edge, curve, settings)
                    // Curve tessellation freezes this 3D count before owner refinement.
                    override.initialNodeCount = tangentialPoints.length
                    if (tangentialPoints.length < 2 || tangentialPoints.length <= (override?.points?.length ?? 0)) {
                        continue
                    }

                    overrides.set(edge.id, {
                        start: edge.start.slice(),
                        end: edge.end.slice(),
                        points: tangentialPoints,
                        initialNodeCount: tangentialPoints.length
                    })
                }
            }
        }
    }

    /**
     * Samples the mandatory 3D tangential-deflection polygon of one B-spline edge.
     *
     * Pcurve refinement can only add edge nodes after tangential deflection sampling; it never
     * removes a point from that initial 3D polygon. Shared analytic donors therefore use this chain as
     * a floor when a face-local curve-on-surface walk happens to return fewer points.
     *
     * @param {object} edge B-spline edge descriptor.
     * @param {object|null} curve B-spline curve descriptor.
     * @param {{linearDeflection?: number, angularDeflection?: number}} settings Meshing settings.
     * @returns {number[][]} Oriented tangential-deflection points.
     * @private
     */
    static #sampleTangentialBsplineEdgePoints(edge, curve, settings) {
        if (curve?.type !== 'bspline_curve') {
            return []
        }

        // A donor polygon uses the transferred boundary representation range, just like the
        // authoritative curve tessellation. Geometric inverse projection would
        // discard point-to-curve projection's bounded-endpoint acceptance.
        const [startParameter, endParameter] = TransferredEdgeRange.resolveEdgeParameterRange(edge) ?? [
            PcurveEvaluation.resolveCurveEndpointParameter(curve, edge.start, settings),
            PcurveEvaluation.resolveCurveEndpointParameter(curve, edge.end, settings)
        ]
        // Mesh deflection evaluates the retained 3D curve against the actual topological
        // vertices before curve sampling determines the original physical polygon.
        settings = resolveEdgeEndpointDeflectionSettings(edge, curve, settings, [startParameter, endParameter])
        const trace = String(globalThis.process?.env?.DEBUG_RANGE_EDGE_ID ?? '') === String(edge.id)
        const steps = trace ? [] : null
        const parameters = TangentialDeflection.resolveBsplineParameters(curve, startParameter, endParameter, settings,
            trace ? {
                /**
                 * Computes on STEP estimate for point.
                 * @param {unknown} step STEP used by the operation.
                 * @returns {number} Value.
                 */
                onStepEstimate: (step) => steps.push(step) } : {})
        if (trace) {
            console.error('DEBUG_TANGENTIAL_DONOR', JSON.stringify({
            edgeId: edge.id, curve, startParameter, endParameter, parameters, steps,
            scale: settings.lengthUnitScale, linearDeflection: settings.linearDeflection, angularDeflection: settings.angularDeflection,
            minimumCurveLength: settings.minimumCurveLength, workingLinearDeflection: settings.workingLinearDeflection,
            supportTransform: settings.supportTransform, workingSurfaceTransform: settings.workingSurfaceTransform
        }))
        }
        return parameters.map((parameter, index) => {
            const position =
                index === 0
                    ? edge.start.slice()
                    : index === parameters.length - 1
                      ? edge.end.slice()
                      : BsplineCurve.evaluatePoint(curve, parameter)
            return BsplineSampleParameters.retainParameter(position, edge.curve, parameter, parameters.length)
        })
    }

    /**
     * Samples one spherical circular edge using the non-planar pcurve split check.
     *
     * @param {object} edge Circular edge descriptor.
     * @param {object} circle Circle descriptor.
     * @param {object} surface Spherical surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {number[][]} Retained edge points in topological edge direction.
     * @private
     */
    static #sampleSphericalCircleEdgePoints(edge, circle, surface, settings) {
        // The common sampler retains STEP topology transfer periodic intervals and applies every spherical
        // owner's 2D pcurve check. Publishing that chain must not consult the map being constructed.
        const points = RuledEdgeSampling.sampleEdgePoints(edge, null, {
            ...settings,
            edgePointOverrides: null,
            edgeSegmentOverrides: null
        })
        if (points.length > 1 && PlanarGeometry.pointsEqual(edge.start, edge.end) && !PlanarGeometry.pointsEqual(points[0], points.at(-1))) {
            const firstParameter = CircleSampleParameters.getRetainedParameter(points[0], circle)
            const lastParameter = CircleSampleParameters.getRetainedParameter(points.at(-1), circle)
            const endpoint = edge.end.slice()
            if (firstParameter !== null && lastParameter !== null) {
                CircleSampleParameters.retainParameter(endpoint, circle, firstParameter + (lastParameter < firstParameter ? -1 : 1) * Math.PI * 2)
            }
            points.push(endpoint)
        }
        return points
    }
}
