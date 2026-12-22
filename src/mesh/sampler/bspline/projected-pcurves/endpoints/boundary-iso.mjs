import { BsplineCurve } from '../../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineIsoProjection } from '../../../../../brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import { PcurveCache } from '../cache/pcurve.mjs'
import { resolveBsplineBoundaryIso } from '../../../../../brep/surfaces/bspline/domain/boundary-isos.mjs'
import { StepMeshingScope } from '../../../../../brep/transfer/private-step-meshing-scope.mjs'

/** Resolves boundary isocurve endpoints and their projections. */
export class BsplineBoundaryIso {
    // Each private STEP working net has a distinct lifetime, including scaled copies.
    static #workingBoundaries = new WeakMap()

    /**
     * Finds projected endpoints that lie on surface boundary isolines.
     *
     * The endpoint flags survive even when an interior source point rejects the complete iso curve.
     * The general projection walk reuses those coordinates before interpolating interior samples.
     * Inputs are in working units, where linear tolerance is 1e-7.
     *
     * @param {object} curve Working B-spline curve.
     * @param {object} surface Working B-spline surface.
     * @param {boolean} [trace] Whether to preserve each diagnostic extrema call.
     * @returns {(number[]|null)[]} Selected source-first and source-last boundary coordinates.
     */
    static resolveIsoEndpoints(curve, surface, trace = PcurveCache.isProjectionTracing()) {
        return BsplineBoundaryIso.resolveIsoState(curve, surface, curve.domain, trace).endpoints
    }

    /**
     * Shares an ordered boundary search between both projection branches. Interior samples
     * can rule out the full isoline without invalidating the endpoint coordinates.
     * @param {object} curve Converted source spline.
     * @param {object} surface Converted support.
     * @param {number[]} [parameters=curve.domain] First and last stations.
     * @param {boolean} [trace] Whether to preserve each diagnostic extrema call.
     * @param {function|null} [observe=null] Diagnostics for candidate ordering.
     * @returns {{endpoints: (number[]|null)[], candidate: object|null}} Endpoint observations.
     */
    static resolveIsoState(
        curve,
        surface,
        parameters = curve.domain,
        trace = PcurveCache.isProjectionTracing(),
        observe = null
    ) {
        const precision = 1e-7
        const squarePrecision = precision * precision
        const points = parameters.map((parameter) => BsplineCurve.evaluateParametricPosition(curve, parameter))
        const owner = !trace && !observe ? StepMeshingScope.surfacePolynomialState(surface) : null
        const nearest = [null, null]
        const nearestDistances = [4 * squarePrecision, 4 * squarePrecision]
        let pair = null
        let pairDistance = 4 * squarePrecision
        for (const [fixedAxis, domain] of [[0, surface.uDomain], [1, surface.vDomain]]) {
            const variableAxis = 1 - fixedAxis
            for (const fixedValue of domain) {
                const projections = BsplineBoundaryIso.#resolveIsoEndpointProjections(surface, points, fixedAxis, fixedValue, trace, owner)
                if (!projections) {
                    continue
                }
                if (projections.every(Boolean) && Math.abs(projections[0].uv[variableAxis] - projections[1].uv[variableAxis]) < 1e-9) {
                    continue
                }
                projections.forEach((projection, endpoint) => {
                    if (projection && (!nearest[endpoint] || projection.distance < nearestDistances[endpoint])) {
                        nearest[endpoint] = projection.uv
                        nearestDistances[endpoint] = projection.distance
                    }
                })
                if (projections.every(Boolean)) {
                    const distance = projections[0].distance + projections[1].distance
                    observe?.({ fixedAxis, fixedValue }, distance, projections)
                    if (distance < pairDistance) {
                        pairDistance = distance
                        pair = { fixedAxis, fixedValue, firstProjection: projections[0], lastProjection: projections[1] }
                    }
                }
            }
        }
        return { endpoints: pair ? [pair.firstProjection.uv, pair.lastProjection.uv] : nearest, candidate: pair }
    }

    /**
     * Evaluates a boundary at constant U or V. The three direct samples depend only on
     * the extracted poles and interval. The cache excludes span history and results
     * that depend on a particular target point.
     * @param {object} surface Working B-spline support.
     * @param {0|1} fixedAxis Constant iso axis.
     * @param {number} fixedValue Constant boundary coordinate.
     * @param {number[]} domain Natural interval of the variable axis.
     * @param {boolean} trace Whether to run the full diagnostic projection without box rejection.
     * @param {object|null} owner Private per-net state, or null for observed or foreign geometry.
     * @returns {{iso: object, boundary: {min: number[], max: number[]}|null, boundaryPoints: number[][], middlePoint: number[]}|null}
     *     Read-only boundary geometry and its direct samples, or null if extraction failed.
     */
    static #resolveBoundary(surface, fixedAxis, fixedValue, domain, trace, owner) {
        const side = (fixedAxis === 0 ? surface.uDomain : surface.vDomain).indexOf(fixedValue)
        const index = fixedAxis * 2 + side
        let entries = owner && BsplineBoundaryIso.#workingBoundaries.get(owner)
        if (side >= 0 && entries?.[index]) {
            return entries[index]
        }
        const boundary = side >= 0 && !trace ? resolveBsplineBoundaryIso(surface, fixedAxis, side) : null
        const iso = boundary?.isoCurve ?? BsplineIsoProjection.resolveIsoCurvePoles(surface, fixedAxis, fixedValue)
        if (!iso) {
            return null
        }
        const curve = { type: 'bspline_curve', ...iso, controlPoints: iso.poles, domain }
        const boundaryPoints = domain.map((value) => BsplineCurve.evaluateParametricPosition(curve, value))
        const middlePoint = BsplineCurve.evaluateParametricPosition(curve, (domain[0] + domain[1]) * 0.5)
        const record = { iso, boundary, boundaryPoints, middlePoint }
        if (owner && boundary) {
            if (!entries) {
                entries = new Array(4)
                BsplineBoundaryIso.#workingBoundaries.set(owner, entries)
            }
            entries[index] = record
        }
        return record
    }

    /**
     * Tests exact endpoint matches before projecting onto one boundary isoline.
     * The solver evaluates the extracted 3D curve directly and uses either exact endpoint only once.
     * A coincident endpoint therefore keeps its interval parameter even when extrema would return
     * a nearby representable value. Squared distances remain available for candidate ordering.
     * @param {object} surface Working B-spline support.
     * @param {number[][]} points Source-first and source-last working points.
     * @param {0|1} fixedAxis Constant iso axis.
     * @param {number} fixedValue Constant boundary coordinate.
     * @param {boolean} trace Whether to preserve each diagnostic extrema call.
     * @param {object|null} owner Private per-net state, or null for observed or foreign geometry.
     * @returns {({uv: number[], distance: number, endpoint?: boolean}|null)[]|null} Endpoint results, or a degenerate iso.
     */
    static #resolveIsoEndpointProjections(surface, points, fixedAxis, fixedValue, trace, owner) {
        const precision = 1e-7
        const squarePrecision = precision * precision
        const variableAxis = 1 - fixedAxis
        const domain = variableAxis === 0 ? surface.uDomain : surface.vDomain
        const record = BsplineBoundaryIso.#resolveBoundary(surface, fixedAxis, fixedValue, domain, trace, owner)
        if (!record) {
            return null
        }
        const { iso, boundary, boundaryPoints, middlePoint } = record
        if (BsplineBoundaryIso.#squareDistance(boundaryPoints[0], boundaryPoints[1]) <= squarePrecision &&
            BsplineBoundaryIso.#squareDistance(boundaryPoints[0], middlePoint) <= squarePrecision) {
            return null
        }
        const usedBoundaryEndpoints = [false, false]
        return points.map((point) => {
            for (let endpoint = 0; endpoint < 2; endpoint += 1) {
                const distance = BsplineBoundaryIso.#squareDistance(point, boundaryPoints[endpoint])
                if (distance <= squarePrecision && !usedBoundaryEndpoints[endpoint]) {
                    usedBoundaryEndpoints[endpoint] = true
                    const value = domain[endpoint]
                    return { uv: fixedAxis === 0 ? [fixedValue, value] : [value, fixedValue], distance, endpoint: true }
                }
            }
            // Check exact endpoint matches before rejecting points outside the bounding box.
            // Each endpoint may match only once. The expanded pole hull encloses the box.
            if (boundary && point.some((value, axis) => value < boundary.min[axis] || value > boundary.max[axis])) {
                return null
            }
            const projection = BsplineIsoProjection.projectPointToIsoLine(surface, point, fixedAxis, fixedValue, { precision, preparedIso: trace ? null : iso })
            // Extend the projection search by the parameter resolution, then accept only
            // values inside the original interval. Clipping the search changes its roots.
            const parameter = projection.uv[variableAxis]
            const distance = Math.sqrt(projection.distance)
            return distance <= precision && parameter >= domain[0] && parameter <= domain[1]
                ? { ...projection, distance: distance * distance }
                : null
        })
    }

    /**
     * Measures squared point separation in operation order.
     * @param {number[]} first First point.
     * @param {number[]} second Second point.
     * @returns {number} Squared Euclidean distance.
     * @private
     */
    static #squareDistance(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return x * x + y * y + z * z
    }
}
