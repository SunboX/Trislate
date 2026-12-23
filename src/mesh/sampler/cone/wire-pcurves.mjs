import { resolveSavedPeriodStart } from '../bspline/projected-pcurves/endpoints/endpoint-cache.mjs'
import { BsplinePcurveWalk } from '../bspline/projected-pcurves/projection-walk.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { InterpolatedPcurveCopy, AnalyticPcurveInterpolation } from '../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { PcurveCopyFactory, StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { Vector3 } from '../../../brep/placement/vector3-utils.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/step-meshing-scope.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { checkProjectedEndpointLineSamples } from '../bspline/projected-pcurves/endpoints/line-check.mjs'
import { PcurveWireHealing } from '../pcurves/wire-healing.mjs'
import { WorkingUv, WorkingPoint } from '../geometry/working-point.mjs'
import { insertDegeneratedSurfaceWireEdges } from '../wires/degenerated-surface-wire-edges.mjs'
import { LiftedRuledPcurve } from '../../../brep/pcurves/lifted-pcurves.mjs'
import { StoredPcurveGeometry } from '../pcurves/stored/geometry.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { trimMatchingDomainPcurve } from '../pcurves/shared-parameters.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/edge-ranges.mjs'
import { NonperiodicConicPcurve } from '../pcurves/analytic-pcurves.mjs'
import { EllipseSampleParameters, CircleSampleParameters } from '../sampling/edge-sample-parameters.mjs'
import { CircularCurveParameters } from '../../../brep/curves/curve-projection.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { resolveStoredPcurveEndpointUvs } from '../bspline/rails/rail-pcurves.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { sampleNonperiodicConicEdgeSamples } from '../sampling/projected-line-samples.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../periodic/wire-domain.mjs'
import { BsplineWireShifts } from '../bspline/wires/shifts.mjs'
import { buildRetainedPcurveEvaluation } from '../pcurves/owner-pcurves.mjs'

const PERIOD = Math.PI * 2

/**
 * Holds the pcurves that curve projection onto a surface produced for one curve interval on one cone.
 *
 * All visits have the same geometry, trim and units. They can differ in precision and in the two endpoints of the neighbouring
 * curves, which line fitting and pcurve fitting read only to select a period. This class repeats the period repair on the
 * retained probes, so hints that select the same period share one projection.
 */
export class ConicalProjectionRecords {
    /** @type {number[][]|null} */
    #probes = null
    /** @type {import('./types.mjs').ConicalProjectionRecord[]} */
    #records = []

    /**
     * Serves as the copy plan of the shared records in the projection cache. Their pcurves are copied individually.
     * @param {ConicalProjectionRecords} records Records of one projection key.
     * @returns {function(): ConicalProjectionRecords} Reader that returns the same records.
     */
    static share(records) {
        return () => records
    }

    /**
     * Finds the projection for a pair of endpoint hints, or builds and retains it.
     * @param {(number[]|null)[]|undefined} seeds Starting and ending UV of the neighbouring curves.
     * @param {function(import('./types.mjs').ConicalProjectionCapture): (object|null)} build Runs line fitting and, if needed, pcurve fitting.
     *     Receives a fresh record for the original probes and the measured chord distance.
     * @param {number|null} [precision=null] Source-unit precision, or null when included in the projection key.
     * @param {number|null} [tolerance=null] Effective working-unit line fitting tolerance, or null to require an exact precision match.
     * @returns {object|null} Independently mutable pcurve, or null if the projection fails.
     */
    resolve(seeds, build, precision = null, tolerance = null) {
        const storage = PcurveCache.getPreparedTransferStorage()
        if (!storage) {
            return build({ probes: null })
        }
        const start = seeds?.[0] ? resolveSavedPeriodStart(seeds[0][0]) : null
        let branch = this.#probes && ConicalProjectionRecords.#selectBranch(this.#probes, seeds)
        if (branch) {
            const copy = this.#find(branch, start, storage, precision, tolerance)
            if (copy) {
                return copy()
            }
        }
        const capture = { probes: null }
        const pcurve = build(capture)
        this.#probes ??= capture.probes
        if (pcurve && this.#probes) {
            branch ??= ConicalProjectionRecords.#selectBranch(this.#probes, seeds)
            this.#retain(pcurve, branch, start, storage, precision, capture.chordDistance)
        }
        return pcurve
    }

    /**
     * Finds a projection that started in the same period and kept the same repaired endpoints.
     * @param {{firstU: number, lastU: number, recompute: boolean}} branch Repaired endpoints of this visit.
     * @param {number|null} start Period of the starting hint.
     * @param {import('../bspline/projected-pcurves/cache/pcurve-retention.mjs').PcurveRetentionCache} storage Bounded storage of the mesh operation.
     * @param {number|null} precision Source-unit precision, or null if already part of the outer key.
     * @param {number|null} tolerance Effective working tolerance for a regular chord, or null to require the same precision.
     * @returns {(function(): object)|null} Factory of independent copies, or null for a new projection.
     */
    #find(branch, start, storage, precision, tolerance) {
        for (let index = 0; index < this.#records.length; index += 1) {
            const record = this.#records[index]
            // On a regular chord only the point-to-line distance comparisons depend on
            // precision. A singular or failed chord must replay at any new precision,
            // since pcurve fitting can use it again to repair its endpoint samples.
            if (
                record.recompute === branch.recompute &&
                Object.is(record.firstU, branch.firstU) &&
                Object.is(record.lastU, branch.lastU) &&
                Object.is(record.start, start) &&
                (Object.is(record.precision, precision) ||
                    (tolerance !== null && record.chordDistance != null && record.chordDistance <= tolerance))
            ) {
                return storage.get(record) ?? null
            }
        }
        return null
    }

    /**
     * Retains a completed projection. Its first reader keeps the original coefficients and may translate them.
     * @param {object} pcurve Fresh chord or interpolated spline.
     * @param {{firstU: number, lastU: number, recompute: boolean}} branch Repaired endpoints of this visit.
     * @param {number|null} start Period of the starting hint.
     * @param {import('../bspline/projected-pcurves/cache/pcurve-retention.mjs').PcurveRetentionCache} storage Bounded storage of the mesh operation.
     * @param {number|null} precision Source-unit precision, or null when included in the outer key.
     * @param {number|undefined} chordDistance Maximum working distance for an accepted regular chord, otherwise undefined.
     * @returns {void}
     */
    #retain(pcurve, branch, start, storage, precision, chordDistance) {
        const size = { bytes: 288 }
        const copy = InterpolatedPcurveCopy.create(pcurve, size) ?? PcurveCopyFactory.create(pcurve, size)
        const record = { recompute: branch.recompute, firstU: branch.firstU, lastU: branch.lastU, start, precision, chordDistance }
        const records = this.#records
        if (storage.set(record, copy, size.bytes, () => records.splice(records.indexOf(record), 1))) {
            records.push(record)
        }
    }

    /**
     * Repeats line fitting's periodic repair for the hints of this visit. The last probe with a hint selects the period.
     * @param {number[][]} probes Canonical UVs of the first, second, penultimate and last curve point. They stay unmodified.
     * @param {(number[]|null)[]|undefined} seeds Starting and ending UV hints.
     * @returns {{firstU: number, lastU: number, recompute: boolean}} Repaired endpoints and whether pcurve fitting projects them again.
     */
    static #selectBranch(probes, seeds) {
        const repaired = [probes[0].slice(), probes[1].slice(), probes[2].slice(), probes[3].slice()]
        const savedIndex = Array.isArray(seeds?.[1]) ? 3 : Array.isArray(seeds?.[0]) ? 0 : -1
        const savedU = savedIndex < 0 ? 0 : seeds[savedIndex === 3 ? 1 : 0][0]
        const recompute = BsplinePcurveWalk.unwrapEndpointProbes(repaired, 0, PERIOD, savedIndex, savedU)
        return { firstU: repaired[0][0], lastU: repaired[3][0], recompute }
    }
}

/** Projects cone parameters and generates the transferred endpoint pcurve. */
export class ConeEndpointPcurve {
    /**
     * Reconstructs pcurve construction's accepted endpoint chord on a cone.
     * The algorithm uses slant-distance V and 3D transformation's multiply-then-translate projection;
     * the public analytic descriptor stores axial V in document length units.
     * @param {object} curve Source analytic or B-spline curve.
     * @param {object} surface Source cone.
     * @param {object} settings Projection precision and working length units.
     * @param {number[]} [domain=curve.domain] Retained source-curve interval, including its periodic branch.
     * @returns {object|null} Stored straight pcurve, or null when line fitting rejects it.
     */
    static buildOrderedPcurve(curve, surface, settings = {}, domain = curve?.domain) {
        return ConeEndpointPcurve.preparePcurve(curve, surface, settings, domain)?.pcurve ?? null
    }

    /**
     * Retains line fitting's repaired probes even when its chord is rejected by the 3D check.
     * Pcurve fitting reuses those endpoint UVs before its periodic interpolation walk.
     * @param {object} curve Source curve.
     * @param {object} surface Conical support.
     * @param {object} [settings={}] Scale, precision and endpoint projection cache.
     * @param {number[]} [domain=curve.domain] Retained source interval.
     * @param {import('./types.mjs').ConicalProjectionCapture|null} [capture=null] Receives original probes and the accepted regular chord distance.
     * @returns {{pcurve: object|null, endpoints: number[][], recompute: boolean}|null} Chord and retained probes.
     */
    static preparePcurve(curve, surface, settings = {}, domain = curve?.domain, capture = null) {
        if (
            surface?.type !== 'cone' ||
            !['line', 'circle', 'ellipse', 'hyperbola', 'parabola', 'bspline_curve'].includes(curve?.type) ||
            !Array.isArray(domain)
        ) {
            return null
        }
        const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
        const workingCurve = ConeEndpointPcurve.scaleConeSourceCurve(curve, scale)
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const [first, last] =
            settings.workingCurveDomain ?? domain.map((value) => (['line', 'parabola'].includes(curve.type) ? value * scale : value))
        if (!(last - first >= 1e-9)) {
            return null
        }
        // An analytic curve has no knot vector and hence no interior spans.
        const spans = curve.knotVector == null ? 0 : ConeEndpointPcurve.#interiorSpanCount(curve.knotVector, first, last)
        let count = 23
        while (count < spans * (curve.degree + 1)) {
            count += 22
        }
        const step = (last - first) / (count - 1)
        // Same stations, evaluation order and arithmetic as an indexed Array.from walk, without its
        // array-like protocol and per-station callback.
        const samples = []
        for (let index = 0; index < count; index += 1) {
            const parameter = index === count - 1 ? last : first + index * step
            const point =
                workingCurve.type === 'bspline_curve'
                    ? BsplineCurve.evaluateParametricPosition(workingCurve, parameter)
                    : CurveGeometry.evaluatePoint(workingCurve, parameter)
            samples.push({ parameter, point })
        }
        const probes = [samples[0], samples[1], samples.at(-2), samples.at(-1)].map((sample) =>
            ConeEndpointPcurve.projectConeParameters(workingSurface, sample.point)
        )
        if (capture) {
            capture.probes = probes.map((uv) => uv.slice())
        }
        let savedProbeIndex = -1
        let savedU = 0
        for (const [endpointIndex, probeIndex] of [
            [0, 0],
            [1, 3]
        ]) {
            const seed = settings.endpointProjectionSeeds?.[endpointIndex]
            if (Array.isArray(seed)) {
                savedProbeIndex = probeIndex
                savedU = seed[0]
            }
        }
        const recompute = BsplinePcurveWalk.unwrapEndpointProbes(probes, 0, Math.PI * 2, savedProbeIndex, savedU)
        const cosine = Trigonometry.cos(surface.semiAngle)
        // line fitting interpolates retained slant coordinates before first derivative. Converting the
        // endpoints to axial V first changes the interior rounding.
        const check = checkProjectedEndpointLineSamples(workingSurface, probes[0], probes[3], samples, {
            modelPrecision: (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7) * scale,
            lengthUnitScale: 1,
            slantParameters: true
        })
        const endpoints = [probes[0].slice(), probes[3].slice()]
        if (!check.accepted) {
            return { pcurve: null, endpoints, recompute }
        }
        if (capture && check.isRegular) {
            // Both the lattice and the analytic first derivative check above already use working units.
            // A regular acceptance visited every sample and never used the singular point evaluation test.
            capture.chordDistance = check.maximumNormalLineDistance
        }
        const workingPcurve = StraightPcurve.buildOrderedPcurve(probes[0], probes[3], first, last)
        const uvScale = scale / cosine
        const pcurve =
            workingPcurve.type === 'line'
                ? {
                      ...workingPcurve,
                      origin: [workingPcurve.origin[0], workingPcurve.origin[1] / uvScale, 0],
                      direction: [workingPcurve.direction[0], workingPcurve.direction[1] / uvScale, 0],
                      workingUnitPcurve: workingPcurve,
                      parameterScaleFactor: [1, uvScale]
                  }
                : {
                      ...workingPcurve,
                      controlPoints: workingPcurve.controlPoints.map(([u, v]) => [u, v / uvScale, 0]),
                      workingUnitPcurve: workingPcurve,
                      parameterScaleFactor: [1, uvScale]
                  }
        return { pcurve, endpoints, recompute }
    }

    /**
     * Scales transferred source geometry without changing dimensionless curve parameters.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `controlPoints`, `origin`, `radius`.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {object} Value.
     */
    static scaleConeSourceCurve(curve, scale) {
        if (curve.type === 'bspline_curve') {
            return { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
        }
        return {
            ...curve,
            origin: curve.origin.map((value) => value * scale),
            ...(curve.type === 'line' ? { direction: resolveTransferredLineDirection(curve, scale) } : {}),
            ...(curve.type === 'circle' ? { radius: curve.radius * scale } : {}),
            ...(['ellipse', 'hyperbola'].includes(curve.type)
                ? { majorRadius: curve.majorRadius * scale, minorRadius: curve.minorRadius * scale }
                : {}),
            ...(curve.type === 'parabola'
                ? { focalLength: curve.focalLength * scale, domain: curve.domain?.map((value) => value * scale) }
                : {})
        }
    }

    /**
     * Projects a working-unit point by cone parameter recovery and 3D transformation operation order.
     * @param {object} surface Support surface descriptor for this operation with `semiAngle`, `radius`, `xAxis`.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {number[]} Cone parameters.
     */
    static projectConeParameters(surface, point) {
        // Local frame coordinates in the X, Y, Z axis order, each the same two dot products and one
        // subtraction, without a temporary axis list, mapped array and destructuring iterator.
        const x = Vector3.dot(surface.xAxis, point) - Vector3.dot(surface.xAxis, surface.origin)
        const y = Vector3.dot(surface.yAxis, point) - Vector3.dot(surface.yAxis, surface.origin)
        const z = Vector3.dot(surface.zAxis, point) - Vector3.dot(surface.zAxis, surface.origin)
        const beyondApex = -surface.radius > z * Trigonometry.tan(surface.semiAngle)
        // smallest positive normal double is the smallest positive normalized double.
        const resolution = 2.2250738585072014e-308
        let u = Math.abs(x) < resolution && Math.abs(y) < resolution ? 0 : Trigonometry.atan2(beyondApex ? -y : y, beyondApex ? -x : x)
        while (u < -Number.EPSILON) {
            u += Math.PI * 2
        }
        while (u > Math.PI * 2) {
            u -= Math.PI * 2
        }
        if (u < 0) {
            u = 0
        }
        return [
            u,
            Trigonometry.sin(surface.semiAngle) * (x * Trigonometry.cos(u) + y * Trigonometry.sin(u) - surface.radius) +
                Trigonometry.cos(surface.semiAngle) * z
        ]
    }

    /**
     * Counts distinct knot spans that overlap the open working interval.
     * Exactly `knots.slice(1).filter((knot, index) => knot > first && knots[index] < last).length`
     * for `knots = [...new Set(knotVector)]`: the distinct knots keep their first-occurrence order.
     * @param {Iterable<number>} knotVector Flat B-spline knot vector, possibly with repeated knots.
     * @param {number} first Lower working parameter.
     * @param {number} last Upper working parameter.
     * @returns {number} Number of distinct consecutive knot pairs ending after `first` and starting before `last`.
     */
    static #interiorSpanCount(knotVector, first, last) {
        const knots = [...new Set(knotVector)]
        let spans = 0
        for (let index = 1; index < knots.length; index += 1) {
            if (knots[index] > first && knots[index - 1] < last) {
                spans += 1
            }
        }
        return spans
    }
}

/**
 * Applies wire gap repair on cone pcurves in their retained working slant coordinates.
 * Topology repair bends stored coefficients before shape traversal and mesh repair allocate
 * the mesh; copying a neighboring sampled endpoint cannot reproduce that curve.
 * @param {object[][]} chains Source-unit sample chains in topological edge order.
 * @param {object[]} edges Their source topology occurrences.
 * @param {object} surface Conical support in source coordinates.
 * @param {object} settings Transfer units and shape-healing tolerances.
 * @param {boolean} reverseWire Forward-face wire orientation.
 * @returns {{edges: object[], chains: object[][]}} Repaired occurrences and source-unit samples.
 */
export function fixConicalWirePcurveJunctions(chains, edges, surface, settings, reverseWire) {
    const uvScale = [1, (Number(settings.lengthUnitScale) || 1) / Trigonometry.cos(surface.semiAngle)]
    const workingCurves = new WeakMap()
    const sourceCurves = new WeakMap()
    const working = chains.map((chain) => chain.map((sample) => ({
        ...sample,
        uv: WorkingUv.read(sample.uv, uvScale) ?? sample.uv.map((value, axis) => value * uvScale[axis]),
        pcurve: transferPcurve(sample.pcurve, uvScale, workingCurves)
    })))
    // Degenerate edge repair precedes wire gap repair. Keep distinct incident apex UVs and
    // the physical degenerate pcurve instead of bending them into one endpoint.
    const inserted = insertDegeneratedSurfaceWireEdges(
        reverseWire ? edges.toReversed().map(reverseEdge) : edges,
        reverseWire ? working.toReversed().map((chain) => chain.toReversed()) : working,
        surface,
        settings
    )
    const degenerated = reverseWire ? {
        edges: inserted.edges.toReversed().map(reverseEdge),
        chains: inserted.chains.toReversed().map((chain) => chain.toReversed())
    } : inserted
    const fixed = PcurveWireHealing.fixOrderedLackingPcurveJunctions(degenerated.chains, degenerated.edges, surface, settings, reverseWire)
    return {
        edges: fixed.edges,
        chains: fixed.chains.map((chain) => chain.map((sample) => {
            let pcurve = sample.pcurve
            if (pcurve) {
                if (!sourceCurves.has(pcurve)) {
                    sourceCurves.set(pcurve, {
                        ...scalePcurve(pcurve, uvScale.map((value) => 1 / value)),
                        workingUnitPcurve: pcurve,
                        parameterScaleFactor: uvScale
                    })
                }
                pcurve = sourceCurves.get(pcurve)
            }
            return {
                ...sample,
                uv: WorkingUv.retain(sample.uv.map((value, axis) => value / uvScale[axis]), sample.uv, uvScale),
                pcurve
            }
        }))
    }
}

/**
 * Reads the stored working coefficients, transferring only when they have not been retained.
 * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates with `workingUnitPcurve`.
 * @param {number[]} scale Multiplier between the source and working coordinate spaces.
 * @param {WeakMap<WeakKey, unknown>} cache Cache used by the operation.
 * @returns {unknown} Value produced by the current operation.
 */
function transferPcurve(pcurve, scale, cache) {
    if (!pcurve) {
        return pcurve
    }
    if (!cache.has(pcurve)) {
        cache.set(pcurve, pcurve.workingUnitPcurve ?? scalePcurve(pcurve, scale))
    }
    return cache.get(pcurve)
}

/**
 * Scales UV coefficient components while preserving the original curve parameter domain.
 * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates with `controlPoints`, `origin`, `direction`.
 * @param {number[]} scale Multiplier between the source and working coordinate spaces.
 * @returns {object} Value.
 */
function scalePcurve(pcurve, scale) {
    /**
     * Converts a two-dimensional coefficient without changing a stored third zero component.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {number[]} Value produced by the current operation.
     */
    const coefficient = (point) => point.map((value, axis) => axis < 2 ? value * scale[axis] : value)
    const { workingUnitPcurve, parameterScaleFactor, ...curve } = pcurve
    return {
        ...curve,
        ...(pcurve.controlPoints ? { controlPoints: pcurve.controlPoints.map(coefficient) } : {}),
        ...(pcurve.origin ? { origin: coefficient(pcurve.origin) } : {}),
        ...(pcurve.direction ? { direction: coefficient(pcurve.direction) } : {})
    }
}

/**
 * Reverses an occurrence without reversing its physical 3D curve or 2D curve parameter direction.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `end`, `start`, `endVertexId`.
 * @returns {object} Value.
 */
function reverseEdge(edge) {
    return {
        ...edge,
        start: edge.end,
        end: edge.start,
        startVertexId: edge.endVertexId,
        endVertexId: edge.startVertexId,
        curveMatchesEdgeOrientation: edge.curveMatchesEdgeOrientation === false,
        sameSense: edge.sameSense === false
    }
}

/**
 * Retains a supplied cone pcurve using edge projection and curve range alignment.
 * @param {object} edge Topological edge and supplied STEP pcurve.
 * @param {object} surface Cone in document units.
 * @param {object} settings Transfer precision, units and plane-angle scale.
 * @param {number[]} domain Increasing transferred source-curve range in document parameters.
 * @returns {object|null} B-spline in working slant coordinates, or null when transfer discards it.
 */
export function buildStoredConePcurve(edge, surface, settings, domain) {
    const raw = StoredPcurveGeometry.describePcurve2d(edge?.pcurve?.curve)
    const source = AnalyticGeometry.describeCurve(edge?.curve)
    if (surface?.type !== 'cone' || !raw || !['line', 'bspline_curve'].includes(raw.type) || !['line', 'circle'].includes(source?.type)) {
        return null
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const angleScale = Number(settings.computedPlaneAngleUnitScale) || Number(edge.pcurve.curve.planeAngleUnitScale) || 1
    const slantScale = scale / Trigonometry.cos(surface.semiAngle)
    /**
     * Computes transform for stored pcurve.
     * @param {[number, number]} uv Working-space pcurve point before conversion to the exposed support parameters.
     * @returns {[number, number, number]} Scaled U and V with a zero third coordinate for the 2D curve evaluator.
     */
    const transform = ([u, v]) => [u * angleScale, v * slantScale, 0]
    const curve =
        raw.type === 'bspline_curve'
            ? { ...raw, controlPoints: raw.controlPoints.map(transform) }
            : {
                  type: 'bspline_curve',
                  degree: 1,
                  weights: null,
                  domain: raw.domain.slice().sort((a, b) => a - b),
                  controlPoints: raw.domain
                      .slice()
                      .sort((a, b) => a - b)
                      .map((parameter) =>
                          transform([raw.origin[0] + parameter * raw.direction[0], raw.origin[1] + parameter * raw.direction[1]])
                      ),
                  knotVector: raw.domain
                      .slice()
                      .sort((a, b) => a - b)
                      .flatMap((parameter) => [parameter, parameter])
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
        source.type === 'line' && Array.isArray(settings.workingCurveDomain)
            ? settings.workingCurveDomain
            : domain.map((parameter) => (source.type === 'line' ? parameter * scale : parameter))
    const targets = workingDomain.map((parameter) => CurveGeometry.evaluatePoint(workingSource, parameter))
    const precision = (Number(settings.modelPrecision) || 1e-7 / scale) * scale
    const projections = PcurveCache.resolveRuledPcurveProjections(source, curve, workingSurface, targets, precision, () =>
        LiftedRuledPcurve.projectEndpoints(curve, workingSurface, targets, precision, source)
    )
    if (projections.some((projection) => !projection || projection.distance > precision * precision)) {
        return null
    }
    const limits = projections.map((projection) => projection.parameter).sort((a, b) => a - b)
    if (limits[1] - limits[0] < 1e-9) {
        return null
    }
    const ends = limits.map((parameter) => BsplineCurve.evaluatePoint(curve, parameter))
    // Pcurve validation discards multi-periodic input with exactly
    // this 8/6 surface-span comparison before shared parameterization or mesh preparation.
    if (Math.abs(ends[1][0] - ends[0][0]) / 8 > (Math.PI * 2) / 6) {
        return null
    }
    // Sort the projected parameters before checking the 3D curve's
    // endpoint correspondence. A reversed non-closed B-spline must be discarded.
    if (
        limits.some((parameter, index) => {
            const point = LiftedRuledPcurve.evaluateSurfaceCurve(curve, workingSurface, parameter, 0).point
            const delta = point.map((value, axis) => value - targets[index][axis])
            return Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]) > precision
        })
    ) {
        return null
    }
    return trimMatchingDomainPcurve(curve, limits, workingDomain)
}

/**
 * Evaluates transferred analytic cone pcurves at the retained 3D polygon parameters.
 * Pcurve construction line fitting stores a single UV chord; reprojecting each polygon vertex
 * independently changes its slant-distance V and Delaunay ties.
 * @param {object} edge Topological edge.
 * @param {object} curve Analytic source curve.
 * @param {object} surface Supporting cone.
 * @param {number[][]} positions Shared 3D polygon in topological order.
 * @param {object} settings Transfer precision and length units.
 * @returns {object[]|null} Parameterized pcurve samples, or null for unsupported projections.
 */
export function sampleAnalyticConeEdgeSamples(edge, curve, surface, positions, settings) {
    if (surface?.type !== 'cone' || surface.sourceSurfaceOfRevolution) {
        return null
    }
    if (!['line', 'circle', 'ellipse', 'hyperbola', 'parabola'].includes(curve?.type)) {
        return null
    }
    // Pcurve construction shares the previous projected 3D curve endpoints across the
    // forward-face wire. A seed can retain a whole-period translation until
    // Periodic wire shift correction transforms the stored coefficients of the completed wire.
    const projectionSettings = {
        ...settings,
        endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface)
    }
    if (curve?.type === 'ellipse') {
        const domain = resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
        const pcurve = domain && AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve({ ...curve, domain }, surface, projectionSettings)
        if (!pcurve) {
            return null
        }
        registerGeneratedConeEndpoints(edge, surface, settings, pcurve)
        const parameters = positions.map((position, index) =>
            index === 0 || index === positions.length - 1
                ? domain[(index === 0) !== (edge.curveMatchesEdgeOrientation === false) ? 0 : 1]
                : EllipseSampleParameters.getRetainedParameter(position, curve)
        )
        if (parameters.some((parameter) => parameter === null)) {
            return null
        }
        return positions.map((position, index) => ({
            position,
            parameter: parameters[index],
            pcurve,
            uv: ProjectedPcurveEvaluation.evaluateUv(pcurve, parameters[index])
        }))
    }
    if (['hyperbola', 'parabola'].includes(curve?.type)) {
        const retained = NonperiodicConicPcurve.buildOwnerPcurve(edge, curve, surface, projectionSettings)
        if (!retained) {
            return null
        }
        const { pcurve } = retained
        registerGeneratedConeEndpoints(edge, surface, settings, pcurve)
        return sampleNonperiodicConicEdgeSamples(edge, curve, settings).map((sample, index) => {
            const parameter = sample.workingParameter
            return {
                position: positions[index] ?? sample.position,
                parameter,
                pcurve,
                uv: ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
            }
        })
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
    const direction = curve.type === 'line' ? resolveTransferredLineDirection(curve, scale) : null
    /**
     * Projects a line parameter in transferred working units.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {number} Value.
     */
    const lineParameter = (point) =>
        point.reduce((sum, value, axis) => sum + (value * scale - curve.origin[axis] * scale) * direction[axis], 0)
    const range = curve.type === 'circle' ? CircularRailSampling.resolveTransferredEdgeRange(edge, curve, settings) : null
    const transferredRange = TransferredEdgeRange.resolveEdgeParameterRange(edge)
    const lineRange = range
        ? null
        : (transferredRange?.map((value) => value * scale) ?? [lineParameter(edge.start), lineParameter(edge.end)])
    const domain = (range ? [range.startParameter, range.endParameter] : lineRange.map((value) => value / scale)).sort(
        (first, last) => first - last
    )
    // STEP projects line endpoints after length transfer. Preserve those arc-length
    // parameters through line fitting and pcurve evaluation instead of a source-unit round trip.
    if (lineRange) {
        projectionSettings.workingCurveDomain = lineRange.slice().sort((first, last) => first - last)
    }
    const retained = buildStoredConePcurve(edge, surface, projectionSettings, domain)
    const uvScale = [1, scale / Trigonometry.cos(surface.semiAngle)]
    const pcurve = retained
        ? {
              ...retained,
              controlPoints: retained.controlPoints.map(([u, v]) => [u, v / uvScale[1], 0]),
              workingUnitPcurve: retained,
              parameterScaleFactor: uvScale
          }
        : (ConeEndpointPcurve.buildOrderedPcurve(curve, surface, projectionSettings, domain) ??
          AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve({ ...curve, domain }, surface, projectionSettings))
    if (!pcurve) {
        return null
    }
    if (!retained) {
        registerGeneratedConeEndpoints(edge, surface, settings, pcurve)
    }
    return positions.map((position, index) => {
        let parameter
        if (range) {
            parameter = CircleSampleParameters.getRetainedParameter(position, curve) ?? CircularCurveParameters.projectPointParameter(curve, position)
            parameter += Math.PI * 2 * Math.round(((domain[0] + domain[1]) / 2 - parameter) / (Math.PI * 2))
            if (PlanarGeometry.pointsEqual(edge.start, edge.end) && (index === 0 || index === positions.length - 1)) {
                parameter = domain[(index === 0) !== (edge.curveMatchesEdgeOrientation === false) ? 0 : 1]
            }
        } else {
            // Trimmed curve retains its numeric bounds independently of the
            // endpoint XYZ. Reprojecting a transformed endpoint changes the last
            // source parameter and the projected chord's tiny transverse slope.
            const endpointParameter = index === 0 ? lineRange[0] : index === positions.length - 1 ? lineRange[1] : null
            parameter = endpointParameter ?? lineParameter(position)
        }
        const workingPcurve = pcurve.workingUnitPcurve ?? pcurve
        const workingUv =
            workingPcurve.type === 'line'
                ? StraightPcurve.evaluateSurfaceCurve(workingPcurve, parameter)
                : BsplineCurve.evaluatePoint(workingPcurve, parameter).slice(0, 2)
        const uvScale = pcurve.parameterScaleFactor ?? [1, 1]
        const uv = WorkingUv.retain(
            workingUv.map((value, axis) => value / uvScale[axis]),
            workingUv,
            uvScale
        )
        return {
            position,
            parameter,
            pcurve,
            uv
        }
    })
}

/**
 * Publishes the generated curve's working-unit projection endpoints before periodic wire shift correction translates it.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {object} settings Meshing settings for the current face or occurrence.
 * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates with `workingUnitPcurve`.
 * @returns {void} Updates the supplied settings.
 */
function registerGeneratedConeEndpoints(edge, surface, settings, pcurve) {
    const endpoints = resolveStoredPcurveEndpointUvs(pcurve.workingUnitPcurve ?? pcurve)
    BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, settings, endpoints, surface)
}

/**
 * Runs periodic wire shift correction in the cone adaptor's slant-distance coordinates.
 * Unlike a cylinder, a cone forbids U shifts across its degenerate apex. Keep
 * working coefficients and UV provenance while exposing source axial V to the
 * common sampler API after the wire walk.
 * @param {object[]} edges Source topological occurrences.
 * @param {object[][]} chains Parameterized source-UV pcurve polygons.
 * @param {object} surface Source-coordinate cone.
 * @param {object} settings Transfer units and tolerances.
 * @param {boolean} reverseWire Forward-face working wire orientation.
 * @param {boolean} [reverseProjection=false] Pcurve creation order on the face.
 * @returns {object[][]} Stored curves after period translations.
 */
export function fixConicalWireShifts(edges, chains, surface, settings, reverseWire, reverseProjection = false) {
    // Missing pcurve construction projects a shared seam edge once, then copies
    // that curve for its other occurrence before periodic wire shift correction moves either copy.
    // Reprojecting after the endpoint cache changes can produce a different
    // representation and even omit the surface-driven midpoint splits.
    const seen = new Map()
    chains = chains.map((chain) => chain.map((sample) => ({ ...sample })))
    const indices = edges.map((_, index) => index)
    if (reverseProjection) {
        indices.reverse()
    }
    for (const index of indices) {
        const edge = edges[index]
        if (edge.pcurve || !edge.id || !chains[index]?.length) {
            continue
        }
        if (!seen.has(edge.id)) {
            seen.set(edge.id, index)
            continue
        }
        const source = chains[seen.get(edge.id)]?.[0]?.pcurve
        const evaluation = buildRetainedPcurveEvaluation(source)
        if (!evaluation) {
            continue
        }
        chains[index] = chains[index].map((sample) => ({
            ...sample,
            pcurve: source,
            uv: evaluation.evaluateParameters(sample.parameter)
        }))
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const uvScale = [1, scale / Trigonometry.cos(surface.semiAngle)]
    const workingCurves = new Map()
    const working = chains.map((chain) => chain.map((sample) => {
        const pcurve = sample.pcurve
        if (!workingCurves.has(pcurve)) {
            workingCurves.set(pcurve, {
                ...pcurve,
                ...(pcurve.workingUnitPcurve ?? {}),
                workingUnitPcurve: undefined,
                parameterScaleFactor: undefined
            })
        }
        return {
            ...sample,
            pcurve: workingCurves.get(pcurve),
            uv: WorkingUv.read(sample.uv, uvScale) ?? sample.uv.map((value, axis) => value * uvScale[axis])
        }
    }))
    const shifted = BsplineWireShifts.fix(edges, working, surface, settings, reverseWire)
    const sourceCurves = new Map()
    return shifted.map((chain) => chain.map((sample) => {
        const curve = sample.pcurve
        if (!sourceCurves.has(curve)) {
            sourceCurves.set(curve, {
            ...curve,
            ...(curve.controlPoints ? { controlPoints: curve.controlPoints.map((point) => point.map((value, axis) => value / (uvScale[axis] ?? 1))) } : {}),
            ...(curve.origin ? { origin: curve.origin.map((value, axis) => value / (uvScale[axis] ?? 1)) } : {}),
            ...(curve.direction ? { direction: curve.direction.map((value, axis) => value / (uvScale[axis] ?? 1)) } : {}),
            workingUnitPcurve: curve,
            parameterScaleFactor: uvScale
        })
        }
        return {
            ...sample,
            pcurve: sourceCurves.get(curve),
            uv: WorkingUv.retain(sample.uv.map((value, axis) => value / uvScale[axis]), sample.uv, uvScale)
        }
    }))
}

/**
 * Applies singular parameter values at a conical working vertex.
 * Cone apex uses the tangent. Its separately stored V parameter
 * uses the sine, and projecting that parameter back to XYZ can change a tolerance comparison.
 * @param {object} bound Input bound supplying `vertex`, `loopType`, `startVertexId`.
 * @param {object} surface Support surface descriptor for this operation with `radius`, `semiAngle`, `origin`.
 * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`, `workingRepairPrecision`, `repairPrecision`.
 * @returns {boolean} Whether the input meets the conical apex vertex condition.
 */
export function isConicalApexVertex(bound, surface, settings) {
    if (surface.type !== 'cone' || bound.loopType !== 'vertex' || !Array.isArray(bound.vertex)) {
        return false
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const offset = -(surface.radius * scale) / Trigonometry.tan(surface.semiAngle)
    const point = WorkingPoint.read(bound.vertex, scale) ?? bound.vertex.map((value) => value * scale)
    const delta = surface.origin.map((value, axis) => value * scale + surface.zAxis[axis] * offset - point[axis])
    const precision = settings.workingRepairPrecision ??
        Number(((Number(settings.repairPrecision ?? settings.modelPrecision) || 0) * scale).toPrecision(6))
    const vertexId = bound.startVertexId ?? bound.vertexId
    const vertexTolerance = Math.max(1e-7, (settings.vertexToleranceById?.get(vertexId) ?? 0) * scale)
    const tolerance = precision < vertexTolerance ? 2 * vertexTolerance : precision
    return Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]) <= tolerance
}

/**
 * Builds the natural degenerate U edge installed by degenerate edge repair.
 * The two apex nodes coincide in XYZ but remain distinct in the periodic UV range.
 * @param {object} bound Source vertex-loop bound.
 * @param {object} face Source face sense.
 * @param {object} surface Conical support.
 * @param {object} settings Working units and topology-repair precision.
 * @returns {object|null} Periodic collapsed wire, or null outside the cone singularity.
 */
export function buildConicalDegenerateWire(bound, face, surface, settings) {
    if (!isConicalApexVertex(bound, surface, settings)) {
        return null
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const cosine = Trigonometry.cos(surface.semiAngle)
    const slant = (-surface.radius * scale) / Trigonometry.sin(surface.semiAngle)
    const axial = (slant * cosine) / scale
    if (!Number.isFinite(slant)) {
        return null
    }
    const period = bound.periodicConicalApex?.spanU ?? Math.PI * 2
    const originU = bound.periodicConicalApex?.originU ?? 0
    const directionU = bound.periodicConicalApex?.directionU ?? 1
    const uvScale = [1, scale / cosine]
    const pcurve = {
        type: 'line',
        origin: [originU, axial, 0],
        direction: [directionU, 0, 0],
        domain: [0, period],
        workingUnitPcurve: { type: 'line', origin: [originU, slant, 0], direction: [directionU, 0, 0], domain: [0, period] },
        parameterScaleFactor: uvScale
    }
    const samples = [0, period].map((parameter) => ({
        parameter,
        pcurve,
        position: WorkingPoint.copy(bound.vertex, bound.vertex.slice()),
        uv: WorkingUv.retain([originU + directionU * parameter, axial], [originU + directionU * parameter, slant], uvScale)
    }))
    const reversed = (face.sameSense !== false) !== (bound.sameSense !== false)
    return {
        chains: [{ edge: { degenerate: true }, curve: { type: 'degenerate' }, domain: [0, period], samples, reversed }],
        delta: directionU * (reversed ? -period : period),
        row: axial
    }
}
