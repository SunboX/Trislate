import { BsplineSampleParameters } from '../../bspline/sample-parameters.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineRailSampling } from '../../bspline/rails/sampling-core.mjs'
import { resolveFaceRepairSettings } from '../../wires/face-topology-repair-precision.mjs'

/**
 * Publishes shared B-spline owner polygons on adjacent cylinder strips.
 *
 * Curve tessellation first constructs the 3D polygon, then visits every pcurve owner in
 * generated meshing order. The generic sampler performs that walk independently of the
 * face's edge count, degrees, control-net size, or whether its boundary collapses.
 *
 * @param {object[]} faces Supported topology faces.
 * @param {{edgeOwnerSurfaceTypes?: Map<number, Set<string>>}} settings Meshing settings.
 * @param {Map<number, {start: number[], end: number[], points: number[][]}>} overrides Shared edge overrides under construction.
 * @returns {void}
 */
export function appendSharedBsplineOwnerPointOverrides(faces, settings, overrides) {
    for (const face of faces ?? []) {
        const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
        if (surface?.type !== 'bspline_surface') {
            continue
        }
        const ownerSettings = { ...resolveFaceRepairSettings(face, settings), edgePointOverrides: new Map() }

        for (const edge of (face.bounds ?? []).flatMap((bound) => bound.edges ?? [])) {
            if (
                edge?.curveType !== 'B_SPLINE_CURVE_WITH_KNOTS' ||
                overrides.has(edge.id) ||
                !settings?.edgeOwnerSurfaceTypes?.get(edge.id)?.has('cylinder')
            ) {
                continue
            }

            const samples = BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, ownerSettings)
            const points = retainSharedOwnerVertexEndpoints(
                edge,
                samples.map((sample) => BsplineSampleParameters.retainParameter(sample.position, edge.curve, sample.parameter))
            )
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
 * Retains topological vertex positions and the curve parameters of the shared polygon.
 *
 * @param {object} edge Edge descriptor.
 * @param {number[][]} points Sampled edge points.
 * @returns {number[][]} Polygon with its two topological endpoints.
 * @private
 */
export function retainSharedOwnerVertexEndpoints(edge, points) {
    if ((points?.length ?? 0) < 2) {
        return []
    }

    return points.map((point, index) => {
        if (index === 0) {
            return BsplineSampleParameters.copyRetainedParameter(point, edge.start.slice())
        }
        if (index === points.length - 1) {
            return BsplineSampleParameters.copyRetainedParameter(point, edge.end.slice())
        }
        return BsplineSampleParameters.copyRetainedParameter(point, point.slice())
    })
}
