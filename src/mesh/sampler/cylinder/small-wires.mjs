import { CylinderWirePcurveContext } from './wire-pcurve-context.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { buildRetainedPcurveEvaluation } from '../pcurves/retained-pcurve-evaluation.mjs'

/**
 * Removes cylinder wires proven small by small wire area check.
 * Its 23-point 3D curve cross-product test precedes the surface-area/length test.
 * For nonrational pcurves, Green's formula bounds cylinder area by half the
 * V control-hull span times U total variation and radius. This proves removal
 * without replacing the signed surface integral by a sampling estimate.
 * @param {object} face Cylinder with multiple transferred wires.
 * @param {object} surface Source-unit cylindrical support.
 * @param {object} settings Working-unit transfer tolerances.
 * @returns {object} Face with removable wires omitted, or the original face.
 */
export function removeSmallCylinderWires(face, surface, settings) {
    if (surface?.type !== 'cylinder' || face.bounds.length < 2) {
        return face
    }
    if (!face.bounds.some((bound) => bound.edges.length && bound.edges.every((edge) => edge.curveType === 'LINE'))) {
        return face
    }
    const context = CylinderWirePcurveContext.buildContext(face, surface, settings)
    if (!context) {
        return face
    }
    const scale = context.workingUnitScale
    const precision =
        Number(settings.workingRepairPrecision) ||
        (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7 / scale) * scale
    const bounds = face.bounds.filter((bound) => {
        const entries = bound.edges.map((edge) => context.entries.find((entry) => entry.edge === edge))
        if (!entries.length || entries.some((entry) => !entry || entry.workingCurve.type !== 'line')) {
            return true
        }
        let variation = 0
        let vMin = Infinity
        let vMax = -Infinity
        const evaluators = []
        for (const entry of entries) {
            const pcurve = entry.pcurve
            const evaluation = buildRetainedPcurveEvaluation(pcurve)
            if (!evaluation || pcurve.weights?.some((value) => value !== 1)) {
                return true
            }
            evaluators.push(evaluation.evaluateUv)
            const controls = pcurve.type === 'line' ? entry.domain.map(evaluation.evaluateUv) : pcurve.controlPoints
            for (let index = 0; index < controls.length; index += 1) {
                vMin = Math.min(vMin, controls[index][1])
                vMax = Math.max(vMax, controls[index][1])
                if (index) {
                    variation += Math.abs(controls[index][0] - controls[index - 1][0])
                }
            }
        }
        const length = entries.reduce((sum, entry) => sum + entry.domain[1] - entry.domain[0], 0)
        const areaBound = 0.5 * context.workingSurface.radius * (vMax - vMin) * variation
        if (!(areaBound < 0.5 * length * precision)) {
            return true
        }
        const centerUv = [0, 0]
        const count = 23 // Sample both endpoints and 21 interior points for the area estimate.
        const inverse = 1 / (count - 1)
        for (let edgeIndex = 0; edgeIndex < entries.length; edgeIndex += 1) {
            const entry = entries[edgeIndex]
            const domain = entry.edge.curveMatchesEdgeOrientation === false ? entry.domain.toReversed() : entry.domain
            const evaluateUv = evaluators[edgeIndex]
            for (let index = 1; index < count; index += 1) {
                const uv = evaluateUv(inverse * ((count - 1 - index) * domain[0] + index * domain[1]))
                centerUv[0] += uv[0]
                centerUv[1] += uv[1]
            }
        }
        const center = AnalyticGeometry.evaluateSurface(
            context.workingSurface,
            centerUv.map((value) => value / (entries.length * (count - 1)))
        ).position
        let previous = null
        let previousPoint = null
        let sampledLength = 0
        const cross = [0, 0, 0]
        for (const entry of entries) {
            const domain = entry.edge.curveMatchesEdgeOrientation === false ? entry.domain.toReversed() : entry.domain
            for (let index = 0; index < count; index += 1) {
                const point = CurveGeometry.evaluatePoint(entry.workingCurve, inverse * ((count - 1 - index) * domain[0] + index * domain[1]))
                const vector = point.map((value, axis) => value - center[axis])
                if (previous) {
                    cross[0] += previous[1] * vector[2] - previous[2] * vector[1]
                    cross[1] += previous[2] * vector[0] - previous[0] * vector[2]
                    cross[2] += previous[0] * vector[1] - previous[1] * vector[0]
                    sampledLength += Math.hypot(...point.map((value, axis) => value - previousPoint[axis]))
                }
                previous = vector
                previousPoint = point
            }
        }
        return !(Math.hypot(...cross) < sampledLength * precision)
    })
    return bounds.length > 0 && bounds.length < face.bounds.length ? { ...face, bounds } : face
}
