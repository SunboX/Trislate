import { PeriodicCircleSeam } from '../../periodic/circular-periodic-seam-sampling.mjs'
import { RuledEdgeSampling } from '../../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { BsplineRailSampling } from '../../bspline/rails/sampling-core.mjs'
import { CircleSampleParameters } from '../../sampling/circular-sample-parameters.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { TorusPcurveWire } from './pcurves/periodic-pcurve-wire.mjs'
import { sampleProjectedLineEdge } from '../../sampling/projected-line-samples.mjs'
import { sampleSplitToroidalCircle } from './split-latitude.mjs'

const TAU = Math.PI * 2
const PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

/**
 * Tessellates one retained shell assembly occurrence. Topology replacement child polygons stay in
 * storage order within the parent, while each child inherits the parent's orientation.
 * @param {object[]} part Oriented endpoints and detached pcurve of the physical edge.
 * @param {object} surface Toroidal surface.
 * @param {object} settings Imported owner records and the current meshing budget.
 * @param {Map} circleCuts Circle splits shared by physical occurrences in this wire.
 * @returns {object[][]} Per-edge sampled poles in oriented occurrence order.
 */
export function sampleComposedToroidalEdge(part, surface, settings, circleCuts) {
    const { source, pcurve, meshDomain } = part
    const { edge, curve } = source
    let polygons
    if (curve.type === 'circle') {
        if (!circleCuts.has(source)) {
            circleCuts.set(source, PeriodicCircleSeam.resolveMissingSeamCuts(edge, curve, settings))
        }
        const shared = circleCuts.get(source)
        polygons = shared?.cuts.length || source.replacementChains
            ? sampleSplitToroidalCircle(part, settings, shared)
            : [sampleUncutCircle(part, surface, settings)]
    } else {
        const samples = curve.type === 'line'
            ? sampleProjectedLineEdge(edge, surface, settings, pcurve, { domain: meshDomain,
                /**
                 * Computes evaluator for companion edge sampling.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {unknown} Value produced by the current operation.
                 */
                evaluator: (parameter) => TorusPcurveWire.evaluatePcurve(pcurve, parameter) })
            : BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings, { retainedEvaluation: source.evaluation })
        polygons = [samples.map((sample) => ({ ...sample, uv: TorusPcurveWire.evaluatePcurve(pcurve, sample.parameter) }))]
    }
    const reversed = part[0].parameter > part.at(-1).parameter
    return polygons.filter((polygon) => polygon.length >= 2).map((polygon) =>
        reversed === (polygon[0].parameter > polygon.at(-1).parameter) ? polygon : polygon.toReversed()
    )
}

/**
 * Retains edge discretization's original curve parameters and both topological endpoints of a closed circle.
 * @param {unknown} part Part used by the operation.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {object} settings Meshing settings for the current face or occurrence.
 * @returns {{ position: number[], parameter: unknown, uv: unknown[] }[]} Uncut circle.
 */
function sampleUncutCircle(part, surface, settings) {
    const { source, pcurve, meshDomain } = part
    const { edge, curve } = source
    const points = RuledEdgeSampling.sampleEdgePoints(edge, surface, settings).slice()
    if (!points.length) {
        return []
    }
    const isClosed = Math.abs(source.domain[1] - source.domain[0] - TAU) < PARAMETRIC_COINCIDENCE_TOLERANCE
    if (isClosed && !points.at(-1).every((value, axis) => value === edge.end[axis])) {
        points.push(WorkingPoint.copy(edge.end, edge.end.slice()))
    }
    const reversed = source.circleRange.sweep < 0
    const midpoint = 0.5 * (meshDomain[0] + meshDomain[1])
    return points.map((position, index) => {
        let parameter
        if (index === 0) {
            parameter = meshDomain[reversed ? 1 : 0]
        } else if (index === points.length - 1) {
            parameter = meshDomain[reversed ? 0 : 1]
        } else {
            const retained = CircleSampleParameters.getRetainedParameter(position, curve)
            parameter = retained + TAU * Math.round((midpoint - retained) / TAU)
        }
        return { position, parameter, uv: TorusPcurveWire.evaluatePcurve(pcurve, parameter) }
    })
}
