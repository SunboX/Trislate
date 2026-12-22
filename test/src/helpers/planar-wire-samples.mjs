import { PlanarAnalyticWire } from '../../../src/mesh/sampler/planar/loops/analytic-wire.mjs'
import { samplePolyloopPcurves } from '../../../src/mesh/sampler/planar/loops/polyloop-pcurves.mjs'
import { sampleSingleLoopPlanarWire } from '../../../src/mesh/sampler/planar/loops/single-loop-planar-wire.mjs'

/**
 * Samples one planar face bound as the mesher does: a single wire with its orientation repair, one wire of several as stored.
 *
 * @param {object} face Transferred planar face.
 * @param {object} bound Bound of that face.
 * @param {object} surface Plane descriptor in document units.
 * @param {object} settings Occurrence meshing settings.
 * @returns {object[]} Classifier samples with document-unit positions, working-unit UVs and `edgeSampleChains`.
 */
export function samplePlanarBoundWire(face, bound, surface, settings) {
    if (face.bounds.length === 1) {
        return sampleSingleLoopPlanarWire(face, surface, settings).samples
    }
    const wireFace = { ...face, bounds: [bound] }
    const wire =
        samplePolyloopPcurves(wireFace, surface, settings) ??
        PlanarAnalyticWire.samplePlanarAnalyticWire(wireFace, surface, settings)
    return wire.samples
}
