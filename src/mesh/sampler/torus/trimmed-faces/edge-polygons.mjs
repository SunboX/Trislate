import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { AnalyticCurveTessellation } from '../../ruled-surfaces/boundaries/analytic-curve-tessellation.mjs'
import { RuledEdgeSampling } from '../../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { EdgeSamplingSettings } from '../../sampling/edge-settings.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { ProjectedCurveOnSurface } from '../../bspline/projected-pcurves/eligibility.mjs'

/** Builds retained edge polygons and seam samples for torus faces. */
export class TorusEdgePolygons {
    /**
     * Discretizes one trim edge from its curve and edge deflection limits.
     *
     * curve tessellation setup uses half the edge deflections and at least four
     * points for a circle. Circular arc sampling divides the
     * oriented parameter interval uniformly; positions must therefore be evaluated on
     * this edge's actual circle, independently of its size and placement.
     *
     * @param {object} edge Topological trim edge.
     * @param {object|null} surface Hosting surface descriptor.
     * @param {object|null} settings Meshing settings.
     * @returns {number[][]} Edge points in topological orientation.
     */
    static resolveCornerEdgePoints(edge, surface = null, settings = null) {
        if (!(settings?.linearDeflection > 0) || !(settings?.angularDeflection > 0)) {
            return []
        }
        const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
        const edgeSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        if (curve?.type === 'bspline_curve') {
            return TorusEdgePolygons.#resolveCornerBsplineEdgeSamples(edge, curve, surface, edgeSettings).map((sample) => sample.position)
        }
        if (curve?.type !== 'circle') {
            return RuledEdgeSampling.sampleEdgePoints(edge, surface, edgeSettings)
        }

        const range = CircularRailSampling.resolveTransferredEdgeRange(edge, curve, edgeSettings)
        if (!range) {
            return []
        }
        const sweep = Number.isFinite(edge.trimmedSweep) ? edge.trimmedSweep : range.sweep
        const segmentCount = CircularRailSampling.resolveCurveLevelCircleSegmentCount(curve.radius, sweep, edgeSettings)
        // Retain both endpoints projected in transferred working coordinates. Letting
        // the sampler reproject the last XYZ in source units changes the uniform step.
        return AnalyticCurveTessellation.sampleCircleWithCount(
            curve,
            edge.start,
            segmentCount,
            false,
            edge.end,
            sweep,
            segmentCount,
            range.startParameter,
            range.endParameter
        )
    }

    /**
     * Resolves one shared toroidal trim-edge point chain from the live ordered replay path.
     *
     * Neighboring faces reuse the torus-owned retained frontier exactly; exporting the live replay
     * positions lets shared-edge overrides stay aligned with the same circle/curve-on-surface walk as
     * the torus sampler itself.
     *
     * @param {object} edge Toroidal corner edge descriptor.
     * @param {object|null} surface Hosting toroidal surface descriptor.
     * @param {{linearDeflection?: number, angularDeflection?: number, edgeOwnerSamplingInputs?: Map<number, {faceId: number, edge: object, surface: object}[]>}|null} settings Meshing settings.
     * @returns {number[][]} Ordered shared-edge point chain.
     */
    static resolveCornerSharedEdgePoints(edge, surface = null, settings = null) {
        // Curve tessellation publishes the original 3D polygon to every owner. Rebuilding it
        // on an ideal torus iso curve discards its retained parameters and changes Delaunay ties.
        return TorusEdgePolygons.resolveCornerEdgePoints(edge, surface, settings)
    }

    /**
     * Resolves the ordered toroidal B-spline trim-edge replay from the face-local pcurve walk.
     *
     * Toroidal corner traces keep this shared edge on a non-uniform retained parameter chain and
     * reuse the stored face-local pcurve UVs directly. The mirrored corner misses parity when that
     * chain is approximated by evenly divided parameters and then projected back onto the torus.
     *
     * @param {object} edge Toroidal B-spline trim edge descriptor.
     * @param {object} curve Toroidal B-spline curve descriptor.
     * @param {object} surface Hosting toroidal surface descriptor.
     * @param {{linearDeflection?: number, angularDeflection?: number, edgeOwnerSamplingInputs?: Map<number, {faceId: number, edge: object, surface: object}[]>}|null} settings Meshing settings.
     * @returns {{position: number[], uv: number[]}[]} Ordered ordered edge samples.
     * @private
     */
    static #resolveCornerBsplineEdgeSamples(edge, curve, surface, settings = null) {
        const evaluation = ProjectedCurveOnSurface.buildEvaluation(curve, surface, settings ?? {})
        if (typeof evaluation?.evaluateUv !== 'function') {
            return []
        }

        const [startParameter, endParameter] = curve?.domain?.slice?.() ?? [0, 1]
        let parameters = TangentialDeflection.resolveBsplineParameters(curve, startParameter, endParameter, settings ?? {})
        parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, curve, surface, settings ?? {}, {
            evaluation
        })

        for (const owner of settings?.edgeOwnerSamplingInputs?.get(edge.id) ?? []) {
            const ownerSurface = owner?.surface ?? AnalyticGeometry.describeSurface(owner?.edge?.surface?.entity ?? null)
            if (!ownerSurface) {
                continue
            }

            const ownerEvaluation = ProjectedCurveOnSurface.buildEvaluation(curve, ownerSurface, settings ?? {})
            parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(
                parameters,
                curve,
                ownerSurface,
                settings ?? {},
                ownerEvaluation ? { evaluation: ownerEvaluation } : {}
            )
        }

        return TorusEdgePolygons.#orientCornerBsplineEdgeSamples(
            edge,
            curve,
            parameters.map((parameter) => ({
                position: CurveGeometry.evaluatePoint(curve, parameter),
                uv: evaluation.evaluateUv(parameter)
            }))
        )
    }

    /**
     * Orients one toroidal B-spline replay chain into the current topological edge direction.
     *
     * The torus replay walks the stored curve parameters, but the sampled boundary loop and the
     * shared-edge override map both consume edge-local samples in the classifier-wire direction. Some
     * mirrored toroidal trims traverse the same retained parameter chain opposite the curve domain,
     * so the replay samples need one last orientation pass before they are reused on neighboring faces.
     *
     * @param {object} edge Toroidal B-spline trim edge descriptor.
     * @param {object} curve Toroidal B-spline curve descriptor.
     * @param {{position: number[], uv: number[]}[]} curveOrderedSamples Ordered samples in ascending curve-parameter order.
     * @returns {{position: number[], uv: number[]}[]} Samples oriented to the current topological edge.
     * @private
     */
    static #orientCornerBsplineEdgeSamples(edge, curve, curveOrderedSamples) {
        if ((curveOrderedSamples?.length ?? 0) < 2) {
            return []
        }

        const [startParameter, endParameter] = curve?.domain?.slice?.() ?? [0, 1]
        const startPoint = CurveGeometry.evaluatePoint(curve, startParameter)
        const endPoint = CurveGeometry.evaluatePoint(curve, endParameter)
        const sameOrientationCost = CircularRailSampling.pointDistance(startPoint, edge.start) + CircularRailSampling.pointDistance(endPoint, edge.end)
        const reversedOrientationCost = CircularRailSampling.pointDistance(startPoint, edge.end) + CircularRailSampling.pointDistance(endPoint, edge.start)
        const orderedSamples = sameOrientationCost <= reversedOrientationCost ? curveOrderedSamples : curveOrderedSamples.slice().reverse()

        return orderedSamples.map((sample, index) => ({
            position: index === 0 ? edge.start : index === orderedSamples.length - 1 ? edge.end : sample.position,
            uv: sample.uv
        }))
    }
}
