import { AnalyticSurfacePosition, CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { StepGeometryScope } from '../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope, resolveTransferredLineDirection } from '../../../brep/transfer/step-meshing-scope.mjs'
import { WorkingUv } from '../geometry/working-point.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { BsplinePcurveWalk } from '../bspline/projected-pcurves/projection-walk.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { Vector3 } from '../../../brep/placement/vector3-utils.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { checkProjectedEndpointLineSamples } from '../bspline/projected-pcurves/endpoints/line-check.mjs'
import { LiftedRuledPcurve } from '../../../brep/pcurves/lifted-pcurves.mjs'
import { StoredPcurveGeometry } from '../pcurves/stored/geometry.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { buildRetainedPcurveEvaluation } from '../pcurves/owner-pcurves.mjs'
import { lineDirection2d } from '../pcurves/stored/boundary.mjs'
import { trimMatchingDomainPcurve, measureSharedParameterPcurveTolerance } from '../pcurves/shared-parameters.mjs'
import { resolveSavedPeriodStart } from '../bspline/projected-pcurves/endpoints/endpoint-cache.mjs'
import { CircleSampleParameters } from '../sampling/edge-sample-parameters.mjs'
import { CircularCurveParameters } from '../../../brep/curves/curve-projection.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { AnalyticPcurveInterpolation } from '../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { resolveCylinderPcurveDomain } from './wire-pcurve-context.mjs'

/**
 * Applies the endpoint-cache lookups of projected line construction on a cylinder.
 *
 * line fitting projects the first, second, penultimate and last curve points. Each probe first searches the endpoints of
 * the preceding curve, within a tolerance that grows with the gaps of the probes before it. The last hit selects the
 * period in which the probes are repaired. On a cylinder the projected UVs themselves do not depend on a hit, so the
 * probe points and gaps of one curve interval are fixed, while precision, cache and hints belong to the visit.
 */
export class EndpointProbeHints {
    // line fitting visits both endpoints before their neighbours.
    static #PROBE_ORDER = [0, 3, 1, 2]
    static #SQUARE_COINCIDENCE_TOLERANCE = 1e-7 * 1e-7
    #points
    #precision
    #cache

    /**
     * Looks up all four probes in traversal order.
     * @param {number[][]} points First, second, penultimate and last curve points in working units.
     * @param {number[]|null} thresholds Result of `measureThresholds`, or null without preceding endpoints.
     * @param {number} precision pcurve construction working precision.
     * @param {{endpointProjectionCache?: {point: number[], uv: number[]}[], endpointProjectionSeeds?: (number[]|null)[]}} settings
     *     Preceding endpoints in traversal order, and the explicit hints that replace them when there are none.
     * @param {boolean} [recordsRange=false] Whether to collect the precision interval that keeps every lookup result.
     */
    constructor(points, thresholds, precision, settings, recordsRange = false) {
        const cache = settings.endpointProjectionCache
        this.#points = points
        this.#precision = precision
        this.#cache = cache?.length ? cache : null
        /** @type {number} Position of the last probe with a hint, or -1. */
        this.savedIndex = -1
        /** @type {number} U of that hint, or zero. */
        this.savedU = 0
        /** @type {(number[]|null)[]} Hints of the two curve endpoints. */
        this.endpointSeeds = [null, null]
        // A memoized chord may serve another precision only while every observed
        // strict cache comparison and the subsequent normal-line check still agree.
        /** @type {{exclusiveMinimum: number, inclusiveMaximum: number, approximation?: object}|null} Equivalent squared tolerances. */
        this.toleranceRange = recordsRange ? { exclusiveMinimum: -Infinity, inclusiveMaximum: Infinity } : null
        const precisionSquared = precision * precision > 1 ? EndpointProbeHints.#SQUARE_COINCIDENCE_TOLERANCE : precision * precision
        for (let step = 0; step < 4; step += 1) {
            const index = EndpointProbeHints.#PROBE_ORDER[step]
            const endpoint = index === 0 ? 0 : index === 3 ? 1 : -1
            const seed = this.#cache
                ? this.#findEntry(points[index], Math.max(precisionSquared, thresholds[step]), thresholds[step], this.toleranceRange)?.uv
                : settings.endpointProjectionSeeds?.[endpoint]
            if (seed) {
                this.savedIndex = index
                this.savedU = seed[0]
                if (endpoint >= 0) {
                    this.endpointSeeds[endpoint] = seed
                }
            }
        }
    }

    /**
     * Measures how line fitting enlarges its squared cache tolerance from one lookup to the next.
     * @param {object} surface Cylinder in working coordinates.
     * @param {number[][]} points First, second, penultimate and last curve points in working units.
     * @param {number[][]} probes Their canonical UVs before any periodic repair.
     * @returns {number[]} Least squared tolerance of each lookup in visiting order.
     */
    static measureThresholds(surface, points, probes) {
        const thresholds = [EndpointProbeHints.#SQUARE_COINCIDENCE_TOLERANCE, 0, 0, 0]
        for (let step = 0; step < 3; step += 1) {
            const index = EndpointProbeHints.#PROBE_ORDER[step]
            const projected = AnalyticSurfacePosition.evaluateCylinderPosition(surface, probes[index][0], probes[index][1])
            const gap = Math.sqrt(PlanarGeometry.squaredDistance3D(points[index], projected))
            thresholds[step + 1] = Math.max(thresholds[step], gap * gap)
        }
        return thresholds
    }

    /**
     * Applies the retained-probe and fresh endpoint-cache branches of pcurve fitting after line fitting rejects the chord.
     * The retained-point branch saves the repaired probe itself. Recomputed points search again at the squared working precision and
     * save the previous curve's UV.
     * @param {boolean} recompute Whether the periodic repair asked for new projections.
     * @param {number[][]} endpoints Repaired UVs of both endpoints.
     * @returns {(number[]|null)[]} Saved UVs of both endpoints.
     */
    resolveApproximationSeeds(recompute, endpoints) {
        const seeds = this.endpointSeeds
        if (!recompute) {
            return [seeds[0] ? endpoints[0] : null, seeds[1] ? endpoints[1] : null]
        }
        if (!this.#cache) {
            return seeds
        }
        const precisionSquared = this.#precision * this.#precision
        let range = null
        if (this.toleranceRange) {
            range = { exclusiveMinimum: -Infinity, inclusiveMaximum: Infinity }
            this.toleranceRange.approximation = range
        }
        return [
            this.#findEntry(this.#points[0], precisionSquared, -Infinity, range)?.uv ?? null,
            this.#findEntry(this.#points[3], precisionSquared, -Infinity, range)?.uv ?? null
        ]
    }

    /**
     * Compares the resolved lookups with those a later reader would make from the explicit hints alone. Wire validation can
     * then read an original ellipse without replaying the predecessor's full 3D/UV cache: line fitting must have saved the
     * same last matching probe, and the projection walk must start on the same periodic branch.
     * @param {(number[]|null)[]|undefined} hints Explicit endpoint hints of the visit.
     * @param {boolean} recompute Whether the periodic repair asked for new projections.
     * @param {(number[]|null)[]} approximationSeeds Result of `resolveApproximationSeeds`.
     * @param {number[][]} endpoints Repaired UVs passed to that method.
     * @returns {boolean} Whether the hints alone select the same continuation.
     */
    matchesHints(hints, recompute, approximationSeeds, endpoints) {
        const hintIndex = hints?.[1] ? 3 : hints?.[0] ? 0 : -1
        const hint = hintIndex === 3 ? hints[1] : hints?.[0]
        const initial = recompute ? hints?.[0] : hints?.[0] ? endpoints[0] : null
        return (
            this.savedIndex === hintIndex &&
            (hintIndex < 0 || Object.is(this.savedU, hint[0])) &&
            Array.isArray(approximationSeeds[0]) === Array.isArray(initial) &&
            Object.is(approximationSeeds[0]?.[0], initial?.[0])
        )
    }

    /**
     * Finds the first preceding endpoint within a strict squared tolerance.
     * @param {number[]} point Probe in working units.
     * @param {number} toleranceSquared Current squared tolerance.
     * @param {number} threshold Squared tolerance that applies at every precision, so smaller distances say nothing about it.
     * @param {{exclusiveMinimum: number, inclusiveMaximum: number}|null} range Receives each comparison that depends on the precision.
     * @returns {{point: number[], uv: number[]}|undefined} Matching entry in cache order.
     */
    #findEntry(point, toleranceSquared, threshold, range) {
        const cache = this.#cache
        for (let index = 0; index < cache.length; index += 1) {
            const distance = PlanarGeometry.squaredDistance3D(cache[index].point, point)
            const hit = distance < toleranceSquared
            if (range && distance >= threshold) {
                if (hit) {
                    range.exclusiveMinimum = Math.max(range.exclusiveMinimum, distance)
                } else {
                    range.inclusiveMaximum = Math.min(range.inclusiveMaximum, distance)
                }
            }
            if (hit) {
                return cache[index]
            }
        }
        return undefined
    }
}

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

/** Builds and exposes stored and composed cylinder pcurves. */
export class CylinderStoredPcurve {
    static #retainedPcurvesByEdge = new WeakMap()

    /**
     * Retains supplied cylindrical pcurves on analytic 3D edges through range healing.
     * Edge projection projects evaluated 3D endpoints onto the lifted supplied curve;
     * Pcurve validation tests their increasing correspondence before curve range alignment segments it.
     * Angular coordinates follow the declared angle unit, including multiple turns.
     * @param {object} edge Topological edge with a supplied owner pcurve.
     * @param {object} surface Source cylindrical frame.
     * @param {object} settings Length, angle and transfer precision.
     * @param {number[]} domain Increasing source 3D curve interval.
     * @returns {object|null} Working line or B-spline pcurve, or unsupported/discarded representation.
     */
    static buildStoredCylinderPcurve(edge, surface, settings, domain) {
        const composed = CylinderStoredPcurve.readComposedPcurve(edge, surface, settings, domain)
        if (composed) {
            return composed
        }
        if (!edge || surface?.type !== 'cylinder' || !edge.pcurve) {
            return null
        }
        let cached = CylinderStoredPcurve.#retainedPcurvesByEdge.get(edge)
        if (!cached) {
            cached = new Map()
            CylinderStoredPcurve.#retainedPcurvesByEdge.set(edge, cached)
        }
        const key = JSON.stringify([
            surface.origin,
            surface.xAxis,
            surface.yAxis,
            surface.zAxis,
            surface.radius,
            settings.lengthUnitScale ?? settings.workingLengthScale,
            settings.computedPlaneAngleUnitScale,
            settings.modelPrecision,
            domain,
            settings.workingCurveDomain
        ])
        if (!cached.has(key)) {
            cached.set(key, CylinderStoredPcurve.#computeStoredCylinderPcurve(edge, surface, settings, domain))
        }
        return cached.get(key)
    }

    /**
     * Reads the stored post-shell assembly curve on this precise physical child, placement and working unit.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `composedCylinderPcurve`, `curve`.
     * @param {unknown[]} surface Support surface descriptor for this operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `workingLengthScale`, `lengthUnitScale`.
     * @param {number[]} domain Admissible parameter range for the operation.
     * @returns {unknown} Value produced by the current composed cylinder pcurve.
     */
    static readComposedPcurve(edge, surface, settings, domain) {
        const composed = edge?.composedCylinderPcurve
        if (composed && surface?.type === 'cylinder' && composed.sourceCurve === edge.curve) {
            const scale = Number(settings.workingLengthScale ?? settings.lengthUnitScale) || 1
            // A post-composition 2D curve belongs to this located physical occurrence. A
            // structured clone retains the source-curve alias, while another support,
            // edge interval or unit must use its own transfer.
            if (
                composed.scale === scale &&
                composed.surface.radius === surface.radius &&
                ['origin', 'xAxis', 'yAxis', 'zAxis'].every((key) =>
                    composed.surface[key].every((value, axis) => Object.is(value, surface[key][axis]))
                ) &&
                domain.every((value, index) => Math.abs(value - composed.domain[index]) < 1e-9)
            ) {
                return composed.pcurve
            }
        }
        return null
    }

    /**
     * Resolves both the bounded adaptor and raw 2D curve of an already published physical occurrence.
     * Meshing reads that same attached pcurve for its face polygon and its edge-owned segment refinement pass.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `composedCylinderPcurve`.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {{ linearDeflection?: number, angularDeflection?: number }} settings Meshing settings for the current face or occurrence.
     * @param {number[]|null} domain Admissible parameter range for the operation.
     * @returns {unknown} Value produced by the current composed cylinder pcurve evaluation.
     */
    static resolveComposedPcurveEvaluation(edge, surface, settings, domain) {
        if (!domain) {
            return null
        }
        const working = CylinderStoredPcurve.readComposedPcurve(edge, surface, settings, domain)
        if (!working) {
            return null
        }
        const scale = Number(settings.lengthUnitScale) || 1
        const pcurve = CylinderStoredPcurve.exposePcurve(working, scale, domain, edge.composedCylinderPcurve)
        return buildRetainedPcurveEvaluation(pcurve)
    }

    /**
     * Exposes a placed working pcurve in document coordinates while keeping its exact working coefficients for evaluation.
     * @param {object} retained Input retained supplying `origin`, `direction`, `controlPoints`.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @param {number[]|null} workingDomain Working domain used by the operation.
     * @param {object} placedOccurrence Input placed occurrence supplying pcurve.
     * @returns {object} Cylinder pcurve.
     */
    static exposePcurve(retained, scale, workingDomain, placedOccurrence) {
        return {
            ...retained,
            // Retain the placement identity only when the curve passed the physical
            // edge, located support, unit and interval checks above.
            ...(placedOccurrence?.pcurve === retained ? { composedCylinderPlacement: placedOccurrence } : {}),
            ...(retained.type === 'line'
                ? {
                      origin: [retained.origin[0], retained.origin[1] / scale, 0],
                      direction: [retained.direction[0], retained.direction[1] / scale, 0]
                  }
                : { controlPoints: retained.controlPoints.map(([u, v]) => [u, v / scale, 0]) }),
            workingUnitPcurve: { ...retained, domain: workingDomain },
            parameterScaleFactor: [1, scale]
        }
    }

    /**
     * Computes the immutable transfer result cached per edge and numeric projection context.
     * @param {object} edge Source edge.
     * @param {object} surface Cylinder support.
     * @param {object} settings Transfer precision and units.
     * @param {number[]} domain Increasing 3D curve interval.
     * @returns {object|null} Retained working pcurve or rejection.
     * @private
     */
    static #computeStoredCylinderPcurve(edge, surface, settings, domain) {
        const raw = StoredPcurveGeometry.describePcurve2d(edge?.pcurve?.curve)
        const source = AnalyticGeometry.describeCurve(edge?.curve)
        if (
            surface?.type !== 'cylinder' ||
            !raw ||
            !['line', 'bspline_curve'].includes(raw.type) ||
            !['line', 'circle'].includes(source?.type)
        ) {
            return null
        }
        const scale = Number(settings.lengthUnitScale ?? settings.workingLengthScale) || 1
        const angleScale = Number(settings.computedPlaneAngleUnitScale ?? edge.pcurve.curve.planeAngleUnitScale) || 1
        /**
         * Computes transform for stored pcurve.
         * @param {[number, number]} uv Working-space pcurve point before conversion to the exposed support parameters.
         * @returns {[number, number, number]} Scaled U and V with a zero third coordinate for the 2D curve evaluator.
         */
        const transform = ([u, v]) => [u * angleScale, v * scale, 0]
        const rawDomain = raw.domain.slice().sort((first, last) => first - last)
        const lineMagnitude = raw.type === 'line' ? Math.sqrt(raw.direction[0] * raw.direction[0] + raw.direction[1] * raw.direction[1]) : 1
        const basisDomain = rawDomain.map((parameter) => parameter * lineMagnitude)
        const curve =
            raw.type === 'bspline_curve'
                ? { ...raw, controlPoints: raw.controlPoints.map(transform) }
                : {
                      type: 'bspline_curve',
                      degree: 1,
                      weights: null,
                      domain: basisDomain,
                      controlPoints: rawDomain.map((parameter) =>
                          transform([raw.origin[0] + parameter * raw.direction[0], raw.origin[1] + parameter * raw.direction[1]])
                      ),
                      knotVector: basisDomain.flatMap((parameter) => [parameter, parameter])
                  }
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const workingSource = {
            ...source,
            origin: source.origin.map((value) => value * scale),
            ...(source.type === 'line'
                ? { direction: resolveTransferredLineDirection(source, scale) }
                : { radius: source.radius * scale })
        }
        const workingDomain =
            source.type === 'line' && settings.workingCurveDomain
                ? settings.workingCurveDomain
                : domain.map((parameter) => (source.type === 'line' ? parameter * scale : parameter))
        const targets = workingDomain.map((parameter) => CurveGeometry.evaluatePoint(workingSource, parameter))
        const precision = (Number(settings.modelPrecision) || 1e-7 / scale) * scale
        // 2D trimmed curve construction converts a bounded STEP line to a
        // B-spline before geometry unit conversion runs. Only an untrimmed LINE remains a
        // 2D line, even when both representations evaluate to the same points.
        // A supplied 2D line already parameterized like 3D curve stays a line.
        // Closed-circle endpoints must retain their increasing full-period range
        // instead of projecting both onto the first minimum of the lifted curve.
        if (raw.type === 'line' && edge.pcurve.curve?.name === 'LINE') {
            const direction = lineDirection2d(edge.pcurve.curve)
            if (!direction) {
                return null
            }
            const transformed = [direction[0] * angleScale, direction[1] * scale]
            const magnitude = Math.sqrt(transformed[0] ** 2 + transformed[1] ** 2)
            const line = {
                type: 'line', origin: transform(raw.origin), direction: [...transformed.map((value) => value / magnitude), 0],
                domain: workingDomain
            }
            const tolerance = measureSharedParameterPcurveTolerance(workingSource, workingSurface, line, { domain: workingDomain })
            if (tolerance !== null && tolerance <= Math.min(1, 2 * precision)) {
                return line
            }
        }
        const projections = PcurveCache.resolveRuledPcurveProjections(source, curve, workingSurface, targets, precision, () =>
            LiftedRuledPcurve.projectEndpoints(curve, workingSurface, targets, precision, source)
        )
        if (projections.some((projection) => !projection || projection.distance > precision * precision)) {
            return null
        }
        const limits = projections.map((projection) => projection.parameter).sort((first, last) => first - last)
        if (limits[1] - limits[0] < 1e-9) {
            return null
        }
        const ends = limits.map((parameter) => BsplineCurve.evaluatePoint(curve, parameter))
        // Pcurve validation's unrestricted periodic surface-span gate.
        if (Math.abs(ends[1][0] - ends[0][0]) / 8 > (Math.PI * 2) / 6) {
            return null
        }
        if (
            limits.some((parameter, index) => {
                const point = LiftedRuledPcurve.evaluateSurfaceCurve(curve, workingSurface, parameter, 0).point
                const delta = point.map((value, axis) => value - targets[index][axis])
                return Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]) > precision
            })
        ) {
            return null
        }
        const sourceResolution =
            source.type === 'line' ? 1e-7 : workingSource.radius > 0.5e-7 ? 2 * Math.asin(1e-7 / (2 * workingSource.radius)) : Math.PI * 2
        const matchingDomainTolerance = Math.max(sourceResolution, 1e-9)
        const retained = trimMatchingDomainPcurve(curve, limits, workingDomain, matchingDomainTolerance)
        // Pcurve validation tests the temporary edge's shared parameterization deviation after edge range alignment.
        // Endpoints alone can accept an extra periodic turn; the projector then regenerates the
        // pcurve and keeps the representation with the smaller measured deviation.
        const tolerance = measureSharedParameterPcurveTolerance(workingSource, workingSurface, retained, { domain: workingDomain })
        if (tolerance > Math.min(1, 2 * precision)) {
            const generated = CylinderEndpointPcurve.buildOrderedPcurve(workingSource, workingSurface, workingDomain, {
                lengthUnitScale: 1,
                modelPrecision: precision,
                workingCurveDomain: workingDomain
            })
            const generatedTolerance =
                generated &&
                measureSharedParameterPcurveTolerance(workingSource, workingSurface, generated, {
                    domain: workingDomain
                })
            if (generatedTolerance !== null && generatedTolerance < tolerance) {
                return null
            }
        }
        return retained
    }
}

/**
 * Holds the pcurves that curve projection onto a surface fitted for one curve interval on one cylinder.
 *
 * Topology repair projects an edge once for each owner and every later algorithm reads the stored curve. The importer asks
 * for the same projection from the periodic replay, the wire checks, the bounds and the mesher. Those visits differ in
 * precision and in the endpoints of the preceding curve, which pcurve construction uses only to select a period, to reject
 * the endpoint chord and, for a collapsed lattice, to separate its last two points. This class repeats the inexpensive
 * endpoint lookups and the period repair of line fitting on the retained probes. A fit applies where they end alike.
 */
export class CylinderProjectionRecords {
    #lattice
    #scale
    /** @type {import('./types.mjs').CylinderProjectionRecord[]} */
    #records = []

    /**
     * Starts the records of one interval with the probes of its first projection.
     * @param {import('./types.mjs').CylinderProbeLattice} lattice Probes captured by the cylinder projector. They stay unmodified.
     * @param {number} scale Working units per source unit.
     */
    constructor(lattice, scale) {
        this.#lattice = lattice
        this.#scale = scale
    }

    /**
     * Finds an earlier fit whose period, starting point and rejected chord repeat for the current visit.
     * @param {number} precision pcurve construction working precision.
     * @param {import('./types.mjs').EndpointHintSettings} settings Endpoint hints of this visit.
     * @param {import('../bspline/projected-pcurves/cache/pcurve-retention.mjs').PcurveRetentionCache} storage Bounded storage of the mesh operation.
     * @param {{sameContinuation: boolean}|null} [transfer=null] Receives on a match whether the explicit hints alone continue alike.
     * @returns {unknown} The value retained with that fit, or null when this projection is new.
     */
    find(precision, settings, storage, transfer = null) {
        const { points, probes, thresholds } = this.#lattice
        const hints = new EndpointProbeHints(points, thresholds, precision, settings)
        const repaired = [probes[0].slice(), probes[1].slice(), probes[2].slice(), probes[3].slice()]
        const recompute = BsplinePcurveWalk.unwrapEndpointProbes(
            repaired,
            0,
            Math.PI * 2,
            hints.savedIndex,
            hints.savedU
        )
        const endpoints = [repaired[0], repaired[3]]
        const seeds = hints.resolveApproximationSeeds(recompute, endpoints)
        const start = CylinderProjectionRecords.#start(seeds[0])
        const workingStart = CylinderProjectionRecords.#workingStart(seeds[0], this.#scale)
        const tolerance = CylinderProjectionRecords.#chordTolerance(precision)
        for (let index = 0; index < this.#records.length; index += 1) {
            const record = this.#records[index]
            if (
                record.recompute !== recompute ||
                !Object.is(record.firstU, repaired[0][0]) ||
                !Object.is(record.lastU, repaired[3][0]) ||
                !Object.is(record.start, start) ||
                !Object.is(record.workingStart, workingStart) ||
                !(tolerance < record.chordDistance || tolerance === record.tolerance) ||
                (record.fitPrecision !== null && record.fitPrecision !== precision)
            ) {
                continue
            }
            const retained = storage.get(record)
            if (retained === undefined) {
                continue
            }
            if (transfer) {
                transfer.sameContinuation = hints.matchesHints(settings.endpointProjectionSeeds, recompute, seeds, endpoints)
            }
            return retained
        }
        return null
    }

    /**
     * Retains a completed fit together with everything it derived from its precision and hints.
     * @param {{recompute: boolean, endpoints: number[][], endpointSeeds: (number[]|null)[], normalLineCheck: object}} projection
     *     Rejected endpoint chord of this visit.
     * @param {number} precision pcurve construction working precision.
     * @param {number|null} fitPrecision The same precision if the interpolation read it, otherwise null.
     * @param {object|function(): object} value Private snapshot returned to later visits.
     * @param {number} bytes Estimated storage of the snapshot.
     * @param {import('../bspline/projected-pcurves/cache/pcurve-retention.mjs').PcurveRetentionCache} storage Bounded storage of the mesh operation.
     * @returns {void}
     */
    retain(projection, precision, fitPrecision, value, bytes, storage) {
        const { recompute, endpoints, endpointSeeds, normalLineCheck } = projection
        const record = {
            recompute,
            firstU: endpoints[0][0],
            lastU: endpoints[1][0],
            start: CylinderProjectionRecords.#start(endpointSeeds[0]),
            workingStart: CylinderProjectionRecords.#workingStart(endpointSeeds[0], this.#scale),
            tolerance: CylinderProjectionRecords.#chordTolerance(precision),
            // line fitting stops at its first station outside the tolerance, so every smaller tolerance rejects the chord too.
            // A singular normal selects another test, which is only known to repeat at the same precision.
            chordDistance: normalLineCheck.isRegular ? normalLineCheck.maximumNormalLineDistance : -Infinity,
            fitPrecision
        }
        const records = this.#records
        if (storage.set(record, value, bytes + 256, () => records.splice(records.indexOf(record), 1))) {
            records.push(record)
        }
    }

    /**
     * Reduces the saved starting endpoint to what pcurve fitting reads of it, its presence and its period.
     * @param {number[]|null} seed Saved starting endpoint after line fitting.
     * @returns {number|null} Lower limit of its period, or null without a saved start.
     */
    static #start(seed) {
        return seed ? resolveSavedPeriodStart(seed[0]) : null
    }

    /**
     * Reads the same starting coordinate as the spline walk, which prefers unrounded transferred coordinates.
     * @param {number[]|null} seed Saved starting endpoint after line fitting.
     * @param {number} scale Working units per source unit.
     * @returns {number|null} Lower limit of its period, or null without a saved start.
     */
    static #workingStart(seed, scale) {
        return seed ? resolveSavedPeriodStart((WorkingUv.read(seed, [1, scale]) ?? seed)[0]) : null
    }

    /**
     * Limits the working precision as line fitting does before its normal-line test.
     * @param {number} precision pcurve construction working precision.
     * @returns {number} Distance tolerance of the chord test.
     */
    static #chordTolerance(precision) {
        return precision * precision > 1 ? 1e-7 : precision
    }
}

/**
 * Evaluates the accepted cylinder pcurve at authoritative retained analytic parameters.
 * @param {object} edge Analytic topological edge.
 * @param {object} curve Source curve descriptor.
 * @param {object} surface Supporting cylinder.
 * @param {number[][]} positions Retained edge samples in topological order.
 * @param {object} settings Transfer precision and units.
 * @param {object|null} [physicalPcurve=null] 2D curve already published on this physical occurrence.
 * @returns {object[]|null} Parameterized stored pcurve samples, or null when the curve has no projection.
 */
export function sampleGeneratedCylinderEndpointPcurveSamples(edge, curve, surface, positions, settings, physicalPcurve = null) {
    if (surface?.type !== 'cylinder' || !['circle', 'line'].includes(curve?.type)) {
        return null
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
    const direction = curve.type === 'line' ? resolveTransferredLineDirection(curve, scale) : null
    /**
     * Projects a line point without a lossy document-unit parameter round trip.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {number} Value.
     */
    const lineWorkingParameter = (point) =>
        point.reduce((sum, value, axis) => sum + (value * scale - curve.origin[axis] * scale) * direction[axis], 0)
    const { domain, lineWorkingRange, workingCurveDomain } = resolveCylinderPcurveDomain(edge, curve, settings)
    let pcurve = physicalPcurve
    if (!pcurve) {
        const retained = CylinderStoredPcurve.buildStoredCylinderPcurve(edge, surface, { ...settings, workingCurveDomain }, domain)
        // Edge range alignment can preserve the basis knots while the edge adaptor retains a
        // slightly shorter interval. Boundary evaluation uses the adaptor interval.
        const projectionSettings = {
            ...settings,
            workingCurveDomain,
            endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface),
            endpointProjectionCache: BsplineRailSampling.resolveStoredPcurveProjectionEndpointCache(edge, settings, surface)
        }
        pcurve = retained
            ? CylinderStoredPcurve.exposePcurve(retained, scale, workingCurveDomain ?? domain, edge.composedCylinderPcurve)
            : (CylinderEndpointPcurve.buildOrderedPcurve(curve, surface, domain, projectionSettings) ??
              AnalyticPcurveInterpolation.buildInterpolatedCylindricalPcurve({ ...curve, domain }, surface, projectionSettings))
        if (!pcurve) {
            return null
        }
        const probes = pcurve.endpointLineProjectionState?.probes
        if (probes) {
            BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, settings, [probes[0], probes[3]], surface)
        } else if (!retained) {
            // Pcurve fitting fills the same endpoint cache after boundary-iso projection
            // and cubic interpolation when the preliminary line fitting chord was rejected.
            BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(
                edge,
                settings,
                (workingCurveDomain ?? domain).map((parameter) => ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)),
                surface
            )
        }
    }
    return positions.map((point, index) => {
        let parameter
        if (curve.type === 'circle') {
            parameter = CircleSampleParameters.getRetainedParameter(point, curve) ?? CircularCurveParameters.projectPointParameter(curve, point)
            // Periodic parameter adjustment retains both endpoints at an exact half-period tie.
            // Rounding the turn unconditionally moves a valid first parameter
            // to the opposite endpoint on an almost-closed circular edge.
            const difference = parameter - (domain[0] + domain[1]) / 2
            if (Math.abs(difference) > Math.PI) {
                parameter += (difference > 0 ? -1 : 1) * Math.PI * 2 * Math.floor(Math.abs(difference) / (Math.PI * 2) + 0.5)
            }
            if (PlanarGeometry.pointsEqual(edge.start, edge.end) && (index === 0 || index === positions.length - 1)) {
                // Identical closed-edge XYZ endpoints represent different surface parameters.
                parameter = domain[(index === 0) !== (edge.curveMatchesEdgeOrientation === false) ? 0 : 1]
            }
        } else {
            parameter = index === 0 || index === positions.length - 1 ? lineWorkingRange[index === 0 ? 0 : 1] : lineWorkingParameter(point)
        }
        return {
            parameter,
            pcurve,
            uv: ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
        }
    })
}
