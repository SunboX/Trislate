import { BsplineWireShifts } from '../../../mesh/sampler/bspline/wires/shifts.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { AnalyticPcurveInterpolation } from '../../../mesh/sampler/bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { ProjectedPcurveEvaluation } from '../../../mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import { transferParametricEdge } from '../../transfer/parametric-edge-transfer.mjs'
import { resolveStepNonperiodicConicRange } from '../../transfer/nonperiodic-conic-range.mjs'
import { buildStoredConePcurve } from '../../../mesh/sampler/cone/stored-pcurve.mjs'
import { removeRepeatedPcurveNotches } from '../../pcurves/repeated-pcurve-notches.mjs'

/**
 * Transfers conical pcurves in the slant-distance working coordinates.
 * Retained 3D curve and 2D curve parameter units remain physical for lines and parabolas.
 * @param {object} face Transferred conical face.
 * @param {object} surface Source-coordinate cone.
 * @param {object} settings Transfer units and projection precision.
 * @returns {object[]|null} Stored endpoint chains per bound, or an unsupported transfer.
 */
export function transferConicalFaceWires(face, surface, settings) {
    if (surface.sourceSurfaceOfRevolution) {
        return null
    }
    const scale = settings.lengthUnitScale ?? 1
    const wires = []
    for (const bound of face.bounds) {
        const chains = []
        for (const edge of bound.edges) {
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            if (!['line', 'circle', 'ellipse', 'hyperbola', 'parabola', 'bspline_curve'].includes(curve?.type)) {
                return null
            }
            const transfer = transferParametricEdge(edge, settings)
            const parameterScale = ['line', 'parabola'].includes(curve.type) ? scale : 1
            const domain = ['hyperbola', 'parabola'].includes(curve.type)
                ? resolveStepNonperiodicConicRange(edge, curve, scale).sort((first, last) => first - last)
                : transfer.range.map((value) => value / parameterScale)
            const projected =
                buildStoredConePcurve(edge, surface, settings, domain) ??
                AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve({ ...curve, domain }, surface, settings)
            const pcurve = projected?.workingUnitPcurve ?? projected
            if (!pcurve) {
                return null
            }
            const parameters = domain.map((value) => value * parameterScale)
            if (edge.curveMatchesEdgeOrientation === false) {
                parameters.reverse()
            }
            chains.push(
                parameters.map((parameter, index) => ({
                    position: index === 0 ? edge.start : edge.end,
                    parameter,
                    pcurve,
                    uv: ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter)
                }))
            )
        }
        const reverseWire = (face.sameSense !== false) !== (bound.sameSense !== false)
        // Periodic wire shift correction prohibits U translations across a cone's degenerate apex.
        // Treating that junction as an ordinary cylinder moves the opposite
        // meridian into the wrong period before degenerate edge repair and wire orientation correction.
        const shifted = BsplineWireShifts.fix(bound.edges, chains, surface, settings, reverseWire)
        const repaired = removeRepeatedPcurveNotches(bound.edges, shifted)
        wires.push({ ...repaired, rebuilt: repaired.removedNotches })
    }
    return wires
}
