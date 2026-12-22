import { TransferredEdgeRange } from '../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { RuledEdgeSampling } from '../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { CircleSampleParameters } from '../sampling/circular-sample-parameters.mjs'
import { EdgeSamplingSettings } from '../sampling/edge-settings.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { EdgeSampleChainUtils } from '../sampling/edge-sample-chain-utils.mjs'
import { projectPlanarCurvePoint } from './curve-pcurve.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/line-direction.mjs'

/**
 * Preserves the independent topology vertices and retained pcurve parameters of healed wires.
 *
 * 3D edge sampling takes endpoint XYZ from vertex position, while 2D tessellation
 * evaluates the pcurve at the tessellator's retained parameter. The model healer subsequently
 * connects neighboring UV endpoints. Reprojecting topology XYZ would erase the healed interval.
 *
 * @param {object} bound Planar face bound.
 * @param {object} surface Plane descriptor.
 * @param {object} settings Meshing settings.
 * @returns {object[]|null} Classifier samples, or null when no retained interval exists.
 */
export function sampleTransferredPlanarWire(bound, surface, settings) {
    const edges = bound?.edges ?? []
    if (surface?.type !== 'plane' || !edges.some((edge) => TransferredEdgeRange.resolveEdgeParameterRange(edge))) {
        return null
    }
    // These are shared topological edge polygons, whose deflection belongs to the placed free shape.
    settings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
    const chains = edges.map((edge, sourceIndex) => {
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        const range = TransferredEdgeRange.resolveEdgeParameterRange(edge)
        let samples
        if (curve?.type === 'bspline_curve') {
            samples = BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings)
        } else if (curve?.type === 'line' && range) {
            const transferredCurve = { ...curve, direction: resolveTransferredLineDirection(curve, settings?.lengthUnitScale ?? 1) }
            samples = range.map((parameter, endpoint) => ({
                position: (endpoint === 0 ? edge.start : edge.end).slice(),
                uv: projectPlanarCurvePoint(surface, CurveGeometry.evaluatePoint(transferredCurve, parameter)),
                parameter
            }))
        } else {
            const positions = RuledEdgeSampling.sampleEdgePoints(edge, surface, settings)
            samples = positions.map((position, index) => {
                const parameter = range && (index === 0 || index === positions.length - 1)
                    ? range[index === 0 ? 0 : 1]
                    : curve?.type === 'circle' ? CircleSampleParameters.getRetainedParameter(position, curve) : null
                return {
                    position,
                    uv: parameter !== null
                        ? projectPlanarCurvePoint(surface, CurveGeometry.evaluatePoint(curve, parameter))
                        : AnalyticGeometry.projectToSurface(surface, position),
                    ...(parameter !== null ? { parameter } : {})
                }
            })
        }
        return { samples, sourceIndex }
    })
    if (chains.some((chain) => chain.samples.length < 2)) {
        return []
    }
    // Transfer has already ordered and oriented these healed occurrences. Mesh collection
    // includes each oriented edge's first sample and omits its last shared endpoint.
    const healedChains = EdgeSampleChainUtils.healOrderedWire(chains)
    const loop = healedChains.flatMap((chain) => chain.samples.slice(0, -1))
    Object.defineProperties(loop, {
        edgeSampleChains: { value: chains.map((chain) => chain.samples) },
        healedEdgeSampleChains: { value: healedChains.map((chain) => chain.samples) }
    })
    return loop
}
