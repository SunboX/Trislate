import { EllipseExtrema } from '../conics/ellipse-extrema.mjs'
import { BsplineCurve } from '../../bspline/curves/curve-and-descriptors.mjs'
import { StepEdgeParameters } from '../../../transfer/edge-parameter.mjs'
import { CircularCurveParameters } from '../../../curves/circular-point-parameter.mjs'
import { evaluateBsplineExtrusionAdaptorPoint } from '../../bspline/adaptors/extrusion-adaptor.mjs'
import { evaluateEllipsePosition } from '../conics/ellipse-derivatives.mjs'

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
        const u =
            curve.type === 'ellipse'
                ? EllipseExtrema.resolveEllipseClosestParameter(curve, projected)
                : CircularCurveParameters.projectPointParameter(curve, projected)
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
        const u =
            ExtrusionIsoProjection.#computedPointDistance(first, point) <= 1e-7
                ? 0
                : basis.type === 'ellipse'
                  ? EllipseExtrema.resolveEllipseClosestParameter(curve, point)
                  : CircularCurveParameters.projectPointParameter(curve, point)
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
