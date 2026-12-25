import { Trigonometry } from './numeric/elementary-functions.mjs'
import { Hyperbola, Parabola } from './conics.mjs'
import { BsplineCurve } from '../bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from './core.mjs'
import { Vector3 } from '../../placement/vector3-utils.mjs'
import { StepMeshingScope } from '../../transfer/step-meshing-scope.mjs'

/**
 * Evaluates the position terms for elementary analytic surfaces.
 *
 * Every evaluator keeps the component arithmetic order of the corresponding analytic surface evaluation routine and
 * of the former vector-helper formulation, so results are bit-identical. Frames whose origin is a
 * three-component point are evaluated with scalar locals and one result array; a malformed
 * two-component STEP origin keeps the original `origin.map()` result length.
 */
export class AnalyticSurfacePosition {
    // sinCosInto() writes sin/cos(U) to [0, 1] and sin/cos(V) to [2, 3]. Each evaluator copies
    // the four values into locals before it calls anything else, so the slots never outlive a call.
    static #trigonometry = new Float64Array(4)
    // Clamped torus frame coefficients written by torusCoefficientsInto() for one evaluation.
    static #torusCoefficients = new Float64Array(3)

    /**
     * Evaluates a planar surface position in arithmetic order.
     * @param {{origin: number[], xAxis: number[], yAxis: number[]}} surface Plane frame in working coordinates.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {number} v V coordinate in the surface parameter space.
     * @returns {number[]} New three-component plane surface position.
     */
    static evaluatePlanePosition(surface, u, v) {
        const origin = surface.origin
        const xAxis = surface.xAxis
        const yAxis = surface.yAxis
        // Vector3.add(origin, Vector3.add(Vector3.scale(xAxis, u), Vector3.scale(yAxis, v))) per component.
        return [
            origin[0] + (xAxis[0] * u + yAxis[0] * v),
            origin[1] + (xAxis[1] * u + yAxis[1] * v),
            origin[2] + (xAxis[2] * u + yAxis[2] * v)
        ]
    }

    /**
     * Evaluates the untranslated radial vector used by sphere point evaluation.
     * @param {{radius: number, origin: number[], xAxis: number[], yAxis: number[], zAxis: number[]}} surface Sphere frame and radius.
     * @param {number} u Longitude in radians.
     * @param {number} v Latitude in radians.
     * @returns {number[]} New radial vector with one component per origin coordinate.
     */
    static evaluateSphereRadial(surface, u, v) {
        const trigonometry = AnalyticSurfacePosition.#trigonometry
        Trigonometry.sinCosInto(u, trigonometry, 0)
        Trigonometry.sinCosInto(v, trigonometry, 2)
        const radialRadius = surface.radius * trigonometry[3]
        const first = radialRadius * trigonometry[1]
        const second = radialRadius * trigonometry[0]
        const third = surface.radius * trigonometry[2]
        const { origin, xAxis, yAxis, zAxis } = surface
        if (origin.length !== 3) {
            return origin.map((unused, axis) => first * xAxis[axis] + second * yAxis[axis] + third * zAxis[axis])
        }
        return [
            first * xAxis[0] + second * yAxis[0] + third * zAxis[0],
            first * xAxis[1] + second * yAxis[1] + third * zAxis[1],
            first * xAxis[2] + second * yAxis[2] + third * zAxis[2]
        ]
    }

    /**
     * Evaluates a point on the sphere by translating the radial vector by the sphere origin.
     * @param {{radius: number, origin: number[], xAxis: number[], yAxis: number[], zAxis: number[]}} surface Sphere frame and radius.
     * @param {number} u Longitude in radians.
     * @param {number} v Latitude in radians.
     * @returns {number[]} New position with one component per origin coordinate.
     */
    static evaluateSpherePosition(surface, u, v) {
        const origin = surface.origin
        if (origin.length !== 3) {
            return AnalyticSurfacePosition.evaluateSphereRadial(surface, u, v).map((value, axis) => value + origin[axis])
        }
        const trigonometry = AnalyticSurfacePosition.#trigonometry
        Trigonometry.sinCosInto(u, trigonometry, 0)
        Trigonometry.sinCosInto(v, trigonometry, 2)
        const radialRadius = surface.radius * trigonometry[3]
        const first = radialRadius * trigonometry[1]
        const second = radialRadius * trigonometry[0]
        const third = surface.radius * trigonometry[2]
        const { xAxis, yAxis, zAxis } = surface
        // The radial sum completes before the origin is added, as in radial.map(value + origin).
        return [
            first * xAxis[0] + second * yAxis[0] + third * zAxis[0] + origin[0],
            first * xAxis[1] + second * yAxis[1] + third * zAxis[1] + origin[1],
            first * xAxis[2] + second * yAxis[2] + third * zAxis[2] + origin[2]
        ]
    }

    /**
     * Writes the clamped torus coefficients into caller-owned storage.
     * @param {{minorRadius: number, majorRadius: number}} surface Torus radii.
     * @param {number} cosineU Cosine of the major angle.
     * @param {number} sineU Sine of the major angle.
     * @param {number} cosineV Cosine of the minor angle.
     * @param {number} sineV Sine of the minor angle.
     * @param {Float64Array} target Receives the X, Y and Z frame coefficients at indices 0, 1 and 2.
     * @returns {Float64Array} The filled `target`.
     */
    static torusCoefficientsInto(surface, cosineU, sineU, cosineV, sineV, target) {
        const radius = surface.majorRadius + surface.minorRadius * cosineV
        const epsilon = AnalyticSurfacePosition.#torusEpsilon(surface)
        target[0] = AnalyticSurfacePosition.#clampTorusCoefficient(radius * cosineU, epsilon)
        target[1] = AnalyticSurfacePosition.#clampTorusCoefficient(radius * sineU, epsilon)
        target[2] = AnalyticSurfacePosition.#clampTorusCoefficient(surface.minorRadius * sineV, epsilon)
        return target
    }

    /**
     * Evaluates a point on the torus using the transferred frame and clamped coefficients.
     * @param {{minorRadius: number, majorRadius: number, origin: number[], xAxis: number[], yAxis: number[], zAxis: number[]}} surface Torus frame and radii.
     * @param {number} u Major angle in radians.
     * @param {number} v Minor angle in radians.
     * @returns {number[]} New position with one component per origin coordinate.
     */
    static evaluateTorusPosition(surface, u, v) {
        const trigonometry = AnalyticSurfacePosition.#trigonometry
        Trigonometry.sinCosInto(u, trigonometry, 0)
        Trigonometry.sinCosInto(v, trigonometry, 2)
        const coefficients = AnalyticSurfacePosition.torusCoefficientsInto(
            surface,
            trigonometry[1],
            trigonometry[0],
            trigonometry[3],
            trigonometry[2],
            AnalyticSurfacePosition.#torusCoefficients
        )
        const first = coefficients[0]
        const second = coefficients[1]
        const third = coefficients[2]
        const { origin, xAxis, yAxis, zAxis } = surface
        if (origin.length !== 3) {
            return origin.map((value, axis) => first * xAxis[axis] + second * yAxis[axis] + third * zAxis[axis] + value)
        }
        return [
            first * xAxis[0] + second * yAxis[0] + third * zAxis[0] + origin[0],
            first * xAxis[1] + second * yAxis[1] + third * zAxis[1] + origin[1],
            first * xAxis[2] + second * yAxis[2] + third * zAxis[2] + origin[2]
        ]
    }

    /**
     * Evaluates a point on the cylinder in coefficient and frame order.
     * @param {{radius: number, origin: number[], xAxis: number[], yAxis: number[], zAxis: number[]}} surface Cylinder frame and radius.
     * @param {number} u Angular parameter.
     * @param {number} v Axial parameter.
     * @returns {number[]} Independently owned position with one component per origin coordinate.
     * @internal
     */
    static evaluateCylinderPosition(surface, u, v) {
        const trigonometry = AnalyticSurfacePosition.#trigonometry
        Trigonometry.sinCosInto(u, trigonometry, 0)
        const cosineRadius = surface.radius * trigonometry[1]
        const sineRadius = surface.radius * trigonometry[0]
        const { origin, xAxis, yAxis, zAxis } = surface
        if (origin.length !== 3) {
            return origin.map((value, axis) => cosineRadius * xAxis[axis] + sineRadius * yAxis[axis] + v * zAxis[axis] + value)
        }
        return [
            cosineRadius * xAxis[0] + sineRadius * yAxis[0] + v * zAxis[0] + origin[0],
            cosineRadius * xAxis[1] + sineRadius * yAxis[1] + v * zAxis[1] + origin[1],
            cosineRadius * xAxis[2] + sineRadius * yAxis[2] + v * zAxis[2] + origin[2]
        ]
    }

    /**
     * Computes the tolerance for clamping torus coefficients.
     * @param {{minorRadius: number, majorRadius: number}} surface Torus radii in working units.
     * @returns {number} Ten binary64 epsilons scaled by the summed radii.
     */
    static #torusEpsilon(surface) {
        return 10 * (surface.minorRadius + surface.majorRadius) * Number.EPSILON
    }

    /**
     * Replaces a torus frame coefficient by zero when torus point evaluation treats it as negligible.
     * @param {number} value Raw frame coefficient.
     * @param {number} epsilon Clamp tolerance from #torusEpsilon().
     * @returns {number} Zero within the tolerance, otherwise the unchanged coefficient (NaN stays NaN).
     */
    static #clampTorusCoefficient(value, epsilon) {
        return Math.abs(value) <= epsilon ? 0 : value
    }
}

/** Evaluates and projects curves within their source parameter domains. */
export class CurveGeometry {
    // sinCosInto() writes the sine and cosine of one conic parameter to [0, 1]. Each evaluator
    // copies both into locals before it calls anything else, so the slots never outlive a call.
    static #trigonometry = new Float64Array(2)

    /**
     * Evaluates curve point.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `origin`, `direction`.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number[]} New curve point.
     */
    static evaluatePoint(curve, parameter) {
        switch (curve?.type) {
            case 'line': {
                const { origin, direction } = curve
                // Vector3.add(origin, Vector3.scale(direction, parameter)) per component.
                return [origin[0] + direction[0] * parameter, origin[1] + direction[1] * parameter, origin[2] + direction[2] * parameter]
            }
            case 'circle':
                return AnalyticGeometry.evaluateCirclePoint(curve, parameter)
            case 'ellipse':
                return AnalyticGeometry.evaluateEllipsePoint(curve, parameter)
            case 'hyperbola':
                return Hyperbola.point(curve, parameter)
            case 'parabola':
                return Parabola.point(curve, parameter)
            case 'bspline_curve':
                return BsplineCurve.evaluatePoint(curve, parameter)
            default:
                return [0, 0, 0]
        }
    }

    /**
     * Estimates one supported curve tangent vector.
     *
     * @param {object} curve Analytic or B-spline curve descriptor.
     * @param {number} parameter Curve parameter.
     * @returns {number[]} New approximate tangent vector.
     * @internal
     */
    static evaluateTangent(curve, parameter) {
        switch (curve?.type) {
            case 'line':
                return curve.direction.slice()
            case 'circle': {
                const trigonometry = CurveGeometry.#trigonometry
                Trigonometry.sinCosInto(parameter, trigonometry, 0)
                return CurveGeometry.#combineAxes(curve.xAxis, -trigonometry[0] * curve.radius, curve.yAxis, trigonometry[1] * curve.radius)
            }
            case 'ellipse': {
                const trigonometry = CurveGeometry.#trigonometry
                Trigonometry.sinCosInto(parameter, trigonometry, 0)
                return CurveGeometry.#combineAxes(
                    curve.xAxis,
                    -trigonometry[0] * curve.majorRadius,
                    curve.yAxis,
                    trigonometry[1] * curve.minorRadius
                )
            }
            case 'hyperbola':
                return Hyperbola.derivatives(curve, parameter).tangent
            case 'parabola':
                return Parabola.derivatives(curve, parameter).tangent
            case 'bspline_curve': {
                return BsplineCurve.evaluateDerivatives(curve, parameter, 1)[1] ?? [0, 0, 0]
            }
            default:
                return [0, 0, 1]
        }
    }

    /**
     * Evaluates a point of a profile together with its derivative.
     *
     * @param {object} curve Analytic or B-spline curve descriptor.
     * @param {number} parameter Curve parameter.
     * @returns {[number[], number[]]} New point and new derivative by the parameter.
     * @internal
     */
    static evaluateFirstDerivative(curve, parameter) {
        return curve.type === 'bspline_curve'
            ? BsplineCurve.evaluateFirstDerivative(curve, parameter)
            : [CurveGeometry.evaluatePoint(curve, parameter), CurveGeometry.evaluateTangent(curve, parameter)]
    }

    /**
     * Finds the closest supported curve parameter for one target point.
     *
     * @param {object} curve Analytic or B-spline curve descriptor.
     * @param {number[]} point Target point in model space.
     * @param {number[]|null} [extrusionVector=null] Optional extrusion direction for ruled-surface projection.
     * @param {number|null} [seedParameter=null] Optional local seed parameter for continuation solves.
     * @returns {number} Approximate closest curve parameter.
     * @internal
     */
    static findClosestParameter(curve, point, extrusionVector = null, seedParameter = null) {
        if (curve?.type === 'line' && !extrusionVector) {
            const denominator = Vector3.dot(curve.direction, curve.direction)
            return denominator > 1e-9 ? Vector3.dot(Vector3.subtract(point, curve.origin), curve.direction) / denominator : 0
        }

        if (curve?.type === 'circle' && (!extrusionVector || CurveGeometry.#isAnalyticExtrusionNormal(curve, extrusionVector))) {
            return CurveGeometry.#continueAngle(curve, AnalyticGeometry.pointAngleOnCircle(curve, point), seedParameter, point)
        }

        if (curve?.type === 'ellipse' && (!extrusionVector || CurveGeometry.#isAnalyticExtrusionNormal(curve, extrusionVector))) {
            // The refinement stays within the trim. An angle in another period would leave it at the wrong end.
            const angle = CurveGeometry.limitAngle(curve, AnalyticGeometry.pointAngleOnEllipse(curve, point), point)
            const closestParameter = CurveGeometry.refineClosestParameter(curve, point, angle, extrusionVector)
            return CurveGeometry.#continueAngle(curve, closestParameter, seedParameter, point)
        }

        if (curve?.type === 'hyperbola') {
            const initialParameter = Number.isFinite(seedParameter) ? seedParameter : Hyperbola.parameter(curve, point)
            return CurveGeometry.refineClosestParameter(curve, point, initialParameter, extrusionVector)
        }

        if (curve?.type === 'parabola') {
            const initialParameter = Number.isFinite(seedParameter) ? seedParameter : Parabola.parameter(curve, point)
            return CurveGeometry.refineClosestParameter(curve, point, initialParameter, extrusionVector)
        }

        const [start, end] = CurveGeometry.domain(curve)
        if (Number.isFinite(seedParameter)) {
            return CurveGeometry.refineClosestParameter(curve, point, Math.min(Math.max(seedParameter, start), end), extrusionVector)
        }

        if (curve?.type === 'bspline_curve') {
            return CurveGeometry.#findClosestBsplineParameter(curve, point, extrusionVector)
        }

        const sampleCount = 32
        let bestParameter = start
        let bestDistance = Infinity
        for (let sampleIndex = 0; sampleIndex <= sampleCount; sampleIndex += 1) {
            const parameter = GeometryMath.lerp(start, end, sampleIndex / sampleCount)
            const distance = CurveGeometry.projectionDistanceSquared(CurveGeometry.evaluatePoint(curve, parameter), point, extrusionVector)
            if (distance < bestDistance) {
                bestDistance = distance
                bestParameter = parameter
            }
        }

        let step = Math.max((end - start) / Math.max(sampleCount, 1), 1e-5)
        for (let iteration = 0; iteration < 10; iteration += 1) {
            let improved = false
            for (const offset of [-step, step]) {
                const parameter = Math.min(Math.max(bestParameter + offset, start), end)
                const distance = CurveGeometry.projectionDistanceSquared(CurveGeometry.evaluatePoint(curve, parameter), point, extrusionVector)
                if (distance + 1e-12 < bestDistance) {
                    bestDistance = distance
                    bestParameter = parameter
                    improved = true
                }
            }
            if (!improved) {
                step /= 2
                if (step < 1e-6) {
                    break
                }
            }
        }

        return CurveGeometry.refineClosestParameter(curve, point, bestParameter, extrusionVector)
    }

    /**
     * Moves the angle of a circle or ellipse into the part of the curve that a trim keeps.
     *
     * @param {object} curve Curve descriptor. Without a domain, and for every other curve, the parameter stays as it is.
     * @param {number} parameter Angle in any period.
     * @param {number[]} point Point to which the angle belongs.
     * @returns {number} The same angle within the domain, or the end that is closer to the point.
     * @internal
     */
    static limitAngle(curve, parameter, point) {
        if (!curve.domain || !['circle', 'ellipse'].includes(curve.type)) {
            return parameter
        }
        const [first, last] = curve.domain
        const inside = parameter - Math.floor((parameter - first) / (Math.PI * 2)) * Math.PI * 2
        if (inside <= last) {
            return inside
        }
        const [toFirst, toLast] = curve.domain.map((end) =>
            CurveGeometry.projectionDistanceSquared(CurveGeometry.evaluatePoint(curve, end), point, null)
        )
        return toFirst < toLast ? first : last
    }

    /**
     * Refines one supported closest-parameter estimate with a projected Newton step.
     *
     * The projected face-local curve builders in refine the initial pcurve seed against the target
     * surface instead of stopping at a coarse lattice walk. Tightening the basis-curve parameter solve
     * keeps the extrusion projector from baking the coarse search error into every projected UV sample.
     *
     * @param {object} curve Analytic or B-spline curve descriptor.
     * @param {number[]} point Target point in model space.
     * @param {number} seedParameter Initial closest-parameter estimate.
     * @param {number[]|null} [extrusionVector=null] Optional extrusion direction for ruled-surface projection.
     * @returns {number} Refined closest-parameter estimate.
     */
    static refineClosestParameter(curve, point, seedParameter, extrusionVector = null) {
        const [start, end] = CurveGeometry.domain(curve)
        const domainLength = Math.max(end - start, 1e-9)
        let parameter = Math.min(Math.max(seedParameter, start), end)

        for (let iteration = 0; iteration < 8; iteration += 1) {
            const step = Math.max(domainLength * 1e-4, 1e-6)
            const state = CurveGeometry.#evaluateProjectionState(curve, point, parameter, extrusionVector, start, end, step)
            const denominator = Vector3.dot(state.firstDerivative, state.firstDerivative) + Vector3.dot(state.residual, state.secondDerivative)
            if (Math.abs(denominator) < 1e-12) {
                break
            }

            const correction = Vector3.dot(state.residual, state.firstDerivative) / denominator
            const nextParameter = Math.min(Math.max(parameter - correction, start), end)
            if (Math.abs(nextParameter - parameter) < 1e-9) {
                parameter = nextParameter
                break
            }

            parameter = nextParameter
        }

        return parameter
    }

    /**
     * Evaluates the projected closest-point residual and its first two parameter derivatives.
     *
     * @param {object} curve Analytic or B-spline curve descriptor.
     * @param {number[]} target Target point in model space.
     * @param {number} parameter Current curve parameter.
     * @param {number[]|null} extrusionVector Optional extrusion direction for ruled-surface projection.
     * @param {number} start Domain start.
     * @param {number} end Domain end.
     * @param {number} step Finite-difference step.
     * @returns {{residual: number[], firstDerivative: number[], secondDerivative: number[]}} Projected residual state.
     */
    static #evaluateProjectionState(curve, target, parameter, extrusionVector, start, end, step) {
        if (curve?.type === 'hyperbola' || curve?.type === 'parabola') {
            // An untrimmed hyperbola has an infinite natural domain. Analytic derivatives avoid the
            // finite-difference interval that is only defined for bounded/periodic curve domains.
            const state =
                curve.type === 'hyperbola'
                    ? Hyperbola.derivatives(curve, parameter)
                    : Parabola.derivatives(curve, parameter)
            return {
                residual: CurveGeometry.#resolveProjectionVector(Vector3.subtract(state.point, target), extrusionVector),
                firstDerivative: CurveGeometry.#resolveProjectionVector(state.tangent, extrusionVector),
                secondDerivative: CurveGeometry.#resolveProjectionVector(state.secondDerivative, extrusionVector)
            }
        }

        if (curve?.type === 'bspline_curve') {
            const derivatives = BsplineCurve.evaluateDerivatives(curve, parameter, 2)
            const currentPoint = derivatives[0] ?? BsplineCurve.evaluatePoint(curve, parameter)

            return {
                residual: CurveGeometry.#resolveProjectionVector(Vector3.subtract(currentPoint, target), extrusionVector),
                firstDerivative: CurveGeometry.#resolveProjectionVector(derivatives[1] ?? [0, 0, 0], extrusionVector),
                secondDerivative: CurveGeometry.#resolveProjectionVector(derivatives[2] ?? [0, 0, 0], extrusionVector)
            }
        }

        const previousParameter = Math.max(start, parameter - step)
        const nextParameter = Math.min(end, parameter + step)
        const currentPoint = CurveGeometry.evaluatePoint(curve, parameter)
        const previousPoint = CurveGeometry.evaluatePoint(curve, previousParameter)
        const nextPoint = CurveGeometry.evaluatePoint(curve, nextParameter)

        const denominator = Math.max(nextParameter - previousParameter, 1e-9)
        const firstDerivative = CurveGeometry.#resolveProjectionVector(
            Vector3.subtract(nextPoint, previousPoint).map((value) => value / denominator),
            extrusionVector
        )

        const backwardStep = Math.max(parameter - previousParameter, 1e-9)
        const forwardStep = Math.max(nextParameter - parameter, 1e-9)
        const averageStep = (backwardStep + forwardStep) * 0.5
        const secondDerivative = CurveGeometry.#resolveProjectionVector(
            Vector3.subtract(Vector3.subtract(nextPoint, Vector3.scale(currentPoint, 2)), Vector3.scale(previousPoint, -1)).map(
                (value) => value / Math.max(averageStep * averageStep, 1e-9)
            ),
            extrusionVector
        )

        return {
            residual: CurveGeometry.#resolveProjectionVector(Vector3.subtract(currentPoint, target), extrusionVector),
            firstDerivative,
            secondDerivative
        }
    }

    /**
     * Projects one vector into the residual space used by the ruled-surface closest-point solve.
     *
     * @param {number[]} vector Input vector.
     * @param {number[]|null} extrusionVector Optional extrusion direction.
     * @returns {number[]} Projected residual vector.
     */
    static #resolveProjectionVector(vector, extrusionVector) {
        if (!extrusionVector || Vector3.dot(extrusionVector, extrusionVector) < 1e-9) {
            return vector.slice()
        }

        const scale = Vector3.dot(vector, extrusionVector) / Vector3.dot(extrusionVector, extrusionVector)
        return Vector3.subtract(vector, Vector3.scale(extrusionVector, scale))
    }

    /**
     * Returns the natural parameter domain for one supported curve descriptor.
     *
     * @param {object} curve Analytic or B-spline curve descriptor.
     * @returns {number[]} Inclusive parameter range.
     * @internal
     */
    static domain(curve) {
        switch (curve?.type) {
            case 'circle':
                return curve.domain?.slice() ?? [-Math.PI, Math.PI]
            case 'ellipse':
                return curve.domain?.slice() ?? [0, Math.PI * 2]
            case 'hyperbola':
            case 'parabola':
                return curve.domain?.slice() ?? [-Infinity, Infinity]
            case 'bspline_curve':
                return curve.domain?.slice() ?? [0, 0]
            default:
                return [0, 1]
        }
    }

    /**
     * Evaluates a curve at three places between its ends.
     *
     * @param {object} curve Curve descriptor, with or without the limits of a trim.
     * @returns {number[][]} Points at a quarter, the half and three quarters of its parameter range. An open conic without limits gives
     *     points beside its vertex.
     * @internal
     */
    static evaluateInside(curve) {
        const range = CurveGeometry.domain(curve)
        const [first, last] = range.every(Number.isFinite) ? range : [-1, 1]
        return [0.25, 0.5, 0.75].map((part) => CurveGeometry.evaluatePoint(curve, GeometryMath.lerp(first, last, part)))
    }

    /**
     * Computes the projection residual used when fitting a curve on an extruded surface.
     *
     * @param {number[]} curvePoint Point on the basis curve.
     * @param {number[]} target Target 3D point.
     * @param {number[]|null} extrusionVector Optional extrusion direction.
     * @returns {number} Squared projection error.
     * @internal
     */
    static projectionDistanceSquared(curvePoint, target, extrusionVector) {
        const delta = Vector3.subtract(target, curvePoint)
        if (!extrusionVector || Vector3.dot(extrusionVector, extrusionVector) < 1e-9) {
            return Vector3.dot(delta, delta)
        }

        const scale = Vector3.dot(delta, extrusionVector) / Vector3.dot(extrusionVector, extrusionVector)
        const residual = Vector3.subtract(delta, Vector3.scale(extrusionVector, scale))
        return Vector3.dot(residual, residual)
    }

    /**
     * Compares local B-spline distance minima before selecting the closest parameter.
     *
     * Global curve distance search samples degree + 1 points per knot span and refines the brackets
     * around competing extrema. Refining only the globally best coarse sample misses
     * a better minimum near another span or the other end of an almost closed curve.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number[]} point Target point.
     * @param {number[]|null} extrusionVector Optional direction removed from the residual.
     * @returns {number} Closest refined parameter.
     * @private
     */
    static #findClosestBsplineParameter(curve, point, extrusionVector) {
        const [start] = CurveGeometry.domain(curve)
        const { parameters, points } = CurveGeometry.#sampleSpans(curve)
        const distances = points.map((sample) => CurveGeometry.projectionDistanceSquared(sample, point, extrusionVector))
        let bestParameter = start
        let bestDistance = distances[0]
        for (let index = 0; index < parameters.length; index += 1) {
            if (distances[index] < bestDistance) {
                bestParameter = parameters[index]
                bestDistance = distances[index]
            }
            if (
                index !== 0 &&
                index !== parameters.length - 1 &&
                (distances[index] > distances[index - 1] || distances[index] > distances[index + 1])
            ) {
                continue
            }
            const parameter = CurveGeometry.refineClosestParameter(curve, point, parameters[index], extrusionVector)
            const distance = CurveGeometry.projectionDistanceSquared(CurveGeometry.evaluatePoint(curve, parameter), point, extrusionVector)
            if (distance < bestDistance) {
                bestParameter = parameter
                bestDistance = distance
            }
        }
        return bestParameter
    }

    /**
     * Samples every knot span of a B-spline curve. All searches on one curve start from the same points, so an import keeps them while
     * no other code can edit the curve.
     * @param {object} curve B-spline curve descriptor.
     * @returns {{parameters: number[], points: number[][]}} Degree + 1 samples per span and the end of the curve.
     */
    static #sampleSpans(curve) {
        const state = StepMeshingScope.getUnobservedGeometryState(curve)
        if (state?.spanSamples) {
            return state.spanSamples
        }
        const [start, end] = CurveGeometry.domain(curve)
        const knots = [...new Set([start, ...curve.knotVector.filter((knot) => knot > start && knot < end), end])]
        const samplesPerSpan = Math.max(2, curve.degree + 1)
        const parameters = []
        for (let span = 0; span < knots.length - 1; span += 1) {
            for (let index = 0; index < samplesPerSpan; index += 1) {
                parameters.push(GeometryMath.lerp(knots[span], knots[span + 1], index / samplesPerSpan))
            }
        }
        parameters.push(end)
        const samples = { parameters, points: parameters.map((parameter) => CurveGeometry.evaluatePoint(curve, parameter)) }
        if (state) {
            state.spanSamples = samples
        }
        return samples
    }

    /**
     * Combines two frame directions as `Vector3.add(Vector3.scale(xAxis, xScale), Vector3.scale(yAxis, yScale))`.
     * @param {number[]} xAxis First frame direction.
     * @param {number} xScale Coefficient of the first direction.
     * @param {number[]} yAxis Second frame direction.
     * @param {number} yScale Coefficient of the second direction.
     * @returns {number[]} New three-component vector.
     * @private
     */
    static #combineAxes(xAxis, xScale, yAxis, yScale) {
        return [xAxis[0] * xScale + yAxis[0] * yScale, xAxis[1] * xScale + yAxis[1] * yScale, xAxis[2] * xScale + yAxis[2] * yScale]
    }

    /**
     * Reports whether an analytic curve is extruded along its plane normal.
     *
     * In this orthogonal case, removing the extrusion component leaves an exact circle parameter and
     * a stable initial ellipse parameter. The ellipse still needs closest-point refinement when shape
     * healing projects a 3D edge that lies slightly off the carrier surface. Refining on the canonical
     * interval before moving to the seed-adjacent branch avoids trapping the solve at a periodic seam.
     *
     * @param {object} curve Circle or ellipse descriptor.
     * @param {number[]} extrusionVector Linear-extrusion direction.
     * @returns {boolean} `true` when the extrusion direction is parallel to the curve normal.
     * @private
     */
    static #isAnalyticExtrusionNormal(curve, extrusionVector) {
        const normal = curve?.zAxis
        if (!Array.isArray(normal) || !Array.isArray(extrusionVector)) {
            return false
        }

        const normalSquared = Vector3.dot(normal, normal)
        const extrusionSquared = Vector3.dot(extrusionVector, extrusionVector)
        const alignment = Vector3.dot(normal, extrusionVector)
        if (normalSquared <= 1e-18 || extrusionSquared <= 1e-18) {
            return false
        }

        return Math.max(normalSquared * extrusionSquared - alignment * alignment, 0) <= normalSquared * extrusionSquared * 1e-24
    }

    /**
     * Moves an angle of a circle or ellipse next to that of the previous projection. A trim keeps only a part of the curve, but a full turn
     * still leads back to the same place.
     *
     * @param {object} curve Circle or ellipse descriptor.
     * @param {number} parameter Angle in any period.
     * @param {number|null} seedParameter Angle of the previous projection, or null for the first one.
     * @param {number[]} point Point to which the angle belongs.
     * @returns {number} The same angle in the period next to the previous one. Without a previous one, it stays as it is. An angle beyond a
     *     trim is moved into it.
     * @private
     */
    static #continueAngle(curve, parameter, seedParameter, point) {
        if (!Number.isFinite(seedParameter)) {
            return CurveGeometry.limitAngle(curve, parameter, point)
        }

        const period = Math.PI * 2
        let resolved = parameter
        while (resolved - seedParameter > period * 0.5) {
            resolved -= period
        }
        while (resolved - seedParameter < -period * 0.5) {
            resolved += period
        }
        const [first, last] = curve.domain ?? [0, period]
        const isPart = last - first < period - 1e-9
        return isPart && (resolved < first || resolved > last) ? CurveGeometry.limitAngle(curve, resolved, point) : resolved
    }
}

/** Provides numerical operations shared by analytic and spline geometry. */
export class GeometryMath {
    // Only the integer index survives a call. A different or mutated knot vector
    // must prove that its current knots still strictly bracket the new parameter.
    static #lastLocatedFlatSpan = 0
    // sinCosInto() writes the sine and cosine of one frame angle to [0, 1]; radialDirection()
    // copies both into locals before it calls anything else.
    static #trigonometry = new Float64Array(2)

    /**
     * Clamps one B-spline UV coordinate pair to the supported domain.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} uv Input UV coordinate.
     * @returns {number[]} Clamped UV coordinate.
     * @internal
     */
    static clampBsplineSurfaceUv(surface, uv) {
        return [GeometryMath.clampToRange(uv[0], surface.uDomain), GeometryMath.clampToRange(uv[1], surface.vDomain)]
    }

    /**
     * Clamps one scalar value to the supplied inclusive numeric range.
     *
     * @param {number} value Input value.
     * @param {number[]} domain Inclusive numeric range.
     * @returns {number} Clamped scalar value.
     * @internal
     */
    static clampToRange(value, domain) {
        return Math.min(Math.max(value, domain[0]), domain[1])
    }

    /**
     * Linearly interpolates between two scalar values.
     *
     * @param {number} start Start scalar.
     * @param {number} end End scalar.
     * @param {number} ratio Interpolation ratio.
     * @returns {number} Interpolated scalar.
     * @internal
     */
    static lerp(start, end, ratio) {
        return start + (end - start) * ratio
    }

    /**
     * Returns the squared Euclidean distance between two 3D points.
     *
     * @param {number[]} a First point.
     * @param {number[]} b Second point.
     * @returns {number} Squared distance.
     * @internal
     */
    static pointDistanceSquared(a, b) {
        return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2
    }

    /**
     * Finds the B-spline knot span index containing one parameter.
     *
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} controlPointMaxIndex Last control-point index.
     * @param {number} degree Curve degree.
     * @param {number} parameter Parameter value.
     * @returns {number} Knot span index.
     * @internal
     */
    static findBsplineSpan(knotVector, controlPointMaxIndex, degree, parameter) {
        const hint = GeometryMath.#lastLocatedFlatSpan
        if (hint >= degree && hint <= controlPointMaxIndex && parameter > knotVector[hint] && parameter < knotVector[hint + 1]) {
            return hint
        }
        if (degree === controlPointMaxIndex || parameter >= knotVector[controlPointMaxIndex + 1]) {
            return controlPointMaxIndex
        }

        const firstKnot = knotVector[degree]
        if (!(parameter > firstKnot)) {
            if (parameter <= firstKnot) {
                return degree
            }
            // For NaN both comparisons are false. The original two-sided search
            // returned its initial midpoint without entering the loop.
            return Math.floor((degree + controlPointMaxIndex + 1) / 2)
        }

        let low = degree
        let high = controlPointMaxIndex + 1
        while (high - low > 1) {
            const middle = low + ((high - low) >>> 1)
            if (parameter < knotVector[middle]) {
                high = middle
            } else {
                low = middle
            }
        }
        GeometryMath.#lastLocatedFlatSpan = low
        return low
    }

    /**
     * Linearly interpolates two 3D points.
     *
     * @param {number[]} start Start point.
     * @param {number[]} end End point.
     * @param {number} ratio Interpolation ratio.
     * @returns {number[]} Interpolated point.
     * @internal
     */
    static interpolatePoint(start, end, ratio) {
        return start.map((value, index) => value + (end[index] - value) * ratio)
    }

    /**
     * Reads a STEP cartesian point into a numeric vector.
     *
     * @param {object|null} cartesianPoint STEP point entity.
     * @returns {number[]} XYZ coordinates.
     * @internal
     */
    static cartesianPointValue(cartesianPoint) {
        return Vector3.readStep(cartesianPoint?.linkedArgs?.[1] ?? [0, 0, 0])
    }

    /**
     * Reads a STEP direction into a numeric vector.
     *
     * @param {object|null} direction STEP direction entity.
     * @param {number[]} fallback Value used when the direction is missing.
     * @returns {number[]} Direction vector.
     * @internal
     */
    static directionValue(direction, fallback) {
        const vector = direction?.linkedArgs?.[1]
        if (!Array.isArray(vector) || vector.length < 3) {
            return fallback.slice()
        }
        return Vector3.readStep(vector)
    }

    /**
     * Returns the radial direction for a frame angle.
     *
     * Normalize STEP axis placements into an orthonormal frame before analytic
     * evaluation. The surface routines therefore combine the two stored axes directly and do not
     * renormalize the result. A second normalization would change the rounded components.
     * The paired sine and cosine share one argument reduction with the same rounding as the scalar functions.
     *
     * @param {{xAxis: number[], yAxis: number[]}} frame Analytic frame descriptor.
     * @param {number} angle Angle in radians.
     * @returns {number[]} New frame radial direction.
     * @internal
     */
    static radialDirection(frame, angle) {
        const trigonometry = GeometryMath.#trigonometry
        Trigonometry.sinCosInto(angle, trigonometry, 0)
        const sine = trigonometry[0]
        const cosine = trigonometry[1]
        const { xAxis, yAxis } = frame
        // Vector3.add(Vector3.scale(xAxis, cos), Vector3.scale(yAxis, sin)) per component.
        return [xAxis[0] * cosine + yAxis[0] * sine, xAxis[1] * cosine + yAxis[1] * sine, xAxis[2] * cosine + yAxis[2] * sine]
    }

    /**
     * Computes the Euclidean length of a 3D vector.
     *
     * @param {number[]} vector Input vector.
     * @returns {number} Vector length.
     * @internal
     */
    static vectorLength(vector) {
        return Math.hypot(vector[0], vector[1], vector[2])
    }
}
