import { PcurveEvaluation } from '../../bspline/rails/curve-on-surface-evaluation.mjs'
import { AnalyticPcurveProjection } from '../projected-analytic-curve-on-bspline-surface.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../periodic/wire-domain.mjs'
import { WorkingTangentialCurve } from '../../bspline/rails/working-tangential-curve.mjs'
import { PcurveCache } from '../../bspline/projected-pcurves/cache/pcurve.mjs'
import { resolveTrimmedCurveParameterRange } from '../../geometry/bounds/meshing-geometry-bounding-gap.mjs'
import { measureSharedParameterPcurveTolerance, trimMatchingDomainPcurve } from '../shared-parameters.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { LiftedBsplinePcurve } from '../../../../brep/pcurves/lifted-pcurves.mjs'
import { StoredPcurveParameters, StoredPcurveGeometry } from './geometry.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { transferParametricEdge } from '../../../../brep/transfer/parametric-edge-transfer.mjs'
import { resolveOrderedWorkingBsplineSurface } from '../../../../brep/surfaces/bspline/adaptors/surface-adaptor.mjs'
import { buildRetainedPcurveEvaluation } from '../owner-pcurves.mjs'
import { NumericOrder } from '../../../../runtime/data-utils.mjs'
import { StepMeshingScope } from '../../../../brep/transfer/step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { InterpolatedPcurveCopy } from '../../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { CylinderStoredPcurve } from '../../cylinder/edge-pcurves.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'

/**
 * Applies the initial STEP pcurve checks in pcurve validation.
 *
 * Validate the transferred curve parameters in increasing order. A reversed 2D curve is discarded,
 * even when reversing it would put its endpoints close to the 3D curve. Shape fixing subsequently
 * projects a new pcurve. The surface-span check uses the unrestricted support bounds.
 *
 * @param {object} surface Owner support surface.
 * @param {number[][]} uvs Pcurve endpoints in increasing parameter order.
 * @param {number[][]} surfacePoints Lifted pcurve endpoints in that order.
 * @param {number[][]} curvePoints 3D endpoints in increasing source parameter order.
 * @param {{modelPrecision?: number}} settings STEP transfer precision in document units.
 * @returns {boolean} Whether the importer retains the pcurve for same-parameter validation.
 */
export function checkStoredPcurveTransfer(surface, uvs, surfacePoints, curvePoints, settings) {
    const periodicU = ['cylinder', 'cone', 'sphere', 'torus'].includes(surface.type)
    const domains = [
        periodicU ? [0, Math.PI * 2] : surface.uDomain,
        surface.type === 'sphere' ? [-Math.PI / 2, Math.PI / 2] : surface.type === 'torus' ? [0, Math.PI * 2] : surface.vDomain
    ]
    for (let axis = 0; axis < 2; axis += 1) {
        const domain = domains[axis]
        if (domain && Math.abs(uvs[0][axis] - uvs[1][axis]) / 8 > domain[1] / 6 - domain[0] / 6) {
            return false
        }
    }
    const precision = Number(settings?.modelPrecision) || 1e-3
    return surfacePoints.every((point, index) =>
        Math.hypot(...point.map((value, axis) => value - curvePoints[index][axis])) <= precision
    )
}

/**
 * Applies pcurve validation's trial of a generated replacement.
 * The threshold is min(1, 2 * read precision), independent of later shared edge
 * tolerances. Missing pcurve construction wins only when its measured tolerance is smaller.
 * @param {object} edge Owner-local supplied edge.
 * @param {object} curve Source 3D curve descriptor.
 * @param {object} surface Source B-spline support.
 * @param {object} settings Working units, read precision and projection continuation.
 * @param {object} original edge range alignment supplied pcurve in working parameters.
 * @param {object|null} [check=null] Private trial for a freshly segmented supplied representation.
 * @param {import('../types.mjs').AlignedPcurve|null} [transfer=null] Private record for this exact supplied 2D curve, updated with its
 *     most recent edge validation measurement.
 * @returns {boolean} Whether the importer retains the supplied representation.
 */
function isStoredPcurvePreferred(edge, curve, surface, settings, original, check = null, transfer = null) {
    const scale = Number(settings.workingLengthScale ?? settings.lengthUnitScale ?? 1)
    const precision = Number(settings.modelPrecision) > 0 ? Number(settings.modelPrecision) : 1e-7 / scale
    const domain =
        curve.type === 'line'
            ? AnalyticPcurveProjection.resolveLineEdgeDomain(edge, curve, settings)
            : ['circle', 'ellipse'].includes(curve.type)
              ? resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
              : resolveTrimmedCurveParameterRange(edge, curve, settings)
    // Edge validation uses the basis interval, which can differ from the oriented 3D curve range used
    // for edge range alignment. A replacement trial still needs the current owner's projection seeds.
    const saved = transfer?.measurement
    const repeated =
        saved &&
        domain?.length === 2 &&
        Object.is(saved.first, domain[0]) &&
        Object.is(saved.last, domain[1]) &&
        Object.is(saved.scale, scale)
    const threshold = Math.min(1, 2 * precision * scale)
    if (repeated && (saved.tolerance === null || saved.tolerance <= threshold)) {
        return true
    }
    const workingCurve =
        curve.type === 'bspline_curve'
            ? WorkingTangentialCurve.buildOrderedCurve(curve, scale)
            : AnalyticPcurveProjection.buildWorkingAnalyticCurve(curve, scale)
    const workingSurface =
        scale === 1
            ? surface
            : {
                  ...surface,
                  controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * scale)))
              }
    return withBsplineSurfaceEvaluationContext(workingSurface, () => {
        const tolerance = repeated
            ? saved.tolerance
            : PcurveCache.measureTransferredStoredPcurve(check, curve, surface, domain, scale, () =>
                  measureSharedParameterPcurveTolerance(workingCurve, workingSurface, original, { domain })
              )
        if (transfer && !repeated && domain?.length === 2) {
            transfer.measurement = { first: domain[0], last: domain[1], scale, tolerance }
        }
        if (tolerance === null || tolerance <= threshold) {
            return true
        }
        const projectionSettings = {
            ...settings,
            repairPrecision: precision,
            workingRepairPrecision: precision * scale
        }
        const generated =
            curve.type === 'bspline_curve'
                ? PcurveEvaluation.resolveOwnerEvaluation({ ...edge, pcurve: null }, curve, surface, projectionSettings)?.pcurve
                : AnalyticPcurveProjection.buildCurvePcurve(curve, surface, domain, projectionSettings)
        if (!generated) {
            return true
        }
        const generatedTolerance = measureSharedParameterPcurveTolerance(workingCurve, workingSurface, generated, { domain })
        // Pcurve validation compares topological tolerance on two temporary edges. Deviations below
        // Linear tolerance in working units tie, so the original supplied 2D curve is retained.
        return generatedTolerance === null || Math.max(1e-7, generatedTolerance) >= Math.max(1e-7, tolerance)
    })
}

/**
 * Keeps supplied pcurves in the parameters of their 3D edge. The bounds, wires, tolerances and mesh of a face all read the same curve.
 *
 * A result belongs to the private description of a STEP record and to the edge that it was aligned with. The pieces of a divided edge share
 * one record. All results end with the import.
 */
class AlignedPcurves {
    static #EXACT_INPUTS = ['support', 'curve', 'precision', 'scale', 'first', 'last']
    // Topology repair divides an edge into few pieces. More results belong to vertices that it has replaced since.
    static #RESULTS_PER_RECORD = 8

    /**
     * Lists the values that decide how a supplied pcurve is aligned.
     * @param {object} edge Edge with its current vertices.
     * @param {object} surface Support in document units.
     * @param {object} curve Private description of the 3D curve.
     * @param {number[]} domain Curve parameters in edge order.
     * @param {{modelPrecision?: number, lengthUnitScale?: number}} settings Transfer settings.
     * @returns {import('../types.mjs').PcurveAlignmentInputs} Inputs that refer to the vertices of the edge.
     */
    static describeInputs(edge, surface, curve, domain, settings) {
        return {
            support: StepGeometryScope.keySource(surface),
            curve,
            precision: settings.modelPrecision,
            scale: settings.lengthUnitScale,
            first: domain[0],
            last: domain[1],
            start: edge.start,
            end: edge.end
        }
    }

    /**
     * Finds the result of an earlier alignment.
     *
     * Topology repair can divide the edge or replace its vertices or its interval in the meantime.
     * @param {object} key Private state of the description of the supplied pcurve.
     * @param {import('../types.mjs').PcurveAlignmentInputs} inputs Current inputs.
     * @returns {import('../types.mjs').AlignedPcurve|null} Kept result, or null when none has the same inputs.
     */
    static find(key, inputs) {
        const results = PcurveCache.getPreparedTransferStorage()?.get(key)
        return (
            results?.find(
                (aligned) =>
                    AlignedPcurves.#EXACT_INPUTS.every((name) => Object.is(aligned[name], inputs[name])) &&
                    AlignedPcurves.#isSamePoint(aligned.start, inputs.start) &&
                    AlignedPcurves.#isSamePoint(aligned.end, inputs.end)
            ) ?? null
        )
    }

    /**
     * Keeps the result of an alignment within the memory limit of the operation.
     * @param {object} key Private state of the description of the supplied pcurve.
     * @param {import('../types.mjs').PcurveAlignmentInputs} inputs Inputs of the alignment.
     * @param {object|null} pcurve Aligned pcurve that no caller receives, or null when validation removed it.
     * @returns {import('../types.mjs').AlignedPcurve|null} Kept result, or null without a store or without complete vertices.
     */
    static keep(key, inputs, pcurve) {
        const storage = PcurveCache.getPreparedTransferStorage()
        if (!storage || inputs.start?.length !== 3 || inputs.end?.length !== 3) {
            return null
        }
        const aligned = { ...inputs, start: inputs.start.slice(), end: inputs.end.slice(), pcurve, measurement: null }
        const results = [...(storage.get(key) ?? []), aligned].slice(-AlignedPcurves.#RESULTS_PER_RECORD)
        storage.set(
            key,
            results,
            results.reduce((bytes, result) => bytes + AlignedPcurves.#estimateBytes(result.pcurve), 0)
        )
        return aligned
    }

    /**
     * Estimates the memory of a result.
     * @param {object|null} pcurve Aligned pcurve, or null for a rejected one.
     * @returns {number} Bytes.
     */
    static #estimateBytes(pcurve) {
        // Account for poles, knots and optional rational weights, plus the same fixed
        // record and endpoint overhead used by EllipsePcurveTransfer.retainOriginal.
        return 768 + (pcurve?.controlPoints ? InterpolatedPcurveCopy.measure(pcurve) + (pcurve.weights?.length ?? 0) * 8 : 0)
    }

    /**
     * Copies a kept pcurve for a caller. The wire healer can translate its origin or poles in place.
     * @param {object} pcurve Line or B-spline. A supplied spline may also have rational weights and a separate trim interval beyond the
     *     ordinary fit data.
     * @returns {object} Independent pcurve with the same numbers.
     */
    static copy(pcurve) {
        if (pcurve.type === 'line') {
            return { ...pcurve, origin: pcurve.origin.slice(), direction: pcurve.direction.slice(), domain: pcurve.domain.slice() }
        }
        const copy = InterpolatedPcurveCopy.copy(pcurve)
        if (pcurve.weights) {
            copy.weights = pcurve.weights.slice()
        }
        if (pcurve.edgeDomain) {
            copy.edgeDomain = pcurve.edgeDomain.slice()
        }
        return copy
    }

    /**
     * Compares a transferred vertex with the coordinates used to orient the pcurve seeds.
     * @param {number[]} saved Private snapshot of the three document-space coordinates.
     * @param {number[]|undefined} point Current vertex, possibly replaced by topology repair.
     * @returns {boolean} Whether all three coordinates agree, including signs of zero.
     */
    static #isSamePoint(saved, point) {
        return point?.length === 3 && Object.is(point[0], saved[0]) && Object.is(point[1], saved[1]) && Object.is(point[2], saved[2])
    }
}

/**
 * Unclamped surface point evaluation options shared by every evaluation in this module. The surface
 * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
 * @type {Readonly<{clampUv: false}>}
 */
const UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

/** Shortest interval of a supplied pcurve that can take the parameters of an edge. Its knots would coincide otherwise. */
const SHORTEST_PCURVE_INTERVAL = 1e-9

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
    const record = edge.pcurve?.curve
    const source = StoredPcurveGeometry.retainedDescription(record)
    const description = source ?? StoredPcurveGeometry.describePcurve2d(record)
    if (!description || !['line', 'bspline_curve'].includes(description.type)) {
        return null
    }
    const direction = description.type === 'line' ? lineDirection2d(record) : null
    if (description.type === 'line' && !direction) {
        return null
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
    const isPrivate = source && [surface, transfer.sourceCurve].every((input) => StepMeshingScope.hasPrivateStepGeometryInput(input))
    const key = isPrivate ? StepMeshingScope.getUnobservedGeometryState(source) : null
    const inputs = key ? AlignedPcurves.describeInputs(edge, surface, transfer.sourceCurve, curveDomain, settings) : null
    let aligned = key ? AlignedPcurves.find(key, inputs) : null
    let pcurve = aligned?.pcurve
    if (!aligned) {
        // Only a kept pcurve is copied for its caller. Otherwise the caller owns a description of its own.
        const supplied = key || !source ? description : StoredPcurveGeometry.describePcurve2d(record)
        pcurve = alignStoredLinePcurve(
            workingEdge,
            workingSurface,
            direction ? { ...supplied, direction } : supplied,
            transfer,
            curveDomain,
            workingSettings
        )
        aligned = key ? AlignedPcurves.keep(key, inputs, pcurve) : null
    }
    if (!pcurve || !isStoredPcurvePreferred(workingEdge, transfer.curve, workingSurface, workingSettings, pcurve, null, aligned)) {
        return null
    }
    return {
        ...buildRetainedPcurveEvaluation(key ? AlignedPcurves.copy(pcurve) : pcurve),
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
 * Projects the ends of an edge onto its supplied pcurve and gives the pcurve the parameters of the 3D curve.
 * @param {object} workingEdge Edge with its vertices in working units.
 * @param {object} workingSurface B-spline support in working units.
 * @param {object} pcurve Supplied line with its normalized direction, or supplied B-spline.
 * @param {{curve: object, range: number[], value3d: (parameter: number) => number[]}} transfer 3D curve in working units.
 * @param {number[]} curveDomain Curve parameters in edge order.
 * @param {{modelPrecision: number}} workingSettings Transfer settings with the precision in working units.
 * @returns {object|null} Pcurve with the parameters of the 3D curve, or null when the supplied one does not follow the edge.
 */
function alignStoredLinePcurve(workingEdge, workingSurface, pcurve, transfer, curveDomain, workingSettings) {
    const { range } = transfer
    const record = workingEdge.pcurve.curve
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
        const searchDomain = record.name === 'LINE' ? (lineSurfaceSearchDomain(pcurve, workingSurface) ?? [lower, upper]) : pcurve.domain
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
    const rawLine = originalLine && record.name === 'LINE'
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
    const isReversed = (limits[1] - limits[0]) * (curveDomain[1] - curveDomain[0]) < 0
    if (isReversed || Math.abs(limits[1] - limits[0]) < SHORTEST_PCURVE_INTERVAL) {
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
    if (originalLine && Math.abs(sortedLimits[1] - sortedLimits[0] - range[1] + range[0]) <= 1e-9) {
        const shift = sortedLimits.every((value, index) => Math.abs(value - range[index]) <= 1e-9) ? 0 : sortedLimits[0] - range[0]
        return {
            ...originalLine,
            domain: range.slice(),
            origin: originalLine.origin.map((value, axis) => value + shift * originalLine.direction[axis])
        }
    }
    return trimMatchingDomainPcurve(pcurve, sortedLimits, range, 1e-9)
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

const SHARED_PARAMETER_CONTROL_SEGMENTS = 22

/**
 * Estimates the same-parameter edge tolerance from a stored owner pcurve.
 *
 * Healing samples the 3D edge and its curve-on-surface representation on 22 control
 * intervals, then stores the maximum deviation on the topological edge. This exposes the same
 * structural measurement for JS meshing code that needs face-deflection thresholds.
 *
 * @param {object} edge Edge descriptor with an owner pcurve.
 * @param {object} surface Hosting surface descriptor.
 * @param {{linearDeflection?: number}} [settings={}] Meshing settings used for endpoint alignment tolerance.
 * @returns {number} Estimated same-parameter tolerance for this edge owner.
 */
export function estimateStoredPcurveEdgeTolerance(edge, surface, settings = {}) {
    // Edge loop pcurve validation removes every transferred planar pcurve.
    // Its generated plane projection, measured separately, owns the retained edge tolerance.
    if (surface?.type === 'plane') {
        return 0
    }
    if (surface?.type === 'cylinder') {
        // Bounding-box callers provide the transfer scale as
        // workingLengthScale; use the same working units for the 3D
        // curve, support and retained pcurve before measuring their deviation.
        const scale = Number(settings.lengthUnitScale ?? settings.workingLengthScale) || 1
        const transfer = transferParametricEdge(edge, { ...settings, lengthUnitScale: scale })
        if (!transfer.curve || !['line', 'circle'].includes(transfer.curve.type)) {
            return 0
        }
        const domain = transfer.range.map((value) => (transfer.curve.type === 'line' ? value / scale : value))
        const retained = CylinderStoredPcurve.buildStoredCylinderPcurve(edge, surface, { ...settings, workingCurveDomain: transfer.range }, domain)
        if (!retained) {
            return 0
        }
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        return (
            (measureSharedParameterPcurveTolerance(transfer.curve, workingSurface, retained, { domain: transfer.range }) ?? 0) / scale
        )
    }
    const pcurve = StoredPcurveGeometry.describePcurve2d(edge?.pcurve?.curve ?? null)
    const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
    if (!surface || !pcurve || !curve) {
        return 0
    }

    const rawPcurveDomain = StoredPcurveParameters.resolvePcurveDomainInEdgeOrder(edge, surface, pcurve, settings)
    const curveDomain = StoredPcurveParameters.resolveEdgeCurveDomainInEdgeOrder(edge, curve, settings)
    if (!rawPcurveDomain || !curveDomain) {
        return 0
    }
    const pcurveDomain = StoredPcurveParameters.resolveMatchingDomainPcurveDomain(edge, surface, pcurve, curve, rawPcurveDomain, curveDomain, settings, null, edge.pcurve.curve)
    if (!validateTransferredStoredPcurve(surface, pcurve, curve, pcurveDomain, curveDomain, settings)) {
        return 0
    }

    let maximumDeviation = 0
    for (let index = 0; index <= SHARED_PARAMETER_CONTROL_SEGMENTS; index += 1) {
        const ratio = index / SHARED_PARAMETER_CONTROL_SEGMENTS
        const curvePoint = CurveGeometry.evaluatePoint(curve, curveDomain[0] + (curveDomain[1] - curveDomain[0]) * ratio)
        const uv = StoredPcurveGeometry.evaluatePcurve2d(pcurve, pcurveDomain[0] + (pcurveDomain[1] - pcurveDomain[0]) * ratio)
        const surfacePoint = AnalyticGeometry.evaluateSurface(surface, uv)?.position
        if (!StoredPcurveGeometry.isFinitePoint(curvePoint, 3) || !StoredPcurveGeometry.isFiniteUv(uv) || !StoredPcurveGeometry.isFinitePoint(surfacePoint, 3)) {
            continue
        }

        maximumDeviation = Math.max(maximumDeviation, CircularRailSampling.pointDistance(curvePoint, surfacePoint))
    }

    return maximumDeviation * (1 + 1e-5)
}

/**
 * Builds an owner-local curve-on-surface evaluator from a STEP stored `PCURVE`.
 *
 * The algorithm uses the transferred face-local pcurve when running curve tessellator
 * midpoint checks. Replaying that same pcurve avoids borderline projected-pcurve drift on
 * B-spline surfaces while keeping the retained 3D edge parameters shared by all owners.
 *
 * @param {object} edge Oriented edge with STEP curve, optional PCURVE, vertices and a possibly healed range.
 * @param {object} surface Hosting surface descriptor in document units.
 * @param {{lengthUnitScale?: number, workingLengthScale?: number, modelPrecision?: number}} [settings={}]
 *     Working-unit conversion, transfer precision and any owner-local projection options.
 * @returns {{evaluatePoint: (parameter: number) => number[], evaluateUv: (parameter: number) => number[], pcurve: object}|null}
 *     Independently mutable curve and evaluator, or null if this owner needs another representation.
 */
export function buildStoredPcurveEvaluation(edge, surface, settings = {}) {
    if (surface?.type !== 'bspline_surface' || !edge?.pcurve?.curve) {
        return null
    }
    const record = edge.pcurve.curve
    const curve = record.name === 'LINE' ? null : AnalyticGeometry.describeCurve(edge.curve)
    if (record.name === 'LINE' || curve?.type === 'line') {
        return buildStoredLinePcurveEvaluation(edge, surface, settings)
    }
    if (!curve) {
        return null
    }
    const check = PcurveCache.createSuppliedPcurveCheck(curve, surface)
    // The trial proves the 3D curve and support belong to this transfer. Only a private B-spline
    // description has the known numeric arrays that can be copied independently after edge range alignment.
    const source = check && StoredPcurveGeometry.retainedDescription(record)
    const key = source?.type === 'bspline_curve' && StepMeshingScope.getUnobservedGeometryState(source)
    const pcurve = key ? source : StoredPcurveGeometry.describePcurve2d(record)
    if (!pcurve) {
        return null
    }

    // Topology repair can replace either a vertex or the edge interval independently. Resolve the
    // current 3D curve parameters even when the owner record and support have not changed.
    const edgeCurveDomain = StoredPcurveParameters.resolveEdgeCurveDomainInEdgeOrder(edge, curve, settings)
    if (!edgeCurveDomain) {
        return null
    }
    const inputs = key ? AlignedPcurves.describeInputs(edge, surface, curve, edgeCurveDomain, settings) : null
    let transfer = key ? AlignedPcurves.find(key, inputs) : null
    let orientedDomain
    let retainedPcurve
    if (transfer) {
        // Pcurve validation removes a failed endpoint representation or
        // attaches a corrected 2D curve. Pcurve lookup then reads that same result.
        retainedPcurve = transfer.pcurve
        if (!retainedPcurve) {
            return null
        }
    } else {
        const rawDomain = StoredPcurveParameters.resolvePcurveDomainInEdgeOrder(edge, surface, pcurve, settings)
        if (!rawDomain) {
            return null
        }
        orientedDomain = StoredPcurveParameters.resolveMatchingDomainPcurveDomain(
            edge,
            surface,
            pcurve,
            curve,
            rawDomain,
            edgeCurveDomain,
            settings,
            check,
            record
        )
        const valid = validateTransferredStoredPcurve(surface, pcurve, curve, orientedDomain, edgeCurveDomain, settings)
        // Curve range alignment stores a segmented, reparameterized B-spline. Mapping parameters
        // into the original curve changes cached point evaluation rounding and can flip Delaunay diagonals.
        retainedPcurve = valid ? buildMatchingDomainStoredPcurve(pcurve, orientedDomain, edgeCurveDomain) : null
        // Failed projections return the original seed array by identity. Like the range
        // cache, keep only completed projections, bounded by the operation's byte budget.
        if (key && orientedDomain !== rawDomain) {
            transfer = AlignedPcurves.keep(key, inputs, retainedPcurve)
        }
        if (!valid) {
            return null
        }
    }

    if (!isStoredPcurvePreferred(edge, curve, surface, settings, retainedPcurve ?? pcurve, check, transfer)) {
        return null
    }
    if (key) {
        retainedPcurve = AlignedPcurves.copy(retainedPcurve)
    }

    return {
        pcurve: retainedPcurve ?? pcurve,
        /**
         * Evaluates point.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} XYZ position at the requested parameter.
         */
        evaluatePoint: (parameter) => CurveGeometry.evaluatePoint(curve, parameter),
        /**
         * Evaluates UV.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
         */
        evaluateUv: (parameter) => {
            if (retainedPcurve) {
                return StoredPcurveGeometry.evaluatePcurve2d(retainedPcurve, parameter)
            }
            const ratio = (parameter - edgeCurveDomain[0]) / (edgeCurveDomain[1] - edgeCurveDomain[0])
            const parameter2d = orientedDomain[0] + (orientedDomain[1] - orientedDomain[0]) * StoredPcurveGeometry.clampUnit(ratio)
            return StoredPcurveGeometry.evaluatePcurve2d(pcurve, parameter2d)
        }
    }
}

/**
 * Stores the same B-spline representation produced by curve range alignment.
 * @param {object} pcurve Transferred owner pcurve.
 * @param {number[]} limits Projected pcurve limits in edge order.
 * @param {number[]} domain Source curve parameters in edge order.
 * @returns {object|null} Reparameterized B-spline or null for another curve type.
 */
function buildMatchingDomainStoredPcurve(pcurve, limits, domain) {
    if (pcurve.type !== 'bspline_curve') {
        return null
    }
    const retained = trimMatchingDomainPcurve(
        pcurve,
        limits.slice().sort((first, last) => first - last),
        domain.slice().sort((first, last) => first - last),
        1e-9
    )
    if ((limits[1] - limits[0]) * (domain[1] - domain[0]) >= 0) {
        return retained
    }
    // B-spline reversal preserves endpoint knots and accumulates the reversed inner spans.
    // Reflecting every knot as first + last - knot moves even the endpoints by one ULP.
    const knots = [...new Set(retained.knotVector)]
    const counts = new Map()
    for (const knot of retained.knotVector) {
        counts.set(knot, (counts.get(knot) ?? 0) + 1)
    }
    const reversedKnots = knots.slice()
    let firstKnot = knots[0]
    let lastKnot = knots.at(-1)
    let firstValue = firstKnot
    let lastValue = lastKnot
    for (let first = 1, last = knots.length - 2; first <= last; first += 1, last -= 1) {
        firstValue += lastKnot - knots[last]
        lastValue -= knots[first] - firstKnot
        firstKnot = knots[first]
        lastKnot = knots[last]
        reversedKnots[first] = firstValue
        reversedKnots[last] = lastValue
    }
    const multiplicities = knots.map((knot) => counts.get(knot)).reverse()
    return {
        ...retained,
        controlPoints: retained.controlPoints.slice().reverse(),
        weights: retained.weights?.slice().reverse() ?? null,
        knotVector: reversedKnots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
    }
}

/**
 * Validates the length and the direction of the transferred pcurve before orienting it along a face wire.
 * @param {object} surface Owner support surface.
 * @param {object} pcurve Transferred 2D curve descriptor.
 * @param {object} curve Source 3D curve descriptor.
 * @param {number[]} pcurveDomain Projected endpoint parameters on the pcurve.
 * @param {number[]} curveDomain Edge endpoint parameters on the source curve.
 * @param {object} settings STEP transfer settings.
 * @returns {boolean} Whether the importer retains the supplied pcurve.
 * @private
 */
function validateTransferredStoredPcurve(surface, pcurve, curve, pcurveDomain, curveDomain, settings) {
    if (Math.abs(pcurveDomain[1] - pcurveDomain[0]) < SHORTEST_PCURVE_INTERVAL) {
        return false
    }
    const sourceOrderedDomain = curveDomain[0] < curveDomain[1] ? pcurveDomain : pcurveDomain.slice().reverse()
    const minimum = Math.min(...pcurve.domain)
    const maximum = Math.max(...pcurve.domain)
    // Edge projection reverses a B-spline only when the projected parameters are exactly
    // its opposite natural endpoints. Interior projected limits remain in the basis direction.
    const reversesWholeCurve = sourceOrderedDomain[0] === maximum && sourceOrderedDomain[1] === minimum
    const transferredDomain = reversesWholeCurve ? sourceOrderedDomain : pcurveDomain.slice().sort((first, last) => first - last)
    const uvs = transferredDomain.map((parameter) => StoredPcurveGeometry.evaluatePcurve2d(pcurve, parameter))
    const surfacePoints = uvs.map((uv) => AnalyticGeometry.evaluateSurface(surface, uv).position)
    const curvePoints = curveDomain
        .slice()
        .sort((first, last) => first - last)
        .map((parameter) => CurveGeometry.evaluatePoint(curve, parameter))
    return checkStoredPcurveTransfer(surface, uvs, surfacePoints, curvePoints, settings)
}
