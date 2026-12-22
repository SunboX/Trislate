import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { SphericalCircleProjection } from './patches/boundaries/projected-circle-pcurves.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'

/**
 * Samples the topological edges of a spherical face with mixed circular and B-spline trims.
 *
 * curve tessellation setup starts with the three-dimensional tangential-deflection
 * polygon, then pcurve deflection refinement adds the non-planar pcurve's required midpoint splits.
 * Every coordinate comes from the source curve; dimensions, placement and sampling tolerances
 * therefore affect the result through the same geometric operations as.
 *
 * @param {object} face Face descriptor.
 * @param {object} surface Spherical support surface.
 * @param {object} settings Meshing tolerances.
 * @returns {number[][][]} Edge point chains in wire order, or an empty array for unsupported trims.
 */
export function sampleMixedSphericalBoundaryEdges(face, surface, settings) {
    return sampleMixedSphericalBoundaryEdgeSamples(face, surface, settings).map((samples) => samples.map((sample) => sample.position))
}

/**
 * Retains each edge's 3D points and its generated spherical pcurve parameters together.
 *
 * The mesher registers pcurve UVs in the face data structure. Reprojecting a stored vertex
 * would discard the generated curve's approximation and its singularity handling.
 *
 * @param {object} face Face descriptor.
 * @param {object} surface Spherical support surface.
 * @param {object} settings Meshing tolerances.
 * @returns {{position: number[], uv: number[]}[][]} Edge sample chains in wire order.
 */
function sampleMixedSphericalBoundaryEdgeSamples(face, surface, settings) {
    const edges = face?.bounds?.[0]?.edges ?? []
    if (
        surface?.type !== 'sphere' ||
        !Number.isFinite(settings?.linearDeflection) ||
        !Number.isFinite(settings?.angularDeflection) ||
        face?.bounds?.length !== 1 ||
        edges.length < 2 ||
        !edges.some((edge) => edge.curveType === 'CIRCLE') ||
        !edges.some((edge) => edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS') ||
        edges.some((edge) => !['CIRCLE', 'B_SPLINE_CURVE_WITH_KNOTS'].includes(edge.curveType))
    ) {
        return []
    }

    return edges.map((edge) => {
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        if (curve?.type !== 'circle') {
            return BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings)
        }

        const { startParameter: first, sweep } = CircularRailSampling.resolveTransferredEdgeRange(edge, curve)
        const last = first + sweep
        const segments = CircularRailSampling.resolveCurveLevelCircleSegmentCount(curve.radius, Math.abs(last - first), settings)
        const baseParameters = Array.from({ length: segments + 1 }, (_, index) => first + ((last - first) * index) / segments)
        const evaluateUv = SphericalCircleProjection.buildProjectedCircleUvEvaluator(curve, surface, first, last, settings)
        const parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(baseParameters, curve, surface, settings, {
            evaluation: { evaluateUv }
        })
        return parameters.map((parameter, index) => {
            const position = index === 0
                ? edge.start.slice()
                : index === parameters.length - 1
                    ? edge.end.slice()
                    : AnalyticGeometry.evaluateCirclePoint(curve, parameter)
            return { position, uv: evaluateUv(parameter) }
        })
    })
}
