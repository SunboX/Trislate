import { TorusIsoCircle } from '../../mesh/sampler/torus/trimmed-faces/pcurves/iso-circle.mjs'
import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { Trigonometry } from '../surfaces/analytic/numeric/trigonometry.mjs'
import { CircularCurveParameters } from '../curves/circular-point-parameter.mjs'
import { StoredPcurveGeometry } from '../../mesh/sampler/pcurves/stored/geometry.mjs'
import { resolveTransferredLineDirection } from '../transfer/line-direction.mjs'

/**
 * Retains a curve-less degenerate edge whose supplied pcurve closes on a spindle.
 * STEP edge loop transfer compares both surface endpoints with the
 * vertex even when the 3D curve is absent. Degenerate edge repair removes the other missing-pcurve
 * edges, leaving this period-open wire for missing seam repair's spindle-pole branch.
 * @param {object} edge Collapsed STEP line with its supplied owner pcurve.
 * @param {object} surface Source support.
 * @param {object} options Transfer precision and length units.
 * @returns {object|null} Retained degenerate edge, or a failed pcurve transfer.
 */
export function retainCollapsedPeriodicPcurve(edge, surface, options) {
    if (surface?.type !== 'torus' || !(surface.majorRadius < surface.minorRadius) || !edge.pcurve) {
        return null
    }
    const curve = StoredPcurveGeometry.describePcurve2d(edge.pcurve.curve)
    if (curve?.type !== 'line') {
        return null
    }
    const norm = Math.hypot(...curve.direction)
    if (!(norm > 0)) {
        return null
    }
    let direction = curve.direction.map((value) => value / norm)
    if (direction[1] !== 0 || Math.abs(direction[0]) !== 1) {
        return null
    }
    const angleScale = Number(edge.pcurve.curve.planeAngleUnitScale) || 1
    const origin = curve.origin.map((value) => value * angleScale)
    const scale = options.lengthUnitScale ?? 1
    // Pcurve validation compares endpoint distance against
    // the transferred STEP precision, including its document-unit scaling.
    const precision = (options.modelPrecision ?? 1e-7 / scale) * scale
    const period = 2 * Math.PI
    const bounds = [(0 - origin[0]) / direction[0], (period - origin[0]) / direction[0]].sort((a, b) => a - b)
    const workingSurface = {
        ...surface,
        origin: surface.origin.map((value) => value * scale),
        majorRadius: surface.majorRadius * scale,
        minorRadius: surface.minorRadius * scale
    }
    const circle = TorusIsoCircle.buildVIsoCircle(workingSurface, origin)
    if (direction[0] < 0) {
        circle.yAxis = circle.yAxis.map((value) => -value)
        circle.zAxis = circle.zAxis.map((value) => -value)
    }
    const point = edge.start.map((value) => value * scale)
    /**
     * Evaluates a point on the circle in working coordinates.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number[]} Value.
     */
    const value = (parameter) => {
        const first = circle.radius * Trigonometry.cos(parameter)
        const second = circle.radius * Trigonometry.sin(parameter)
        return circle.origin.map((component, axis) => first * circle.xAxis[axis] + second * circle.yAxis[axis] + component)
    }
    /**
     * Measures 3D distance without reassociating its squared components.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    const distance = (first, second) => {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return Math.sqrt(x * x + y * y + z * z)
    }
    const firstPoint = value(bounds[0])
    const lastPoint = value(bounds[1])
    let parameter = distance(firstPoint, point) <= 1e-7 ? bounds[0] :
        distance(lastPoint, point) <= 1e-7 ? bounds[1] :
        CircularCurveParameters.projectPointParameterInRange(circle, point, bounds[0], bounds[1], precision)
    if (parameter === null) {
        return null
    }
    let first = parameter
    let last = parameter
    if (distance(firstPoint, lastPoint) < 1e-7) {
        if (Math.abs(first - bounds[0]) < 1e-9 && Math.abs(last - bounds[0]) < 1e-9) {
            last = bounds[1]
        } else if (Math.abs(first - bounds[1]) < 1e-9 && Math.abs(last - bounds[1]) < 1e-9) {
            first = bounds[0]
        }
    }
    /**
     * Applies periodic range normalization on the natural surface period.
     * @param {number} value Input value to evaluate or validate.
     * @returns {number} Value produced by the current operation.
     */
    const adjust = (value) => {
        const difference = value - period / 2
        return Math.abs(difference) <= period / 2
            ? value
            : value + (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
    }
    first = adjust(first)
    last = adjust(last)
    if (first >= last) {
        first = -first
        last = -last
        direction = direction.map((component) => -component)
    }
    let domain = [first, last]
    if (Math.abs(first - last) < 1e-9) {
        const line = AnalyticGeometry.describeCurve(edge.curve)
        if (line?.type !== 'line') {
            return null
        }
        const lineDirection = resolveTransferredLineDirection(line, scale)
        const center = point.reduce((sum, coordinate, axis) => sum + (coordinate - line.origin[axis] * scale) * lineDirection[axis], 0)
        domain = [center - 1e-9, center + 1e-9]
    }
    for (const parameter of domain) {
        const uv = origin.map((value, axis) => value + direction[axis] * parameter)
        const position = AnalyticGeometry.evaluateSurface(workingSurface, uv).position
        if (distance(position, point) > precision) {
            return null
        }
    }
    return {
        ...edge,
        endVertexId: edge.startVertexId,
        end: edge.start,
        degenerated: true,
        curve3dMissing: true,
        degeneratePeriodicPcurve: { origin, direction, domain }
    }
}
