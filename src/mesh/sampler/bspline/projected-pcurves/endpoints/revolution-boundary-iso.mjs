import { CircularCurveParameters } from '../../../../../brep/curves/circular-point-parameter.mjs'
import { StepEdgeParameters } from '../../../../../brep/transfer/edge-parameter.mjs'
import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { LineRevolutionGeometry } from '../../../../../brep/surfaces/analytic/adaptors/line-revolution-parameters.mjs'
import { Vector3 } from '../../../../../brep/placement/vector3-utils.mjs'

/** Resolves exact endpoint UVs on revolution boundary isocurves. */
export class RevolutionBoundaryIso {
    static #SQUARE_COINCIDENCE_TOLERANCE = 1e-14

    /**
     * Tests endpoints against the natural boundaries of a surface of revolution.
     * Constant U rotates the meridian, and constant V traces a circle through a meridian point.
     * An endpoint can match even when the rest of the trim leaves the boundary.
     * @param {object} surface Working B-spline-meridian revolution.
     * @param {number[][]} points First and last evaluated trim points in working units.
     * @returns {(number[]|null)[]} Accepted boundary endpoint coordinates.
     */
    static resolveRevolutionBoundaryIsoEndpointUvs(surface, points) {
        if (surface?.basisCurve?.type !== 'bspline_curve') {
            return [null, null]
        }
        const nearest = [null, null]
        const distances = [4 * RevolutionBoundaryIso.#SQUARE_COINCIDENCE_TOLERANCE, 4 * RevolutionBoundaryIso.#SQUARE_COINCIDENCE_TOLERANCE]
        let pair = null
        let pairDistance = 4 * RevolutionBoundaryIso.#SQUARE_COINCIDENCE_TOLERANCE
        const candidates = [0, TAU].map((value) => ({
            axis: 0,
            value,
            curve: {
                ...surface.basisCurve,
                controlPoints: LineRevolutionGeometry.rotateRevolutionMeridian(surface, surface.basisCurve.controlPoints, value)
            },
            domain: surface.basisCurve.domain
        }))
        for (const value of surface.basisCurve.domain) {
            const circle = RevolutionBoundaryIso.#buildRevolutionParallel(surface, value)
            if (circle) {
                candidates.push({ axis: 1, value, curve: circle, domain: [0, TAU] })
            }
        }
        for (const candidate of candidates) {
            const boundary = candidate.domain.map((parameter) => RevolutionBoundaryIso.#evaluate(candidate.curve, parameter))
            const middle = RevolutionBoundaryIso.#evaluate(candidate.curve, (candidate.domain[0] + candidate.domain[1]) / 2)
            if (RevolutionBoundaryIso.#squareDistance(boundary[0], boundary[1]) <= RevolutionBoundaryIso.#SQUARE_COINCIDENCE_TOLERANCE && RevolutionBoundaryIso.#squareDistance(boundary[0], middle) <= RevolutionBoundaryIso.#SQUARE_COINCIDENCE_TOLERANCE) {
                continue
            }
            const occupied = [false, false]
            const projections = points.map((point) => {
                for (const [index, endpoint] of boundary.entries()) {
                    const distance = RevolutionBoundaryIso.#squareDistance(point, endpoint)
                    if (distance <= RevolutionBoundaryIso.#SQUARE_COINCIDENCE_TOLERANCE && !occupied[index]) {
                        occupied[index] = true
                        return { parameter: candidate.domain[index], distance }
                    }
                }
                const projection =
                    candidate.curve.type === 'bspline_curve'
                        ? StepEdgeParameters.projectGeometricBsplineCurve(candidate.curve, point, { lengthUnitScale: 1, modelPrecision: 1e-7 })
                        : null
                const parameter =
                    candidate.curve.type === 'circle'
                        ? CircularCurveParameters.projectPointParameterInRange(candidate.curve, point, ...candidate.domain)
                        : (projection?.parameter ?? null)
                if (parameter === null || parameter < candidate.domain[0] || parameter > candidate.domain[1]) {
                    return null
                }
                const distance = projection?.distance ?? Math.sqrt(RevolutionBoundaryIso.#squareDistance(point, RevolutionBoundaryIso.#evaluate(candidate.curve, parameter)))
                return distance <= 1e-7 ? { parameter, distance: distance * distance } : null
            })
            if (projections.every(Boolean) && Math.abs(projections[0].parameter - projections[1].parameter) < 1e-9) {
                continue
            }
            const uvs = projections.map((projection) =>
                projection ? (candidate.axis === 0 ? [candidate.value, projection.parameter] : [projection.parameter, candidate.value]) : null
            )
            projections.forEach((projection, index) => {
                if (projection && (!nearest[index] || projection.distance < distances[index])) {
                    nearest[index] = uvs[index]
                    distances[index] = projection.distance
                }
            })
            if (projections.every(Boolean)) {
                const distance = projections[0].distance + projections[1].distance
                if (distance < pairDistance) {
                    pairDistance = distance
                    pair = uvs
                }
            }
        }
        return pair ?? nearest
    }

    /**
     * Constructs the constant-V circle, retaining both direction normalizations.
     * @param {object} surface Support surface descriptor for this operation with `zAxis`, `origin`, `basisCurve`.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {{ type: string, origin: unknown, radius: number, xAxis: unknown, yAxis: unknown, zAxis: unknown }|null} Revolution parallel, or null when unavailable.
     */
    static #buildRevolutionParallel(surface, parameter) {
        const point = BsplineCurve.evaluateParametricPosition(surface.basisCurve, parameter)
        const delta = point.map((value, axis) => value - surface.origin[axis])
        const axial = Vector3.dot(delta, surface.zAxis)
        const origin = surface.origin.map((value, axis) => axial * surface.zAxis[axis] + value)
        const radial = point.map((value, axis) => value - origin[axis])
        const perpendicular = Vector3.cross(delta, surface.zAxis)
        const radius = Math.sqrt(Vector3.dot(perpendicular, perpendicular))
        if (!(radius > 2.2250738585072014e-308)) {
            return null
        }
        const direction = RevolutionBoundaryIso.#normalize(RevolutionBoundaryIso.#normalize(radial))
        const xAxis = RevolutionBoundaryIso.#normalize(Vector3.cross(Vector3.cross(surface.zAxis, direction), surface.zAxis))
        const yAxis = RevolutionBoundaryIso.#normalize(Vector3.cross(surface.zAxis, xAxis))
        return { type: 'circle', origin, radius, xAxis, yAxis, zAxis: surface.zAxis }
    }

    /**
     * Evaluates the actual natural boundary curve, without surface projection.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number[]} Value.
     */
    static #evaluate(curve, parameter) {
        return curve.type === 'circle' ? AnalyticGeometry.evaluateCirclePoint(curve, parameter) : BsplineCurve.evaluateParametricPosition(curve, parameter)
    }

    /**
     * Normalizes a direction while retaining exactly unit coordinates.
     * @param {number[]} vector Direction or displacement components used by the computation.
     * @returns {number[]} Value produced by the current operation.
     */
    static #normalize(vector) {
        const square = Vector3.dot(vector, vector)
        return square === 1 ? vector : vector.map((value) => value / Math.sqrt(square))
    }

    /**
     * Computes the squared distance between two points.
     * @param {number[]} a First sequence in the calculation.
     * @param {number[]} b Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squareDistance(a, b) {
        const delta = a.map((value, axis) => value - b[axis])
        return Vector3.dot(delta, delta)
    }
}

const TAU = Math.PI * 2
