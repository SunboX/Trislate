import { ConeRange } from '../bands/conical/cone-range.mjs'
import { ParameterCorrespondence } from './parameter-alignment/correspondence-distribution.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplinePcurveWalk } from '../bspline/projected-pcurves/projection-walk.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/line-direction.mjs'
import { measureSharedParameterPcurveTolerance } from './shared-parameter-validation.mjs'
import { transferParametricEdge } from '../../../brep/transfer/parametric-edge-transfer.mjs'

/**
 * Validates the candidate endpoint-pole changes used by pcurve endpoint adjustment.
 *
 * The temporary edge keeps the same parameterization on both curves. Validation
 * compares the two curves at 23 shared parameters and enlarges the maximum distance
 * by 1.00001. A UV gap alone does not authorize bending either pcurve.
 *
 * @param {object} edge Original topological edge.
 * @param {object[]} samples Its full oriented pcurve sample chain.
 * @param {object} endpoint Sample at the candidate junction.
 * @param {number[]} targetUv Proposed shared endpoint.
 * @param {object} surface Owning surface.
 * @param {object} settings Transfer units.
 * @returns {number} Required source-unit tolerance, or Infinity for an unsupported representation.
 */
export function validateBentPcurve(edge, samples, endpoint, targetUv, surface, settings) {
    const pcurve = endpoint?.pcurve
    const domain =
        pcurve?.domain ??
        (pcurve?.knotVector && [pcurve.knotVector[pcurve.degree], pcurve.knotVector[pcurve.knotVector.length - pcurve.degree - 1]])
    if (!domain || domain.length !== 2 || !domain.every(Number.isFinite) || !(domain[1] > domain[0])) {
        return Infinity
    }
    let controlPoints
    let candidate
    if (pcurve.type === 'line') {
        controlPoints = domain.map((parameter) => CurveGeometry.evaluatePoint(pcurve, parameter))
        candidate = {
            type: 'bspline_curve',
            degree: 1,
            domain: domain.slice(),
            knotVector: [domain[0], domain[0], domain[1], domain[1]],
            weights: null,
            controlPoints
        }
    } else if (pcurve.type === 'bspline_curve' && pcurve.controlPoints?.length >= 2) {
        controlPoints = pcurve.controlPoints.map((point) => point.slice())
        candidate = { ...pcurve, controlPoints }
    } else {
        return Infinity
    }
    // Previous accepted bends are visible in the sampled endpoint UVs. Keep the candidate's
    // poles independent of the immutable stored-pcurve descriptor shared by those samples.
    for (const sample of [samples[0], samples.at(-1)]) {
        const poleIndex =
            Math.abs(sample.parameter - domain[0]) <= 1e-9
                ? 0
                : Math.abs(sample.parameter - domain[1]) <= 1e-9
                  ? controlPoints.length - 1
                  : -1
        if (poleIndex >= 0) {
            controlPoints[poleIndex] = [...sample.uv, 0]
        }
    }
    const endpointPole =
        Math.abs(endpoint.parameter - domain[0]) <= 1e-9
            ? 0
            : Math.abs(endpoint.parameter - domain[1]) <= 1e-9
              ? controlPoints.length - 1
              : -1
    if (endpointPole < 0) {
        return Infinity
    }
    controlPoints[endpointPole] = [...targetUv, 0]
    let curve = AnalyticGeometry.describeCurve(edge?.curve)
    if (!curve) {
        return Infinity
    }
    const scale = Math.max(Number(settings?.lengthUnitScale) || 1, 1e-18)
    if (surface.type === 'cylinder') {
        // Edge validation evaluates the transferred 3D curve and curve-on-surface
        // adaptor in working units. Retain an iso-V line's original coefficient
        // when converting it to a degree-one spline for pcurve endpoint adjustment.
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const workingBasis = pcurve.workingUnitPcurve
        const isLatitude = workingBasis?.type === 'line' && workingBasis.direction[1] === 0
        const workingCandidate = {
            ...candidate,
            controlPoints: candidate.controlPoints.map(([u, v]) => [u, isLatitude && v === pcurve.origin[1] ? workingBasis.origin[1] : v * scale, 0])
        }
        const transfer = transferParametricEdge(edge, settings, curve)
        const measured = measureSharedParameterPcurveTolerance(transfer.curve, workingSurface, workingCandidate, { domain })
        return measured === null ? Infinity : Math.max(1e-7, measured) / scale
    }
    if (surface.type === 'cone') {
        const transfer = transferParametricEdge(edge, settings)
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        let maximumSquared = 0
        for (let index = 0; index <= 22; index += 1) {
            const parameter = ((22 - index) * domain[0] + index * domain[1]) / 22
            const point = transfer.value3d(parameter)
            const lifted = ConeRange.evaluatePoint(workingSurface, ParameterCorrespondence.evaluateAdaptorCurvePoint(candidate, parameter))
            const x = point[0] - lifted[0]
            const y = point[1] - lifted[1]
            const z = point[2] - lifted[2]
            maximumSquared = Math.max(maximumSquared, x * x + y * y + z * z)
        }
        return Math.max(1e-7, Math.sqrt(maximumSquared) * 1.00001) / scale
    }
    const parameterScale = curve.type === 'line' ? scale : 1
    if (curve.type === 'line') {
        curve = { ...curve, direction: resolveTransferredLineDirection(curve, scale) }
    }
    if (curve.type === 'bspline_curve' && surface.type === 'bspline_surface') {
        const working = BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry(curve, surface, settings)
        const measured = measureSharedParameterPcurveTolerance(working.curve, working.surface, candidate, { domain })
        return measured === null ? Infinity : Math.max(1e-7, measured) / scale
    }
    let maximumSquaredDistance = 0
    for (let index = 0; index <= 22; index += 1) {
        const parameter = ((22 - index) * domain[0] + index * domain[1]) / 22
        const curvePoint = CurveGeometry.evaluatePoint(curve, parameter / parameterScale)
        const surfacePoint = AnalyticGeometry.evaluateSurface(surface, BsplineCurve.evaluatePoint(candidate, parameter).slice(0, 2), {
            clampUv: false
        }).position
        const x = curvePoint[0] - surfacePoint[0]
        const y = curvePoint[1] - surfacePoint[1]
        const z = curvePoint[2] - surfacePoint[2]
        maximumSquaredDistance = Math.max(maximumSquaredDistance, x * x + y * y + z * z)
    }
    return Math.max(1e-7 / scale, Math.sqrt(maximumSquaredDistance) * 1.00001)
}
