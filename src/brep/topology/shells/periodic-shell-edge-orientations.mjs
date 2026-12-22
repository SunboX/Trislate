import { PeriodicSeam } from '../../../mesh/sampler/periodic/missing-seam.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { Vector3 } from '../../placement/vector3-utils.mjs'

/**
 * Resolves cumulative edge orientations after missing seam repair repairs coaxial circular wires.
 *
 * Face repair makes two periodic wires contraversal, then makes the lower V wire
 * run in positive U on the forward support. Topology traversal subsequently composes that
 * repaired working wire with the face orientation before shell extraction.
 * Raw STEP bound flags no longer describe those cumulative edge orientations.
 * @param {object} face Transferred face and its original bounds.
 * @returns {Map<number, boolean>} Repaired cumulative orientations by edge identity.
 */
export function resolvePeriodicShellEdgeOrientations(face) {
    const result = new Map()
    const surface = AnalyticGeometry.describeSurface(face.surface?.entity)
    if (surface?.type === 'linear_extrusion' && ['circle', 'ellipse'].includes(surface.basisCurve?.type)) {
        return PeriodicSeam.resolvePeriodicRepairedWireDirections(face, surface, Math.PI * 2)
    }
    if (!['cylinder', 'cone'].includes(surface?.type)) {
        return result
    }
    const rails = []
    for (const bound of face.bounds ?? []) {
        const edge = bound.edges?.length === 1 ? bound.edges[0] : null
        if (!edge || !Array.isArray(edge.start) || !Array.isArray(edge.end) || edge.start.some((value, axis) => value !== edge.end[axis])) {
            continue
        }
        const circle = AnalyticGeometry.describeCurve(edge.curve)
        if (circle?.type !== 'circle') {
            continue
        }
        const alignment = Vector3.dot(circle.zAxis, surface.zAxis)
        // A constant-V circular wire on a cone/cylinder is normal to its axis.
        if (Math.abs(Math.abs(alignment) - 1) > 1e-12) {
            continue
        }
        const offset = circle.origin.map((value, axis) => value - surface.origin[axis])
        rails.push({ edge, row: Vector3.dot(offset, surface.zAxis), increasingU: alignment > 0 })
    }
    // Missing seam repair selects exactly two period-open wires; contractible holes
    // do not participate in choosing or orienting that repaired outer frontier.
    if (rails.length !== 2 || rails[0].row === rails[1].row) {
        return (face.bounds?.length ?? 0) > 1 ? PeriodicSeam.resolvePeriodicRepairedWireDirections(face, surface, Math.PI * 2) : result
    }
    const lower = rails[0].row < rails[1].row ? rails[0] : rails[1]
    for (const rail of rails) {
        const workingForward = rail === lower ? rail.increasingU : !rail.increasingU
        result.set(rail.edge.id, workingForward === (face.sameSense !== false))
    }
    return result
}
