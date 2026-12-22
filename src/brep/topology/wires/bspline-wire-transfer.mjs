import { generatedWirePcurveCopies } from '../../../mesh/sampler/bspline/projected-pcurves/pcurve-copy-factory.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { PcurveEvaluation } from '../../../mesh/sampler/bspline/rails/curve-on-surface-evaluation.mjs'
import { BsplineRailSampling } from '../../../mesh/sampler/bspline/rails/sampling-core.mjs'
import { AnalyticPcurveProjection } from '../../../mesh/sampler/pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { transferParametricEdge } from '../../transfer/parametric-edge-transfer.mjs'
import { buildRetainedPcurveEvaluation } from '../../../mesh/sampler/pcurves/retained-pcurve-evaluation.mjs'
import {
    resolveStoredPcurveEndpointUvs
} from '../../../mesh/sampler/bspline/rails/index.mjs'

/**
 * Creates retained B-spline-face pcurves before any mesh discretization.
 * Pcurve construction's endpoint cache follows the face's working wire. Only the
 * pcurve endpoints are needed by topology repair; its geometric checks evaluate the
 * retained curve itself, independently of a tessellation's node density.
 * @param {object} face Original transferred face.
 * @param {object} surface Described B-spline support.
 * @param {object} settings Working units, precision and original edge-owner map.
 * @param {{retainedPcurves?: Map<object, object>, generatedCopies?: WeakMap<object, () => object>|null}} [options={}] Existing pcurves
 * retained across shared range changes and an optional destination for the private transfer's just-generated copying plans.
 * @returns {object[]|null} Stored endpoint chains per bound, or an unsupported transfer.
 */
export function transferBsplineFaceWires(face, surface, settings, options = {}) {
    const wires = []
    for (const bound of face.bounds) {
        const chains = new Array(bound.edges.length)
        // Ordered wire data prepends the children of a reversed working wire.
        // Missing pcurve construction therefore visits them in reverse STEP occurrence order.
        // Keep chains in the original occurrence slots for downstream topology.
        const reverse = (face.sameSense !== false) !== (bound.sameSense !== false)
        for (let visit = 0; visit < bound.edges.length; visit += 1) {
            const index = reverse ? bound.edges.length - 1 - visit : visit
            const edge = bound.edges[index]
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            const retained = options.retainedPcurves?.get(edge)
            // Missing pcurve construction only consults pcurve construction's endpoint history when
            // it needs to generate a 2D curve. Bounds and repeated face visits read
            // the already transferred curve without replaying its predecessors.
            /**
             * Reads the current ordered projector history and passes through this wire's private copy-plan destination.
             * @returns {{endpointProjectionSeeds: (number[]|null)[], endpointProjectionCache: {point: number[], uv: number[]}[],
             * reverseProjectionWalk: boolean}} Ordered endpoint seeds, prior projections and traversal direction.
             */
            const resolveProjection = () => {
                const projection = {
                    endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface),
                    endpointProjectionCache: BsplineRailSampling.resolveStoredPcurveProjectionEndpointCache(edge, settings, surface),
                    reverseProjectionWalk: BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(edge, settings, surface)
                }
                if (options.generatedCopies) {
                    projection[generatedWirePcurveCopies] = options.generatedCopies
                }
                return projection
            }
            let samples
            if (curve?.type === 'bspline_curve') {
                const evaluation = retained
                    ? buildRetainedPcurveEvaluation(retained)
                    : PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, settings, resolveProjection)
                if (!evaluation?.pcurve) {
                    return null
                }
                const transfer = transferParametricEdge(edge, settings)
                const parameters = edge.curveMatchesEdgeOrientation === false ? transfer.range.toReversed() : transfer.range
                samples = parameters.map((parameter, index) => ({
                    position: index === 0 ? edge.start : edge.end,
                    parameter,
                    pcurve: evaluation.pcurve,
                    uv: evaluation.evaluateUv(parameter)
                }))
            } else {
                samples = AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(edge, surface, settings, [edge.start, edge.end], {
                    retainedPcurve: retained,
                    resolveProjection
                })
            }
            if (samples?.length !== 2 || samples.some((sample) => !sample.pcurve || !sample.uv?.every(Number.isFinite))) {
                return null
            }
            const endpoints = resolveStoredPcurveEndpointUvs(samples[0].pcurve)
            if (endpoints && !retained) {
                BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, settings, endpoints, surface)
            }
            chains[index] = samples
        }
        wires.push({ edges: bound.edges, chains })
    }
    return wires
}
