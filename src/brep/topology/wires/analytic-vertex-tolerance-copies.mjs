import { CylinderWirePcurveContext } from '../../../mesh/sampler/cylinder/wire-pcurve-context.mjs'
import { StraightPcurve } from '../../../mesh/sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../surfaces/analytic/vector-utils.mjs'

/**
 * Applies analytic vertex tolerance correction before later owners project shared edges.
 * Vertex tolerance check measures 3D curve and the retained 2D curve on
 * the support. Edge repair copies both vertices when either tolerance grows.
 * Topology replacement then restores incident edge ranges through edge range copy.
 * @param {object} face Transferred face in shell traversal order.
 * @param {object} surface Source-coordinate cylindrical or spherical support.
 * @param {object} settings Transfer units and repair precision.
 * @param {object} state Shared source-unit tolerances and copied vertex identities.
 * @returns {object|null} Reused working-pcurve context, or null when unavailable.
 */
export function replayAnalyticVertexToleranceCopies(face, surface, settings, state) {
    const context = CylinderWirePcurveContext.buildContext(face, surface, { ...settings, samplePolygons: false })
    if (!context) {
        return null
    }
    const scale = state.scale
    for (const entry of context.entries) {
        const edge = entry.edge
        if (!entry.workingCurve || entry.samples.length < 2) {
            continue
        }
        const ids = [edge.startVertexId, edge.endVertexId]
        if (!ids.every(Number.isFinite)) {
            continue
        }
        const samples = [entry.samples[0], entry.samples.at(-1)]
        const tolerances = samples.map((sample, endpoint) => {
            const point = (endpoint === 0 ? edge.start : edge.end).map((value) => value * scale)
            const curvePoint =
                entry.workingCurve.type === 'bspline_curve'
                    ? BsplineCurve.evaluateParametricPosition(entry.workingCurve, sample.parameter)
                    : CurveGeometry.evaluatePoint(entry.workingCurve, sample.parameter)
            const uv =
                entry.pcurve.type === 'line'
                    ? StraightPcurve.evaluateSurfaceCurve(entry.pcurve, sample.parameter)
                    : BsplineCurve.evaluateParametricPosition(entry.pcurve, sample.parameter).slice(0, 2)
            const supportPoint = AnalyticGeometry.evaluateSurface(context.workingSurface, uv).position
            return Math.max(
                state.edgeToleranceById.get(edge.id) ?? 1e-7 / scale,
                (1.0000001 * Math.sqrt(Math.max(squaredDistance(point, curvePoint), squaredDistance(point, supportPoint)))) / scale
            )
        })
        if (!tolerances.some((tolerance, endpoint) => tolerance > (state.vertexToleranceById.get(ids[endpoint]) ?? 0))) {
            continue
        }
        for (const [endpoint, id] of ids.entries()) {
            state.vertexToleranceById.set(id, Math.max(state.vertexToleranceById.get(id) ?? 0, tolerances[endpoint]))
            state.replacedVertexIds.add(id)
        }
    }
    return context
}

/**
 * Computes squared 3D distance in component order.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {number[]} second Second sequence in the calculation.
 * @returns {number} Value.
 */
function squaredDistance(first, second) {
    const delta = first.map((value, axis) => value - second[axis])
    return delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]
}
