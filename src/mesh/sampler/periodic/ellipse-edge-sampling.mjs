import { EllipseSampleParameters } from '../sampling/ellipse-sample-parameters.mjs'
import { PeriodicExtrusionBands } from '../extrusion/boundaries/periodic-analytic-bands.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { EdgeSamplingSettings } from '../sampling/edge-settings.mjs'
import { CylinderSplineCuts } from '../cylinder/periodic-spline-cuts.mjs'
import { PeriodicReplacementRange } from './replacement-range.mjs'
import { AnalyticCurveTessellation } from '../ruled-surfaces/boundaries/analytic-curve-tessellation.mjs'
import { evaluateTransferredEllipsePoint } from '../geometry/transferred-ellipse-point.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from './analytic-edge-domain.mjs'

/**
 * Resolves physical ellipse intervals and cut vertices from each periodic owner.
 * @param {object} edge Shared ellipse occurrence.
 * @param {object} ellipse Analytic supporting ellipse.
 * @param {object} settings Projection, ownership and working-unit context.
 * @returns {{domain: number[], cuts: object[]}} Source interval and physical seam cuts.
 */
export function resolvePeriodicMissingSeamEllipseCuts(edge, ellipse, settings) {
    const domain = resolvePeriodicAnalyticEdgeDomain(edge, ellipse, settings)
    const cuts = CylinderSplineCuts.resolvePeriodicCylinderOwnerCuts(edge, domain, settings)
    const extrusionOwners = (settings.edgeOwnerSamplingInputs?.get(edge.id) ?? []).filter(
        (owner) => owner.surface?.type === 'linear_extrusion'
    )
    const period = Math.PI * 2
    const extrusionCuts = PeriodicExtrusionBands.resolvePeriodicOwnerSplitParameters(edge, ellipse, settings, domain, period, extrusionOwners)
    for (const parameter of extrusionCuts) {
        if (cuts.some((cut) => Math.abs(cut.parameter - parameter) <= 1e-9)) {
            continue
        }
        const position = PeriodicExtrusionBands.resolvePeriodicHealedSplitPosition(edge, ellipse, parameter, domain, period, extrusionOwners, settings)
        if (position) {
            cuts.push({ parameter, position, faceId: extrusionCuts.computedIntersections.find((cut) => cut.parameter === parameter)?.faceId })
        }
    }
    return { domain, cuts }
}

/**
 * Samples the final physical ellipse pieces donated by periodic cylindrical owners.
 * Shell assembly intersects stored owner pcurves; a projected U=0 ray or the
 * curve's natural periodic seam does not determine a topological replacement.
 * Each replacement retains its own copied range and tangential-deflection walk.
 * @param {object} edge Shared ellipse occurrence.
 * @param {object} ellipse Original analytic supporting ellipse.
 * @param {object} settings Projection, owner and edge discretization context.
 * @returns {number[][]|null} Topological polygon with physical parameter provenance, or no cuts.
 */
export function samplePeriodicMissingSeamEllipseEdge(edge, ellipse, settings) {
    const { domain, cuts } = resolvePeriodicMissingSeamEllipseCuts(edge, ellipse, settings)
    if (cuts.length === 0) {
        // Wire assignment to surface patches replaces uncut incident edges too. Keep their copied 3D curve
        // interval when another owner has already applied that topology replacement context.
        if (!cuts.computedCopiedDomain?.some((value, index) => value !== domain[index])) {
            return null
        }
        return AnalyticCurveTessellation.sampleEllipseWithTangentialDeflection(
            { ...edge, transferredParameterRange: cuts.computedCopiedDomain },
            ellipse,
            settings
        )
    }
    const bounds = [domain[0], ...cuts.map((cut) => cut.parameter).sort((first, last) => first - last), domain[1]]
    const edgeSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
    const forward = edge.curveMatchesEdgeOrientation !== false
    const chains = bounds.slice(1).map((last, index) => {
        const first = bounds[index]
        const [from, to] = PeriodicReplacementRange.copyRange(...domain, first, last, Math.PI * 2)
        const parameters = AnalyticCurveTessellation.resolveEllipseTangentialDeflectionParameters(ellipse, from, to, edgeSettings)
        const samples = parameters.map((parameter, pointIndex) => {
            const originalParameter = pointIndex === 0 ? first : pointIndex === parameters.length - 1 ? last : null
            const cut = originalParameter === null ? null : cuts.find((candidate) => candidate.parameter === originalParameter)
            const vertex =
                originalParameter === domain[0]
                    ? forward
                        ? edge.start
                        : edge.end
                    : originalParameter === domain[1]
                      ? forward
                          ? edge.end
                          : edge.start
                      : null
            const position = cut
                ? WorkingPoint.copy(cut.position, cut.position.slice())
                : vertex
                  ? WorkingPoint.copy(vertex, vertex.slice())
                  : evaluateTransferredEllipsePoint(ellipse, parameter, settings)
            EllipseSampleParameters.retainParameter(position, ellipse, parameter)
            return { position, parameter }
        })
        // Edge range copy uses the source interval before the 3D curve is moved into its natural period.
        samples.sourceDomain = [first, last]
        return samples
    })
    const points = chains.flatMap((chain, index) => (index === 0 ? chain : chain.slice(1)).map((sample) => sample.position))
    if (edge.startVertexId != null && edge.startVertexId === edge.endVertexId) {
        points.pop()
    }
    Object.defineProperty(points, 'computedSplitSampleChains', { value: chains })
    return forward ? points : points.reverse()
}
