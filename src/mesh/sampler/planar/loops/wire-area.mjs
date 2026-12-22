import { PlanarWireReversal } from '../../../../brep/planar/wires/wire-orientation-state.mjs'
import { pcurveWireArea } from '../../../../brep/topology/wires/wire-area.mjs'
import { PlanarAnalyticPcurve } from '../../../../brep/planar/geometry/analytic-pcurve.mjs'

/**
 * Computes signed wire area from samples along the boundary curves.
 * @param {object} wire Analytic pcurves and the source wire orientation.
 * @returns {number} Signed area in the forward face.
 */
export function wireArea(wire) {
    const wireReversed = PlanarWireReversal.resolveWireReversal(wire.face, wire.face.bounds[0])
    const edges = wireReversed ? wire.analyticEdges.slice().reverse() : wire.analyticEdges
    return pcurveWireArea(edges.map((edge) => ({
        curve: edge.pcurve,
        curveType: edge.pcurve.type,
        radius: edge.pcurve.majorRadius,
        range: [edge.first, edge.last],
        reversed: edge.reversed !== wireReversed,
        value2d: edge.pcurve.evaluateUv,
        value2dInto: PlanarAnalyticPcurve.uvInto(edge.pcurve.evaluateUv)
    })))
}
