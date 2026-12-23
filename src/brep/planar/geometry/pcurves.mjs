import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { createPrivateBsplineCurvePointEvaluator } from '../../surfaces/bspline/curves/step-curves.mjs'
import { CurveGeometry } from '../../surfaces/analytic/vector-utils.mjs'
import { Vector3 } from '../../placement/vector3-utils.mjs'
import { BERNSTEIN_TABLES } from '../../numeric/bernstein-tables.mjs'
import { Exponential, Trigonometry } from '../../surfaces/analytic/numeric/elementary-functions.mjs'
import { resolveTransferredLineDirection } from '../../transfer/step-meshing-scope.mjs'

/**
 * Projects a point on the curve using a translated dot product.
 *
 * @param {object} surface Plane descriptor.
 * @param {number[]} point Source point.
 * @returns {number[]} Plane parameters.
 */
export function projectPlanarCurvePoint(surface, point) {
    const x = point[0] - surface.origin[0]
    const y = point[1] - surface.origin[1]
    const z = point[2] - surface.origin[2]
    return [
        x * surface.xAxis[0] + y * surface.xAxis[1] + z * surface.xAxis[2],
        x * surface.yAxis[0] + y * surface.yAxis[1] + z * surface.yAxis[2]
    ]
}

/**
 * Constructs an exact planar pcurve for a B-spline.
 *
 * First project the 3D control points onto the plane
 * along its normal, then express the projected points in UV coordinates.
 * Even a nearly coplanar pole can change one ULP during the first projection.
 * The topological vertex and retained parameter remain separate during mesh evaluation.
 *
 * @param {object} curve Source B-spline curve.
 * @param {object} surface Plane descriptor.
 * @param {{adaptorBounds?: number[]}} [options={}] Retained 2D curve adaptor curve interval.
 * @param {object|null} [privateInput=null] Internal producer proof that projected data is private to serial byte-input meshing.
 * @returns {{pcurve: object, evaluateUv: (parameter: number) => number[]}} Exact projected evaluation.
 */
export function buildPlanarBsplinePcurve(curve, surface, options = {}, privateInput = null) {
    const pcurve = {
        ...curve,
        controlPoints: curve.controlPoints.map((point) => [
            ...projectPlanarCurvePoint(surface, projectSplinePoleOntoPlane(surface, point)),
            0
        ])
    }
    // Keep unsupported/private-expired queries on this adaptor's path.
    // Uniform polygon accumulation can evaluate beyond the retained endpoint.
    const privateValue = createPrivateBsplineCurvePointEvaluator(pcurve, privateInput, () => null)
    return {
        pcurve,
        /**
         * Uses local evaluation on the boundary and a cached polynomial in the interior.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
         */
        evaluateUv(parameter) {
            const bounds = options.adaptorBounds
            const isBoundary = Array.isArray(bounds) && (parameter === bounds[0] || parameter === bounds[1])
            const point = isBoundary
                ? BsplineCurve.evaluateParametricPosition(pcurve, parameter, { clampParameter: false, adaptorBounds: bounds })
                : (privateValue?.(parameter) ?? BsplineCurve.evaluateAdaptorPoint(pcurve, parameter, bounds ?? null))
            return point.slice(0, 2)
        }
    }
}

/**
 * Applies point projection onto a plane before 2D pole projection.
 * @param {object} surface Working-coordinate plane frame.
 * @param {number[]} point Working-coordinate source spline pole.
 * @returns {number[]} Projected 3D pole, retaining dot/divide/add order.
 */
function projectSplinePoleOntoPlane(surface, point) {
    const normal = surface.zAxis
    const delta = surface.origin.map((value, axis) => value - point[axis])
    let alpha = delta[0] * normal[0] + delta[1] * normal[1] + delta[2] * normal[2]
    alpha /= normal[0] * normal[0] + normal[1] * normal[1] + normal[2] * normal[2]
    return point.map((value, axis) => value + alpha * normal[axis])
}

const {
    points: GAUSS_POINTS,
    weights: GAUSS_WEIGHTS,
    mass: MASS_MATRIX,
    inverse: INVERSE_TANGENCY_MATRIX,
    bernstein: BERNSTEIN_VALUES
} = BERNSTEIN_TABLES[8]

/**
 * Retains the accepted single-span fit for a projected conic.
 * The continuous least-squares fit uses degree eight, seventeen Gauss samples and endpoint
 * tangency constraints. Approximation happens in 3D before poles are mapped to UV.
 * @param {object} curve Transferred circle or ellipse.
 * @param {object} plane Transferred plane.
 * @param {number[]} bounds Increasing retained adaptor interval.
 * @returns {object|null} Polynomial pcurve, or null if interval cutting is required.
 */
function approximatePlanarConic(curve, plane, bounds) {
    if (!['circle', 'ellipse'].includes(curve.type) || !bounds?.every(Number.isFinite) || !(bounds[1] > bounds[0])) {
        return null
    }
    const [first, last] = bounds
    const span = last - first
    const halfSpan = 0.5 * span
    const middle = 0.5 * (last + first)
    const samples = []
    const weights = []
    for (let index = 0; index < 17; index += 1) {
        const target = index < 9 ? 16 - index : index - 9
        samples[target] = projectPoint(plane, CurveGeometry.evaluatePoint(curve, middle + halfSpan * GAUSS_POINTS[index]))
        weights[target] = 0.5 * GAUSS_WEIGHTS[index]
    }
    const right = Array.from({ length: 9 }, () => [0, 0, 0])
    for (let pole = 0; pole < 9; pole += 1) {
        for (let index = 0; index < 17; index += 1) {
            const coefficient = weights[index] * BERNSTEIN_VALUES[pole][index]
            for (let axis = 0; axis < 3; axis += 1) {
                right[pole][axis] += samples[index][axis] * coefficient
            }
        }
    }
    const poles = Array.from({ length: 9 }, () => [0, 0, 0])
    poles[0] = projectPoint(plane, CurveGeometry.evaluatePoint(curve, first))
    poles[8] = projectPoint(plane, CurveGeometry.evaluatePoint(curve, last))
    const firstTangent = projectVector(plane, CurveGeometry.evaluateTangent(curve, first))
    const lastTangent = projectVector(plane, CurveGeometry.evaluateTangent(curve, last))
    poles[1] = poles[0].map((value, axis) => value + firstTangent[axis] * (span / 8))
    poles[7] = poles[8].map((value, axis) => value - lastTangent[axis] * (span / 8))
    for (let row = 0; row < 9; row += 1) {
        for (let axis = 0; axis < 3; axis += 1) {
            right[row][axis] -= poles[0][axis] * MASS_MATRIX[row][0] + poles[1][axis] * MASS_MATRIX[row][1]
            right[row][axis] -= poles[8][axis] * MASS_MATRIX[row][8] + poles[7][axis] * MASS_MATRIX[row][7]
        }
    }
    const reduced = Array.from({ length: 5 }, () => [0, 0, 0])
    for (let row = 2; row < 7; row += 1) {
        for (let column = 0; column < 9; column += 1) {
            for (let axis = 0; axis < 3; axis += 1) {
                reduced[row - 2][axis] += right[column][axis] * MASS_MATRIX[row][column]
            }
        }
    }
    for (let row = 2; row < 7; row += 1) {
        for (let column = 2; column < 7; column += 1) {
            const coefficient = INVERSE_TANGENCY_MATRIX[row - 2][column - 2]
            for (let axis = 0; axis < 3; axis += 1) {
                poles[row][axis] += coefficient * reduced[column - 2][axis]
            }
        }
    }
    // Accept this interval using the continuous least-squares fit's Gauss-lattice
    // residual. Preserve subtraction order rather than evaluating a new curve.
    const residuals = samples.map((point) => point.slice())
    for (let pole = 0; pole < 9; pole += 1) {
        for (let index = 0; index < 17; index += 1) {
            for (let axis = 0; axis < 3; axis += 1) {
                residuals[index][axis] -= poles[pole][axis] * BERNSTEIN_VALUES[pole][index]
            }
        }
    }
    if (Math.sqrt(Math.max(...residuals.map((point) => Vector3.dot(point, point)))) > 1e-6) {
        return null
    }
    const pcurve = {
        type: 'bspline_curve',
        degree: 8,
        controlPoints: poles.map((point) => [...projectPlanarCurvePoint(plane, point), 0]),
        knotVector: [...Array(9).fill(first), ...Array(9).fill(last)],
        domain: bounds.slice(),
        weights: null,
        periodic: false
    }
    return {
        ...pcurve,
        /**
         * Applies the adaptor's boundary point evaluation and interior polynomial cache.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
         */
        evaluateUv(parameter) {
            return (
                parameter === first || parameter === last
                    ? BsplineCurve.evaluateParametricPosition(pcurve, parameter)
                    : BsplineCurve.evaluatePoint(pcurve, parameter)
            ).slice(0, 2)
        }
    }
}

/**
 * Projects a point by computing a dot product, dividing and adding the offset in that order.
 * @param {object} plane Input plane supplying `zAxis`, `origin`.
 * @param {number[]} point Point used for this evaluation or geometric test.
 * @returns {number[]} Value produced by the current point.
 */
function projectPoint(plane, point) {
    const factor =
        Vector3.dot(
            plane.origin.map((value, axis) => value - point[axis]),
            plane.zAxis
        ) / Vector3.dot(plane.zAxis, plane.zAxis)
    return point.map((value, axis) => value + factor * plane.zAxis[axis])
}

/**
 * Projects a derivative by computing a dot product, dividing and subtracting the offset in that order.
 * @param {object} plane Input plane supplying `zAxis`.
 * @param {number[]} vector Direction or displacement components used by the computation.
 * @returns {number[]} Value produced by the current vector.
 */
function projectVector(plane, vector) {
    const factor = Vector3.dot(vector, plane.zAxis) / Vector3.dot(plane.zAxis, plane.zAxis)
    return vector.map((value, axis) => value - factor * plane.zAxis[axis])
}

/** Projects transferred analytic curves into a planar surface frame. */
export class PlanarAnalyticPcurve {
    // Curve types with a closed-form projection onto a plane.
    static #projectableCurveTypes = new Set(['line', 'circle', 'ellipse', 'hyperbola', 'parabola'])
    // sinCosInto() result for one conic pcurve parameter, read immediately by evaluateUv().
    static #trigonometry = new Float64Array(2)
    // Conic evaluateUv closure -> in-place writer with identical arithmetic; weak so pcurves stay collectable.
    static #uvIntoByEvaluator = new WeakMap()
    // evaluateUvInto() destination for evaluateUv(), copied out immediately. The in-place writers
    // otherwise receive only wire-station Float64Arrays; one shared keyed store site that also
    // writes doubles into a fresh Smi array goes generic in V8 (external and normal elements mixed).
    static #uvScratch = new Float64Array(2)

    /**
     * Builds an analytic line or conic pcurve on a plane.
     *
     * First project the curve onto the plane while preserving its parameters. That
     * reconstructs the projected radii from translated axis points; it does not copy
     * the source radius. Express the resulting orthonormal frame in the
     * plane's 2D coordinates. All projection arithmetic runs in working units.
     *
     * @param {object} curve Analytic line, circle or ellipse descriptor in source units.
     * @param {object} surface Plane descriptor in source units.
     * @param {object} settings Length-unit context.
     * @param {{adaptorBounds?: number[]}} [options={}] Retained working-unit curve interval.
     * @returns {object|null} Stored analytic or parameter-preserving linear B-spline pcurve, or unavailable projection.
     */
    static buildPlanarAnalyticPcurve(curve, surface, settings = {}, options = {}) {
        if (!PlanarAnalyticPcurve.#projectableCurveTypes.has(curve?.type) || surface?.type !== 'plane') {
            return null
        }
        const scale = Number(settings.lengthUnitScale) || 1
        const plane = { ...surface, origin: PlanarAnalyticPcurve.#scalePoint(surface.origin, scale) }
        const origin = PlanarAnalyticPcurve.#scalePoint(curve.origin, scale)
        if (curve.type === 'line') {
            const direction = resolveTransferredLineDirection(curve, scale)
            const projected = PlanarAnalyticPcurve.#projectVector(plane, direction)
            const magnitude = Math.sqrt(Vector3.dot(projected, projected))
            if (Math.abs(magnitude - 1) >= 1e-7) {
                return PlanarAnalyticPcurve.#buildProjectedLinearBspline(plane, origin, direction, projected, magnitude, options.adaptorBounds)
            }
            const projectedDirection = PlanarAnalyticPcurve.#normalize(projected)
            const axis = PlanarAnalyticPcurve.#normalize([Vector3.dot(projectedDirection, plane.xAxis), Vector3.dot(projectedDirection, plane.yAxis)])
            const location = projectPlanarCurvePoint(plane, PlanarAnalyticPcurve.#projectPoint(plane, origin))
            return {
                type: 'line',
                origin: location,
                direction: axis,
                /**
                 * Evaluates a point on a line in working units.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
                 */
                evaluateUv(parameter) {
                    // axis.map((value, index) => parameter * value + location[index]) for the two-component axis.
                    return [parameter * axis[0] + location[0], parameter * axis[1] + location[1]]
                },
                /**
                 * Projects a topological endpoint onto the original transferred 3D line.
                 * @param {number[]} point Point used for this evaluation or geometric test.
                 * @returns {number} Parameter.
                 */
                projectParameter(point) {
                    // Vector3.dot(direction, point.map((value, index) => value * scale - origin[index])).
                    return (
                        direction[0] * (point[0] * scale - origin[0]) +
                        direction[1] * (point[1] * scale - origin[1]) +
                        direction[2] * (point[2] * scale - origin[2])
                    )
                }
            }
        }
        const nonperiodic = curve.type === 'hyperbola' || curve.type === 'parabola'
        const firstRadius = (curve.type === 'parabola' ? 0 : curve.type === 'circle' ? curve.radius : curve.majorRadius) * scale
        const secondRadius = (curve.type === 'parabola' ? 0 : curve.type === 'circle' ? curve.radius : curve.minorRadius) * scale
        const firstVector = PlanarAnalyticPcurve.#projectVector(plane, curve.xAxis)
        const secondVector = PlanarAnalyticPcurve.#projectVector(plane, curve.yAxis)
        /**
         * Approximates the projected conic when no conic of the plane keeps its parameter.
         * @returns {object|null} Polynomial pcurve, or unavailable projection.
         */
        const approximate = () =>
            approximatePlanarConic(
                { ...curve, origin, radius: firstRadius, majorRadius: firstRadius, minorRadius: secondRadius },
                plane,
                options.adaptorBounds
            )
        if (
            Vector3.dot(firstVector, firstVector) < 1e-14 ||
            Vector3.dot(secondVector, secondVector) < 1e-14 ||
            PlanarAnalyticPcurve.#squaredCrossLength(firstVector, secondVector) < 1e-14
        ) {
            return approximate()
        }
        const firstDirection = PlanarAnalyticPcurve.#normalize(firstVector)
        const secondDirection = PlanarAnalyticPcurve.#normalize(secondVector)
        // Curve projection requires orthogonal projected axes when preserving the parameter.
        if (Math.abs(Math.PI / 2 - PlanarAnalyticPcurve.#directionAngle(firstDirection, secondDirection)) > 1e-12) {
            return approximate()
        }
        const projectedOrigin = PlanarAnalyticPcurve.#projectPoint(plane, origin)
        const firstPoint = PlanarAnalyticPcurve.#projectPoint(plane, PlanarAnalyticPcurve.#offsetPoint(origin, firstRadius, curve.xAxis))
        const secondPoint = PlanarAnalyticPcurve.#projectPoint(plane, PlanarAnalyticPcurve.#offsetPoint(origin, secondRadius, curve.yAxis))
        // Unlike ellipse projection, curve projection scales hyperbola radii by the
        // projected vector lengths. Parabola preserves its ordinate parameter.
        const majorRadius = nonperiodic ? firstRadius * Math.sqrt(Vector3.dot(firstVector, firstVector)) : PlanarAnalyticPcurve.#distance(projectedOrigin, firstPoint)
        const projectedMinorRadius = nonperiodic
            ? secondRadius * Math.sqrt(Vector3.dot(secondVector, secondVector))
            : PlanarAnalyticPcurve.#distance(projectedOrigin, secondPoint)
        const isCircle = !nonperiodic && Math.abs(majorRadius - projectedMinorRadius) < 1e-7
        if (!nonperiodic && !isCircle && majorRadius < projectedMinorRadius) {
            // An ellipse starts at its major axis. This projection starts at the minor axis.
            return approximate()
        }
        const minorRadius = isCircle ? majorRadius : projectedMinorRadius
        const normal = PlanarAnalyticPcurve.#normalize(Vector3.cross(firstDirection, secondDirection))
        const xAxis3d = PlanarAnalyticPcurve.#normalize(Vector3.cross(normal, Vector3.cross(firstDirection, normal)))
        const yAxis3d = PlanarAnalyticPcurve.#normalize(Vector3.cross(normal, xAxis3d))
        const xAxis = PlanarAnalyticPcurve.#normalize([Vector3.dot(xAxis3d, plane.xAxis), Vector3.dot(xAxis3d, plane.yAxis)])
        const projectedY = PlanarAnalyticPcurve.#normalize([Vector3.dot(yAxis3d, plane.xAxis), Vector3.dot(yAxis3d, plane.yAxis)])
        // The 2D frame constructs its perpendicular by normalizing the direction,
        // which normalizes again even after the projected X direction was normalized.
        const yAxis = PlanarAnalyticPcurve.#normalize(xAxis[0] * projectedY[1] - xAxis[1] * projectedY[0] >= 0 ? [-xAxis[1], xAxis[0]] : [xAxis[1], -xAxis[0]])
        const location = projectPlanarCurvePoint(plane, projectedOrigin)
        const focalLength = curve.type === 'parabola' ? (curve.focalLength * scale) / Math.sqrt(Vector3.dot(firstVector, firstVector)) : undefined
        /**
         * Writes a 2D conic point in the source curve's parameter order.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @param {Float64Array} out Caller-owned destination; receives u at `offset` and v at `offset + 1`.
         * @param {number} offset First destination index.
         * @returns {void}
         */
        const evaluateUvInto = (parameter, out, offset) => {
            let first
            let second
            if (curve.type === 'parabola') {
                first = (parameter * parameter) / (4 * focalLength)
                second = parameter
            } else if (curve.type === 'hyperbola') {
                first = majorRadius * Exponential.cosh(parameter)
                second = minorRadius * Exponential.sinh(parameter)
            } else {
                // Use one angle reduction for both axes so their phases agree.
                const trigonometry = PlanarAnalyticPcurve.#trigonometry
                Trigonometry.sinCosInto(parameter, trigonometry, 0)
                first = majorRadius * trigonometry[1]
                second = minorRadius * trigonometry[0]
            }
            out[offset] = first * xAxis[0] + second * yAxis[0] + location[0]
            out[offset + 1] = first * xAxis[1] + second * yAxis[1] + location[1]
        }
        const conic = {
            type: nonperiodic ? curve.type : isCircle ? 'circle' : 'ellipse',
            origin: location,
            xAxis,
            yAxis,
            majorRadius,
            minorRadius,
            focalLength,
            /**
             * Evaluates a 2D conic in the source curve's parameter order.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
             */
            evaluateUv(parameter) {
                // evaluateUvInto runs no caller code between its writes and this copy, so the
                // shared scratch cannot be overwritten in between. Float64Array round-trips every
                // binary64 value, including -0, unchanged.
                const scratch = PlanarAnalyticPcurve.#uvScratch
                evaluateUvInto(parameter, scratch, 0)
                return [scratch[0], scratch[1]]
            }
        }
        PlanarAnalyticPcurve.#uvIntoByEvaluator.set(conic.evaluateUv, evaluateUvInto)
        return conic
    }

    /**
     * Returns the allocation-free twin of a conic pcurve's evaluateUv closure.
     * The lookup is keyed by the closure itself, so spread copies that replace
     * evaluateUv never pick up a stale twin.
     * @param {Function|undefined} evaluateUv evaluateUv closure taken from a pcurve record.
     * @returns {((parameter: number, out: Float64Array, offset: number) => void)|null} Writer producing the same two values in place, or null when the closure has no twin.
     */
    static uvInto(evaluateUv) {
        return PlanarAnalyticPcurve.#uvIntoByEvaluator.get(evaluateUv) ?? null
    }

    /**
     * Preserves a projected line's original parameter interval.
     * Build a trimmed projected line, convert its endpoints to
     * a degree-one B-spline, then rescale the knots to the original adaptor bounds.
     * @param {object} plane Working plane frame.
     * @param {number[]} origin Original working line location.
     * @param {number[]} direction Original transferred line direction.
     * @param {number[]} projected Projected direction before normalization.
     * @param {number} magnitude Projected direction magnitude.
     * @param {number[]|undefined} bounds Finite increasing working interval.
     * @returns {object|null} Retained linear B-spline pcurve, or unavailable interval.
     */
    static #buildProjectedLinearBspline(plane, origin, direction, projected, magnitude, bounds) {
        if (!bounds?.every(Number.isFinite) || bounds.length !== 2 || !(bounds[1] > bounds[0])) {
            return null
        }
        const location = PlanarAnalyticPcurve.#projectPoint(plane, origin)
        const projectedDirection = magnitude >= 1e-7 ? PlanarAnalyticPcurve.#normalize(projected) : null
        const controlPoints = bounds.map((parameter) => {
            let point = location
            if (projectedDirection) {
                const endpoint = PlanarAnalyticPcurve.#projectPoint(
                    plane,
                    origin.map((value, axis) => parameter * direction[axis] + value)
                )
                const projectedParameter = Vector3.dot(
                    projectedDirection,
                    endpoint.map((value, axis) => value - location[axis])
                )
                point = location.map((value, axis) => projectedParameter * projectedDirection[axis] + value)
            }
            return [...projectPlanarCurvePoint(plane, point), 0]
        })
        const pcurve = {
            type: 'bspline_curve',
            degree: 1,
            controlPoints,
            knotVector: [bounds[0], bounds[0], bounds[1], bounds[1]],
            domain: bounds.slice(),
            weights: null,
            periodic: false
        }
        return {
            ...pcurve,
            /**
             * Uses direct evaluation at the endpoints and cached polynomial evaluation in the interior.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
             */
            evaluateUv(parameter) {
                const point =
                    parameter === bounds[0] || parameter === bounds[1]
                        ? BsplineCurve.evaluateParametricPosition(pcurve, parameter)
                        : BsplineCurve.evaluatePoint(pcurve, parameter)
                return point.slice(0, 2)
            }
        }
    }

    /**
     * Projects a point along the plane normal.
     * @param {{origin: number[], zAxis: number[]}} plane Working plane frame.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {number[]} New projected point with one component per input coordinate.
     */
    static #projectPoint(plane, point) {
        const { origin, zAxis } = plane
        // Vector3.dot(plane.origin.map((value, axis) => value - point[axis]), zAxis) over components 0..2.
        const offsetDot = (origin[0] - point[0]) * zAxis[0] + (origin[1] - point[1]) * zAxis[1] + (origin[2] - point[2]) * zAxis[2]
        const factor = offsetDot / Vector3.dot(zAxis, zAxis)
        if (point.length !== 3) {
            return point.map((value, axis) => value + factor * zAxis[axis])
        }
        return [point[0] + factor * zAxis[0], point[1] + factor * zAxis[1], point[2] + factor * zAxis[2]]
    }

    /**
     * Projects a vector along the plane normal while preserving its magnitude.
     * @param {{zAxis: number[]}} plane Working plane frame.
     * @param {number[]|null} vector Direction or displacement components used by the computation.
     * @returns {number[]} New projected vector with one component per input coordinate.
     */
    static #projectVector(plane, vector) {
        const zAxis = plane.zAxis
        const factor = Vector3.dot(vector, zAxis) / Vector3.dot(zAxis, zAxis)
        if (vector.length !== 3) {
            return vector.map((value, axis) => value - factor * zAxis[axis])
        }
        return [vector[0] - factor * zAxis[0], vector[1] - factor * zAxis[1], vector[2] - factor * zAxis[2]]
    }

    /**
     * Normalizes a 2D or 3D direction using a square root and component-wise division.
     * @param {number[]} vector Two- or three-component direction or displacement.
     * @returns {number[]} New array of the input components divided by their Euclidean length.
     */
    static #normalize(vector) {
        if (vector.length === 2) {
            const magnitude = Math.sqrt(vector[0] * vector[0] + vector[1] * vector[1])
            return [vector[0] / magnitude, vector[1] / magnitude]
        }
        const magnitude = Math.sqrt(Vector3.dot(vector, vector))
        if (vector.length !== 3) {
            return vector.map((value) => value / magnitude)
        }
        return [vector[0] / magnitude, vector[1] / magnitude, vector[2] / magnitude]
    }

    /**
     * Converts a source-unit point to working units.
     * @param {number[]} point Point in STEP source units.
     * @param {number} scale STEP length factor.
     * @returns {number[]} New scaled point with one component per input coordinate.
     */
    static #scalePoint(point, scale) {
        if (point.length !== 3) {
            return point.map((value) => value * scale)
        }
        return [point[0] * scale, point[1] * scale, point[2] * scale]
    }

    /**
     * Translates the conic center by one radius along a frame axis.
     * @param {number[]} origin Working conic center.
     * @param {number} radius Working radius along `axis`.
     * @param {number[]} axis Conic frame direction.
     * @returns {number[]} New point `origin + radius * axis` with one component per origin coordinate.
     */
    static #offsetPoint(origin, radius, axis) {
        if (origin.length !== 3) {
            return origin.map((value, index) => value + radius * axis[index])
        }
        return [origin[0] + radius * axis[0], origin[1] + radius * axis[1], origin[2] + radius * axis[2]]
    }

    /**
     * Computes the squared length of the cross product of two vectors.
     * @param {number[]} first First vector.
     * @param {number[]} second Second vector.
     * @returns {number} `Vector3.dot(cross, cross)` for `cross = Vector3.cross(first, second)`.
     */
    static #squaredCrossLength(first, second) {
        const cross = Vector3.cross(first, second)
        return Vector3.dot(cross, cross)
    }

    /**
     * Computes 3D distance without the rescaled hypot algorithm.
     * @param {number[]} first First point.
     * @param {number[]} second Second point.
     * @returns {number} Square root of the summed squared component differences.
     */
    static #distance(first, second) {
        // Vector3.dot(delta, delta) for delta = first.map((value, axis) => value - second[axis]).
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return Math.sqrt(x * x + y * y + z * z)
    }

    /**
     * Computes the angle between directions, switching between asin and acos near parallel axes.
     * @param {unknown} first First operand in the calculation.
     * @param {unknown} second Second operand in the calculation.
     * @returns {number} Value.
     */
    static #directionAngle(first, second) {
        const cosine = Vector3.dot(first, second)
        if (cosine > -0.70710678118655 && cosine < 0.70710678118655) {
            return Math.acos(cosine)
        }
        const normal = Vector3.cross(first, second)
        const sine = Math.sqrt(Vector3.dot(normal, normal))
        return cosine < 0 ? Math.PI - Math.asin(sine) : Math.asin(sine)
    }
}
