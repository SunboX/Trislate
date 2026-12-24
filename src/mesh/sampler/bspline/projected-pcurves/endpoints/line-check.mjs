import { BsplineCurve } from '../../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineIsoProjection } from '../../../../../brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import { PcurveCache } from '../cache/pcurve.mjs'
import { resolveBsplineBoundaryIso, isBsplineSurfaceC0 } from '../../../../../brep/surfaces/bspline/surface-domain.mjs'
import { StepMeshingScope } from '../../../../../brep/transfer/step-meshing-scope.mjs'
import { CircularCurveParameters } from '../../../../../brep/curves/curve-projection.mjs'
import { StepEdgeParameters } from '../../../../../brep/transfer/edge-parameter.mjs'
import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { LineRevolutionGeometry } from '../../../../../brep/surfaces/analytic/adaptors/revolution-parameters.mjs'
import { Vector3 } from '../../../../../brep/placement/vector3-utils.mjs'
import { ProjectionGeometry, AnalyticCurveEvaluation, SurfaceDerivatives } from '../derivative-state.mjs'
import { BsplinePcurveWalk } from '../projection-walk.mjs'
import { CachedSurfaceEvaluation } from '../../../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { BsplineProjectionResolution } from '../../../../../brep/surfaces/bspline/projection/surface-projection-resolution.mjs'
import { WorkingPoint } from '../../../geometry/working-point.mjs'
import { resolveOrderedWorkingBsplineSurface } from '../../../../../brep/surfaces/bspline/adaptors/surface-adaptor.mjs'
import { LengthUnitUtils } from '../../../../settings/length-unit-utils.mjs'
import { Trigonometry } from '../../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { ProjectionCurveSamples } from '../extrusion-projection.mjs'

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
            const box = candidate.curve.type === 'bspline_curve' ? RevolutionBoundaryIso.#buildPoleBox(candidate.curve) : null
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
                // The curve stays inside the box of its poles, so a point outside the enlarged box misses it by more than the
                // tolerance below. Most trim ends lie inside the face, and the search for their closest point is expensive.
                if (box && point.some((value, axis) => value < box.min[axis] || value > box.max[axis])) {
                    return null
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
     * Encloses a meridian by its poles. The box is enlarged by twice the coincidence tolerance and by the rounding of its
     * coordinates, so a point outside it is farther than the coincidence tolerance from the curve.
     * @param {{controlPoints: number[][], weights?: number[]|null}} curve Rotated meridian in working units.
     * @returns {{min: number[], max: number[]}|null} Box, or null when the poles do not enclose the curve.
     */
    static #buildPoleBox(curve) {
        if (curve.weights?.some((weight) => !(weight > 0 && weight < Infinity))) {
            return null
        }
        const min = [Infinity, Infinity, Infinity]
        const max = [-Infinity, -Infinity, -Infinity]
        for (const pole of curve.controlPoints) {
            for (let axis = 0; axis < 3; axis += 1) {
                min[axis] = Math.min(min[axis], pole[axis])
                max[axis] = Math.max(max[axis], pole[axis])
            }
        }
        for (let axis = 0; axis < 3; axis += 1) {
            const gap = 2e-7 + 1e-12 * Math.max(Math.abs(min[axis]), Math.abs(max[axis]))
            min[axis] -= gap
            max[axis] += gap
        }
        return { min, max }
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

/**
 * Corrects seam discontinuities of the four endpoint probes on a surface of revolution.
 *
 * The rotation always closes U. A periodic meridian also closes V, for example the complete circle
 * that a bent wire sweeps. V is corrected last, and its result alone decides whether the stored
 * projections have to be computed again.
 *
 * @param {number[][]} probes Four projected UV probes in source-parameter order, corrected in place.
 * @param {object} basisCurve Meridian of the revolution.
 * @param {(number[]|null)[]} [seeds=[]] Cached UV of the first and the last probe.
 * @returns {boolean} Whether the last corrected axis contained a periodic jump.
 */
export function unwrapRevolutionEndpointProbes(probes, basisCurve, seeds = []) {
    const savedIndex = seeds?.[1] ? 3 : seeds?.[0] ? 0 : -1
    const saved = savedIndex < 0 ? [0, 0] : seeds[savedIndex === 3 ? 1 : 0]
    const recompute = BsplinePcurveWalk.unwrapEndpointProbes(probes, 0, Math.PI * 2, savedIndex, saved[0])
    const period = ProjectionGeometry.resolveMeridianPeriod(basisCurve)
    return period === null ? recompute : BsplinePcurveWalk.unwrapEndpointProbes(probes, 1, period, savedIndex, saved[1])
}

/**
 * Shared options for evaluating unclamped first derivatives on regular B-spline surfaces.
 * @type {Readonly<{clampUv: boolean, derivativeOrder: 1}>}
 */
const UNCLAMPED_D1_OPTIONS = Object.freeze({ clampUv: false, derivativeOrder: 1 })

/**
 * Shared options for evaluating unclamped surface points when a normal is singular.
 * @type {Readonly<{clampUv: boolean, derivativeOrder: 0}>}
 */
const UNCLAMPED_D0_OPTIONS = Object.freeze({ clampUv: false, derivativeOrder: 0 })

/**
 * Tests an endpoint chord on a B-spline surface in working units. On C1 supports,
 * compute first derivatives and normalize the surface normal before measuring the
 * distance to its line. For a singular normal, restart with point distances.
 * This fallback also handles C0 surfaces and excludes the last lattice point.
 * @param {object} surface Read-only B-spline support in document units.
 * @param {number[]} startUv Stored first endpoint parameters.
 * @param {number[]} endUv Stored last endpoint parameters.
 * @param {{parameter:number, point:number[]}[]} samples Evaluated increasing 3D curve lattice.
 * @param {{lengthUnitScale?:number, modelPrecision?:number}} [settings={}] Working scale and projection precision.
 * @returns {{accepted:boolean, isRegular:boolean, maximumNormalLineDistance:number, maximumPointDeviation:number}}
 *     Decision and visited-point diagnostics in document units.
 */
export function checkBsplineEndpointLineSamples(surface, startUv, endUv, samples, settings = {}) {
    const rejected = { accepted: false, isRegular: false, maximumNormalLineDistance: Infinity, maximumPointDeviation: Infinity }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
    let working = resolveOrderedWorkingBsplineSurface(surface, scale)
    // The surface constructor records global rationality for each axis.
    // A weight array alone does not make the support rational.
    if (working.weights && !BsplineProjectionResolution.isSurfaceAxisRational(working, 0) && !BsplineProjectionResolution.isSurfaceAxisRational(working, 1)) {
        working = { ...working, weights: null }
    }
    const lattice =
        scale === 1
            ? samples
            : samples.map((sample) => ({
                  parameter: sample.parameter,
                  point: WorkingPoint.read(sample.point, scale) ?? sample.point.map((value) => value * scale)
              }))
    const first = lattice[0].parameter,
        span = lattice.at(-1).parameter - first
    const du = (endUv[0] - startUv[0]) / span,
        dv = (endUv[1] - startUv[1]) / span
    let tolerance = (Number(settings?.modelPrecision) || 1e-7) * scale
    if (tolerance * tolerance > 1) {
        tolerance = 1e-7
    }
    let toleranceSquared = Math.max(tolerance * tolerance, 1e-14)
    let isRegular = !isBsplineSurfaceC0(working)
    let maximumNormalLineDistance = 0,
        maximumPointDeviation = 0
    // One UV pair per call: the local evaluator reads both coordinates before returning and never retains the array.
    const uv = [0, 0]
    if (isRegular) {
        for (const sample of lattice) {
            const t = sample.parameter - first
            uv[0] = startUv[0] + du * t
            uv[1] = startUv[1] + dv * t
            const state = CachedSurfaceEvaluation.evaluateLocalDerivativeState(working, uv, UNCLAMPED_D1_OPTIONS)
            if (!state) {
                return rejected
            }
            const point = state.point,
                a = state.tangentU,
                b = state.tangentV
            const ox = sample.point[0] - point[0],
                oy = sample.point[1] - point[1],
                oz = sample.point[2] - point[2]
            maximumPointDeviation = Math.max(maximumPointDeviation, Math.sqrt(ox * ox + oy * oy + oz * oz) / scale)
            const nx = a[1] * b[2] - a[2] * b[1],
                ny = a[2] * b[0] - a[0] * b[2],
                nz = a[0] * b[1] - a[1] * b[0]
            const squared = nx * nx + ny * ny + nz * nz
            if (squared < 1e-14) {
                isRegular = false
                break
            }
            const length = Math.sqrt(squared),
                dx = nx / length,
                dy = ny / length,
                dz = nz / length
            const cx = oy * dz - oz * dy,
                cy = oz * dx - ox * dz,
                cz = ox * dy - oy * dx
            const distance = Math.sqrt(cx * cx + cy * cy + cz * cz)
            maximumNormalLineDistance = Math.max(maximumNormalLineDistance, distance / scale)
            if (distance > tolerance) {
                return { accepted: false, isRegular, maximumNormalLineDistance, maximumPointDeviation }
            }
        }
    }
    if (!isRegular) {
        let firstDistance = 0
        for (let index = 0; index < lattice.length - 1; index++) {
            const sample = lattice[index],
                t = sample.parameter - first
            // The first point evaluation uses the stored endpoint directly, including signed zeros.
            if (index !== 0) {
                uv[0] = startUv[0] + du * t
                uv[1] = startUv[1] + dv * t
            }
            const state = CachedSurfaceEvaluation.evaluateLocalDerivativeState(working, index === 0 ? startUv : uv, UNCLAMPED_D0_OPTIONS)
            if (!state) {
                return rejected
            }
            const point = state.point
            const ox = sample.point[0] - point[0],
                oy = sample.point[1] - point[1],
                oz = sample.point[2] - point[2]
            const squared = ox * ox + oy * oy + oz * oz
            maximumPointDeviation = Math.max(maximumPointDeviation, Math.sqrt(squared) / scale)
            if (index === 0) {
                firstDistance = squared
                toleranceSquared = Math.max(toleranceSquared, toleranceSquared * 2 * firstDistance)
            } else if (Math.abs(firstDistance - squared) > toleranceSquared) {
                return { accepted: false, isRegular, maximumNormalLineDistance, maximumPointDeviation }
            }
        }
    }
    return { accepted: true, isRegular, maximumNormalLineDistance, maximumPointDeviation }
}

/**
 * Tests an endpoint chord in the analytic parameter frame and working units.
 * Check the squared length of the cross product of the surface partials before
 * normalizing it to measure the distance to the normal line. A singular normal
 * restarts the test using squared point distances and excludes the final sample.
 * @param {object} surface Analytic support in document coordinates.
 * @param {number[]} startUv First projected endpoint.
 * @param {number[]} endUv Last projected endpoint.
 * @param {{parameter:number, point:number[]}[]} samples Source lattice in increasing parameter order.
 * @param {{lengthUnitScale?:number, modelPrecision?:number, slantParameters?:boolean}} [settings={}]
 *     Working units and precision. Cone callers can supply their retained slant parameters directly.
 * @returns {{accepted:boolean, isRegular:boolean, maximumNormalLineDistance:number, maximumPointDeviation:number}}
 *     Decision and diagnostic distances in document units.
 */
export function checkAnalyticEndpointLineSamples(surface, startUv, endUv, samples, settings = {}) {
    const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
    const working =
        scale === 1
            ? surface
            : {
                  ...surface,
                  origin: surface.origin.map((v) => v * scale),
                  radius: surface.radius * scale,
                  majorRadius: surface.majorRadius * scale,
                  minorRadius: surface.minorRadius * scale
              }
    let scaleU = 1,
        scaleV = 1
    if (surface.type === 'plane') {
        scaleU = scaleV = scale
    } else if (surface.type === 'cylinder') {
        scaleV = scale
    } else if (surface.type === 'cone') {
        scaleV = settings.slantParameters ? scale : scale / Trigonometry.cos(surface.semiAngle)
    }
    const u0 = startUv[0] * scaleU,
        v0 = startUv[1] * scaleV
    const first = samples[0].parameter,
        span = samples.at(-1).parameter - first
    const du = (endUv[0] * scaleU - u0) / span,
        dv = (endUv[1] * scaleV - v0) / span
    // The lower bound applies only to the squared-distance fallback.
    // Its normal-line check keeps the requested tolerance even below linear tolerance.
    let tolerance = (Number(settings?.modelPrecision) || 1e-7) * scale
    if (tolerance * tolerance > 1) {
        tolerance = 1e-7
    }
    let toleranceSquared = Math.max(tolerance * tolerance, 1e-14)
    const state = AnalyticCurveEvaluation.createWorkspace()
    let maximumNormalLineDistance = 0,
        maximumPointDeviation = 0,
        isRegular = true
    for (const sample of samples) {
        const t = sample.parameter - first
        AnalyticCurveEvaluation.d1(working, u0 + du * t, v0 + dv * t, state)
        const a = state.firstU,
            b = state.firstV
        const nx = a[1] * b[2] - a[2] * b[1],
            ny = a[2] * b[0] - a[0] * b[2],
            nz = a[0] * b[1] - a[1] * b[0]
        const squared = nx * nx + ny * ny + nz * nz
        const ox = sample.point[0] * scale - state.point[0],
            oy = sample.point[1] * scale - state.point[1],
            oz = sample.point[2] * scale - state.point[2]
        maximumPointDeviation = Math.max(maximumPointDeviation, Math.sqrt(ox * ox + oy * oy + oz * oz) / scale)
        if (squared < 1e-14) {
            isRegular = false
            break
        }
        const length = Math.sqrt(squared)
        const dx = nx / length,
            dy = ny / length,
            dz = nz / length
        const cx = oy * dz - oz * dy,
            cy = oz * dx - ox * dz,
            cz = ox * dy - oy * dx
        const distance = Math.sqrt(cx * cx + cy * cy + cz * cz)
        maximumNormalLineDistance = Math.max(maximumNormalLineDistance, distance / scale)
        if (distance > tolerance) {
            return { accepted: false, isRegular, maximumNormalLineDistance, maximumPointDeviation }
        }
    }
    if (!isRegular) {
        let firstDistance = 0
        for (let index = 0; index < samples.length - 1; index++) {
            const sample = samples[index],
                t = sample.parameter - first
            AnalyticCurveEvaluation.d0(working, u0 + du * t, v0 + dv * t, state)
            const ox = sample.point[0] * scale - state.point[0],
                oy = sample.point[1] * scale - state.point[1],
                oz = sample.point[2] * scale - state.point[2]
            const squared = ox * ox + oy * oy + oz * oz
            maximumPointDeviation = Math.max(maximumPointDeviation, Math.sqrt(squared) / scale)
            if (index === 0) {
                firstDistance = squared
                toleranceSquared = Math.max(toleranceSquared, toleranceSquared * 2 * firstDistance)
            } else if (Math.abs(firstDistance - squared) > toleranceSquared) {
                return { accepted: false, isRegular, maximumNormalLineDistance, maximumPointDeviation }
            }
        }
    }
    return { accepted: true, isRegular, maximumNormalLineDistance, maximumPointDeviation }
}

/**
 * Tests whether the straight UV chord between two endpoints represents the source curve.
 *
 * C1 surfaces use distance to the surface normal line. C0 surfaces, or surfaces with a singular
 * normal encountered during that check, instead require a constant squared separation from the
 * source curve. Both checks use projection precision, independently of meshing deflection.
 *
 * @param {object} curve Source B-spline curve.
 * @param {object} surface Hosting surface.
 * @param {number[]} startUv First projected endpoint.
 * @param {number[]} endUv Last projected endpoint.
 * @param {number} firstParameter First source parameter.
 * @param {number} lastParameter Last source parameter.
 * @param {{modelPrecision?: number, lengthUnitScale?: number}} [settings={}] Projection settings.
 * @param {{parameter: number, point: number[]}[]|null} [workingSamples=null] On a B-spline support with increasing
 * parameters, the 3D curve lattice that {@link ProjectionCurveSamples.sampleBoundary} produces for `curve` after its poles
 * are scaled into working units. Supplying this read-only lattice avoids a second evaluation
 * of the same source points.
 * @returns {{accepted: boolean, isRegular: boolean, maximumNormalLineDistance: number, maximumPointDeviation: number}} Chord check.
 */
export function checkProjectedEndpointLine(
    curve,
    surface,
    startUv,
    endUv,
    firstParameter,
    lastParameter,
    settings = {},
    workingSamples = null
) {
    const rejected = { accepted: false, isRegular: false, maximumNormalLineDistance: Infinity, maximumPointDeviation: Infinity }
    if (firstParameter > lastParameter) {
        return checkProjectedEndpointLine(curve, surface, endUv, startUv, lastParameter, firstParameter, settings)
    }
    const parameterSpan = lastParameter - firstParameter
    if (!Number.isFinite(parameterSpan) || Math.abs(parameterSpan) < 1e-9) {
        return rejected
    }
    let unitConversionFactor = null
    if (surface.type === 'bspline_surface') {
        // STEP transfer scales poles before evaluating its 3D curve lattice.
        // Read only the settings consumed here; foreign option hooks are not copied.
        unitConversionFactor = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
        if (unitConversionFactor !== 1) {
            // Supplied samples already hold the scaled curve's lattice; the curve itself is then not read again.
            const workingCurve = workingSamples
                ? curve
                : { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * unitConversionFactor)) }
            return checkProjectedEndpointLine(
                workingCurve,
                resolveOrderedWorkingBsplineSurface(surface, unitConversionFactor),
                startUv,
                endUv,
                firstParameter,
                lastParameter,
                { lengthUnitScale: 1, modelPrecision: (Number(settings?.modelPrecision) || 1e-7) * unitConversionFactor },
                workingSamples
            )
        }
    }
    const samples =
        unitConversionFactor !== null && workingSamples ? workingSamples : ProjectionCurveSamples.sampleBoundary(curve, firstParameter, lastParameter)
    if (unitConversionFactor !== null) {
        return checkBsplineEndpointLineSamples(surface, startUv, endUv, samples, {
            lengthUnitScale: unitConversionFactor,
            modelPrecision: settings?.modelPrecision
        })
    }
    return checkProjectedEndpointLineSamples(surface, startUv, endUv, samples, settings)
}

/**
 * Checks the endpoint chord against an already evaluated source-curve lattice.
 *
 * Pcurve construction uses the same geometric test for analytic and B-spline source curves. A C0
 * support, or a singular normal on a C1 support, selects its squared-distance fallback; it does
 * not automatically require a curved pcurve. Samples and the surface use the same length unit.
 *
 * @param {object} surface Hosting surface.
 * @param {number[]} startUv First projected endpoint.
 * @param {number[]} endUv Last projected endpoint.
 * @param {{parameter: number, point: number[]}[]} samples Source-curve lattice in increasing parameter order.
 * @param {{modelPrecision?: number, lengthUnitScale?: number}} [settings={}] Projection settings.
 * @returns {{accepted: boolean, isRegular: boolean, maximumNormalLineDistance: number, maximumPointDeviation: number}} Chord check.
 */
export function checkProjectedEndpointLineSamples(surface, startUv, endUv, samples, settings = {}) {
    const rejected = { accepted: false, isRegular: false, maximumNormalLineDistance: Infinity, maximumPointDeviation: Infinity }
    const firstParameter = samples[0]?.parameter
    const parameterSpan = samples.at(-1)?.parameter - firstParameter
    if (samples.length < 2 || !Number.isFinite(parameterSpan) || parameterSpan < 1e-9) {
        return rejected
    }
    if (['plane', 'cylinder', 'cone', 'sphere', 'torus'].includes(surface.type)) {
        return checkAnalyticEndpointLineSamples(surface, startUv, endUv, samples, settings)
    }
    if (surface.type === 'bspline_surface') {
        return checkBsplineEndpointLineSamples(surface, startUv, endUv, samples, settings)
    }
    const scale = Math.max(LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1), 1e-12)
    const requestedTolerance = Math.max(Number(settings?.modelPrecision) || 1e-7, 1e-12)
    const tolerance = requestedTolerance * scale > 1 ? 1e-7 / scale : requestedTolerance
    const toleranceSquared = Math.max(tolerance * tolerance, 1e-14 / (scale * scale))
    const uvDerivative = [(endUv[0] - startUv[0]) / parameterSpan, (endUv[1] - startUv[1]) / parameterSpan]
    let isRegular = isSurfaceC1(surface)
    let maximumNormalLineDistance = 0
    let maximumPointDeviation = 0
    const squaredDistances = []
    for (const { parameter, point: curvePoint } of samples) {
        const parameterOffset = parameter - firstParameter
        const uv = [startUv[0] + uvDerivative[0] * parameterOffset, startUv[1] + uvDerivative[1] * parameterOffset]
        const state = SurfaceDerivatives.evaluateSurface(surface, uv, 1)
        const point = state?.point ?? state?.position
        if (!Array.isArray(point)) {
            return rejected
        }
        // Accumulate scalar components in the original order. These temporary
        // vectors never escape the chord test.
        const offsetX = curvePoint[0] - point[0]
        const offsetY = curvePoint[1] - point[1]
        const offsetZ = curvePoint[2] - point[2]
        const distanceSquared = 0 + offsetX * offsetX + offsetY * offsetY + offsetZ * offsetZ
        squaredDistances.push(distanceSquared)
        maximumPointDeviation = Math.max(maximumPointDeviation, Math.sqrt(distanceSquared))
        if (isRegular) {
            const firstU = state.tangentU && state.tangentV ? state.tangentU : state.firstU
            const firstV = state.tangentU && state.tangentV ? state.tangentV : state.firstV
            const normalX = firstU[1] * firstV[2] - firstU[2] * firstV[1]
            const normalY = firstU[2] * firstV[0] - firstU[0] * firstV[2]
            const normalZ = firstU[0] * firstV[1] - firstU[1] * firstV[0]
            const normalLength = Math.hypot(normalX, normalY, normalZ)
            const computedNormalSquared = normalLength * normalLength * scale ** (surface.type === 'bspline_surface' ? 4 : 2)
            if (!Number.isFinite(normalLength) || computedNormalSquared < 1e-14) {
                isRegular = false
            } else {
                const distance =
                    Math.hypot(
                        offsetY * normalZ - offsetZ * normalY,
                        offsetZ * normalX - offsetX * normalZ,
                        offsetX * normalY - offsetY * normalX
                    ) / normalLength
                maximumNormalLineDistance = Math.max(maximumNormalLineDistance, distance)
                if (distance > tolerance) {
                    return { accepted: false, isRegular, maximumNormalLineDistance, maximumPointDeviation }
                }
            }
        }
    }
    const firstDistance = squaredDistances[0]
    const distanceTolerance = Math.max(toleranceSquared, toleranceSquared * 2 * firstDistance * scale * scale)
    const accepted = isRegular || squaredDistances.slice(1, -1).every((distance) => Math.abs(firstDistance - distance) <= distanceTolerance)
    return { accepted, isRegular, maximumNormalLineDistance, maximumPointDeviation }
}

/**
 * Reports the global C1 continuity used by the straight-pcurve check.
 * @param {object} surface Hosting surface.
 * @returns {boolean} Whether both parametric directions are C1.
 * @private
 */
function isSurfaceC1(surface) {
    if (surface.type === 'linear_extrusion' && surface.basisCurve?.type === 'bspline_curve') {
        return isSplineC1(surface.basisCurve.degree, surface.basisCurve.knotVector)
    }
    return true
}

/**
 * Checks internal knot multiplicity against the spline degree.
 * @param {number} degree Spline degree.
 * @param {number[]} knots Expanded knot vector.
 * @returns {boolean} Whether the spline is C1 throughout its parameter domain.
 * @private
 */
function isSplineC1(degree, knots = []) {
    const multiplicities = new Map()
    for (const knot of knots) {
        multiplicities.set(knot, (multiplicities.get(knot) ?? 0) + 1)
    }
    return [...multiplicities.values()].slice(1, -1).every((multiplicity) => degree - multiplicity >= 1)
}
