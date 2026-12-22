import { TransferredEdgeRange } from '../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { PcurveApproximation } from '../bspline/projected-pcurves/approximation.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { CylinderSplineCuts } from '../cylinder/periodic-spline-cuts.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { projectBsplineEdgePcurve } from '../bspline/rails/edge-pcurve.mjs'
import { NumericOrder } from '../../../runtime/numeric-order.mjs'

/**
 * Projects B-spline replacements already present in the owner's topology replacement context.
 * Each physical interval gets its own pcurve construction projection lattice; an old
 * basis is retained only when shell assembly cuts that same owner's stored pcurve.
 * @param {object} edge Original B-spline occurrence.
 * @param {object} surface Periodic analytic support.
 * @param {object} settings Working units, precision and shared owners.
 * @param {number} faceId Current healing owner.
 * @param {boolean} reversed Whether the wire traverses decreasing parameters.
 * @param {{samplePolygon?:boolean}} [options={}] Whether an edge polygon is needed in addition to its stored projection.
 * @returns {object[]|null} Independently projected physical intervals.
 */
export function buildPeriodicBsplineChains(edge, surface, settings, faceId, reversed, options = {}) {
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    const retained = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
    let original =
        options.samplePolygon === false
            ? projectBsplineEdgeEndpoints(edge, curve, surface, settings)
            : BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings, { parameterOrder: 'curve' })
    if (original.length < 2 || !original[0].pcurve) {
        return null
    }
    let domain = retained ?? [original[0].parameter, original.at(-1).parameter]
    const cuts = CylinderSplineCuts.resolvePeriodicCylinderOwnerCuts(edge, domain, settings, faceId)
    if (cuts.computedCopiedDomain?.some((value, index) => value !== domain[index])) {
        domain = cuts.computedCopiedDomain
        edge = { ...edge, transferredParameterRange: domain }
        original =
            options.samplePolygon === false
                ? projectBsplineEdgeEndpoints(edge, curve, surface, settings)
                : BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings, { parameterOrder: 'curve' })
    }
    if (!cuts.length) {
        return [{ edge, curve, domain, samples: original, reversed }]
    }
    const parameters = [domain[0], ...NumericOrder.ascending(cuts.map((cut) => cut.parameter)), domain[1]]
    const intervals = parameters.slice(1).map((last, index) => [parameters[index], last])
    const seeds = BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface)
    const chains = []
    let previous = null
    for (const [first, last] of reversed ? intervals.toReversed() : intervals) {
        const endpointProjectionSeeds = [first === domain[0] ? seeds[0] : null, last === domain[1] ? seeds[1] : null]
        if (previous) {
            if (first === previous.domain[1]) {
                endpointProjectionSeeds[0] = previous.samples.at(-1).uv
            }
            if (last === previous.domain[0]) {
                endpointProjectionSeeds[1] = previous.samples[0].uv
            }
        }
        const pcurve = PcurveApproximation.build({ ...curve, domain: [first, last] }, surface, {
            ...settings,
            endpointProjectionSeeds
        })
        if (!pcurve) {
            return null
        }
        const endpoints = [first, last].map(
            (parameter) =>
                cuts.find((cut) => cut.parameter === parameter)?.position ??
                original.find((sample) => sample.parameter === parameter)?.position
        )
        const replacement = {
            ...edge,
            transferredParameterRange: [first, last],
            start: endpoints[edge.curveMatchesEdgeOrientation === false ? 1 : 0],
            end: endpoints[edge.curveMatchesEdgeOrientation === false ? 0 : 1]
        }
        const evaluation = {
            pcurve,
            /**
             * Evaluates the retained owner projection at a source curve parameter.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
             */
            evaluateUv(parameter) {
                return ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
            }
        }
        const samples =
            options.samplePolygon === false
                ? projectBsplineEdgeEndpoints(replacement, curve, surface, settings, evaluation)
                : BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(replacement, surface, settings, {
                      parameterOrder: 'curve',
                      retainedEvaluation: evaluation
                  })
        previous = { edge, curve, domain: [first, last], samples, reversed }
        chains.push(previous)
    }
    chains.sort((first, last) => first.domain[0] - last.domain[0])
    BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, settings, [chains[0].samples[0].uv, chains.at(-1).samples.at(-1).uv], surface)
    return chains
}

/**
 * Reads only a physical interval's pcurve endpoints for topology and support bounds.
 * Its geometry is identical to the meshing projection; no deflection walk is needed.
 * @param {object} edge Physical source edge with endpoint vertices.
 * @param {object} curve Source B-spline descriptor.
 * @param {object} surface Hosting periodic support.
 * @param {object} settings Transfer and owner settings.
 * @param {object|null} [retainedEvaluation=null] Independently projected replacement pcurve.
 * @returns {object[]} Increasing-parameter endpoint samples, including coincident closed vertices.
 */
function projectBsplineEdgeEndpoints(edge, curve, surface, settings, retainedEvaluation = null) {
    const { evaluation, domain } = projectBsplineEdgePcurve(edge, curve, surface, settings, { retainedEvaluation })
    if (!evaluation?.pcurve || !domain?.every(Number.isFinite)) {
        return []
    }
    return domain.map((parameter, index) => ({
        parameter,
        position: (index === 0) !== (edge.curveMatchesEdgeOrientation === false) ? edge.start : edge.end,
        uv: evaluation.evaluateUv(parameter),
        pcurve: evaluation.pcurve
    }))
}
