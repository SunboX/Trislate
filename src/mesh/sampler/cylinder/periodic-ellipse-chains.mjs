import { CylinderWirePcurveContext } from './wire-pcurve-context.mjs'
import { EllipseCylinderPcurve } from '../pcurves/projected-ellipse-cylinder-pcurve.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { CylinderSplineCuts } from './periodic-spline-cuts.mjs'
import { PeriodicReplacementRange } from '../periodic/replacement-range.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { evaluateProjectionCurveEndpoints } from '../bspline/rails/projection-curve-endpoints.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../periodic/analytic-edge-domain.mjs'

/**
 * Projects the physical ellipse replacements already present when an owner is healed.
 * Face repair applies its topology replacement context before wire repair creates missing pcurves.
 * Each donated piece therefore receives its own pcurve construction sample lattice;
 * trimming a pcurve interpolated over the unsplit source curve changes that fit.
 * @param {object} edge Original shared ellipse occurrence.
 * @param {object} surface Cylindrical owner surface.
 * @param {object} settings Projection and shared owner context.
 * @param {number} faceId Current healing owner.
 * @param {boolean} reversed Whether the working wire traverses decreasing curve parameters.
 * @param {{onlyReplaced?: boolean}} [options={}] Skip projection when this owner still uses the original edge.
 * @returns {object[]|null} Projected physical chains in increasing parameter order.
 */
export function buildPeriodicCylinderEllipseChains(edge, surface, settings, faceId, reversed, options = {}) {
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    let domain = resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
    const cuts = CylinderSplineCuts.resolvePeriodicCylinderOwnerCuts(edge, domain, settings, faceId)
    const copiedDomain = cuts.computedCopiedDomain ?? domain
    if (options.onlyReplaced && !cuts.length && copiedDomain.every((value, index) => value === domain[index])) {
        return null
    }
    domain = copiedDomain
    const parameters = [domain[0], ...cuts.map((cut) => cut.parameter).sort((first, last) => first - last), domain[1]]
    const intervals = parameters.slice(1).map((last, index) => [parameters[index], last])
    const originalSeeds = BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface)
    // 3D edge sampling substitutes the topological vertices for both
    // polygon endpoints. Topology replacement retains those vertices when an adjacent
    // periodic owner replaces an ellipse with independently projected pieces.
    const endpoints = edge.curveMatchesEdgeOrientation === false ? [edge.end, edge.start] : [edge.start, edge.end]
    const chains = []
    const ordered = reversed ? intervals.toReversed() : intervals
    let previous = null
    let projectorCache = null
    for (const [sourceFirst, sourceLast] of ordered) {
        // Topology replacement copies each periodic 3D curve range before the next owner creates
        // its pcurve. A piece beyond 2pi is evaluated on its copied [0,2pi]
        // representative; an unwrapped equivalent changes point evaluation and the new fit.
        const [first, last] =
            cuts.length > 0
                ? PeriodicReplacementRange.copyRange(...domain, sourceFirst, sourceLast, Math.PI * 2)
                : [sourceFirst, sourceLast]
        const endpointProjectionSeeds = [
            sourceFirst === domain[0] ? originalSeeds[0] : null,
            sourceLast === domain[1] ? originalSeeds[1] : null
        ]
        if (previous) {
            if (sourceFirst === previous.sourceDomain[1]) {
                endpointProjectionSeeds[0] = previous.samples.at(-1).uv
            }
            if (sourceLast === previous.sourceDomain[0]) {
                endpointProjectionSeeds[1] = previous.samples[0].uv
            }
        }
        const pcurve = EllipseCylinderPcurve.buildProjectedPcurve(curve, surface, first, last, {
            ...settings,
            endpointProjectionSeeds,
            ...(projectorCache ? { endpointProjectionCache: projectorCache } : {})
        })
        if (!pcurve) {
            return null
        }
        const samples = [first, last].map((parameter, index) => ({
            parameter,
            pcurve,
            uv: ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter),
            position:
                cuts.find((cut) => cut.parameter === (index === 0 ? sourceFirst : sourceLast))?.position ??
                (index === 0 && sourceFirst === domain[0] ? endpoints[0] : index === 1 && sourceLast === domain[1] ? endpoints[1] : null) ??
                AnalyticGeometry.evaluateEllipsePoint(curve, parameter)
        }))
        if (surface.type === 'cylinder' && chains.length + 1 < ordered.length) {
            // Pcurve construction stores both projected UVs before interpolation and keeps their
            // working 3D points. Closed physical children may meet at both ends, including
            // a closing vertex whose two parameter values differ by an entire period.
            const working = pcurve.workingUnitPcurve ?? pcurve
            const uv = working.projectionEndpointUvs
            if (uv) {
                const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
                const xyz = evaluateProjectionCurveEndpoints(curve, [first, last], scale)
                const prior =
                    projectorCache ?? settings.endpointProjectionCache ?? BsplineRailSampling.resolveStoredPcurveProjectionEndpointCache(edge, settings, surface)
                projectorCache = CylinderWirePcurveContext.updateProjectionEndpointCache(prior ?? [], xyz, uv)
            } else {
                projectorCache = null
            }
        }
        previous = { edge, curve, domain: [first, last], sourceDomain: [sourceFirst, sourceLast], samples, reversed }
        chains.push(previous)
    }
    // Periodic placement changes parameters, while replacement child storage
    // retains the original interval order independently of traversal direction.
    chains.sort((first, last) => first.sourceDomain[0] - last.sourceDomain[0])
    BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, settings, [chains[0].samples[0].uv, chains.at(-1).samples.at(-1).uv], surface)
    return chains
}
