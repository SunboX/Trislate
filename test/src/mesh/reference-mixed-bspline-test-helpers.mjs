import { BsplineSurfaceWire } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { RuledEdgeSampling } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { AnalyticPcurveProjection } from '../../../src/mesh/sampler/pcurves/projected-analytic-curve-on-bspline-surface.mjs'

/**
 * Reads the retained classifier wire through the same reference pcurve sampler used in production.
 * @param {object} face Topology face.
 * @param {object} surface Surface descriptor.
 * @param {object} settings Meshing settings.
 * @returns {object[]} Classifier samples.
 */
export function sampleReferenceMixedBsplineBoundary(face, surface, settings) {
    return BsplineSurfaceWire.sampleWireReplay(
        face.bounds[0], surface, { ...settings, directTrimmedBsplineBoundarySampling: false }, { faceSameSense: face.sameSense }
    )?.classifierLoop ?? []
}

/**
 * Reads stored analytic pcurve endpoints from the retained edge sample chain.
 * @param {object} edge Topological edge.
 * @param {object} surface Surface descriptor.
 * @param {object} settings Meshing settings.
 * @returns {{startUv: number[], endUv: number[], pcurve: object}} Edge-oriented endpoint UVs.
 */
export function sampleReferenceMixedCircleEndpoints(edge, surface, settings) {
    const positions = RuledEdgeSampling.sampleEdgePoints(edge, surface, settings)
    const samples = AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(edge, surface, settings, positions)
    return { startUv: samples[0].uv, endUv: samples.at(-1).uv, pcurve: samples[0].pcurve }
}
