import { CylinderClassifierFace } from '../ruled-surfaces/boundaries/constrained-cylinder-classifier-face.mjs'
import { AnalyticWireReplay } from '../ruled-surfaces/boundaries/analytic-wire-replay.mjs'
import { BoundaryConstraintEdges } from '../bspline/polygons/boundary-constraint-edges.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { collectCoincidentSeamLinks } from '../periodic/coincident-seam-links.mjs'
import { sampleCylinderMultiwireFrontier } from './multiwire-frontier.mjs'
import { resolveWireFaceDeflectionSettings } from '../sampling/wire-face-deflection.mjs'

/**
 * Applies an ordinary single-wire cylinder through its stored pcurves.
 *
 * Composite circle/spline trims use the same physical edge allocation, endpoint
 * healing, range splitter and constrained Watson mesh as other cylinders. Neither
 * the curve-type counts nor reconstructed rail rows determine connectivity.
 * @param {object} face Transferred single-wire face.
 * @param {object} surface Cylinder descriptor.
 * @param {object} settings Shared-edge/working-unit settings.
 * @returns {object} Complete frontier mesh, or an empty sample when unsupported.
 */
export function sampleCylinderFaceFrontier(face, surface, settings) {
    const multiwire = sampleCylinderMultiwireFrontier(face, surface, settings)
    if (multiwire) {
        return { ...multiwire, replayComplete: true }
    }
    const edges = face.bounds?.[0]?.edges ?? []
    if (
        surface?.type !== 'cylinder' ||
        face.bounds?.length !== 1 ||
        !edges.every((edge) => ['LINE', 'CIRCLE', 'ELLIPSE', 'B_SPLINE_CURVE_WITH_KNOTS'].includes(edge.curveType))
    ) {
        return PlanarGeometry.createEmptySample()
    }
    const wire = AnalyticWireReplay.buildWireReplay(face.bounds[0], surface, settings, face.sameSense, {
        collectDeflectionEdges: true,
        collectSeamPcurves: true
    })
    if (!wire || wire.frontierLoop.length < 3) {
        return PlanarGeometry.createEmptySample()
    }
    // Mesh initialization allocates links in increasing curve-parameter
    // order, applying the pcurve occurrence orientation during link insertion. The
    // classifier walk must not replace either that node order or that link history.
    const fixed = wire.seamPcurves ? collectCoincidentSeamLinks([wire], settings.lengthUnitScale ?? 1).get(wire) : null
    const boundary = fixed ? wire.boundaryConstraintEdges.filter((edge) => !fixed.has(BoundaryConstraintEdges.edgeKey(...edge))) : wire.boundaryConstraintEdges
    const directions = new Map(boundary.map((edge) => [BoundaryConstraintEdges.edgeKey(...edge), edge]))
    const constraintEdges = wire.constraintEdges.map((edge) => (fixed?.has(BoundaryConstraintEdges.edgeKey(...edge)) ? edge : directions.get(BoundaryConstraintEdges.edgeKey(...edge))))
    if (constraintEdges.some((edge) => !edge)) {
        return PlanarGeometry.createEmptySample()
    }
    const faceSettings = resolveWireFaceDeflectionSettings([wire.deflectionEdges], settings)
    const sample = CylinderClassifierFace.sampleConstrainedCylinderClassifierFace(face, surface, wire.frontierLoop, faceSettings, {
        boundaryConstraintEdges: boundary,
        constraintEdges,
        edgePolygons: wire.edgePolygons,
        preserveClassifierUvs: true
    })
    // Mesh generation binds every registered frontier node before collecting live
    // triangles. Nearly collapsed cells can leave genuine boundary nodes unused.
    return { ...sample, retainedBoundaryVertexCount: wire.frontierLoop.length, replayComplete: true }
}
