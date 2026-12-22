import { SphericalCircleOwnerCuts } from './boundaries/circle-owner-cuts.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { AnalyticPcurveProjection } from '../../pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { measureSharedParameterPcurveTolerance } from '../../pcurves/shared-parameter-validation.mjs'

const PERIOD = 2 * Math.PI
const COINCIDENCE_TOLERANCE = 1e-7
const PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

/**
 * Checks the stored sphere pcurve and copied 3D curve range of each final topology repair replacement edge.
 * Edge parameter consistency check validates each physical range with the 23-point adaptor walk.
 * @param {object} owner Located sphere owner.
 * @param {Map<number, object[]>} ownerInputs Ordered shape incidence.
 * @param {object} settings Face-local transfer precision and units.
 * @param {Map} transfers Storage local to this shape's tolerance pass.
 * @returns {object|null} Aggregated edge, face and original-vertex contributions when the edge was divided.
 */
export function resolvePhysicalSphericalCircleTolerances(owner, ownerInputs, settings, transfers) {
    const bounds = owner.faceBoundEdges
    if (bounds?.length !== 1 || !bounds[0]?.length || bounds[0].some((edge) => edge.curveType !== 'CIRCLE')) {
        return null
    }
    if (!transfers.has(bounds)) {
        transfers.set(bounds, SphericalCircleOwnerCuts.resolveOwnerTransfer(owner, { ...settings, edgeOwnerSamplingInputs: ownerInputs }))
    }
    const pieces = transfers.get(bounds)?.edges.get(owner.edge.id)?.pieces
    if (!pieces?.length) {
        return null
    }
    const curve = AnalyticGeometry.describeCurve(owner.edge.curve)
    const range = CircularRailSampling.resolveTransferredEdgeRange(owner.edge, curve, settings)
    // A seam may contain repeated occurrences of the same full-range curve.
    // Only actual physical interval replacement changes the edge validation walk.
    if (pieces.every((piece) => Math.abs(piece.domain[1] - piece.domain[0] - Math.abs(range.sweep)) <= PARAMETRIC_COINCIDENCE_TOLERANCE)) {
        return null
    }
    const scale = Number(settings.workingLengthScale ?? settings.lengthUnitScale) || 1
    const workingCurve = AnalyticPcurveProjection.buildWorkingAnalyticCurve(curve, scale)
    const workingSurface = { ...owner.surface, origin: owner.surface.origin.map((value) => value * scale), radius: owner.surface.radius * scale }
    const vertices = new Map()
    let maximum = COINCIDENCE_TOLERANCE
    for (const piece of pieces) {
        const measured = measureSharedParameterPcurveTolerance(workingCurve, workingSurface, piece.pcurve, { domain: piece.domain })
        if (measured === null) {
            return null
        }
        const tolerance = Math.max(COINCIDENCE_TOLERANCE, measured)
        maximum = Math.max(maximum, tolerance)
        // Only children incident to an original vertex raise that vertex's tolerance.
        for (const [id, parameter] of [[owner.edge.startVertexId, range.startParameter], [owner.edge.endVertexId, range.endParameter]]) {
            if (piece.domain.some((end) => Math.abs(end - parameter - PERIOD * Math.round((end - parameter) / PERIOD)) <= PARAMETRIC_COINCIDENCE_TOLERANCE)) {
                vertices.set(id, Math.max(vertices.get(id) ?? 0, tolerance / scale))
            }
        }
    }
    return { edgeTolerance: maximum / scale, shapeTolerance: maximum / scale, vertices }
}
