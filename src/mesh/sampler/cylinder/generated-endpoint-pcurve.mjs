import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { StepGeometryScope } from '../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { BsplinePcurveWalk } from '../bspline/projected-pcurves/projection-walk.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { Vector3 } from '../../../brep/placement/vector3-utils.mjs'
import { EndpointProbeHints } from './endpoint-probe-hints.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/line-direction.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { checkProjectedEndpointLineSamples } from '../bspline/projected-pcurves/endpoints/line-check.mjs'

/** Builds and evaluates an endpoint-projected pcurve on a cylinder. */
export class CylinderEndpointPcurve {
    /**
     * Reuses line fitting's source samples for pcurve construction's interpolation fallback.
     * The implementation generates these points once. The two JavaScript
     * paths may request different working domains or line transfers, so retain the
     * samples only when both paths have exactly the same parameters and geometry.
     * Both loops compute interior parameters as first + index * step. Checking the
     * separately computed first parameter also preserves the sign of zero.
     * @param {?object} retained Private samples captured by the line check.
     * @param {object} curve Original curve descriptor.
     * @param {number} scale Working-unit scale.
     * @param {number} count Requested number of samples.
     * @param {number} first First parameter in the interpolation lattice.
     * @param {number} last Last parameter in the interpolation lattice.
     * @param {boolean} alreadyTransferred Whether line direction is already in working units.
     * @returns {?object[]} Original point samples when the lattices agree.
     */
    static readPreparedCylinderSamples(retained, curve, scale, count, first, last, alreadyTransferred) {
        if (
            !retained ||
            retained.curve !== curve ||
            (curve.type === 'line' && retained.alreadyTransferred !== alreadyTransferred) ||
            !Object.is(retained.scale, scale) ||
            retained.samples.length !== count ||
            !Object.is(retained.first, first) ||
            !Object.is(retained.last, last) ||
            !Object.is(retained.samples[0].parameter, first) ||
            !Object.is(retained.step, (last - first) / (count - 1))
        ) {
            return null
        }
        return retained.samples
    }

    /**
     * Builds the cylinder pcurve accepted by projected line construction.
     *
     * Pcurve construction's initial analytic shortcut handles planes only. Cylinder projection first
     * projects four curve points, fixes their periodic branches, and validates the endpoint chord.
     * Even a nearly coaxial circle can therefore retain a small V slope; cylinder projection's exact
     * constant-V line is a different representation and changes Delaunay ties.
     *
     * @param {object} curve Source curve descriptor in document units.
     * @param {object} surface Cylinder descriptor in document units.
     * @param {number[]} domain Increasing transferred source-curve range.
     * @param {{workingCurveDomain?: number[], lengthUnitScale?: number, modelPrecision?: number, endpointProjectionSeeds?: number[][]}} [settings={}] Transfer precision, units, and optional retained working interval.
     * @returns {object|null} Line or degree-one B-spline, or null when the chord is rejected.
     */
    static buildOrderedPcurve(curve, surface, domain, settings = {}) {
        return CylinderEndpointPcurve.preparePcurve(curve, surface, domain, settings)?.pcurve ?? null
    }

    /**
     * Reads an independently owned cylinder pcurve for repeated retained-topology queries.
     * Missing pcurve construction keeps an existing
     * Curve on a surface. Missing-seam reconstruction can read the same representation
     * repeatedly. Fresh projections still prepare their own endpoint pcurve.
     * Retention covers complete geometry, intervals, units, precision and continuation.
     * Only operation-owned read-only geometry skips repeated structural serialization.
     * @param {object} curve Source curve descriptor.
     * @param {object} surface Cylinder descriptor.
     * @param {number[]} domain Increasing source curve interval.
     * @param {object} [settings={}] Complete surface projection inputs.
     * @param {boolean} [readOnly=false] Whether a private seam walk owns the input cache and only reads the coefficients and probes.
     * @returns {object|null} Retained pcurve, or null for a rejected chord. Ordinary callers own their coefficient arrays.
     */
    static buildRetainedPcurve(curve, surface, domain, settings = {}, readOnly = false) {
        if (readOnly) {
            const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
            return PcurveCache.resolveOwnedCylinderEndpointPcurve(curve, surface, scale, domain, settings,
                () => CylinderEndpointPcurve.buildOrderedPcurve(curve, surface, domain, settings),
                { sourceGeometry: true, hasPrivateEndpointCache: true, tracing: false, hasCallback: false }
            )
        }
        if (!StepGeometryScope.descriptorOwner(curve) || !StepGeometryScope.descriptorOwner(surface)) {
            return CylinderEndpointPcurve.buildOrderedPcurve(curve, surface, domain, settings)
        }
        return PcurveCache.resolvePcurve(curve, surface, settings, () => CylinderEndpointPcurve.buildOrderedPcurve(curve, surface, domain, settings), [
            'retained-cylindrical-endpoint-pcurve',
            settings.workingCurveAlreadyTransferred === true,
            domain,
            settings.workingCurveDomain
        ])
    }

    /**
     * Retains line fitting's repaired probes even when its straight pcurve is rejected.
     * @param {object} curve Source curve descriptor.
     * @param {object} surface Cylindrical surface descriptor.
     * @param {number[]} domain Edge parameter interval.
     * @param {object} [settings={}] Working-unit and precision settings.
     * @param {?object} [captureSamples=null] Private destination for rejected-line samples. It receives independent
     *     copies of retained points unless its `readOnlySamples` field is true. Such a caller promises never to modify or
     *     publish the borrowed samples, and to finish reading them before it starts another projection. A true
     *     `capturesLattice` field also requests the probes before their periodic repair as `lattice`.
     * @param {?object} [trace=null] Optional destination for line fitting's four working UV probes and periodicity decision.
     * @returns {?object} Endpoint projection state, or null when unavailable.
     */
    static preparePcurve(curve, surface, domain, settings = {}, captureSamples = null, trace = null) {
        if (surface?.type !== 'cylinder' || !['line', 'circle', 'ellipse', 'bspline_curve'].includes(curve?.type)) {
            return null
        }
        const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
        const alreadyTransferred = settings.workingCurveAlreadyTransferred === true
        // Snapshot the transferred 3D curve before reading the surface or trim. An accessor can
        // change a mutable curve or publish previously private geometry during those reads.
        const workingCurve = CylinderEndpointPcurve.#scaleCylinderSourceCurve(curve, scale, alreadyTransferred)
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const [first, last] = settings.workingCurveDomain ?? domain.map((value) => (curve.type === 'line' ? value * scale : value))
        if (!(last - first >= 1e-9)) {
            return null
        }
        const storage = trace ? null : PcurveCache.getPreparedTransferStorage()
        const state = storage && StepMeshingScope.getUnobservedGeometryState(curve)
        const samples = CylinderEndpointPcurve.#curveSamples(curve, workingCurve, scale, alreadyTransferred, first, last, state, storage)
        const count = samples.length
        const step = (last - first) / (count - 1)
        const precision = (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7) * scale
        // Projection from the previous UV projects to the same canonical UV as point projection on a cylinder, with or without a cache hit.
        const points = [samples[0].point, samples[1].point, samples.at(-2).point, samples.at(-1).point]
        const probes = [
            CylinderEndpointPcurve.projectCylinderParameters(workingSurface, points[0]),
            CylinderEndpointPcurve.projectCylinderParameters(workingSurface, points[1]),
            CylinderEndpointPcurve.projectCylinderParameters(workingSurface, points[2]),
            CylinderEndpointPcurve.projectCylinderParameters(workingSurface, points[3])
        ]
        const capturesLattice = captureSamples?.capturesLattice === true
        const canonicalProbes = capturesLattice ? probes.map((uv) => uv.slice()) : null
        const thresholds =
            settings.endpointProjectionCache?.length || capturesLattice
                ? EndpointProbeHints.measureThresholds(workingSurface, points, probes)
                : null
        const hints = new EndpointProbeHints(points, thresholds, precision, settings, true)
        const cacheToleranceRange = hints.toleranceRange
        const recompute = BsplinePcurveWalk.unwrapEndpointProbes(
            probes, 0, Math.PI * 2, hints.savedIndex, hints.savedU
        )
        const check = checkProjectedEndpointLineSamples(workingSurface, probes[0], probes[3], samples, {
            modelPrecision: precision,
            lengthUnitScale: 1
        })
        const endpoints = [probes[0], probes[3]].map((uv) => WorkingUv.create(uv[0], uv[1] / scale, uv[0], uv[1], 1, scale))
        if (!check.accepted) {
            if (trace) {
                trace.probes = probes
                trace.recompute = recompute
            }
            const approximationSeeds = hints.resolveApproximationSeeds(recompute, endpoints)
            PcurveCache.recordOwnedCylinderProbeToleranceRange(check, cacheToleranceRange)
            const projection = { pcurve: null, endpoints, endpointSeeds: approximationSeeds, recompute, normalLineCheck: check }
            if (captureSamples?.preparedTransfer) {
                captureSamples.preparedTransfer.sameContinuation = hints.matchesHints(
                    settings.endpointProjectionSeeds, recompute, approximationSeeds, endpoints
                )
            }
            if (captureSamples) {
                if (capturesLattice) {
                    captureSamples.lattice = { points, probes: canonicalProbes, thresholds }
                }
                captureSamples.curve = curve
                captureSamples.scale = scale
                captureSamples.alreadyTransferred = alreadyTransferred
                // Captured points leave this projection and can be edited independently. A reader that
                // set `readOnlySamples` borrows the retained lattice and finishes before its next projection.
                captureSamples.samples =
                    state && captureSamples.readOnlySamples !== true
                        ? samples.map(({ parameter, point }) => ({ parameter, point: point.slice() }))
                        : samples
                captureSamples.first = first
                captureSamples.last = last
                captureSamples.step = step
            }
            return projection
        }
        PcurveCache.recordOwnedCylinderProbeToleranceRange(check, cacheToleranceRange)
        const workingPcurve = StraightPcurve.buildOrderedPcurve(probes[0], probes[3], first, last)
        const endpointLineProjectionState = {
            probes: probes.map((uv) => WorkingUv.create(uv[0], uv[1] / scale, uv[0], uv[1], 1, scale))
        }
        const pcurve =
            workingPcurve.type === 'line'
                ? {
                      ...workingPcurve,
                      endpointLineProjectionState,
                      origin: [workingPcurve.origin[0], workingPcurve.origin[1] / scale, 0],
                      direction: [workingPcurve.direction[0], workingPcurve.direction[1] / scale, 0],
                      workingUnitPcurve: workingPcurve,
                      parameterScaleFactor: [1, scale]
                  }
                : {
                      ...workingPcurve,
                      endpointLineProjectionState,
                      // line fitting can return a degree-one B-spline when its parameter
                      // speed is not one. Preserve the working coefficients just as
                      // for 2D line; a source-unit round trip changes Delaunay ties.
                      workingUnitPcurve: workingPcurve,
                      parameterScaleFactor: [1, scale],
                      controlPoints: workingPcurve.controlPoints.map((point) => [point[0], point[1] / scale, 0])
                  }
        return { pcurve: PcurveCache.markOwnedCylinderEndpointPcurve(pcurve, check), endpoints, recompute }
    }

    /**
     * Evaluates cylinder parameter recovery with 3D transformation's multiply-then-translate arithmetic.
     * @param {object} surface Cylinder in working coordinates.
     * @param {number[]} point Point in the same coordinates.
     * @returns {number[]} U and V.
     */
    static projectCylinderParameters(surface, point) {
        const xAxis = surface.xAxis
        const yAxis = surface.yAxis
        const zAxis = surface.zAxis
        const x = Vector3.dot(xAxis, point) - Vector3.dot(xAxis, surface.origin)
        const y = Vector3.dot(yAxis, point) - Vector3.dot(yAxis, surface.origin)
        const z = Vector3.dot(zAxis, point) - Vector3.dot(zAxis, surface.origin)
        let u = Trigonometry.atan2(y, x)
        while (u < -Number.EPSILON) {
            u += Math.PI * 2
        }
        while (u > Math.PI * 2) {
            u -= Math.PI * 2
        }
        if (u < 0) {
            u = 0
        }
        return [u, z]
    }

    /**
     * Samples the transferred 3D curve using curve point sampling.
     * The surface, precision and previous UV seeds affect the later projection only. Keep the most
     * recent working interval of each private curve within the operation's shared byte budget.
     * @param {object} curve Converted source curve, in document units.
     * @param {object} workingCurve Working-coordinate snapshot taken before observing the surface and trim.
     * @param {number} scale Working units per document unit.
     * @param {boolean} alreadyTransferred Whether a line direction already has its normalization.
     * @param {number} first Lower working parameter.
     * @param {number} last Upper working parameter.
     * @param {object|null} state Read-only curve's private operation state, or null for an observable adaptor.
     * @param {import('../bspline/projected-pcurves/cache/pcurve-retention.mjs').PcurveRetentionCache|null} storage Operation's bounded cache.
     * @returns {{parameter:number, point:number[]}[]} Increasing working-space samples, private to the projection implementation.
     */
    static #curveSamples(curve, workingCurve, scale, alreadyTransferred, first, last, state, storage) {
        const key = state ? (state.cylinderSampleKey ??= Symbol()) : null
        const retained = key && storage.get(key)
        if (
            retained &&
            Object.is(retained.scale, scale) &&
            retained.alreadyTransferred === alreadyTransferred &&
            Object.is(retained.first, first) &&
            Object.is(retained.last, last)
        ) {
            return retained.samples
        }
        const count = CylinderEndpointPcurve.#projectionPointCount(curve, first, last)
        const step = (last - first) / (count - 1)
        const samples = Array.from({ length: count }, (_, index) => {
            // Copy both endpoints verbatim to preserve the sign of zero.
            const parameter = index === 0 ? first : index === count - 1 ? last : first + index * step
            const point = workingCurve.type === 'bspline_curve'
                ? BsplineCurve.evaluateParametricPosition(workingCurve, parameter)
                : CurveGeometry.evaluatePoint(workingCurve, parameter)
            return { parameter, point }
        })
        if (key) {
            storage.set(key, { scale, alreadyTransferred, first, last, samples }, 256 + samples.length * 176)
        }
        return samples
    }

    /**
     * Scales STEP source geometry before projection while retaining dimensionless B-spline parameters.
     * @param {object} curve Source or already transferred curve.
     * @param {number} scale Working-unit scale.
     * @param {boolean} alreadyTransferred Whether the line direction already is the unit direction.
     * @returns {object} Working-coordinate curve.
     */
    static #scaleCylinderSourceCurve(curve, scale, alreadyTransferred) {
        if (curve.type === 'bspline_curve') {
            return { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
        }
        return {
            ...curve,
            origin: curve.origin.map((value) => value * scale),
            ...(curve.type === 'line' ? { direction: alreadyTransferred ? curve.direction : resolveTransferredLineDirection(curve, scale) } : {}),
            ...(curve.type === 'circle' ? { radius: curve.radius * scale } : {}),
            ...(curve.type === 'ellipse' ? { majorRadius: curve.majorRadius * scale, minorRadius: curve.minorRadius * scale } : {})
        }
    }

    /**
     * Resolves pcurve construction's 23 + 22n lattice from the trimmed source knot spans and degree.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `knotVector`, `degree`.
     * @param {unknown} first First operand in the calculation.
     * @param {unknown} last Last operand in the calculation.
     * @returns {number} Value.
     */
    static #projectionPointCount(curve, first, last) {
        const knots = [...new Set(curve.knotVector ?? [])]
        const spans = knots.slice(1).filter((knot, index) => knot > first && knots[index] < last).length
        let count = 23
        while (count < spans * (curve.degree + 1)) {
            count += 22
        }
        return count
    }
}
