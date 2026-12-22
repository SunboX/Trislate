import { LiftedBsplinePcurve } from '../../../../brep/pcurves/lifted-bspline-pcurve.mjs'
import { StoredPcurveParameters } from './parameters.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { StoredPcurveGeometry } from './geometry.mjs'
import { transferParametricEdge } from '../../../../brep/transfer/parametric-edge-transfer.mjs'
import { resolveOrderedWorkingBsplineSurface } from '../../../../brep/surfaces/bspline/adaptors/working-surface.mjs'
import { checkStoredPcurveTransfer } from './validation.mjs'
import { trimMatchingDomainPcurve } from '../matching-domains.mjs'
import { buildRetainedPcurveEvaluation } from '../retained-pcurve-evaluation.mjs'
import { isStoredPcurvePreferred } from './selection.mjs'
import { NumericOrder } from '../../../../runtime/numeric-order.mjs'

/**
 * Unclamped surface point evaluation options shared by every evaluation in this module. The surface
 * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
 * @type {Readonly<{clampUv: false}>}
 */
const UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

/**
 * Reparameterizes a stored pcurve by distance along the 3D line in working units.
 * The 3D line uses only the direction of the STEP VECTOR. Project its
 * endpoints before curve range alignment converts a differently parameterized
 * 2D line to a degree-one B-spline. Its geometry remains in the surface's UV.
 * @param {object} edge Source line occurrence.
 * @param {object} surface B-spline support in source units.
 * @param {object} settings Unit and transfer precision.
 * @returns {object|null} Retained pcurve, domain and source-coordinate evaluator.
 */
export function buildStoredLinePcurveEvaluation(edge, surface, settings) {
    let pcurve = StoredPcurveGeometry.describePcurve2d(edge.pcurve?.curve)
    if (!pcurve || !['line', 'bspline_curve'].includes(pcurve.type)) {
        return null
    }
    if (pcurve.type === 'line') {
        const direction = lineDirection2d(edge.pcurve.curve)
        if (!direction) {
            return null
        }
        pcurve = { ...pcurve, direction }
    }
    const scale = Number(settings.lengthUnitScale) || 1
    const transfer = transferParametricEdge(edge, settings)
    const range = transfer.range
    if (range[0] === range[1]) {
        return null
    }
    const workingSurface = resolveOrderedWorkingBsplineSurface(surface, scale)
    const workingEdge = {
        ...edge,
        start: edge.start.map((value) => value * scale),
        end: edge.end.map((value) => value * scale)
    }
    const workingSettings = {
        ...settings,
        lengthUnitScale: 1,
        modelPrecision: (Number(settings.modelPrecision) || 1e-3) * scale
    }
    const curveDomain = edge.curveMatchesEdgeOrientation === false ? range.toReversed() : range.slice()
    let originalLine = pcurve.type === 'line' ? pcurve : null
    if (pcurve.type === 'line') {
        // Curve on a surface's initial edge interval belongs to 3D curve. A bounded
        // linear representation is equivalent on that complete search range.
        const endpointsAgree = pcurve.domain.every((parameter, index) => {
            const point = AnalyticGeometry.evaluateSurface(workingSurface, StoredPcurveGeometry.evaluatePcurve2d(pcurve, parameter), UNCLAMPED_SURFACE_VALUE).position
            const target = transfer.value3d(range[index])
            return Math.hypot(...point.map((value, axis) => value - target[axis])) <= workingSettings.modelPrecision
        })
        const lower = endpointsAgree ? pcurve.domain[0] : Math.min(range[0], pcurve.domain[0])
        const upper = endpointsAgree ? pcurve.domain[1] : Math.max(range[1], pcurve.domain[1])
        const searchDomain =
            edge.pcurve.curve.name === 'LINE' ? (lineSurfaceSearchDomain(pcurve, workingSurface) ?? [lower, upper]) : pcurve.domain
        pcurve = {
            type: 'bspline_curve',
            degree: 1,
            controlPoints: searchDomain.map((parameter) => [...StoredPcurveGeometry.evaluatePcurve2d(pcurve, parameter), 0]),
            knotVector: [searchDomain[0], searchDomain[0], searchDomain[1], searchDomain[1]],
            domain: searchDomain
        }
    }
    const rawDomain = StoredPcurveParameters.resolvePcurveDomainInEdgeOrder(workingEdge, workingSurface, pcurve, workingSettings)
    if (!rawDomain) {
        return null
    }
    const rawLine = originalLine && edge.pcurve.curve.name === 'LINE'
    const projectLine = rawLine ? LiftedBsplinePcurve.createLiftedLinePcurveProjector({ ...originalLine, domain: pcurve.domain }, workingSurface, workingSettings.modelPrecision) : null
    const projected = projectLine ? curveDomain.map((parameter) => projectLine(transfer.value3d(parameter))?.parameter) : null
    let limits = projected?.every(Number.isFinite)
        ? projected
        : StoredPcurveParameters.resolveMatchingDomainPcurveDomain(workingEdge, workingSurface, pcurve, transfer.curve, rawDomain, curveDomain, workingSettings)
    if (rawLine && (originalLine.direction[0] === 0 || originalLine.direction[1] === 0)) {
        const axis = originalLine.direction[1] === 0 ? 'uDomain' : 'vDomain'
        const period = workingSurface[axis][1] - workingSurface[axis][0]
        /**
         * Computes normal for line pcurve.
         * @param {number} v V coordinate in the surface parameter space.
         * @returns {number} Value produced by the current operation.
         */
        const normal = (v) => {
            const d = v - period * 0.5,
                abs = Math.abs(d)
            return abs <= period * 0.5 ? v : v + (d > 0 ? -period : period) * Math.floor(abs / period + 0.5)
        }
        let [first, last] = curveDomain[0] <= curveDomain[1] ? limits : limits.toReversed()
        const end0 = AnalyticGeometry.evaluateSurface(workingSurface, StoredPcurveGeometry.evaluatePcurve2d(pcurve, pcurve.domain[0])).position
        const end1 = AnalyticGeometry.evaluateSurface(workingSurface, StoredPcurveGeometry.evaluatePcurve2d(pcurve, pcurve.domain[1])).position
        if (Math.hypot(...end0.map((v, i) => v - end1[i])) < 1e-7) {
            if (Math.abs(first - pcurve.domain[0]) < 1e-9 && Math.abs(last - pcurve.domain[0]) < 1e-9) {
                last = pcurve.domain[1]
            } else if (Math.abs(first - pcurve.domain[1]) < 1e-9 && Math.abs(last - pcurve.domain[1]) < 1e-9) {
                first = pcurve.domain[0]
            }
        }
        first = normal(first)
        last = normal(last)
        const mid = transfer.value3d((range[0] + range[1]) / 2)
        const midP = projectLine ? projectLine(mid) : LiftedBsplinePcurve.projectPcurve(pcurve, workingSurface, mid, workingSettings.modelPrecision)
        if (midP) {
            const middle = normal(midP.parameter)
            if (first >= last) {
                if (last > middle) {
                    first -= period
                } else if (!(first > middle)) {
                    last += period
                }
            } else {
                if (first > middle) {
                    last -= period
                } else if (last < middle) {
                    first += period
                }
            }
        }
        limits = curveDomain[0] <= curveDomain[1] ? [first, last] : [last, first]
    }
    if (rawLine && (limits[1] - limits[0]) * (curveDomain[1] - curveDomain[0]) < 0) {
        originalLine = { ...originalLine, direction: originalLine.direction.map((value) => -value) }
        const domain = [-pcurve.domain[1], -pcurve.domain[0]]
        pcurve = {
            type: 'bspline_curve',
            degree: 1,
            controlPoints: domain.map((parameter) => [...StoredPcurveGeometry.evaluatePcurve2d(originalLine, parameter), 0]),
            knotVector: [domain[0], domain[0], domain[1], domain[1]],
            domain
        }
        limits = limits.map((value) => -value)
    }
    if ((limits[1] - limits[0]) * (curveDomain[1] - curveDomain[0]) < 0) {
        return null
    }
    const uvs = limits.map((parameter) => StoredPcurveGeometry.evaluatePcurve2d(rawLine ? originalLine : pcurve, parameter))
    if (
        !checkStoredPcurveTransfer(
            workingSurface,
            uvs,
            uvs.map((uv) => AnalyticGeometry.evaluateSurface(workingSurface, uv, UNCLAMPED_SURFACE_VALUE).position),
            curveDomain.map(transfer.value3d),
            workingSettings
        )
    ) {
        return null
    }
    const sortedLimits = NumericOrder.ascending(limits)
    let retained
    if (originalLine && Math.abs(sortedLimits[1] - sortedLimits[0] - range[1] + range[0]) <= 1e-9) {
        const shift = sortedLimits.every((value, index) => Math.abs(value - range[index]) <= 1e-9) ? 0 : sortedLimits[0] - range[0]
        retained = {
            ...originalLine,
            domain: range.slice(),
            origin: originalLine.origin.map((value, axis) => value + shift * originalLine.direction[axis])
        }
    } else {
        retained = trimMatchingDomainPcurve(pcurve, sortedLimits, range, 1e-9)
    }
    const evaluation = buildRetainedPcurveEvaluation(retained)
    if (!evaluation) {
        return null
    }
    if (!isStoredPcurvePreferred(workingEdge, transfer.curve, workingSurface, workingSettings, retained)) {
        return null
    }
    return {
        ...evaluation,
        domain: range,
        /**
         * Evaluates point.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} XYZ position at the requested parameter.
         */
        evaluatePoint: (parameter) => transfer.value3d(parameter).map((value) => value / scale)
    }
}

/**
 * Applies pcurve projection setup's finite surface bounds for an unbounded 2D line.
 * @param {object} line Input line supplying `origin`, `direction`.
 * @param {object} surface Support surface descriptor for this operation with `uDomain`, `vDomain`.
 * @returns {number[]|null} Value, or null when unavailable.
 */
function lineSurfaceSearchDomain(line, surface) {
    if (
        ![...(surface.uDomain ?? []), ...(surface.vDomain ?? [])].every(Number.isFinite) ||
        surface.uDomain?.length !== 2 ||
        surface.vDomain?.length !== 2
    ) {
        return null
    }
    const [x, y] = line.origin
    const [dx, dy] = line.direction
    const [uf, ul] = surface.uDomain
    const [vf, vl] = surface.vDomain
    let first, last
    if (dy === 0) {
        first = (uf - x) / dx
        last = (ul - x) / dx
    } else if (dx === 0) {
        first = (vf - y) / dy
        last = (vl - y) / dy
    } else {
        const xFirst = (uf - x) / dx,
            xLast = (ul - x) / dx
        const yFirst = (vf - y) / dy,
            yLast = (vl - y) / dy
        if (dx * dy > 0) {
            first = Math.abs(xLast - xFirst) < Math.abs(xLast - yFirst) ? xFirst : yFirst
            last = Math.abs(xFirst - xLast) < Math.abs(xFirst - yLast) ? xLast : yLast
        } else {
            first = Math.abs(xLast - xFirst) < Math.abs(xLast - yLast) ? xFirst : yLast
            last = Math.abs(yLast - xLast) < Math.abs(yLast - yFirst) ? xLast : yFirst
        }
    }
    return first < last ? [first, last] : [last, first]
}

/**
 * Applies 2D direction normalization, 2D unit direction extraction and the final 2D unit direction line constructor.
 * @param {object} entity Input entity supplying name, `linkedArgs`.
 * @returns {number[]|null} Value, or null when unavailable.
 */
export function lineDirection2d(entity) {
    const visited = new Set()
    while (entity?.name === 'TRIMMED_CURVE') {
        if (visited.has(entity)) {
            return null
        }
        visited.add(entity)
        entity = entity.linkedArgs?.[1]
    }
    const vector = entity?.name === 'VECTOR' ? entity : entity?.linkedArgs?.[2]
    const ratios = vector?.linkedArgs?.[1]?.linkedArgs?.[1]
    const magnitude = Number(vector?.linkedArgs?.[2])
    if (!Array.isArray(ratios) || ratios.length < 2 || !ratios.slice(0, 2).every(Number.isFinite) || !Number.isFinite(magnitude)) {
        return null
    }
    const length = Math.sqrt(ratios[0] * ratios[0] + ratios[1] * ratios[1])
    if (!(length > 0)) {
        return null
    }
    let direction = [ratios[0] / length, ratios[1] / length]
    let squared = direction[0] * direction[0] + direction[1] * direction[1]
    if (squared !== 1) {
        direction = direction.map((value) => value / Math.sqrt(squared))
    }
    direction = direction.map((value) => value * magnitude)
    squared = direction[0] * direction[0] + direction[1] * direction[1]
    if (!(squared > 0)) {
        return null
    }
    return squared === 1 ? direction : direction.map((value) => value / Math.sqrt(squared))
}
