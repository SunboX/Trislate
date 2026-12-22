import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { SphericalCircleProjection } from './projected-circle-pcurves.mjs'
import { PcurveEvaluation } from '../../../bspline/rails/curve-on-surface-evaluation.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../../periodic/analytic-edge-domain.mjs'
import { LengthUnitUtils } from '../../../../settings/length-unit-utils.mjs'

const PERIOD = Math.PI * 2
const PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

/**
 * Propagates tolerances from a spherical pole-opening seam onto its incident topology.
 *
 * Wire validation recognizes a periodic opening from the sum of oriented
 * pcurve endpoint deltas (within 10% of the period). Missing seam repair supplies the
 * opposite pole wire, whose zero-longitude endpoint selects the periodic cut.
 * 3D edge curve reconstruction uses at least 1e-5 working units for the generated
 * meridian; vertex tolerance correction then raises any existing vertex at that cut.
 * @param {object} face Source spherical face.
 * @param {object} surface Source spherical support.
 * @param {object} settings Transfer units and precision.
 * @param {Map<number, number>} vertices Mutable vertex tolerance map in source units.
 * @param {Map<number, number>} [faces] Mutable face shape tolerance map in source units.
 * @returns {void}
 */
export function updateSphericalSeamTolerances(face, surface, settings, vertices, faces) {
    if (face.bounds.length !== 1) {
        return
    }
    const edges = face.bounds[0].edges
    const seen = new Set()
    for (const edge of edges) {
        if (edge.degenerated || seen.has(edge.id)) {
            return
        }
        seen.add(edge.id)
    }
    const projectionSettings = { ...settings, sphericalProjectionContext: { endpoints: [], evaluators: new WeakMap() } }
    const chains = []
    for (const edge of edges) {
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        if (!['circle', 'bspline_curve'].includes(curve?.type)) {
            return
        }
        const domain = curve.type === 'circle' ? resolvePeriodicAnalyticEdgeDomain(edge, curve, settings) : curve.domain
        if (!domain) {
            return
        }
        const evaluation =
            curve.type === 'bspline_curve' ? PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, projectionSettings) : null
        const evaluate =
            curve.type === 'circle'
                ? SphericalCircleProjection.buildProjectedCircleUvEvaluator(curve, surface, domain[0], domain[1], projectionSettings)
                : evaluation?.evaluateUv
        if (!evaluate) {
            return
        }
        const uvs = domain.map(evaluate)
        if (edge.curveMatchesEdgeOrientation === false) {
            uvs.reverse()
        }
        chains.push({ edge, uvs })
    }
    const delta = chains.reduce((sum, chain) => sum + chain.uvs[1][0] - chain.uvs[0][0], 0)
    if (Math.abs(Math.abs(delta) - PERIOD) >= 0.1 * PERIOD) {
        return
    }
    const tolerance = 1e-5 / LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    if (faces) {
        faces.set(face.id, Math.max(Number(faces.get(face.id)) || 0, tolerance))
    }
    for (const { edge, uvs } of chains) {
        for (const [index, vertex] of [edge.startVertexId, edge.endVertexId].entries()) {
            if (!Number.isFinite(vertex)) {
                continue
            }
            // Existing vertices away from the selected cut are untouched: shell assembly
            // creates a separate vertex where its meridian intersects that edge.
            const u = uvs[index][0]
            if (Math.abs(u - PERIOD * Math.round(u / PERIOD)) < PARAMETRIC_COINCIDENCE_TOLERANCE) {
                vertices.set(vertex, Math.max(Number(vertices.get(vertex)) || 0, tolerance))
            }
        }
    }
}
