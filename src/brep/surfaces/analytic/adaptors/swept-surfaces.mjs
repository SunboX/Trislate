import { Vector3 } from '../../../placement/vector3-utils.mjs'
import { reverseBsplineCurve, adjustPeriodicParameterRange } from '../../../curves/curve-transfer.mjs'
import { resolveTransferredLineDirection } from '../../../transfer/step-meshing-scope.mjs'
import { EllipseExtrema, evaluateEllipsePosition, evaluateEllipseDerivatives } from '../conics.mjs'
import { BsplineCurve } from '../../bspline/curves/curve-and-descriptors.mjs'
import { StepEdgeParameters } from '../../../transfer/edge-parameter.mjs'
import { CircularCurveParameters } from '../../../curves/curve-projection.mjs'
import {
    evaluateBsplineExtrusionAdaptorPoint,
    BsplineRevolution,
    evaluateBsplineExtrusionAdaptorDerivativeState
} from '../../bspline/adaptors/surface-adaptor.mjs'
import { AnalyticGeometry } from '../core.mjs'
import { CurveGeometry } from '../vector-utils.mjs'
import { LineRevolutionGeometry } from './revolution-parameters.mjs'
import { BsplineIsoProjection } from '../../bspline/projection/surface-iso-curve-projection.mjs'
import { BsplineCurveProjection } from '../../bspline/projection/curve-projection.mjs'
import { BsplineSurfaceExtrema } from '../../bspline/extrema/surface-extrema.mjs'
import { resolveUnseededProjection, unobservedProjectionSource } from '../../bspline/extrema/extrema-workspace-cache.mjs'

/** Relates linear extrusion profiles and pcurves to transferred trim parameters. */
export class ExtrusionParameterTransfer {
    /**
     * Converts the STEP parameter rectangle to the coordinates of our unit-direction extrusion adaptor.
     * ISO 10303-42 defines S(u,v) = C(u) + v * extrusion_axis, including the VECTOR's length.
     * A line's parameter scales its basis vector; for a parabola the STEP ordinate is 2 * focal_dist * u.
     * Circle and ellipse parameters are measured in the representation's declared plane-angle unit.
     * @param {object} basis Source-coordinate extrusion descriptor.
     * @param {object} entity Linked STEP rectangular trim.
     * @returns {object} Local parameter bounds and canonical basis curve.
     */
    static describeRectangularExtrusionTrim(basis, entity) {
        const trim = ExtrusionParameterTransfer.#describeRectangularExtrusionInUnits(basis, entity, entity.extrusionLengthRatio ?? 1)
        const transfer = entity.extrusionWorkingTransfer
        if (!transfer) {
            return trim
        }

        // Linear extrusion construction transfers the original poles and vector using
        // one representation unit context length factor. An intervening representation-unit product
        // rounds the poles before B-spline curve evaluation builds its coefficients and can change triangulation.
        const working = ExtrusionParameterTransfer.#describeRectangularExtrusionInUnits(basis, entity, transfer.profileScale)
        working.extrusionVector = resolveTransferredLineDirection({
            stepDirection: working.stepDirection ?? basis.stepDirection,
            vectorMagnitude: basis.vectorMagnitude,
            direction: working.extrusionVector ?? basis.extrusionVector
        }, transfer.profileScale)
        return { ...trim, workingRectangularTrim: { documentScale: transfer.documentScale, geometry: working } }
    }

    /**
     * Converts the dimensional parts of an extrusion profile without changing knots, weights or directions.
     * @param {object} curve A transferred curve descriptor.
     * @param {number} scale Target units per source unit.
     * @returns {object} Rescaled profile.
     */
    static scaleExtrusionProfile(curve, scale) {
        return {
            ...curve,
            ...(curve.controlPoints ? { controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) } : {}),
            ...(curve.origin ? { origin: curve.origin.map((value) => value * scale) } : {}),
            ...(Number.isFinite(curve.radius) ? { radius: curve.radius * scale } : {}),
            ...(Number.isFinite(curve.majorRadius) ? { majorRadius: curve.majorRadius * scale } : {}),
            ...(Number.isFinite(curve.minorRadius) ? { minorRadius: curve.minorRadius * scale } : {}),
            ...(Number.isFinite(curve.focalLength) ? { focalLength: curve.focalLength * scale } : {})
        }
    }

    /**
     * Centers the four natural pcurves of a finite extrusion through periodic wire shift correction.
     * The two constant-U sides reach the endpoints of the full wire's U hull.
     * @param {object} surface Finite transferred extrusion surface.
     * @returns {number} Translation applied to the pcurves, in U units.
     */
    static naturalExtrusionPcurveUShift(surface) {
        const basis = ExtrusionParameterTransfer.#periodicExtrusionProfileDomain(surface.basisCurve)
        if (!basis || !surface.uDomain) {
            return 0
        }
        const [lower, upper] = surface.uDomain
        const period = basis[1] - basis[0]
        const difference = 0.5 * (lower + upper) - 0.5 * (basis[0] + basis[1])
        if (Math.abs(difference) <= 0.5 * period) {
            return 0
        }
        if (period < 1e-100) {
            return difference
        }
        return (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
    }

    /**
     * Applies the owning representation's dimensional factor to the raw basis and parameter limits.
     * @param {object} basis Unscaled STEP linear extrusion.
     * @param {object} entity STEP rectangular trim and angle context.
     * @param {number} lengthRatio Coordinate units per owning representation unit.
     * @returns {object} The profile, sweep and parameter domains in that coordinate system.
     */
    static #describeRectangularExtrusionInUnits(basis, entity, lengthRatio) {
        const curve = basis.basisCurve
        let uScale = 1
        let basisCurve = curve
        if (curve.type === 'line') {
            uScale = curve.vectorMagnitude * lengthRatio
            basisCurve = { ...curve, direction: resolveTransferredLineDirection(curve, lengthRatio) }
        } else if (curve.type === 'circle' || curve.type === 'ellipse') {
            uScale = entity.planeAngleUnitScale ?? 1
        } else if (curve.type === 'parabola') {
            uScale = 2 * curve.focalLength * lengthRatio
        }
        const vectorMagnitude = basis.vectorMagnitude * lengthRatio
        const u1 = entity.linkedArgs[2] * uScale
        const u2 = entity.linkedArgs[3] * uScale
        const v1 = entity.linkedArgs[4] * vectorMagnitude
        const v2 = entity.linkedArgs[5] * vectorMagnitude
        const profile = ExtrusionParameterTransfer.#trimExtrusionProfile(basisCurve, u1, u2, entity.linkedArgs[6])
        const forwardV = entity.linkedArgs[7] !== '.F.' && entity.linkedArgs[7] !== false
        const reverseV = (v1 < v2) !== forwardV
        const vDomain = [Math.min(v1, v2), Math.max(v1, v2)]
        return {
            basisCurve: lengthRatio === 1 ? profile.curve : ExtrusionParameterTransfer.scaleExtrusionProfile(profile.curve, lengthRatio),
            vectorMagnitude,
            uDomain: profile.domain,
            vDomain: reverseV ? [-vDomain[1], -vDomain[0]] : vDomain,
            ...(reverseV
                ? { extrusionVector: basis.extrusionVector.map((value) => -value), stepDirection: basis.stepDirection.map((value) => -value) }
                : {})
        }
    }

    /**
     * Sets the finite U interval on the extrusion profile. Adjust the periodic
     * parameter before reversing the basis curve.
     * @param {object} curve Transferred swept curve.
     * @param {number} first First U limit in adaptor units.
     * @param {number} last Last U limit in adaptor units.
     * @param {string|boolean} sense STEP U sense.
     * @returns {{curve:object,domain:number[]}} Supporting profile and finite U interval.
     */
    static #trimExtrusionProfile(curve, first, last, sense) {
        const periodic = ExtrusionParameterTransfer.#periodicExtrusionProfileDomain(curve)
        const precision = Math.min(Math.abs(last - first) / 2, 1e-9) // Parameter tolerance
        const domain = periodic
            ? adjustPeriodicParameterRange([first, last], periodic, precision)
            : [Math.min(first, last), Math.max(first, last)]
        const forward = sense !== '.F.' && sense !== false
        const reverse = periodic ? !forward : (first < last) !== forward
        if (!reverse) {
            return { curve, domain }
        }

        if (curve.type === 'line') {
            const direction = curve.direction.map((value) => -value)
            const stepDirection = curve.stepDirection?.map((value) => -value)
            return { curve: { ...curve, direction, stepDirection }, domain: [-domain[1], -domain[0]] }
        }
        if (curve.type === 'bspline_curve') {
            const firstKnot = curve.knotVector[curve.degree]
            const lastKnot = curve.knotVector[curve.knotVector.length - curve.degree - 1]
            const sum = firstKnot + lastKnot
            const reversedCurve = reverseBsplineCurve(curve)
            if (curve.domain && (curve.domain[0] !== firstKnot || curve.domain[1] !== lastKnot)) {
                // Trimmed curve reversal keeps the limits of its own interval on the reversed basis.
                reversedCurve.domain = [sum - curve.domain[1], sum - curve.domain[0]]
            }
            const reversed = [sum - domain[1], sum - domain[0]]
            return {
                curve: reversedCurve,
                domain: periodic
                    ? adjustPeriodicParameterRange(reversed, reversedCurve.domain, Math.min((reversed[1] - reversed[0]) / 2, 1e-9))
                    : reversed
            }
        }

        // Reconstruct both in-plane axes when reversing a conic.
        const zAxis = curve.zAxis.map((value) => -value)
        const xAxis = ExtrusionParameterTransfer.#unitVector(Vector3.cross(zAxis, Vector3.cross(curve.xAxis, zAxis)))
        const yAxis = ExtrusionParameterTransfer.#unitVector(Vector3.cross(zAxis, xAxis))
        const angular = curve.type === 'circle' || curve.type === 'ellipse'
        const period = 2 * Math.PI
        /**
         * Each conic supplies its own reversed curve parameter mapping.
         * @param {[number, number]} interval First and last values before reflecting about the parameter origin.
         * @returns {[number, number]} Reversed parameter interval with reflected endpoints.
         */
        const reverseInterval = ([first, last]) => angular ? [period - last, period - first] : [-last, -first]
        const reversedCurve = { ...curve, xAxis, yAxis, zAxis, ...(curve.domain ? { domain: reverseInterval(curve.domain) } : {}) }
        const reversed = reverseInterval(domain)
        return {
            curve: reversedCurve,
            domain: periodic
                ? adjustPeriodicParameterRange(reversed, reversedCurve.domain ?? [0, period], Math.min((reversed[1] - reversed[0]) / 2, 1e-9))
                : reversed
        }
    }

    /**
     * Normalizes a cross product using the 3D vector norm.
     * @param {number[]} vector Nonzero direction coordinates.
     * @returns {number[]} Unit direction.
     */
    static #unitVector(vector) {
        const length = Math.sqrt(vector[0] * vector[0] + vector[1] * vector[1] + vector[2] * vector[2])
        return vector.map((value) => value / length)
    }

    /**
     * Returns the periodic basis interval exposed by linear extrusion.
     * A trimmed conic remains periodic only when its trimmed length covers a whole period.
     * @param {object} curve Swept curve descriptor.
     * @returns {number[]|null} Natural U interval of the periodic support.
     */
    static #periodicExtrusionProfileDomain(curve) {
        if (curve.periodic || curve.parameterPeriodic) {
            return curve.domain
        }
        if (curve.type !== 'circle' && curve.type !== 'ellipse') {
            return null
        }
        const period = 2 * Math.PI
        const domain = curve.domain ?? [0, period]
        return Math.abs(domain[1] - domain[0] - period) <= 1e-9 ? domain : null
    }
}

/** Searches analytic extrusion isocurves for closest points and extrema. */
export class ExtrusionIsoProjection {
    /**
     * Finds the distance extrema on an extrusion normal to a conic.
     * @param {object} surface Transferred extrusion.
     * @param {number[]} point Transferred target point.
     * @returns {object|null} Closest extremum, or null outside the parallel-direction branch.
     */
    static projectExtremum(surface, point) {
        const curve = surface.basisCurve
        const direction = surface.extrusionVector
        if (!['circle', 'ellipse'].includes(curve?.type)) {
            return null
        }
        // The extrusion stores its direction as a vector. Point projection and frame construction
        // normalize that vector, while the final V dot product uses the original vector.
        const squaredDirection = direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2]
        const magnitude = Math.sqrt(squaredDirection)
        // Scalar components of the unit direction; only the three components enter the dot products below.
        const unit = squaredDirection === 1
        const projectionX = unit ? direction[0] : direction[0] / magnitude
        const projectionY = unit ? direction[1] : direction[1] / magnitude
        const projectionZ = unit ? direction[2] : direction[2] / magnitude
        const normal = curve.zAxis
        const cross = [
            direction[1] * normal[2] - direction[2] * normal[1],
            direction[2] * normal[0] - direction[0] * normal[2],
            direction[0] * normal[1] - direction[1] * normal[0]
        ]
        if (cross[0] * cross[0] + cross[1] * cross[1] + cross[2] * cross[2] > 1e-24) {
            return null
        }
        const offsetX = curve.origin[0] - point[0]
        const offsetY = curve.origin[1] - point[1]
        const offsetZ = curve.origin[2] - point[2]
        const alpha =
            (offsetX * normal[0] + offsetY * normal[1] + offsetZ * normal[2]) /
            (projectionX * normal[0] + projectionY * normal[1] + projectionZ * normal[2])
        const projected =
            point.length === 3
                ? [point[0] + alpha * projectionX, point[1] + alpha * projectionY, point[2] + alpha * projectionZ]
                : point.map((value, axis) => value + alpha * [projectionX, projectionY, projectionZ][axis])
        const angle =
            curve.type === 'ellipse'
                ? EllipseExtrema.resolveEllipseClosestParameter(curve, projected)
                : CircularCurveParameters.projectPointParameter(curve, projected)
        const u = CurveGeometry.limitAngle(curve, angle, projected)
        const basisPoint = evaluateEllipsePosition(curve, u)
        const deltaX = point[0] - basisPoint[0]
        const deltaY = point[1] - basisPoint[1]
        const deltaZ = point[2] - basisPoint[2]
        const planeParameter =
            (deltaX * projectionX + deltaY * projectionY + deltaZ * projectionZ) /
            (projectionX * projectionX + projectionY * projectionY + projectionZ * projectionZ)
        // The extruded point is basis + planeParameter * dir; V re-measures its displacement from the basis.
        const valueX = basisPoint[0] + planeParameter * projectionX
        const valueY = basisPoint[1] + planeParameter * projectionY
        const valueZ = basisPoint[2] + planeParameter * projectionZ
        const v =
            (valueX - basisPoint[0]) * direction[0] + (valueY - basisPoint[1]) * direction[1] + (valueZ - basisPoint[2]) * direction[2]
        const uv = [u, v]
        const distanceX = point[0] - valueX
        const distanceY = point[1] - valueY
        const distanceZ = point[2] - valueZ
        const distance = Math.sqrt(distanceX * distanceX + distanceY * distanceY + distanceZ * distanceZ)
        return { uv, distance, solutions: [{ uv, distance }] }
    }

    /**
     * Applies isoparametric curve projection for swept B-spline and conic bases.
     * Natural boundary isos and the two seed isos precede at most five alternating refinements.
     * @param {object} surface Transferred extrusion.
     * @param {number[]} point Transferred target point.
     * @param {number[]} seedUv Newton surface projection solution.
     * @param {number} precision Working projection precision.
     * @returns {{uv: number[], distance: number}} Best iso projection.
     */
    static refineFromIsoCurves(surface, point, seedUv, precision) {
        const basis = surface.basisCurve
        let uv = seedUv.slice()
        let distance = ExtrusionIsoProjection.#computedPointDistance(point, ExtrusionIsoProjection.evaluateProjectionPoint(surface, uv))
        if (distance < precision / 10) {
            return { uv, distance }
        }
        /**
         * Keep the earlier isocurve result when distances are equal.
         * @param {number} axis Axis used by the operation.
         * @param {number} fixed Fixed used by the operation.
         * @returns {void}
         */
        const consider = (axis, fixed) => {
            const candidate = ExtrusionIsoProjection.#projectAnalyticExtrusionIso(surface, point, axis, fixed, precision)
            if (!candidate) {
                return
            }
            const candidateDistance = candidate.distance ?? ExtrusionIsoProjection.#computedPointDistance(point, candidate.point)
            if (candidateDistance < distance) {
                distance = candidateDistance
                uv = candidate.uv
            }
        }
        consider(0, basis.domain?.[0] ?? 0)
        consider(0, basis.domain?.[1] ?? Math.PI * 2)
        consider(0, seedUv[0])
        // The natural V bounds are infinity cutoff; their two isos are skipped.
        consider(1, seedUv[1])
        let previous = seedUv
        for (let iteration = 0; iteration < 5 && distance > precision && (previous[0] !== uv[0] || previous[1] !== uv[1]); iteration += 1) {
            previous = uv.slice()
            consider(1, uv[1])
            consider(0, uv[0])
        }
        return { uv, distance }
    }

    /**
     * Evaluates an extrusion point in vector-addition order.
     * @param {object} surface Support surface descriptor for this operation with `basisCurve`, `extrusionVector`.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @returns {number[]} Extrusion projection point.
     */
    static evaluateProjectionPoint(surface, uv) {
        if (surface.basisCurve.type === 'bspline_curve') {
            return evaluateBsplineExtrusionAdaptorPoint(surface, uv)
        }
        const point = evaluateEllipsePosition(surface.basisCurve, uv[0])
        const v = uv[1]
        const direction = surface.extrusionVector
        return [point[0] + v * direction[0], point[1] + v * direction[1], point[2] + v * direction[2]]
    }

    /**
     * Tests whether either endpoint lies at a finite U boundary.
     * The V bounds of a linear extrusion are infinite. Interval clipping limits the
     * two line projections to [-1000, 1000] in working units.
     * @param {object} surface B-spline extrusion.
     * @param {number[][]} points First and last points on the working source curve.
     * @returns {(number[]|null)[]} Closest accepted boundary UV for each endpoint.
     */
    static resolveBoundaryIsoEndpoints(surface, points) {
        const endpoints = [null, null]
        const squaredDistances = [Infinity, Infinity]
        for (const u of surface.basisCurve.domain) {
            const results = points.map((point) => {
                const candidate = ExtrusionIsoProjection.#projectAnalyticExtrusionIso(surface, point, 0, u, 1e-7)
                const v = candidate.uv[1]
                const distance = ExtrusionIsoProjection.#computedPointDistance(candidate.point, point)
                return distance <= 1e-7 && v >= -1000 && v <= 1000 ? { uv: candidate.uv, squaredDistance: distance * distance } : null
            })
            if (results[0] && results[1] && Math.abs(results[0].uv[1] - results[1].uv[1]) < 1e-9) {
                continue
            }
            for (let index = 0; index < results.length; index++) {
                const result = results[index]
                if (result && result.squaredDistance < squaredDistances[index]) {
                    endpoints[index] = result.uv
                    squaredDistances[index] = result.squaredDistance
                }
            }
        }
        return endpoints
    }

    /**
     * Projects onto the constant-U isoline line or translated constant-V isoline basis curve.
     * @param {object} surface Support surface descriptor for this operation with `basisCurve`, `extrusionVector`.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {number} axis Axis used by the operation.
     * @param {number} fixed Fixed used by the operation.
     * @param {number} precision precision threshold in the current coordinate space.
     * @returns {{ uv: unknown[], point: number[], distance?: undefined }|{ uv: unknown[], point: unknown, distance: unknown }|null} Analytic extrusion iso, or null when unavailable.
     */
    static #projectAnalyticExtrusionIso(surface, point, axis, fixed, precision) {
        const basis = surface.basisCurve
        const direction = surface.extrusionVector
        if (axis === 0) {
            // Constant-U line of the extrusion evaluates the actual U, which
            // Newton surface projection may have continued beyond a nonperiodic basis end.
            const origin =
                basis.type === 'bspline_curve'
                    ? BsplineCurve.evaluateParametricPosition(basis, fixed, { clampParameter: false })
                    : evaluateEllipsePosition(basis, fixed)
            const delta = point.map((value, coordinate) => value - origin[coordinate])
            // The analytic line fallback retains the projected parameter
            // projection even outside the temporary bounds prepared by interval clipping.
            const v = delta[0] * direction[0] + delta[1] * direction[1] + delta[2] * direction[2]
            return { uv: [fixed, v], point: origin.map((value, coordinate) => value + v * direction[coordinate]) }
        }
        if (basis.type === 'bspline_curve') {
            const translation = direction.map((component) => fixed * component)
            const curve = {...basis, controlPoints: basis.controlPoints.map((pole) => pole.map((coordinate, i) => coordinate + translation[i]))}
            const projected = StepEdgeParameters.projectGeometricBsplineCurve(curve, point, { lengthUnitScale: 1, modelPrecision: precision })
            return projected ? {uv:[projected.parameter, fixed], point: projected.point, distance:projected.distance} : null
        }
        const curve = { ...basis, origin: basis.origin.map((value, coordinate) => value + fixed * direction[coordinate]) }
        const first = evaluateEllipsePosition(curve, 0)
        const angle =
            ExtrusionIsoProjection.#computedPointDistance(first, point) <= 1e-7
                ? 0
                : basis.type === 'ellipse'
                  ? EllipseExtrema.resolveEllipseClosestParameter(curve, point)
                  : CircularCurveParameters.projectPointParameter(curve, point)
        const u = CurveGeometry.limitAngle(curve, angle, point)
        return { uv: [u, fixed], point: evaluateEllipsePosition(curve, u) }
    }

    /**
     * Evaluates 3D distance without changing its sum-of-squares order.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #computedPointDistance(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return Math.sqrt(x * x + y * y + z * z)
    }
}

/** Refines projection onto a surface of revolution along isoparametric curves. */
class RevolutionIsoProjection {
    /**
     * Applies isoparametric curve projection for a B-spline surface of revolution.
     *
     * The six initial projections use the natural boundaries and the original UV;
     * subsequent iterations alternate the current constant-V isoline and constant-U isoline, accepting only a
     * strictly smaller 3D distance. The curve representations are important: constant-U isoline
     * rotates the B-spline poles, while constant-V isoline builds a circle from the basis point evaluation.
     *
     * @param {object} surface Revolution in working coordinates.
     * @param {number[]} point Point to project.
     * @param {number[]} seed extrema or Newton solution.
     * @param {number} precision Working tolerance.
     * @returns {{uv: number[], distance: number}} Selected UV and squared distance.
     */
    static refineRevolutionProjectionByIsoCurves(surface, point, seed, precision) {
        let uv = seed.slice()
        let distance = RevolutionIsoProjection.#squaredDistance(point, BsplineRevolution.evaluateParametricPosition(surface, uv))
        if (Math.sqrt(distance) < precision / 10) {
            return { uv, distance }
        }

        /**
         * Retains the first candidate on an equal 3D distance.
         * @param {object} candidate Input candidate supplying `distance`, `uv`.
         * @returns {void}
         */
        const accept = (candidate) => {
            if (candidate && Math.sqrt(candidate.distance) < Math.sqrt(distance)) {
                uv = candidate.uv
                distance = candidate.distance
            }
        }
        for (const parameter of [0, Math.PI * 2, seed[0]]) {
            accept(RevolutionIsoProjection.#projectRevolutionUIso(surface, point, parameter, precision))
        }
        for (const parameter of [surface.basisCurve.domain[0], surface.basisCurve.domain[1], seed[1]]) {
            accept(RevolutionIsoProjection.#projectRevolutionVIso(surface, point, parameter, precision))
        }
        let previous = seed.slice()
        for (
            let iteration = 0;
            iteration < 5 && (previous[0] !== uv[0] || previous[1] !== uv[1]) && Math.sqrt(distance) > precision;
            iteration += 1
        ) {
            previous = uv.slice()
            accept(RevolutionIsoProjection.#projectRevolutionVIso(surface, point, uv[1], precision))
            accept(RevolutionIsoProjection.#projectRevolutionUIso(surface, point, uv[0], precision))
        }
        return { uv, distance }
    }

    /**
     * Projects onto the rotated B-spline meridian at constant U.
     * @param {object} surface Support surface descriptor for this operation with `basisCurve`.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {number} precision precision threshold in the current coordinate space.
     * @returns {{ uv: unknown[], distance: number }|null} Revolution u iso, or null when unavailable.
     */
    static #projectRevolutionUIso(surface, point, u, precision) {
        const basis = surface.basisCurve
        const curve = { ...basis, controlPoints: LineRevolutionGeometry.rotateRevolutionMeridian(surface, basis.controlPoints, u) }
        for (const parameter of curve.domain) {
            const endpoint = BsplineCurve.evaluateAdaptorPoint(curve, parameter, curve.domain)
            const distance = RevolutionIsoProjection.#squaredDistance(point, endpoint)
            if (Math.sqrt(distance) <= 1e-7) {
                return { uv: [u, parameter], distance }
            }
        }
        // Curve analysis extends an open bounded curve by its 3D resolution.
        const first = BsplineCurve.evaluateDerivatives(curve, curve.domain[0], 0)[0]
        const last = BsplineCurve.evaluateDerivatives(curve, curve.domain[1], 0)[0]
        const closed = curve.periodic === true || RevolutionIsoProjection.#squaredDistance(first, last) <= Number.EPSILON
        const extension = closed
            ? 0
            : Math.min(BsplineCurveProjection.resolveCurveParameterResolution(curve, precision), (curve.domain[1] - curve.domain[0]) * 0.1)
        const bounds = [curve.domain[0] - extension, curve.domain[1] + extension]
        const projection = BsplineIsoProjection.projectBsplineIsoCurve(curve, point, 0, bounds, precision, false, true)
        return projection.point ? { uv: [u, projection.parameter], distance: RevolutionIsoProjection.#squaredDistance(point, projection.point) } : null
    }

    /**
     * Projects onto the analytic circle at constant V.
     * @param {object} surface Support surface descriptor for this operation with `origin`, `basisCurve`, `zAxis`.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {number} v V coordinate in the surface parameter space.
     * @param {number} precision precision threshold in the current coordinate space.
     * @returns {{ uv: unknown[], distance: number }} Revolution v iso.
     */
    static #projectRevolutionVIso(surface, point, v, precision) {
        // Constant-V isoline calls the basis curve directly, rather than its cached adaptor point evaluation.
        const basisPoint = BsplineCurve.evaluateParametricPosition(surface.basisCurve, v, { clampParameter: false })
        const axis = surface.zAxis
        const offset = basisPoint.map((value, index) => value - surface.origin[index])
        const axialDistance = Vector3.dot(offset, axis)
        let origin = surface.origin.map((value, index) => axialDistance * axis[index] + value)
        const radial = basisPoint.map((value, index) => value - origin[index])
        const crossed = Vector3.cross(offset, axis)
        const radius = Math.sqrt(Vector3.dot(crossed, crossed))
        let radialDirection
        if (radius > 2.2250738585072014e-308 && Math.sqrt(Vector3.dot(radial, radial)) > 2.2250738585072014e-308) {
            // After normalizing the vector, normalize the resulting direction a second time.
            radialDirection = RevolutionIsoProjection.#normalizeDirection(RevolutionIsoProjection.#normalizeDirection(radial))
        } else {
            if (!(radius > 2.2250738585072014e-308)) {
                origin = basisPoint
            }
            radialDirection = RevolutionIsoProjection.#resolveDefaultAxisDirection(axis)
        }
        const xAxis = RevolutionIsoProjection.#normalizeDirection(Vector3.cross(axis, Vector3.cross(radialDirection, axis)))
        const yAxis = RevolutionIsoProjection.#normalizeDirection(Vector3.cross(axis, xAxis))
        const circle = { type: 'circle', origin, xAxis, yAxis, zAxis: axis, radius }
        const u = CircularCurveParameters.projectTransferParameter(circle, point, precision)
        return { uv: [u, v], distance: RevolutionIsoProjection.#squaredDistance(point, AnalyticGeometry.evaluateCirclePoint(circle, u)) }
    }

    /**
     * Skips normalization when the vector is already exactly unit length.
     * @param {number[]} vector Direction or displacement components used by the computation.
     * @returns {number[]} Direction components after normalization.
     */
    static #normalizeDirection(vector) {
        const squared = Vector3.dot(vector, vector)
        return squared === 1 ? vector : vector.map((value) => value / Math.sqrt(squared))
    }

    /**
     * Selects a perpendicular axis when the constant-V circle degenerates.
     * @param {number[]} axis Three components of the direction around which the default frame is constructed.
     * @returns {number[]} Normalized direction for the perpendicular axis of the default frame.
     */
    static #resolveDefaultAxisDirection([a, b, c]) {
        const aa = Math.abs(a), ab = Math.abs(b), ac = Math.abs(c)
        let direction
        if (ab <= aa && ab <= ac) {
            direction = aa > ac ? [-c, 0, a] : [c, 0, -a]
        } else if (aa <= ab && aa <= ac) {
            direction = ab > ac ? [0, -c, b] : [0, c, -b]
        } else {
            direction = aa > ab ? [-b, a, 0] : [b, -a, 0]
        }
        return RevolutionIsoProjection.#normalizeDirection(direction)
    }

    /**
     * Computes squared 3D distance in coordinate order.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squaredDistance(first, second) {
        const x = first[0] - second[0], y = first[1] - second[1], z = first[2] - second[2]
        return x * x + y * y + z * z
    }
}

/** Projects and refines parameters on a revolved B-spline profile. */
export class BsplineRevolutionParameters {
    static #extremaContexts = new WeakMap()

    /**
     * Applies point-to-surface projection for a B-spline-meridian revolution.
     * The algorithm uses the shared point-to-surface extrema search minimum grid with 32 samples on each axis,
     * or 100 meridian samples when a natural endpoint lies on the rotation axis.
     * Surface analysis extends only an open meridian, by its curve resolution.
     * @param {object} surface Revolution in working units.
     * @param {number[]} point Projection target in the same units.
     * @param {{precision?: number}} [options={}] Projection precision.
     * @returns {number[]|null} Closest UV, or unavailable extrema.
     */
    static projectOntoGeometry(surface, point, options = {}) {
        const curve = surface.basisCurve
        if (curve?.type !== 'bspline_curve') {
            return null
        }
        const precision = Number(options.precision) > 0 ? Number(options.precision) : 1e-7
        return resolveUnseededProjection(surface, point, precision, () => BsplineRevolutionParameters.#project(surface, point, precision))
    }

    /**
     * Performs surface analysis's extrema, Newton and isocurve comparisons on a spline meridian.
     * @param {object} surface Revolution support with a B-spline basis in working units.
     * @param {number[]} point Target XYZ in the support's coordinate frame.
     * @param {number} precision Positive distance tolerance in working units.
     * @returns {number[]|null} The solver-selected UV or null if the extrema search fails.
     */
    static #project(surface, point, precision) {
        const curve = surface.basisCurve
        let contexts = BsplineRevolutionParameters.#extremaContexts.get(surface)
        if (!contexts) {
            BsplineRevolutionParameters.#extremaContexts.set(surface, (contexts = new Map()))
        }
        let context = contexts.get(precision)
        if (!context) {
            context = BsplineRevolutionParameters.#buildRevolutionExtremaContext(surface, precision)
            contexts.set(precision, context)
        }
        const probes = BsplineRevolution.prepareExtremaProbes(context.surface, context.vParameters, unobservedProjectionSource(surface))
        let uv = BsplineSurfaceExtrema.projectPointToSurfaceExtrema(
            context.surface, point, context.bounds, context.uParameters, context.vParameters, context, probes
        )?.uv
        if (!uv) {
            return null
        }

        let distance = Math.sqrt(BsplineRevolutionParameters.#squaredDistance(point, BsplineRevolution.evaluateParametricPosition(surface, uv)))
        if (distance <= precision) {
            return uv
        }

        // Point projection first attempts Newton surface projection, then checks the natural and current
        // isocurves unless the residual is already locally normal to a smooth surface.
        const uResolution = precision * 0.01
        const vResolution = BsplineSurfaceExtrema.resolveBsplineCurveResolution(curve, precision)
        const newton = BsplineSurfaceExtrema.refinePointToSurfaceFromSeed(surface, point, uv, [
            [-uResolution, Math.PI * 2 + uResolution],
            [curve.domain[0] - vResolution, curve.domain[1] + vResolution]
        ])
        if (newton) {
            const newtonDistance = Math.sqrt(BsplineRevolutionParameters.#squaredDistance(point, BsplineRevolution.evaluateParametricPosition(surface, newton)))
            if (newtonDistance < distance) {
                uv = newton
                distance = newtonDistance
            }
        }
        let locallyNormal = false
        if (distance < 10 * precision && !BsplineRevolutionParameters.#isRevolutionBasisC0(curve)) {
            const state = BsplineRevolution.evaluateOrderedDerivativeState(surface, uv, 1)
            const normal = Vector3.cross(state.tangentU, state.tangentV)
            const normalSquared = Vector3.dot(normal, normal)
            if (normalSquared > 1e-10) {
                const residual = point.map((value, index) => value - state.point[index])
                const normalProjection = Vector3.dot(residual, normal)
                locallyNormal = Vector3.dot(residual, residual) - (normalProjection * normalProjection) / normalSquared < 1e-14
            }
        }
        if (!locallyNormal) {
            const iso = RevolutionIsoProjection.refineRevolutionProjectionByIsoCurves(surface, point, uv, precision)
            if (Math.sqrt(iso.distance) < distance) {
                uv = iso.uv
            }
        }
        return uv
    }

    /**
     * Tries a second-order iteration from the previous UV, then searches for independent extrema if Newton fails.
     * @param {object} surface Support surface descriptor for this operation with `basisCurve`.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {number[]} seed Seed used by the operation.
     * @param {{ precision: number|undefined }} [options={}] Optional overrides for this operation.
     * @returns {{}|null} Value produced by the current operation.
     */
    static refineProjection(surface, point, seed, options = {}) {
        const precision = Number(options.precision) > 0 ? Number(options.precision) : 1e-7
        const uResolution = precision * 0.01
        const vResolution = BsplineSurfaceExtrema.resolveBsplineCurveResolution(surface.basisCurve, precision)
        const domain = surface.basisCurve.domain
        return (
            BsplineSurfaceExtrema.refinePointToSurfaceFromSeed(surface, point, seed, [
                [-uResolution, Math.PI * 2 + uResolution],
                [domain[0] - vResolution, domain[1] + vResolution]
            ]) ?? BsplineRevolutionParameters.projectOntoGeometry(surface, point, options)
        )
    }

    /**
     * Tests the interior-knot continuity used by B-spline curve continuity.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`, `knotVector`, `degree`.
     * @returns {boolean} Whether the input meets the revolution basis c0 condition.
     */
    static #isRevolutionBasisC0(curve) {
        const multiplicities = new Map()
        for (const knot of curve.knotVector ?? []) {
            multiplicities.set(knot, (multiplicities.get(knot) ?? 0) + 1)
        }
        return [...multiplicities].some(([knot, count]) => knot > curve.domain[0] && knot < curve.domain[1] && count >= curve.degree)
    }

    /**
     * Retains the point-independent extrema grid for one support and projection precision.
     * @param {object} surface Support surface descriptor for this operation with `zAxis`, `basisCurve`, `origin`.
     * @param {number} precision precision threshold in the current coordinate space.
     * @returns {{ surface: unknown, bounds: unknown[][], uParameters: number[], vParameters: number[], resolveExtremaLattice(unusedU: unknown, unusedV: unknown, build: unknown): unknown }} Revolution extrema context.
     */
    static #buildRevolutionExtremaContext(surface, precision) {
        const curve = surface.basisCurve
        const natural = curve.domain
        const endpoints = natural.map((parameter) => BsplineCurve.evaluateParametricPosition(curve, parameter))
        const closed = curve.periodic === true || BsplineRevolutionParameters.#squaredDistance(endpoints[0], endpoints[1]) <= 1e-14
        const extension = closed ? 0 : Math.min((natural[1] - natural[0]) / 20, BsplineSurfaceExtrema.resolveBsplineCurveResolution(curve, precision))
        const bounds = [
            [0, Math.PI * 2],
            [natural[0] - extension, natural[1] + extension]
        ]
        const singular = endpoints.some((position) => {
            const radial = position.map((value, axis) => value - surface.origin[axis])
            const height = radial.reduce((sum, value, axis) => sum + value * surface.zAxis[axis], 0)
            const perpendicular = radial.map((value, axis) => value - height * surface.zAxis[axis])
            return perpendicular.reduce((sum, value) => sum + value * value, 0) < 1e-14
        })
        const uParameters = BsplineSurfaceExtrema.buildExtremaAxisParameters([], 0, bounds[0], 32)
        const vParameters = BsplineSurfaceExtrema.buildExtremaAxisParameters(
            BsplineSurfaceExtrema.resolveExtremaAxisKnots(curve.knots, curve.knotVector, curve.degree, curve.periodic),
            curve.degree,
            bounds[1],
            singular ? 100 : 32
        )
        let lattice = null
        return {
            surface: {
                ...surface,
                uPeriodic: true,
                uDomain: [0, Math.PI * 2],
                vPeriodic: curve.periodic === true,
                vDomain: natural
            },
            bounds,
            uParameters,
            vParameters,
            /**
             * Reuses point-to-surface extrema search's adaptor lattice throughout the projected-curve walk.
             * @param {unknown} unusedU Unused u used by the operation.
             * @param {unknown} unusedV Unused v used by the operation.
             * @param {() => unknown} build Build used by the operation.
             * @returns {unknown} Value produced by the current extrema lattice.
             */
            resolveExtremaLattice(unusedU, unusedV, build) {
                return (lattice ??= build())
            }
        }
    }

    /**
     * Computes squared 3D distance with its accumulation order.
     * @param {number[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squaredDistance(first, second) {
        const delta = first.map((value, axis) => value - second[axis])
        return delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]
    }
}

/**
 * Applies point-to-surface projection after extrusion extrema.
 * Newton surface projection's successful status does not replace the extremum unless its
 * recomputed distance is strictly smaller. Isocurve projection uses the same tie rule.
 * @param {object} surface Transferred conic or B-spline extrusion.
 * @param {number[]} point Target point in working units.
 * @param {number} precision pcurve construction's working projection precision.
 * @returns {{uv: number[], distance: number}|null} Representative, or unsupported analytic geometry.
 */
export function projectPointOnAnalyticExtrusion(surface, point, precision) {
    // Begin curve projection at the linear tolerance.
    precision = Number.isFinite(precision) && precision > 0 ? precision : 1e-7
    const spline = surface?.basisCurve?.type === 'bspline_curve'
    const extremum = spline
        ? BsplineSurfaceExtrema.projectPointToLinearExtrusionExtrema(surface, point, { precision })
        : ExtrusionIsoProjection.projectExtremum(surface, point)
    if (!extremum) {
        return null
    }
    let uv = extremum.uv
    let distance = pointDistance(point, ExtrusionIsoProjection.evaluateProjectionPoint(surface, uv))
    if (distance > precision) {
        const refined = BsplineSurfaceExtrema.refinePointToLinearExtrusionFromSeed(surface, point, uv, { precision })
        if (refined) {
            const refinedDistance = pointDistance(point, ExtrusionIsoProjection.evaluateProjectionPoint(surface, refined))
            if (refinedDistance < distance) {
                uv = refined
                distance = refinedDistance
            }
        }
        let local = false
        if (distance < 10 * precision && (!spline || hasContinuousFirstDerivative(surface.basisCurve))) {
            const basisState = spline ? evaluateBsplineExtrusionAdaptorDerivativeState(surface, uv, 1) : null
            const [basisPoint, tangent] = basisState
                ? [basisState.point, basisState.tangentU]
                : evaluateEllipseDerivatives(surface.basisCurve, uv[0])
            const direction = surface.extrusionVector
            const normal = [
                tangent[1] * direction[2] - tangent[2] * direction[1],
                tangent[2] * direction[0] - tangent[0] * direction[2],
                tangent[0] * direction[1] - tangent[1] * direction[0]
            ]
            const residual = point.map(
                (value, axis) => value - (basisState ? basisPoint[axis] : basisPoint[axis] + uv[1] * direction[axis])
            )
            const squared = normal[0] * normal[0] + normal[1] * normal[1] + normal[2] * normal[2]
            const dot = residual[0] * normal[0] + residual[1] * normal[1] + residual[2] * normal[2]
            // Point projection's possible-local test uses this squared normal
            // gate and linear tolerance, independently of projection precision.
            if (squared > 1e-10) {
                const tangentDistance =
                    residual[0] * residual[0] + residual[1] * residual[1] + residual[2] * residual[2] - (dot * dot) / squared
                local = tangentDistance < 1e-7 * 1e-7
            }
        }
        if (!local) {
            const iso = ExtrusionIsoProjection.refineFromIsoCurves(surface, point, uv, precision)
            if (iso.distance < distance) {
                uv = iso.uv
                distance = iso.distance
            }
        }
    }
    return { uv, distance }
}

/**
 * Computes 3D distance without changing its sum-of-squares order.
 * @param {number[]} first First sequence in the calculation.
 * @param {number[]} second Second sequence in the calculation.
 * @returns {number} Euclidean distance between the two XYZ points.
 */
function pointDistance(first, second) {
    const x = first[0] - second[0],
        y = first[1] - second[1],
        z = first[2] - second[2]
    return Math.sqrt(x * x + y * y + z * z)
}

/**
 * B-spline curve continuity uses the largest interior knot multiplicity.
 * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`, `knotVector`, `degree`.
 * @returns {boolean} Whether the input meets the continuous first derivative condition.
 */
function hasContinuousFirstDerivative(curve) {
    const [first, last] = curve.domain
    let previous = NaN
    let multiplicity = 0
    for (const knot of curve.knotVector) {
        multiplicity = knot === previous ? multiplicity + 1 : 1
        previous = knot
        if (knot > first && knot < last && multiplicity >= curve.degree) {
            return false
        }
    }
    return true
}
