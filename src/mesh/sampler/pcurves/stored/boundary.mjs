import { StepMeshingScope } from '../../../../brep/transfer/private-step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { InterpolatedPcurveCopy } from '../../bspline/projected-pcurves/interpolated-pcurve-copy.mjs'
import { CylinderStoredPcurve } from '../../cylinder/stored-pcurve.mjs'
import { StoredPcurveParameters } from './parameters.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { StoredPcurveGeometry } from './geometry.mjs'
import { PcurveCache } from '../../bspline/projected-pcurves/cache/pcurve.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { isStoredPcurvePreferred } from './selection.mjs'
import { checkStoredPcurveTransfer } from './validation.mjs'
import { buildStoredLinePcurveEvaluation } from './line-pcurve.mjs'
import { transferParametricEdge } from '../../../../brep/transfer/parametric-edge-transfer.mjs'
import { measureSharedParameterPcurveTolerance } from '../shared-parameter-validation.mjs'
import { trimMatchingDomainPcurve } from '../matching-domains.mjs'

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
    const storage = key ? PcurveCache.getPreparedTransferStorage() : null
    const support = StepGeometryScope.keySource(surface)
    let transfer = storage?.get(key)
    let orientedDomain
    let retainedPcurve
    if (
        transfer &&
        transfer.support === support &&
        transfer.curve === curve &&
        Object.is(transfer.precision, settings.modelPrecision) &&
        Object.is(transfer.scale, settings.lengthUnitScale) &&
        Object.is(transfer.first, edgeCurveDomain[0]) &&
        Object.is(transfer.last, edgeCurveDomain[1]) &&
        samePoint(transfer.start, edge.start) &&
        samePoint(transfer.end, edge.end)
    ) {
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
        transfer = null
        // Failed projections return the original seed array by identity. Like the range
        // cache, keep only completed projections, bounded by the operation's byte budget.
        if (storage && orientedDomain !== rawDomain && edge.start?.length === 3 && edge.end?.length === 3) {
            transfer = {
                support,
                curve,
                precision: settings.modelPrecision,
                scale: settings.lengthUnitScale,
                start: edge.start.slice(),
                end: edge.end.slice(),
                first: edgeCurveDomain[0],
                last: edgeCurveDomain[1],
                pcurve: retainedPcurve,
                measurement: null
            }
            // Account for poles, knots and optional rational weights, plus the same fixed
            // record and endpoint overhead used by EllipsePcurveTransfer.retainOriginal.
            const bytes = retainedPcurve ? InterpolatedPcurveCopy.measure(retainedPcurve) + (retainedPcurve.weights?.length ?? 0) * 8 : 0
            storage.set(key, transfer, 768 + bytes)
        }
        if (!valid) {
            return null
        }
    }

    if (!isStoredPcurvePreferred(edge, curve, surface, settings, retainedPcurve ?? pcurve, check, transfer)) {
        return null
    }
    if (key) {
        // The wire healer can translate poles in place. A supplied spline may also have
        // rational weights and a separate trim interval beyond the ordinary fit data.
        const copy = InterpolatedPcurveCopy.copy(retainedPcurve)
        if (retainedPcurve.weights) {
            copy.weights = retainedPcurve.weights.slice()
        }
        if (retainedPcurve.edgeDomain) {
            copy.edgeDomain = retainedPcurve.edgeDomain.slice()
        }
        retainedPcurve = copy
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
 * Compares a transferred vertex with the coordinates used to orient the pcurve seeds.
 * @param {number[]} saved Private snapshot of the three document-space coordinates.
 * @param {number[]|undefined} point Current vertex, possibly replaced by topology repair.
 * @returns {boolean} Whether all three coordinates agree, including signs of zero.
 */
function samePoint(saved, point) {
    return point?.length === 3 && Object.is(point[0], saved[0]) && Object.is(point[1], saved[1]) && Object.is(point[2], saved[2])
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
 * Validates the transferred pcurve direction before orienting it along a face wire.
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
