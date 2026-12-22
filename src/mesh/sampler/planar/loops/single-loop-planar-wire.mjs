import { PlanarAnalyticWire } from './analytic-wire.mjs'
import { PlanarWireReversal } from '../../../../brep/planar/wires/wire-orientation-state.mjs'
import { samplePolyloopPcurves } from './polyloop-pcurves.mjs'
import { wireArea } from './wire-area.mjs'

/**
 * Returns the oriented pcurves of one single-wire forward meshing face.
 * Wire point collection walks their retained 2D points in occurrence order.
 * @param {object} face Face and its single transferred bound.
 * @param {object} surface Planar support in document units.
 * @param {object} settings Occurrence and shared edge discretization settings.
 * @returns {object|null} Sampled working wire, or null when the curves could not be reconstructed.
 */
export function sampleSingleLoopPlanarWire(face, surface, settings) {
    let analyticWire = samplePolyloopPcurves(face, surface, settings) ?? PlanarAnalyticWire.samplePlanarAnalyticWire(face, surface, settings)
    if (analyticWire && wireArea({ ...analyticWire, face }) < 0) {
        // Wire orientation correction tests the single wire on a forward face
        // with outer boundary test/signed wire area and reverses a negative area.
        // Preserve the repaired wire orientation through per-curve allocation.
        const bound = face.bounds[0]
        const workingFace = { ...face, bounds: [PlanarWireReversal.reverseWireOrientation(bound)] }
        const oriented =
            samplePolyloopPcurves(workingFace, surface, settings) ?? PlanarAnalyticWire.samplePlanarAnalyticWire(workingFace, surface, settings)
        // Mesh generation registers each physical edge in increasing curve-parameter order.
        // Keep the per-edge directions sampled on the repaired wire after wire orientation correction.
        analyticWire = oriented && { ...oriented, face: oriented.face ?? workingFace }
    }
    return analyticWire
}
