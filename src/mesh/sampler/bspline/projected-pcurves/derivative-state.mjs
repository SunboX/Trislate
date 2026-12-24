import { BsplineBasis } from '../../../../brep/surfaces/bspline/evaluation/basis-evaluation.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'
import { GeometryMath } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { PeriodicUv } from '../../periodic/wire-domain.mjs'
import { ProjectedPcurveEvaluation } from './iso-pcurve.mjs'
import { evaluateEllipseDerivatives } from '../../../../brep/surfaces/analytic/conics.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'

/** Evaluates analytic and B-spline surface derivatives for curve-on-surface projection. */
export class SurfaceDerivatives {
    /**
     * Evaluates one exact lifted surface derivative state for the projected face-local UV curve.
     *
     * @param {object} surface Hosting surface descriptor.
     * @param {number[]} uv Face-local UV coordinates.
     * @param {number} [derivativeOrder=2] Derivative order used by the operation.
     * @returns {{point: number[], firstU: number[], firstV: number[], secondU: number[], secondV: number[], secondUV: number[]}} Surface derivative state.
     */
    static evaluateSurface(surface, uv, derivativeOrder = 2) {
        switch (surface?.type) {
            case 'linear_extrusion':
                return SurfaceDerivatives.#evaluateLinearExtrusion(surface, uv, derivativeOrder)
            case 'surface_of_revolution':
                return SurfaceDerivatives.#evaluateRevolution(surface, uv, derivativeOrder)
            case 'bspline_surface':
                return SurfaceDerivatives.#evaluateBspline(surface, uv, derivativeOrder)
            case 'plane':
                return SurfaceDerivatives.#evaluatePlane(surface, uv, derivativeOrder)
            case 'cylinder':
                return SurfaceDerivatives.#evaluateCylinder(surface, uv, derivativeOrder)
            case 'cone':
                return SurfaceDerivatives.#evaluateCone(surface, uv, derivativeOrder)
            case 'sphere':
                return SurfaceDerivatives.#evaluateSphere(surface, uv, derivativeOrder)
            case 'torus':
                return SurfaceDerivatives.#evaluateTorus(surface, uv, derivativeOrder)
            default: {
                const point = AnalyticGeometry.evaluateSurface(surface, uv).position
                return {
                    point,
                    firstU: [0, 0, 0],
                    firstV: [0, 0, 0],
                    secondU: [0, 0, 0],
                    secondV: [0, 0, 0],
                    secondUV: [0, 0, 0],
                    thirdU: [0, 0, 0],
                    thirdV: [0, 0, 0],
                    thirdUUV: [0, 0, 0],
                    thirdUVV: [0, 0, 0]
                }
            }
        }
    }

    /**
     * Evaluates derivatives of a general surface of revolution in the angle/basis-curve axes.
     *
     * @param {object} surface Surface-of-revolution descriptor.
     * @param {number[]} uv Angle and basis-curve parameters.
     * @returns {{point: number[], firstU: number[], firstV: number[], secondU: number[], secondV: number[], secondUV: number[], thirdU: number[], thirdV: number[], thirdUUV: number[], thirdUVV: number[]}} Surface derivative state.
     */
    static #evaluateRevolution(surface, uv) {
        const u = uv?.[0] ?? 0
        const v = uv?.[1] ?? 0
        const curveState = SurfaceDerivatives.evaluateSupportingCurve(surface?.basisCurve, v)
        const curveThird = SurfaceDerivatives.#evaluateSupportingCurveThirdDerivative(surface?.basisCurve, v)
        const point = SurfaceDerivatives.#rotateAroundAxis(curveState.point, surface.origin, surface.zAxis, u, true)
        const firstV = SurfaceDerivatives.#rotateAroundAxis(curveState.tangent, [0, 0, 0], surface.zAxis, u, false)
        const secondV = SurfaceDerivatives.#rotateAroundAxis(curveState.secondDerivative, [0, 0, 0], surface.zAxis, u, false)
        const thirdV = SurfaceDerivatives.#rotateAroundAxis(curveThird, [0, 0, 0], surface.zAxis, u, false)
        const radial = ProjectionGeometry.subtractVectors(point, ProjectionGeometry.addVectors(surface.origin, ProjectionGeometry.scaleVector(surface.zAxis, ProjectionGeometry.dotVector(ProjectionGeometry.subtractVectors(point, surface.origin), surface.zAxis))))
        const firstU = Vector3.cross(surface.zAxis, radial)
        const secondU = Vector3.cross(surface.zAxis, firstU)
        const thirdU = Vector3.cross(surface.zAxis, secondU)
        const secondUV = Vector3.cross(surface.zAxis, firstV)
        const thirdUUV = Vector3.cross(surface.zAxis, secondUV)
        const thirdUVV = Vector3.cross(surface.zAxis, secondV)

        return { point, firstU, firstV, secondU, secondV, secondUV, thirdU, thirdV, thirdUUV, thirdUVV }
    }

    /**
     * Evaluates projected linear extrusion surface derivative state.
     * @param {object} surface Support surface descriptor for this operation with `basisCurve`, `extrusionVector`.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @param {number} [derivativeOrder=2] Derivative order used by the operation.
     * @returns {{ point: number[], firstU: unknown, firstV: unknown, secondU: unknown, secondV: number[], secondUV: number[], thirdU: number[], thirdV: number[], thirdUUV: number[], thirdUVV: number[] }} Projected linear extrusion surface derivative state.
     */
    static #evaluateLinearExtrusion(surface, uv, derivativeOrder = 2) {
        const curveState = SurfaceDerivatives.evaluateSupportingCurve(surface?.basisCurve, uv?.[0] ?? 0)
        const thirdDerivative = derivativeOrder >= 3 ? SurfaceDerivatives.#evaluateSupportingCurveThirdDerivative(surface?.basisCurve, uv?.[0] ?? 0) : [0, 0, 0]
        return {
            point: ProjectionGeometry.addVectors(curveState.point, ProjectionGeometry.scaleVector(surface.extrusionVector ?? [0, 0, 0], uv?.[1] ?? 0)),
            firstU: curveState.tangent,
            firstV: (surface?.extrusionVector ?? [0, 0, 0]).slice(),
            secondU: curveState.secondDerivative,
            secondV: [0, 0, 0],
            secondUV: [0, 0, 0],
            thirdU: thirdDerivative,
            thirdV: [0, 0, 0],
            thirdUUV: [0, 0, 0],
            thirdUVV: [0, 0, 0]
        }
    }

    /**
     * Evaluates projected plane surface derivative state.
     * @param {object} surface Support surface descriptor for this operation with `xAxis`, `yAxis`.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @param {number} [derivativeOrder=2] Derivative order used by the operation.
     * @returns {{ point: number[], firstU: unknown, firstV: unknown, secondU: number[], secondV: number[], secondUV: number[], thirdU: number[], thirdV: number[], thirdUUV: number[], thirdUVV: number[] }} Projected plane surface derivative state.
     */
    static #evaluatePlane(surface, uv, derivativeOrder = 2) {
        return {
            point: AnalyticGeometry.evaluateSurface(surface, uv).position,
            firstU: (surface?.xAxis ?? [1, 0, 0]).slice(),
            firstV: (surface?.yAxis ?? [0, 1, 0]).slice(),
            secondU: [0, 0, 0],
            secondV: [0, 0, 0],
            secondUV: [0, 0, 0],
            thirdU: [0, 0, 0],
            thirdV: [0, 0, 0],
            thirdUUV: [0, 0, 0],
            thirdUVV: [0, 0, 0]
        }
    }

    /**
     * Evaluates projected cylinder surface derivative state.
     * @param {object} surface Support surface descriptor for this operation with `radius`, `zAxis`.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @param {number} [derivativeOrder=2] Derivative order used by the operation.
     * @returns {{ point: number[], firstU: number[], firstV: unknown, secondU: number[], secondV: number[], secondUV: number[], thirdU: number[], thirdV: number[], thirdUUV: number[], thirdUVV: number[] }} Projected cylinder surface derivative state.
     */
    static #evaluateCylinder(surface, uv, derivativeOrder = 2) {
        const radial = SurfaceDerivatives.#angularFrame(surface, uv?.[0] ?? 0)
        const tangent = SurfaceDerivatives.#angularFrameTangent(surface, uv?.[0] ?? 0)
        const firstU = ProjectionGeometry.scaleVector(tangent, surface?.radius ?? 0)

        return {
            point: AnalyticGeometry.evaluateSurface(surface, uv).position,
            firstU,
            firstV: (surface?.zAxis ?? [0, 0, 1]).slice(),
            secondU: ProjectionGeometry.scaleVector(radial, -(surface?.radius ?? 0)),
            secondV: [0, 0, 0],
            secondUV: [0, 0, 0],
            thirdU: ProjectionGeometry.scaleVector(firstU, -1),
            thirdV: [0, 0, 0],
            thirdUUV: [0, 0, 0],
            thirdUVV: [0, 0, 0]
        }
    }

    /**
     * Evaluates projected cone surface derivative state.
     * @param {object} surface Support surface descriptor for this operation with `semiAngle`, `radius`, `zAxis`.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @param {number} [derivativeOrder=2] Derivative order used by the operation.
     * @returns {{ point: number[], firstU: number[], firstV: number[], secondU: number[], secondV: number[], secondUV: number[], thirdU: number[], thirdV: number[], thirdUUV: number[], thirdUVV: number[] }} Projected cone surface derivative state.
     */
    static #evaluateCone(surface, uv, derivativeOrder = 2) {
        const radial = SurfaceDerivatives.#angularFrame(surface, uv?.[0] ?? 0)
        const tangent = SurfaceDerivatives.#angularFrameTangent(surface, uv?.[0] ?? 0)
        const slope = Math.tan(surface?.semiAngle ?? 0)
        const radius = (surface?.radius ?? 0) + slope * (uv?.[1] ?? 0)
        const firstU = ProjectionGeometry.scaleVector(tangent, radius)

        return {
            point: AnalyticGeometry.evaluateSurface(surface, uv).position,
            firstU,
            firstV: ProjectionGeometry.addVectors((surface?.zAxis ?? [0, 0, 1]).slice(), ProjectionGeometry.scaleVector(radial, slope)),
            secondU: ProjectionGeometry.scaleVector(radial, -radius),
            secondV: [0, 0, 0],
            secondUV: ProjectionGeometry.scaleVector(tangent, slope),
            thirdU: ProjectionGeometry.scaleVector(firstU, -1),
            thirdV: [0, 0, 0],
            thirdUUV: ProjectionGeometry.scaleVector(radial, -slope),
            thirdUVV: [0, 0, 0]
        }
    }

    /**
     * Evaluates projected sphere surface derivative state.
     * @param {object} surface Support surface descriptor for this operation with `zAxis`, `radius`, `origin`.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @param {number} [derivativeOrder=2] Derivative order used by the operation.
     * @returns {{ point: number[], firstU: number[], firstV: number[], secondU: number[], secondV: number[], secondUV: number[], thirdU: number[], thirdV: number[], thirdUUV: number[], thirdUVV: number[] }} Projected sphere surface derivative state.
     */
    static #evaluateSphere(surface, uv, derivativeOrder = 2) {
        const majorRadial = SurfaceDerivatives.#angularFrame(surface, uv?.[0] ?? 0)
        const tangent = SurfaceDerivatives.#angularFrameTangent(surface, uv?.[0] ?? 0)
        const cosine = Math.cos(uv?.[1] ?? 0)
        const sine = Math.sin(uv?.[1] ?? 0)
        const radius = surface?.radius ?? 0
        const radial = ProjectionGeometry.addVectors(ProjectionGeometry.scaleVector(majorRadial, cosine), ProjectionGeometry.scaleVector(surface?.zAxis ?? [0, 0, 1], sine))

        return {
            point: ProjectionGeometry.addVectors(surface?.origin ?? [0, 0, 0], ProjectionGeometry.scaleVector(radial, radius)),
            firstU: ProjectionGeometry.scaleVector(tangent, radius * cosine),
            firstV: ProjectionGeometry.addVectors(ProjectionGeometry.scaleVector(majorRadial, -radius * sine), ProjectionGeometry.scaleVector(surface?.zAxis ?? [0, 0, 1], radius * cosine)),
            secondU: ProjectionGeometry.scaleVector(majorRadial, -radius * cosine),
            secondV: ProjectionGeometry.scaleVector(radial, -radius),
            secondUV: ProjectionGeometry.scaleVector(tangent, -radius * sine),
            thirdU: ProjectionGeometry.scaleVector(tangent, -radius * cosine),
            thirdV: ProjectionGeometry.addVectors(ProjectionGeometry.scaleVector(majorRadial, -radius * cosine), ProjectionGeometry.scaleVector(surface?.zAxis ?? [0, 0, 1], -radius * sine)),
            thirdUUV: ProjectionGeometry.scaleVector(majorRadial, radius * sine),
            thirdUVV: ProjectionGeometry.scaleVector(tangent, -radius * cosine)
        }
    }

    /**
     * Evaluates projected torus surface derivative state.
     * @param {object} surface Support surface descriptor for this operation with `minorRadius`, `zAxis`, `majorRadius`.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @param {number} [derivativeOrder=2] Derivative order used by the operation.
     * @returns {{ point: number[], firstU: number[], firstV: number[], secondU: number[], secondV: number[], secondUV: number[], thirdU: number[], thirdV: number[], thirdUUV: number[], thirdUVV: number[] }} Projected torus surface derivative state.
     */
    static #evaluateTorus(surface, uv, derivativeOrder = 2) {
        const majorRadial = SurfaceDerivatives.#angularFrame(surface, uv?.[0] ?? 0)
        const tangent = SurfaceDerivatives.#angularFrameTangent(surface, uv?.[0] ?? 0)
        const cosine = Math.cos(uv?.[1] ?? 0)
        const sine = Math.sin(uv?.[1] ?? 0)
        const radialScale = (surface?.majorRadius ?? 0) + (surface?.minorRadius ?? 0) * cosine

        return {
            point: AnalyticGeometry.evaluateSurface(surface, uv).position,
            firstU: ProjectionGeometry.scaleVector(tangent, radialScale),
            firstV: ProjectionGeometry.addVectors(
                ProjectionGeometry.scaleVector(majorRadial, -(surface?.minorRadius ?? 0) * sine),
                ProjectionGeometry.scaleVector(surface?.zAxis ?? [0, 0, 1], (surface?.minorRadius ?? 0) * cosine)
            ),
            secondU: ProjectionGeometry.scaleVector(majorRadial, -radialScale),
            secondV: ProjectionGeometry.addVectors(
                ProjectionGeometry.scaleVector(majorRadial, -(surface?.minorRadius ?? 0) * cosine),
                ProjectionGeometry.scaleVector(surface?.zAxis ?? [0, 0, 1], -(surface?.minorRadius ?? 0) * sine)
            ),
            secondUV: ProjectionGeometry.scaleVector(tangent, -(surface?.minorRadius ?? 0) * sine),
            thirdU: ProjectionGeometry.scaleVector(tangent, -radialScale),
            thirdV: ProjectionGeometry.addVectors(
                ProjectionGeometry.scaleVector(majorRadial, (surface?.minorRadius ?? 0) * sine),
                ProjectionGeometry.scaleVector(surface?.zAxis ?? [0, 0, 1], -(surface?.minorRadius ?? 0) * cosine)
            ),
            thirdUUV: ProjectionGeometry.scaleVector(majorRadial, (surface?.minorRadius ?? 0) * sine),
            thirdUVV: ProjectionGeometry.scaleVector(tangent, -(surface?.minorRadius ?? 0) * cosine)
        }
    }

    /**
     * Evaluates projected B-spline surface derivative state.
     * @param {object} surface Support surface descriptor for this operation with `uDegree`, `vDegree`, `controlPoints`.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @param {number} [derivativeOrder=2] Derivative order used by the operation.
     * @returns {{ point: number[], firstU: number[], firstV: number[], secondU: number[], secondV: number[], secondUV: number[], thirdU: number[], thirdV: number[], thirdUUV: number[], thirdUVV: number[] }} Projected B-spline surface derivative state.
     */
    static #evaluateBspline(surface, uv, derivativeOrder = 2) {
        const u = ProjectionGeometry.clampCoordinate(uv?.[0] ?? 0, surface?.uDomain)
        const v = ProjectionGeometry.clampCoordinate(uv?.[1] ?? 0, surface?.vDomain)
        const controlPointMaxU = Math.max((surface?.controlPoints?.length ?? 1) - 1, 0)
        const controlPointMaxV = Math.max((surface?.controlPoints?.[0]?.length ?? 1) - 1, 0)
        const uSpan = GeometryMath.findBsplineSpan(surface?.uKnotVector ?? [u, u], controlPointMaxU, surface?.uDegree ?? 1, u)
        const vSpan = GeometryMath.findBsplineSpan(surface?.vKnotVector ?? [v, v], controlPointMaxV, surface?.vDegree ?? 1, v)
        const maximumDerivativeOrder = Math.max(0, Math.min(Number(derivativeOrder) || 0, 3))
        const uBasis = BsplineBasis.evaluateBasisFunctionDerivatives(surface?.uKnotVector ?? [u, u], uSpan, u, surface?.uDegree ?? 1, maximumDerivativeOrder)
        const vBasis = BsplineBasis.evaluateBasisFunctionDerivatives(surface?.vKnotVector ?? [v, v], vSpan, v, surface?.vDegree ?? 1, maximumDerivativeOrder)
        const weighted00 = [0, 0, 0, 0]
        const weighted10 = [0, 0, 0, 0]
        const weighted01 = [0, 0, 0, 0]
        const weighted20 = [0, 0, 0, 0]
        const weighted11 = [0, 0, 0, 0]
        const weighted02 = [0, 0, 0, 0]
        const weighted30 = [0, 0, 0, 0]
        const weighted03 = [0, 0, 0, 0]
        const weighted21 = [0, 0, 0, 0]
        const weighted12 = [0, 0, 0, 0]

        for (let localU = 0; localU <= (surface?.uDegree ?? 1); localU += 1) {
            const rowIndex = uSpan - (surface?.uDegree ?? 1) + localU
            for (let localV = 0; localV <= (surface?.vDegree ?? 1); localV += 1) {
                const columnIndex = vSpan - (surface?.vDegree ?? 1) + localV
                const point = surface?.controlPoints?.[rowIndex]?.[columnIndex]
                if (!point) {
                    continue
                }

                const weight = surface?.weights?.[rowIndex]?.[columnIndex] ?? 1
                SurfaceDerivatives.#accumulateWeightedBspline(weighted00, point, weight, (uBasis[0]?.[localU] ?? 0) * (vBasis[0]?.[localV] ?? 0))
                SurfaceDerivatives.#accumulateWeightedBspline(weighted10, point, weight, (uBasis[1]?.[localU] ?? 0) * (vBasis[0]?.[localV] ?? 0))
                SurfaceDerivatives.#accumulateWeightedBspline(weighted01, point, weight, (uBasis[0]?.[localU] ?? 0) * (vBasis[1]?.[localV] ?? 0))
                SurfaceDerivatives.#accumulateWeightedBspline(weighted20, point, weight, (uBasis[2]?.[localU] ?? 0) * (vBasis[0]?.[localV] ?? 0))
                SurfaceDerivatives.#accumulateWeightedBspline(weighted11, point, weight, (uBasis[1]?.[localU] ?? 0) * (vBasis[1]?.[localV] ?? 0))
                SurfaceDerivatives.#accumulateWeightedBspline(weighted02, point, weight, (uBasis[0]?.[localU] ?? 0) * (vBasis[2]?.[localV] ?? 0))
                SurfaceDerivatives.#accumulateWeightedBspline(weighted30, point, weight, (uBasis[3]?.[localU] ?? 0) * (vBasis[0]?.[localV] ?? 0))
                SurfaceDerivatives.#accumulateWeightedBspline(weighted03, point, weight, (uBasis[0]?.[localU] ?? 0) * (vBasis[3]?.[localV] ?? 0))
                SurfaceDerivatives.#accumulateWeightedBspline(weighted21, point, weight, (uBasis[2]?.[localU] ?? 0) * (vBasis[1]?.[localV] ?? 0))
                SurfaceDerivatives.#accumulateWeightedBspline(weighted12, point, weight, (uBasis[1]?.[localU] ?? 0) * (vBasis[2]?.[localV] ?? 0))
            }
        }

        const weight00 = Math.abs(weighted00[3]) > 1e-12 ? weighted00[3] : 1
        const point = ProjectionGeometry.scaleVector(weighted00.slice(0, 3), 1 / weight00)
        const firstU = ProjectionGeometry.scaleVector(ProjectionGeometry.subtractVectors(weighted10.slice(0, 3), ProjectionGeometry.scaleVector(point, weighted10[3])), 1 / weight00)
        const firstV = ProjectionGeometry.scaleVector(ProjectionGeometry.subtractVectors(weighted01.slice(0, 3), ProjectionGeometry.scaleVector(point, weighted01[3])), 1 / weight00)
        const secondU = ProjectionGeometry.scaleVector(
            ProjectionGeometry.subtractVectors(weighted20.slice(0, 3), ProjectionGeometry.addVectors(ProjectionGeometry.scaleVector(firstU, 2 * weighted10[3]), ProjectionGeometry.scaleVector(point, weighted20[3]))),
            1 / weight00
        )
        const secondV = ProjectionGeometry.scaleVector(
            ProjectionGeometry.subtractVectors(weighted02.slice(0, 3), ProjectionGeometry.addVectors(ProjectionGeometry.scaleVector(firstV, 2 * weighted01[3]), ProjectionGeometry.scaleVector(point, weighted02[3]))),
            1 / weight00
        )
        const secondUV = ProjectionGeometry.scaleVector(
            ProjectionGeometry.subtractVectors(
                weighted11.slice(0, 3),
                ProjectionGeometry.addVectors(ProjectionGeometry.scaleVector(firstU, weighted01[3]), ProjectionGeometry.scaleVector(firstV, weighted10[3]), ProjectionGeometry.scaleVector(point, weighted11[3]))
            ),
            1 / weight00
        )
        const thirdU = weighted30.slice(0, 3)
        const thirdV = weighted03.slice(0, 3)
        const thirdUUV = weighted21.slice(0, 3)
        const thirdUVV = weighted12.slice(0, 3)

        return {
            point,
            firstU,
            firstV,
            secondU,
            secondV,
            secondUV,
            thirdU,
            thirdV,
            thirdUUV,
            thirdUVV
        }
    }

    /**
     * Computes accumulate projected B-spline surface weighted derivative for derivative state.
     * @param {number[]} target Target used by the operation.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {number} weight Weight used by the operation.
     * @param {number} basis Basis used by the operation.
     * @returns {void}
     */
    static #accumulateWeightedBspline(target, point, weight, basis) {
        target[0] += point[0] * weight * basis
        target[1] += point[1] * weight * basis
        target[2] += point[2] * weight * basis
        target[3] += weight * basis
    }

    /**
     * Evaluates the basis point and first two derivatives used by the lifted surface adaptor.
     * @param {object} curve Supporting curve.
     * @param {number} parameter Basis parameter.
     * @returns {object} Point, tangent and second derivative.
     */
    static evaluateSupportingCurve(curve, parameter) {
        switch (curve?.type) {
            case 'bspline_curve': {
                const derivatives = BsplineCurve.evaluateDerivatives(curve, parameter, 2)
                return {
                    point: derivatives[0] ?? [0, 0, 0],
                    tangent: derivatives[1] ?? [0, 0, 0],
                    secondDerivative: derivatives[2] ?? [0, 0, 0]
                }
            }
            case 'line':
                return {
                    point: curve.origin.map((value, axis) => value + (curve.direction?.[axis] ?? 0) * parameter),
                    tangent: (curve.direction ?? [0, 0, 0]).slice(),
                    secondDerivative: [0, 0, 0]
                }
            case 'circle': {
                const frame = SurfaceDerivatives.#angularFrame(curve, parameter)
                const tangent = SurfaceDerivatives.#angularFrameTangent(curve, parameter)
                const radius = curve?.radius ?? 0
                return {
                    point: ProjectionGeometry.addVectors(curve?.origin ?? [0, 0, 0], ProjectionGeometry.scaleVector(frame, radius)),
                    tangent: ProjectionGeometry.scaleVector(tangent, radius),
                    secondDerivative: ProjectionGeometry.scaleVector(frame, -radius)
                }
            }
            case 'ellipse': {
                // Second-order ellipse evaluation forms each radius-scaled axis before adding the location.
                const derivatives = evaluateEllipseDerivatives(curve, parameter)
                return {
                    point: derivatives[0],
                    tangent: derivatives[1],
                    secondDerivative: derivatives[2]
                }
            }
            default: {
                const point = BsplineCurve.evaluatePoint(curve, parameter)
                return {
                    point,
                    tangent: [0, 0, 0],
                    secondDerivative: [0, 0, 0]
                }
            }
        }
    }

    /**
     * Evaluates the third derivative of one projected supporting curve when available.
     *
     * @param {object|null} curve Supporting curve descriptor.
     * @param {number} parameter Supporting-curve parameter.
     * @returns {number[]} Third derivative vector.
     * @private
     */
    static #evaluateSupportingCurveThirdDerivative(curve, parameter) {
        switch (curve?.type) {
            case 'bspline_curve': {
                const derivatives = BsplineCurve.evaluateDerivatives(curve, parameter, 3)
                return derivatives[3] ?? [0, 0, 0]
            }
            case 'circle': {
                const tangent = SurfaceDerivatives.#angularFrameTangent(curve, parameter)
                return ProjectionGeometry.scaleVector(tangent, -(curve?.radius ?? 0))
            }
            case 'ellipse':
                // Third-order ellipse evaluation is the negated tangent with the same axis/radius products.
                return evaluateEllipseDerivatives(curve, parameter)[3]
            default:
                return [0, 0, 0]
        }
    }

    /**
     * Resolves projected angular frame.
     * @param {object} surface Support surface descriptor for this operation with `xAxis`, `yAxis`.
     * @param {number} angle Angle used by the operation.
     * @returns {number[]} Projected angular frame.
     */
    static #angularFrame(surface, angle) {
        return ProjectionGeometry.addVectors(
            ProjectionGeometry.scaleVector(surface?.xAxis ?? [1, 0, 0], Math.cos(angle)),
            ProjectionGeometry.scaleVector(surface?.yAxis ?? [0, 1, 0], Math.sin(angle))
        )
    }

    /**
     * Resolves projected angular frame tangent.
     * @param {object} surface Support surface descriptor for this operation with `xAxis`, `yAxis`.
     * @param {number} angle Angle used by the operation.
     * @returns {number[]} Projected angular frame tangent.
     */
    static #angularFrameTangent(surface, angle) {
        return ProjectionGeometry.addVectors(
            ProjectionGeometry.scaleVector(surface?.xAxis ?? [1, 0, 0], -Math.sin(angle)),
            ProjectionGeometry.scaleVector(surface?.yAxis ?? [0, 1, 0], Math.cos(angle))
        )
    }

    /**
     * Rotates a point or vector around an axis using Rodrigues' formula.
     *
     * @param {number[]} value Point or vector.
     * @param {number[]} origin Rotation origin.
     * @param {number[]} direction Unit rotation direction.
     * @param {number} angle Rotation angle.
     * @param {boolean} translate Whether `value` is a point requiring origin translation.
     * @returns {number[]} Rotated value.
     * @private
     */
    static #rotateAroundAxis(value, origin, direction, angle, translate) {
        const vector = translate ? ProjectionGeometry.subtractVectors(value, origin) : value
        const cosine = Math.cos(angle)
        const sine = Math.sin(angle)
        const cross = Vector3.cross(direction, vector)
        const projection = ProjectionGeometry.dotVector(direction, vector) * (1 - cosine)
        const rotated = vector.map(
            (component, axis) => component * cosine + cross[axis] * sine + direction[axis] * projection
        )
        return translate ? ProjectionGeometry.addVectors(origin, rotated) : rotated
    }
}

/** Resolves and evaluates parameters, coordinate roots, and basis data for projected pcurves. */
export class ProjectionGeometry {
    /**
     * Resolves projected B-spline curve on surface curve intervals.
     * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates with `knotVector`.
     * @param {number} lower Lower used by the operation.
     * @param {number} upper Upper used by the operation.
     * @returns {unknown} Value produced by the current projected B-spline curve on surface curve intervals.
     */
    static resolveCurveIntervals(pcurve, lower, upper) {
        return [...new Set((pcurve?.knotVector ?? []).filter((value) => value > lower + 1e-12 && value < upper - 1e-12))].sort((left, right) => left - right)
    }

    /**
     * Resolves projected B-spline curve on surface surface targets.
     * @param {object} surface Support surface descriptor for this operation with `uKnotVector`, `vKnotVector`, `basisCurve`.
     * @returns {{ uTargets: unknown[], vTargets: unknown[] }} Projected B-spline curve on surface surface targets.
     */
    static resolveSurfaceTargets(surface) {
        if (surface?.type === 'bspline_surface') {
            return {
                uTargets: ProjectionGeometry.#resolveInteriorTargets(surface?.uKnotVector),
                vTargets: ProjectionGeometry.#resolveInteriorTargets(surface?.vKnotVector)
            }
        }

        if (surface?.type === 'linear_extrusion') {
            return {
                uTargets: ProjectionGeometry.#resolveInteriorTargets(surface?.basisCurve?.knotVector),
                vTargets: []
            }
        }

        return {
            uTargets: [],
            vTargets: []
        }
    }

    /**
     * Resolves projected B-spline curve on surface interior targets.
     * @param {unknown} values Values used by the operation.
     * @returns {unknown} Value produced by the current projected B-spline curve on surface interior targets.
     */
    static #resolveInteriorTargets(values) {
        const uniqueValues = [...new Set((values ?? []).map((value) => Number(value)).filter((value) => Number.isFinite(value)))].sort((left, right) => left - right)
        return uniqueValues.slice(1, -1)
    }

    /**
     * Appends the projected B-spline curve on surface coordinate roots.
     * @param {unknown} parameters Parameters used by the operation.
     * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates with `controlPoints`.
     * @param {number} axisIndex Index or identity for axis.
     * @param {unknown} target Target used by the operation.
     * @param {number} lower Lower used by the operation.
     * @param {number} upper Upper used by the operation.
     * @returns {void}
     */
    static appendCoordinateRoots(parameters, pcurve, axisIndex, target, lower, upper) {
        ProjectionGeometry.appendCoordinateRootsFromEvaluation(
            parameters,
            (parameter) => ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter),
            Math.max((pcurve?.controlPoints?.length ?? 0) * 16, 64),
            axisIndex,
            target,
            lower,
            upper
        )
    }

    /**
     * Appends the projected curve on surface coordinate roots from evaluation.
     * @param {number[]} parameters Parameters used by the operation.
     * @param {(parameter: unknown) => number[]} evaluateUv Evaluate UV used by the operation.
     * @param {number} sampleCount Sample count used by the operation.
     * @param {number} axisIndex Index or identity for axis.
     * @param {number} target Target used by the operation.
     * @param {number} lower Lower used by the operation.
     * @param {number} upper Upper used by the operation.
     * @returns {void}
     */
    static appendCoordinateRootsFromEvaluation(parameters, evaluateUv, sampleCount, axisIndex, target, lower, upper) {
        const tolerance = 1e-7
        let previousParameter = lower
        let previousValue = evaluateUv(lower)[axisIndex] - target

        if (Math.abs(previousValue) <= tolerance) {
            parameters.push(lower)
        }

        for (let sampleIndex = 1; sampleIndex <= sampleCount; sampleIndex += 1) {
            const parameter = lower + ((upper - lower) * sampleIndex) / sampleCount
            const currentValue = evaluateUv(parameter)[axisIndex] - target
            if (Math.abs(currentValue) <= tolerance) {
                parameters.push(parameter)
            } else if ((previousValue < 0 && currentValue > 0) || (previousValue > 0 && currentValue < 0)) {
                parameters.push(ProjectionGeometry.#resolveCoordinateRootFromEvaluation(evaluateUv, axisIndex, target, previousParameter, parameter))
            }

            previousParameter = parameter
            previousValue = currentValue
        }
    }

    /**
     * Resolves projected curve on surface coordinate root from evaluation.
     * @param {(parameter: unknown) => number[]} evaluateUv Evaluate UV used by the operation.
     * @param {unknown} axisIndex Index or identity for axis.
     * @param {number} target Target used by the operation.
     * @param {unknown} lower Lower used by the operation.
     * @param {unknown} upper Upper used by the operation.
     * @returns {number} Projected curve on surface coordinate root from evaluation.
     */
    static #resolveCoordinateRootFromEvaluation(evaluateUv, axisIndex, target, lower, upper) {
        let left = lower
        let right = upper
        let leftValue = evaluateUv(left)[axisIndex] - target

        for (let iteration = 0; iteration < 32; iteration += 1) {
            const midpoint = (left + right) * 0.5
            const midpointValue = evaluateUv(midpoint)[axisIndex] - target
            if (Math.abs(midpointValue) <= 1e-9) {
                return midpoint
            }

            if ((leftValue < 0 && midpointValue > 0) || (leftValue > 0 && midpointValue < 0)) {
                right = midpoint
            } else {
                left = midpoint
                leftValue = midpointValue
            }
        }

        return (left + right) * 0.5
    }

    /**
     * Computes dedupe sorted projected B-spline curve on surface parameters for derivative state.
     * @param {number[]} parameters Parameters used by the operation.
     * @returns {number[]} Value produced by the current operation.
     */
    static dedupeSortedParameters(parameters) {
        return parameters
            .slice()
            .sort((left, right) => left - right)
            .filter((value, index, values) => index === 0 || Math.abs(value - values[index - 1]) > 1e-7)
    }

    /**
     * Computes clamp projected B-spline curve on surface coordinate for derivative state.
     * @param {unknown} value Input value to evaluate or validate.
     * @param {number[]} domain Admissible parameter range for the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static clampCoordinate(value, domain) {
        if (!Array.isArray(domain) || domain.length < 2) {
            return value
        }

        return Math.min(Math.max(value, domain[0]), domain[1])
    }

    /**
     * Computes clamp projected B-spline curve on surface parameter for derivative state.
     * @param {number} value Input value to evaluate or validate.
     * @param {number[]} domain Admissible parameter range for the operation.
     * @returns {number} Value.
     */
    static clampParameter(value, domain) {
        if (!Array.isArray(domain) || domain.length < 2) {
            return value
        }

        return Math.min(Math.max(value, domain[0]), domain[1])
    }

    /**
     * Adds the vectors.
     * @param {...number} vectors Remaining arguments forwarded in order.
     * @returns {number[]} Value.
     */
    static addVectors(...vectors) {
        const result = [0, 0, 0]
        for (const vector of vectors) {
            if (!vector) {
                continue
            }
            result[0] += vector[0] ?? 0
            result[1] += vector[1] ?? 0
            result[2] += vector[2] ?? 0
        }
        return result
    }

    /**
     * Computes subtract vectors for derivative state.
     * @param {number[]} left Left sequence in the calculation.
     * @param {number[]} right Right sequence in the calculation.
     * @returns {number[]} Value.
     */
    static subtractVectors(left, right) {
        return [
            (left?.[0] ?? 0) - (right?.[0] ?? 0),
            (left?.[1] ?? 0) - (right?.[1] ?? 0),
            (left?.[2] ?? 0) - (right?.[2] ?? 0)
        ]
    }

    /**
     * Computes scale vector for derivative state.
     * @param {number[]} vector Direction or displacement components used by the computation.
     * @param {number} factor Factor used by the operation.
     * @returns {number[]} Value.
     */
    static scaleVector(vector, factor) {
        return [(vector?.[0] ?? 0) * factor, (vector?.[1] ?? 0) * factor, (vector?.[2] ?? 0) * factor]
    }

    /**
     * Computes one 3D dot product.
     *
     * @param {number[]} left Left vector.
     * @param {number[]} right Right vector.
     * @returns {number} Dot product.
     */
    static dotVector(left, right) {
        return (left?.[0] ?? 0) * (right?.[0] ?? 0) + (left?.[1] ?? 0) * (right?.[1] ?? 0) + (left?.[2] ?? 0) * (right?.[2] ?? 0)
    }

    /**
     * Resolves the projected UV control net for one shared edge on its hosting surface.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @returns {number[][]} Projected and unwrapped UV control points.
     */
    static resolveControlUvs(curve, surface) {
        const controlPoints = curve?.controlPoints ?? []
        if (controlPoints.length === 0) {
            return []
        }

        return PeriodicUv.unwrapCoordinates(
            controlPoints.map((point) => ({
                uv: AnalyticGeometry.projectToSurface(surface, point)
            })),
            ProjectionGeometry.resolvePeriodicAxes(surface)
        )
    }

    /**
     * Builds one open-uniform knot vector over the source edge interval.
     *
     * @param {number} controlPointCount Target control-point count.
     * @param {number} degree Target B-spline degree.
     * @param {number[]} domain Inclusive parameter interval.
     * @returns {number[]} Open-uniform knot vector.
     */
    static buildOpenUniformKnots(controlPointCount, degree, domain) {
        const [domainStart, domainEnd] = domain ?? [0, 0]
        const knots = []

        for (let repeatIndex = 0; repeatIndex <= degree; repeatIndex += 1) {
            knots.push(domainStart)
        }

        const interiorCount = controlPointCount - degree - 1
        for (let interiorIndex = 1; interiorIndex <= interiorCount; interiorIndex += 1) {
            knots.push(domainStart + (domainEnd - domainStart) * (interiorIndex / (interiorCount + 1)))
        }

        for (let repeatIndex = 0; repeatIndex <= degree; repeatIndex += 1) {
            knots.push(domainEnd)
        }

        return knots
    }

    /**
     * Resolves the parameter period of the meridian that generates a surface of revolution.
     *
     * @param {object} basisCurve Meridian descriptor.
     * @returns {number|null} Period, or `null` for an open meridian.
     */
    static resolveMeridianPeriod(basisCurve) {
        const domain = basisCurve?.domain ?? null
        const span = domain ? domain[1] - domain[0] : Math.PI * 2
        if (basisCurve?.type === 'circle' || basisCurve?.type === 'ellipse') {
            // A trimmed conic is an open meridian, although its supporting curve is periodic.
            return Math.abs(span - Math.PI * 2) <= 1e-9 ? Math.PI * 2 : null
        }
        return basisCurve?.periodic === true && domain ? span : null
    }

    /**
     * Resolves the parameter length after which the profile of an extrusion starts again.
     * @param {object} basisCurve Profile descriptor.
     * @returns {number|null} Period, or `null` for a profile without a period.
     */
    static resolveProfilePeriod(basisCurve) {
        const isConic = basisCurve?.type === 'circle' || basisCurve?.type === 'ellipse'
        if (!isConic && !basisCurve?.periodic && !basisCurve?.parameterPeriodic) {
            return null
        }
        const [first, last] = basisCurve.domain ?? [0, Math.PI * 2]
        return last - first
    }

    /**
     * Resolves the periodic axes for one projected face-local UV curve.
     *
     * @param {object} surface Hosting surface descriptor.
     * @returns {boolean[]} Periodicity flags for the U and V axes.
     */
    static resolvePeriodicAxes(surface) {
        if (surface?.type === 'torus') {
            return [true, true]
        }

        if (
            surface?.type === 'linear_extrusion' &&
            (surface?.basisCurve?.type === 'circle' || surface?.basisCurve?.type === 'ellipse' || surface?.basisCurve?.periodic === true)
        ) {
            return [true, false]
        }

        if (surface?.type === 'surface_of_revolution') {
            // A complete circular meridian closes the support along V as well. Its parameter is an angle,
            // so projected curves that cross the start of the circle continue by a whole turn.
            return [true, ProjectionGeometry.resolveMeridianPeriod(surface.basisCurve) === Math.PI * 2]
        }

        if (surface?.type === 'cylinder' || surface?.type === 'cone' || surface?.type === 'sphere') {
            return [true, false]
        }

        return [false, false]
    }
}

/** Evaluates analytic curve positions and tangents using reusable scratch state. */
export class AnalyticCurveEvaluation {
    static #anglePair = new Float64Array(2)

    /**
     * Allocates the caller-owned point and vectors used by first-order surface evaluation.
     * @returns {{point:number[], firstU:number[], firstV:number[]}} Independently mutable scratch state.
     */
    static createWorkspace() {
        return { point: [0, 0, 0], firstU: [0, 0, 0], firstV: [0, 0, 0] }
    }

    /**
     * Writes the surface point and its U and V partial derivatives into caller-owned arrays.
     * Combine the axes only after scaling the angular coefficients. On a torus, the
     * derivative calculation clips the four radial coefficients near machine precision
     * and preserves the unrounded axial height.
     * @param {{type: string, origin: number[], xAxis: number[], yAxis: number[], zAxis: number[],
     *     radius?: number, semiAngle?: number, minorRadius?: number, majorRadius?: number}} surface
     *     Transferred primitive with an orthonormal frame and its radii and angles in working units.
     * @param {number} u U parameter.
     * @param {number} v V parameter. Cones use slant distance.
     * @param {{point:number[], firstU:number[], firstV:number[]}} state Reusable output arrays.
     * @returns {{point: number[], firstU: number[], firstV: number[]}|null} The updated state, or null for an unsupported support.
     */
    static d1(surface, u, v, state) {
        const x = surface.xAxis,
            y = surface.yAxis,
            z = surface.zAxis,
            origin = surface.origin
        if (surface.type === 'plane') {
            for (let i = 0; i < 3; i++) {
                state.point[i] = u * x[i] + v * y[i] + origin[i]
                state.firstU[i] = x[i]
                state.firstV[i] = y[i]
            }
            return state
        }
        // Analytic surface evaluation shares each angle between the point and both partial derivatives.
        // Keep the U coefficients in locals while the second angle reuses the pair.
        const pair = AnalyticCurveEvaluation.#anglePair
        Trigonometry.sinCosInto(u, pair)
        const su = pair[0]
        const cu = pair[1]
        let a1,
            a2,
            a3 = 0,
            a4 = 0,
            height,
            r1 = 0,
            coneCos = 0
        if (surface.type === 'cylinder') {
            a1 = surface.radius * cu
            a2 = surface.radius * su
            height = v
        } else if (surface.type === 'cone') {
            Trigonometry.sinCosInto(surface.semiAngle, pair)
            const sa = pair[0]
            coneCos = pair[1]
            const radius = surface.radius + v * sa
            a1 = radius * cu
            a2 = radius * su
            height = v * coneCos
            a3 = sa * cu
            a4 = sa * su
        } else if (surface.type === 'sphere' || surface.type === 'torus') {
            const radius = surface.type === 'sphere' ? surface.radius : surface.minorRadius
            Trigonometry.sinCosInto(v, pair)
            r1 = radius * pair[1]
            height = radius * pair[0]
            const radial = surface.type === 'sphere' ? r1 : surface.majorRadius + r1
            a1 = radial * cu
            a2 = radial * su
            a3 = height * cu
            a4 = height * su
            if (surface.type === 'torus') {
                const epsilon = 10 * (radius + surface.majorRadius) * Number.EPSILON
                if (Math.abs(a1) <= epsilon) {
                    a1 = 0
                }
                if (Math.abs(a2) <= epsilon) {
                    a2 = 0
                }
                if (Math.abs(a3) <= epsilon) {
                    a3 = 0
                }
                if (Math.abs(a4) <= epsilon) {
                    a4 = 0
                }
            }
        } else {
            return null
        }
        for (let i = 0; i < 3; i++) {
            state.point[i] = a1 * x[i] + a2 * y[i] + height * z[i] + origin[i]
            state.firstU[i] = -a2 * x[i] + a1 * y[i]
            state.firstV[i] =
                surface.type === 'cylinder'
                    ? z[i]
                    : surface.type === 'cone'
                      ? a3 * x[i] + a4 * y[i] + coneCos * z[i]
                      : -a3 * x[i] - a4 * y[i] + r1 * z[i]
        }
        return state
    }

    /**
     * Evaluates the surface point for the chord test when the surface normal vanishes.
     * @param {object} surface Transferred analytic support.
     * @param {number} u U parameter.
     * @param {number} v V parameter. Cones use slant distance.
     * @param {{point:number[], firstU:number[], firstV:number[]}} state Reusable output arrays.
     * @returns {{point:number[], firstU:number[], firstV:number[]}|null} Updated state, or null for an unsupported surface.
     */
    static d0(surface, u, v, state) {
        if (!AnalyticCurveEvaluation.d1(surface, u, v, state)) {
            return null
        }
        if (surface.type === 'torus') {
            const height = surface.minorRadius * Trigonometry.sin(v)
            const epsilon = 10 * (surface.minorRadius + surface.majorRadius) * Number.EPSILON
            if (Math.abs(height) <= epsilon) {
                // The point-only calculation clips the axial height too. Recompute the position
                // in the original order to avoid subtracting an already rounded height.
                const radius = surface.majorRadius + surface.minorRadius * Trigonometry.cos(v)
                let a1 = radius * Trigonometry.cos(u),
                    a2 = radius * Trigonometry.sin(u)
                if (Math.abs(a1) <= epsilon) {
                    a1 = 0
                }
                if (Math.abs(a2) <= epsilon) {
                    a2 = 0
                }
                for (let i = 0; i < 3; i++) {
                    state.point[i] = a1 * surface.xAxis[i] + a2 * surface.yAxis[i] + 0 * surface.zAxis[i] + surface.origin[i]
                }
            }
        }
        return state
    }
}
