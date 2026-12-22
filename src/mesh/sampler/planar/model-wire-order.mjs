import { PlanarAnalyticPcurve } from '../../../brep/planar/geometry/analytic-pcurve.mjs'
import { PlanarWireReversal } from '../../../brep/planar/wires/wire-orientation-state.mjs'
import { pcurveWireArea } from '../../../brep/topology/wires/wire-area.mjs'
import { buildPlanarBsplinePcurve } from './curve-pcurve.mjs'

/**
 * Selects the forward face's outer wire before mesh repair visits its polygons.
 * Use the first wire with nonnegative signed area. If all areas are negative,
 * use the last wire. Segment intersection is directional, so the vertex
 * order matters as well as the coordinates.
 * @param {object} face Privately owned planar face and source-order wire metadata.
 * @param {Map} curves Transferred curve records keyed by physical edge identity.
 * @param {object} settings Working units.
 * @returns {number} Source-order outer wire index.
 */
export function resolvePlanarModelOuterWire(face, curves, settings) {
    if (face.surface.type !== 'plane' || face.faceBoundEdges.length < 2) {
        return 0
    }
    const scale = Number(settings.lengthUnitScale) || 1
    for (let index = 0; index < face.faceBoundEdges.length - 1; index++) {
        const reverseWire = PlanarWireReversal.resolvePlanarOwnerWireReversal(face, index)
        const edges = face.faceBoundEdges[index].map((edge) => {
            const entry = curves.get(edge.id)
            const projected =
                entry.curve.type === 'bspline_curve'
                    ? buildPlanarBsplinePcurve(
                          { ...entry.curve, controlPoints: entry.curve.controlPoints.map((point) => point.map((v) => v * scale)) },
                          { ...face.surface, origin: face.surface.origin.map((v) => v * scale) },
                          { adaptorBounds: [entry.start, entry.end] }
                      )
                    : PlanarAnalyticPcurve.buildPlanarAnalyticPcurve(entry.curve, face.surface, settings, { adaptorBounds: [entry.start, entry.end] })
            if (!projected) {
                return null
            }
            const pcurve = projected.pcurve ?? projected
            return {
                curve: pcurve,
                curveType: pcurve.type,
                radius: pcurve.majorRadius,
                range: [entry.start, entry.end],
                reversed: (edge.curveMatchesEdgeOrientation === false) !== reverseWire,
                value2d: projected.evaluateUv
            }
        })
        // Preserve the existing checker when an analytic projection is unavailable.
        if (edges.some((edge) => !edge)) {
            return 0
        }
        if (reverseWire) {
            edges.reverse()
        }
        if (pcurveWireArea(edges) >= 0) {
            return index
        }
    }
    return face.faceBoundEdges.length - 1
}
