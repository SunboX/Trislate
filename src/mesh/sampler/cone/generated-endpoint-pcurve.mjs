import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { BsplinePcurveWalk } from '../bspline/projected-pcurves/projection-walk.mjs'
import { Vector3 } from '../../../brep/placement/vector3-utils.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/line-direction.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { checkProjectedEndpointLineSamples } from '../bspline/projected-pcurves/endpoints/line-check.mjs'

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
