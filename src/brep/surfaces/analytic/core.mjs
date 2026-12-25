import { AnalyticSurfacePosition, CurveGeometry, GeometryMath } from './vector-utils.mjs'
import { AnalyticSurfaceSample } from './evaluation/surface-sample.mjs'
import { ExtrusionParameterTransfer } from './adaptors/swept-surfaces.mjs'
import { LineRevolutionGeometry, projectSphericalParameters, projectToroidalParameters } from './adaptors/revolution-parameters.mjs'
import { StepBsplineGeometry } from '../bspline/curves/step-curves.mjs'
import { BsplineSurface } from '../bspline/evaluation/surface-evaluation.mjs'
import { BsplineSurfaceProjection } from '../bspline/projection/surface-projection.mjs'
import { Trigonometry } from './numeric/elementary-functions.mjs'
import { StepGeometryScope } from './descriptors/step-geometry-descriptor-scope.mjs'
import { Vector3 } from '../../placement/vector3-utils.mjs'
import {
    applyTrimmedCurveDomain,
    describeRectangularAnalyticTrim,
    describeHalfProfile,
    describeRevolutionTrim,
    exceedsSplineTrimBounds,
    describeOffsetSurface,
    describeOffsetCurve,
    describeSweptPlane,
    restoreSplinePeriods,
    resolveParameterSurface
} from './descriptors/trims-and-offsets.mjs'
import { directSurfaceValue } from '../bspline/descriptors/direct-surface-value.mjs'
import { describeConicCurve } from './conics.mjs'

/** Describes STEP geometry and evaluates analytic curves and surfaces in their transferred frames. */
export class AnalyticGeometry {
    // sinCosInto() writes the sine and cosine of one conic angle to [0, 1]. Each evaluator copies
    // both into locals before it calls anything else, so the slots never outlive a call.
    static #trigonometry = new Float64Array(2)
    // Distance in working units below which two points are the same.
    static #POINT_TOLERANCE = 1e-7

    /**
     * Marks one STEP surface as passing through the face-transfer pipeline.
     *
     * STEP face transfer and curve-bounded surface transfer run closed
     * B-spline supports through periodic surface conversion, while standalone surfaces
     * in a geometric set do not. A shallow wrapper preserves that transfer context without mutating the
     * linked STEP document shared by other representation items.
     *
     * @param {object|null} surfaceEntity STEP surface entity.
     * @param {number} [lengthUnitScale=1] STEP-to-working coordinate scale used before closure checks.
     * @param {number} [planeAngleUnitScale] Conversion from STEP angular units to radians.
     * @returns {object|null} Context-marked surface entity.
     */
    static markSurfaceForFaceTransfer(surfaceEntity, lengthUnitScale = 1, planeAngleUnitScale = surfaceEntity?.planeAngleUnitScale) {
        if (!surfaceEntity) {
            return null
        }
        const transferred = { ...surfaceEntity, faceTransfer: true, faceTransferLengthScale: lengthUnitScale }
        if (planeAngleUnitScale !== undefined) {
            transferred.planeAngleUnitScale = planeAngleUnitScale
        }
        return transferred
    }

    /**
     * Converts a STEP support, reusing read-only geometry inside a synchronous mesh operation.
     * @param {unknown} surfaceEntity Surface entity used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static describeSurface(surfaceEntity) {
        return StepGeometryScope.resolveDescriptor('surface', surfaceEntity, AnalyticGeometry.#describeSurfaceGeometry)
    }

    /**
     * Converts a supported STEP curve entity into an analytic curve descriptor.
     *
     * @param {object|null} curveEntity STEP curve entity.
     * @returns {object|null} Analytic curve descriptor.
     */
    static describeCurve(curveEntity) {
        return StepGeometryScope.resolveDescriptor('curve', curveEntity, AnalyticGeometry.#describeCurveGeometry)
    }

    /**
     * Tests whether an analytic surface turns against its axis. A trim that reverses one parameter and a revolved line that runs against
     * the axis of its cylinder have this effect. The formula of the surface still gives the outer normal, but the surface looks inside.
     * @param {object} surface Surface descriptor.
     * @returns {boolean} Whether the axes of the surface form a left-handed frame.
     */
    static isMirrored(surface) {
        return (
            ['cylinder', 'cone', 'sphere', 'torus'].includes(surface.type) &&
            Vector3.dot(Vector3.cross(surface.xAxis, surface.yAxis), surface.zAxis) < 0
        )
    }

    /**
     * Projects a 3D point into the natural parameter space of an analytic surface.
     *
     * Elementary frames measure the three-component offset `point - origin` with scalar locals in
     * the component order of `Vector3.subtract()` and `Vector3.dot()`, so no temporary is allocated.
     *
     * @param {object} surface Analytic surface descriptor.
     * @param {number[]} point 3D point in model space.
     * @returns {number[]} New surface parameter pair.
     */
    static projectToSurface(surface, point) {
        switch (surface?.type) {
            case 'bspline_surface':
                return BsplineSurfaceProjection.projectPointToSurface(surface, point)
            case 'linear_extrusion':
                return BsplineSurfaceProjection.projectPointToLinearExtrusion(surface, point)
            case 'surface_of_revolution':
                return AnalyticGeometry.#projectPointToSurfaceOfRevolution(surface, point)
            case 'plane': {
                const { origin, xAxis, yAxis } = surface
                const deltaX = point[0] - origin[0]
                const deltaY = point[1] - origin[1]
                const deltaZ = point[2] - origin[2]
                return [
                    deltaX * xAxis[0] + deltaY * xAxis[1] + deltaZ * xAxis[2],
                    deltaX * yAxis[0] + deltaY * yAxis[1] + deltaZ * yAxis[2]
                ]
            }
            case 'cylinder': {
                const { origin, zAxis } = surface
                const axial = (point[0] - origin[0]) * zAxis[0] + (point[1] - origin[1]) * zAxis[1] + (point[2] - origin[2]) * zAxis[2]
                return [AnalyticGeometry.pointAngleOnFrame(surface, point), axial]
            }
            case 'cone': {
                const { origin, xAxis, yAxis, zAxis } = surface
                const deltaX = point[0] - origin[0]
                const deltaY = point[1] - origin[1]
                const deltaZ = point[2] - origin[2]
                const localX = deltaX * xAxis[0] + deltaY * xAxis[1] + deltaZ * xAxis[2]
                const localY = deltaX * yAxis[0] + deltaY * yAxis[1] + deltaZ * yAxis[2]
                const axial = deltaX * zAxis[0] + deltaY * zAxis[1] + deltaZ * zAxis[2]
                const sine = Math.sin(surface.semiAngle)
                const cosine = Math.cos(surface.semiAngle)
                let u = Trigonometry.atan2(localY, localX)

                // The cone parameter recovery flips the angular branch for points beyond the apex,
                // then orthogonally projects onto the cone generatrix. This module stores cone V as
                // axial distance, so convert slant-distance V by cos(semiAngle) before returning.
                if (-surface.radius > axial * Trigonometry.tan(surface.semiAngle)) {
                    u = Trigonometry.atan2(-localY, -localX)
                }
                const radialProjection = localX * Math.cos(u) + localY * Math.sin(u)
                const computedV = sine * (radialProjection - surface.radius) + cosine * axial
                return [u, computedV * cosine]
            }
            case 'sphere':
                return projectSphericalParameters(surface, point)
            case 'torus':
                return AnalyticGeometry.#projectToTorus(surface, point)
            default:
                return [0, 0]
        }
    }

    /**
     * Evaluates a surface position and normal at the given parameters.
     *
     * Elementary surfaces combine their frame axes with scalar locals in the component order of the
     * former vector-helper expressions, so each result is bit-identical while only the returned
     * arrays are allocated.
     *
     * @param {object} surface Analytic surface descriptor.
     * @param {number[]} uv Surface parameters.
     * @param {{clampUv?: boolean}} [options] Evaluation options.
     * @returns {{position: number[], normal: number[]}} Surface sample with newly allocated vectors.
     */
    static evaluateSurface(surface, uv, options = {}) {
        const u = uv[0]
        const v = uv[1]
        switch (surface?.type) {
            case 'bspline_surface':
                return BsplineSurface.evaluateSample(surface, uv, options)
            case 'linear_extrusion': {
                const curvePoint = CurveGeometry.evaluatePoint(surface.basisCurve, u)
                const tangent = CurveGeometry.evaluateTangent(surface.basisCurve, u)
                const normal = Vector3.normalize(Vector3.cross(tangent, surface.extrusionVector))
                return {
                    position: Vector3.add(curvePoint, Vector3.scale(surface.extrusionVector, v)),
                    normal: GeometryMath.vectorLength(normal) > 1e-9 ? normal : [0, 0, 1]
                }
            }
            case 'surface_of_revolution':
                return AnalyticSurfaceSample.revolution(surface, u, v)
            case 'plane': {
                return {
                    position: AnalyticSurfacePosition.evaluatePlanePosition(surface, u, v),
                    normal: surface.zAxis.slice()
                }
            }
            case 'cylinder': {
                const radial = GeometryMath.radialDirection(surface, u)
                return {
                    position: AnalyticSurfacePosition.evaluateCylinderPosition(surface, u, v),
                    normal: radial
                }
            }
            case 'cone':
                return AnalyticSurfaceSample.cone(surface, u, v)
            case 'sphere':
                return AnalyticSurfaceSample.sphere(surface, u, v)
            case 'torus':
                return AnalyticSurfaceSample.torus(surface, u, v)
            default:
                return {
                    position: [0, 0, 0],
                    normal: [0, 0, 1]
                }
        }
    }

    /**
     * Evaluates the surface position without computing an unused normal.
     * Unsupported surfaces preserve the complete sampler's existing evaluation path.
     * @param {object} surface Analytic surface descriptor.
     * @param {number[]} uv Surface parameters.
     * @param {object} [options={}] Surface evaluation options.
     * @returns {number[]} Independently owned position.
     */
    static evaluateSurfacePosition(surface, uv, options = {}) {
        switch (surface?.type) {
            case 'plane':
                return AnalyticSurfacePosition.evaluatePlanePosition(surface, uv[0], uv[1])
            case 'cylinder':
                return AnalyticSurfacePosition.evaluateCylinderPosition(surface, uv[0], uv[1])
            case 'sphere':
                return AnalyticSurfacePosition.evaluateSpherePosition(surface, uv[0], uv[1])
            case 'torus':
                return AnalyticSurfacePosition.evaluateTorusPosition(surface, uv[0], uv[1])
            case 'surface_of_revolution': {
                // The complete sample rotates the same basis point. Analytic basis tangents are pure,
                // so skipping the normal changes no state; B-spline bases keep the complete path.
                const basisType = surface.basisCurve?.type
                if (basisType === 'line' || basisType === 'circle' || basisType === 'ellipse') {
                    return LineRevolutionGeometry.rotateRevolutionPoint(
                        surface,
                        CurveGeometry.evaluatePoint(surface.basisCurve, uv[1]),
                        uv[0]
                    )
                }
                return AnalyticGeometry.evaluateSurface(surface, uv, options).position
            }
            case 'bspline_surface':
                if (options.clampUv === false) {
                    return directSurfaceValue(surface, uv) ?? AnalyticGeometry.evaluateSurface(surface, uv, options).position
                }
                return AnalyticGeometry.evaluateSurface(surface, uv, options).position
            default:
                return AnalyticGeometry.evaluateSurface(surface, uv, options).position
        }
    }

    /**
     * Evaluates a point on a circle at the given angle.
     *
     * @param {object} circle Analytic circle descriptor.
     * @param {number} angle Circle angle in radians.
     * @returns {number[]} New 3D point on the circle.
     */
    static evaluateCirclePoint(circle, angle) {
        const trigonometry = AnalyticGeometry.#trigonometry
        Trigonometry.sinCosInto(angle, trigonometry, 0)
        const cosineRadius = trigonometry[1] * circle.radius
        const sineRadius = trigonometry[0] * circle.radius
        return AnalyticGeometry.#combineFramePoint(circle.origin, circle.xAxis, cosineRadius, circle.yAxis, sineRadius)
    }

    /**
     * Evaluates a point on an ellipse at the given angle.
     *
     * @param {object} ellipse Analytic ellipse descriptor.
     * @param {number} angle Ellipse angle in radians.
     * @returns {number[]} New 3D point on the ellipse.
     */
    static evaluateEllipsePoint(ellipse, angle) {
        const trigonometry = AnalyticGeometry.#trigonometry
        Trigonometry.sinCosInto(angle, trigonometry, 0)
        const cosineRadius = trigonometry[1] * ellipse.majorRadius
        const sineRadius = trigonometry[0] * ellipse.minorRadius
        return AnalyticGeometry.#combineFramePoint(ellipse.origin, ellipse.xAxis, cosineRadius, ellipse.yAxis, sineRadius)
    }

    /**
     * Returns the local-frame angle of a point on a circle.
     *
     * @param {object} circle Analytic circle descriptor.
     * @param {number[]} point 3D point on the circle.
     * @returns {number} Circle angle in radians.
     */
    static pointAngleOnCircle(circle, point) {
        return AnalyticGeometry.pointAngleOnFrame(circle, point)
    }

    /**
     * Returns the natural parameter of a point on an ellipse.
     *
     * @param {object} ellipse Analytic ellipse descriptor.
     * @param {number[]} point 3D point on the ellipse.
     * @returns {number} Ellipse parameter in radians.
     */
    static pointAngleOnEllipse(ellipse, point) {
        const delta = Vector3.subtract(point, ellipse.origin)
        const axial = Vector3.scale(ellipse.zAxis, Vector3.dot(delta, ellipse.zAxis))
        const radial = Vector3.subtract(delta, axial)
        const majorRadius = Math.max(Math.abs(ellipse.majorRadius), 1e-12)
        const minorRadius = Math.max(Math.abs(ellipse.minorRadius), 1e-12)
        return AnalyticGeometry.normalizePeriodicAngle(
            Math.atan2(Vector3.dot(radial, ellipse.yAxis) / minorRadius, Vector3.dot(radial, ellipse.xAxis) / majorRadius)
        )
    }

    /**
     * Builds an orthonormal frame from a STEP `AXIS2_PLACEMENT_3D`.
     *
     * @param {object|null} axisPlacement STEP axis placement entity.
     * @returns {{origin: number[], xAxis: number[], yAxis: number[], zAxis: number[]}} Frame basis.
     */
    static axisPlacementFrame(axisPlacement) {
        const origin = GeometryMath.cartesianPointValue(axisPlacement?.linkedArgs?.[1])
        const main = AnalyticGeometry.#normalizeStepAxis(GeometryMath.directionValue(axisPlacement?.linkedArgs?.[2], [0, 0, 1]))
        const zAxis = main ? AnalyticGeometry.#computeUnitDirection(main) : [0, 0, 1]
        const refDirection = axisPlacement?.linkedArgs?.[3]
        const reference = refDirection && AnalyticGeometry.#normalizeStepAxis(GeometryMath.directionValue(refDirection, [1, 0, 0]))
        let xReference = reference ? AnalyticGeometry.#computeUnitDirection(reference) : AnalyticGeometry.#resolveDefaultAxisPlacementXDirection(zAxis)
        if (GeometryMath.vectorLength(Vector3.cross(zAxis, xReference)) <= 1e-12) {
            xReference = AnalyticGeometry.#resolveDefaultAxisPlacementXDirection(zAxis)
        }

        // Construct an orthonormal STEP frame using the triple product
        // `Z x (Xref x Z)` for the X axis. Extracting a right-handed frame for analytic
        // geometry repeats the triple product and normalization.
        let xAxis = AnalyticGeometry.#computeUnitDirection(AnalyticGeometry.#crossCrossVector3(zAxis, xReference, zAxis))
        let yAxis = AnalyticGeometry.#computeUnitDirection(Vector3.cross(zAxis, xAxis))
        xAxis = AnalyticGeometry.#computeUnitDirection(AnalyticGeometry.#crossCrossVector3(zAxis, xAxis, zAxis))
        yAxis = AnalyticGeometry.#computeUnitDirection(Vector3.cross(zAxis, xAxis))

        return {
            origin,
            xAxis,
            yAxis,
            zAxis
        }
    }

    /**
     * Computes the polar angle of a point in a frame's XY plane.
     *
     * The offset from the origin loses its axial component before both in-plane coordinates are
     * measured, in the component order of the former `Vector3.subtract`/`scale`/`dot` expressions.
     *
     * @param {{origin: number[], xAxis: number[], yAxis: number[], zAxis: number[]}} frame Analytic frame descriptor.
     * @param {number[]} point 3D point.
     * @returns {number} Angle in radians from Trigonometry.atan2().
     */
    static pointAngleOnFrame(frame, point) {
        const { origin, xAxis, yAxis, zAxis } = frame
        const deltaX = point[0] - origin[0]
        const deltaY = point[1] - origin[1]
        const deltaZ = point[2] - origin[2]
        const axialDistance = deltaX * zAxis[0] + deltaY * zAxis[1] + deltaZ * zAxis[2]
        const radialX = deltaX - zAxis[0] * axialDistance
        const radialY = deltaY - zAxis[1] * axialDistance
        const radialZ = deltaZ - zAxis[2] * axialDistance
        return Trigonometry.atan2(
            radialX * yAxis[0] + radialY * yAxis[1] + radialZ * yAxis[2],
            radialX * xAxis[0] + radialY * xAxis[1] + radialZ * xAxis[2]
        )
    }

    /**
     * Projects one 3D point into torus parameter space.
     *
     * Torus parameter recovery works in the local coordinate system frame, preserves the closing seam in
     * `[0, 2pi]`, and evaluates `V` with a signed reference angle instead of leaving it in raw
     * `atan2()` output space. Matching that behavior is required for torus replay parity because the
     * range splitter uses the exact trimmed parameter span, including seam-closing values near `2pi`.
     *
     * @param {object} surface Toroidal surface descriptor.
     * @param {number[]} point 3D point in model space.
     * @returns {number[]} Toroidal `[u, v]` parameters in the angle range.
     * @private
     */
    static #projectToTorus(surface, point) {
        return projectToroidalParameters(surface, point)
    }

    /**
     * Computes the signed angle between two vectors around one reference direction.
     *
     * @param {number[]} first First direction vector.
     * @param {number[]} second Second direction vector.
     * @param {number[]} reference Reference orientation vector.
     * @returns {number} Signed angle in radians.
     * @internal
     */
    static signedAngleWithReference(first, second, reference) {
        const sine = Vector3.dot(Vector3.cross(first, second), reference)
        const cosine = Vector3.dot(first, second)
        return Trigonometry.atan2(sine, cosine)
    }

    /**
     * Normalizes a periodic surface angle while retaining values at the seam.
     *
     * `normalizeAngle()` maps to `[0, 2pi]`, clamps microscopic negative residues to `0`, and
     * preserves the closing seam value near `2pi` instead of forcing it back to the opening seam.
     *
     * @param {number} angle Raw periodic angle.
     * @returns {number} Ordered normalized angle.
     * @internal
     */
    static normalizePeriodicAngle(angle) {
        const tau = Math.PI * 2
        const tolerance = Number.EPSILON * 8

        while (angle < -tolerance) {
            angle += tau
        }
        while (angle > tau * (1 + tolerance)) {
            angle -= tau
        }
        if (angle < 0) {
            return 0
        }

        return Math.abs(angle) <= tolerance ? 0 : angle
    }

    /**
     * Constructs one support without changing STEP data or another descriptor's geometry.
     * @param {object} surfaceEntity Input surface entity supplying `planeAngleUnitScale`, `faceTransfer`, `faceTransferLengthScale`.
     * @returns {object|null} Value, or null when unavailable.
     */
    static #describeSurfaceGeometry(surfaceEntity) {
        const offsetSurface = describeOffsetSurface(surfaceEntity, AnalyticGeometry.describeSurface)
        if (offsetSurface) {
            return offsetSurface
        }
        const trimmedSurface = AnalyticGeometry.#describeRectangularTrimmedSurface(surfaceEntity)
        if (trimmedSurface) {
            return trimmedSurface
        }

        const bsplineSurface = StepBsplineGeometry.describeBsplineSurface(surfaceEntity)
        if (bsplineSurface) {
            return bsplineSurface
        }

        const extrusionSurface = StepBsplineGeometry.describeLinearExtrusionSurface(surfaceEntity)
        if (extrusionSurface) {
            // A surface of its own keeps the parameters of the line, because only they limit it.
            return surfaceEntity.faceTransfer ? describeSweptPlane(extrusionSurface) : extrusionSurface
        }

        const revolutionSurface = AnalyticGeometry.#describeSurfaceOfRevolution(surfaceEntity)
        if (revolutionSurface) {
            return revolutionSurface
        }

        const resolvedSurface = StepBsplineGeometry.resolveNamedEntityPart(surfaceEntity, [
            'PLANE',
            'CYLINDRICAL_SURFACE',
            'CONICAL_SURFACE',
            'SPHERICAL_SURFACE',
            'TOROIDAL_SURFACE'
        ])
        if (!resolvedSurface || typeof resolvedSurface !== 'object') {
            return null
        }

        switch (resolvedSurface.name) {
            case 'PLANE': {
                return {
                    type: 'plane',
                    ...AnalyticGeometry.axisPlacementFrame(resolvedSurface.linkedArgs?.[1])
                }
            }
            case 'CYLINDRICAL_SURFACE': {
                return {
                    type: 'cylinder',
                    ...AnalyticGeometry.axisPlacementFrame(resolvedSurface.linkedArgs?.[1]),
                    radius: Number(resolvedSurface.linkedArgs?.[2]) || 0
                }
            }
            case 'CONICAL_SURFACE': {
                const radius = typeof resolvedSurface.linkedArgs?.[2] === 'number' ? resolvedSurface.linkedArgs[2] : 0
                const angle = typeof resolvedSurface.linkedArgs?.[3] === 'number' ? resolvedSurface.linkedArgs[3] : 0
                // STEP geometry conversion floors the signed working angle before conical surface validates it.
                // Subtracting smallest positive normal double from pi/2 rounds back to pi/2 in binary64.
                const semiAngle = Math.max(angle * (surfaceEntity.planeAngleUnitScale ?? resolvedSurface.planeAngleUnitScale ?? 1), 1e-12)
                if (surfaceEntity.faceTransfer && (radius * surfaceEntity.faceTransferLengthScale < 0 || semiAngle >= Math.PI / 2)) {
                    return null
                }
                return {
                    type: 'cone',
                    ...AnalyticGeometry.axisPlacementFrame(resolvedSurface.linkedArgs?.[1]),
                    radius,
                    semiAngle
                }
            }
            case 'SPHERICAL_SURFACE': {
                return {
                    type: 'sphere',
                    ...AnalyticGeometry.axisPlacementFrame(resolvedSurface.linkedArgs?.[1]),
                    radius: Number(resolvedSurface.linkedArgs?.[2]) || 0
                }
            }
            case 'TOROIDAL_SURFACE': {
                return {
                    type: 'torus',
                    ...AnalyticGeometry.axisPlacementFrame(resolvedSurface.linkedArgs?.[1]),
                    majorRadius: Number(resolvedSurface.linkedArgs?.[2]) || 0,
                    minorRadius: Number(resolvedSurface.linkedArgs?.[3]) || 0
                }
            }
            default:
                return null
        }
    }

    /**
     * Describes a STEP `SURFACE_OF_REVOLUTION`.
     *
     * @param {object|null} surfaceEntity STEP surface entity.
     * @returns {object|null} Surface of revolution descriptor.
     * @private
     */
    static #describeSurfaceOfRevolution(surfaceEntity) {
        if (surfaceEntity?.name !== 'SURFACE_OF_REVOLUTION') {
            return null
        }

        const basisCurve = AnalyticGeometry.#normalizeLineCurveForRevolution(
            StepBsplineGeometry.closeProfile(AnalyticGeometry.describeCurve(surfaceEntity.linkedArgs?.[1] ?? null))
        )
        const axisFrame = AnalyticGeometry.axisPlacementFrame(surfaceEntity.linkedArgs?.[2] ?? null)
        if (!basisCurve) {
            return null
        }

        const surface = {
            type: 'surface_of_revolution',
            basisCurve,
            ...axisFrame
        }
        const tolerance = AnalyticGeometry.#POINT_TOLERANCE / (Number(surfaceEntity.faceTransferLengthScale) || 1)
        return AnalyticGeometry.#describeRevolvedLine(surface) ?? describeHalfProfile(surface, tolerance, surfaceEntity.profileSide)
    }

    /**
     * Converts a STEP line's scale-bearing parameterization to the arc-length line parameter.
     *
     * STEP line transfer normalizes the direction and applies the vector magnitude
     * to trim parameters. A surface of revolution therefore exposes its line-basis V coordinate in
     * length units rather than the source line's dimensionless multiplier.
     *
     * @param {object|null} basisCurve Described STEP basis curve.
     * @returns {object|null} Curve in revolution parameterization.
     * @private
     */
    static #normalizeLineCurveForRevolution(basisCurve) {
        if (basisCurve?.type !== 'line') {
            return basisCurve
        }

        const directionLength = GeometryMath.vectorLength(basisCurve.direction)
        if (directionLength <= 1e-12) {
            return basisCurve
        }

        return {
            ...basisCurve,
            direction: basisCurve.direction.map((value) => value / directionLength),
            ...(Array.isArray(basisCurve.domain) ? { domain: basisCurve.domain.map((parameter) => parameter * directionLength) } : {})
        }
    }

    /**
     * Collapses a meridian-line revolution into the equivalent plane, cone or cylinder.
     *
     * @param {{type: string, basisCurve: object, origin: number[], xAxis: number[], yAxis: number[], zAxis: number[]}} source Surface of
     *     revolution. The result keeps it together with the limits that a trim gives to its parameters.
     * @returns {object|null} Analytic descriptor without limits, or `null` for another curve and for a line that sweeps none of these
     *     surfaces.
     * @private
     */
    static #describeRevolvedLine(source) {
        const { basisCurve, origin, xAxis, yAxis, zAxis } = source
        const axisFrame = { origin, xAxis, yAxis, zAxis }
        if (basisCurve?.type !== 'line') {
            return null
        }

        const originDelta = Vector3.subtract(basisCurve.origin, axisFrame.origin)
        const axialOrigin = Vector3.dot(originDelta, axisFrame.zAxis)
        const radialOrigin = Vector3.subtract(originDelta, Vector3.scale(axisFrame.zAxis, axialOrigin))
        const axialDirection = Vector3.dot(basisCurve.direction, axisFrame.zAxis)
        const radialDirectionVector = Vector3.subtract(basisCurve.direction, Vector3.scale(axisFrame.zAxis, axialDirection))
        const radialOriginLength = GeometryMath.vectorLength(radialOrigin)
        const radialDirectionLength = GeometryMath.vectorLength(radialDirectionVector)

        if (radialOriginLength < 1e-12 && radialDirectionLength < 1e-12) {
            return null
        }

        if (radialDirectionLength < 1e-12) {
            return {
                type: 'cylinder',
                ...axisFrame,
                // The height grows along the line. A line against the axis turns the normal towards the axis.
                zAxis: axialDirection < 0 ? Vector3.scale(axisFrame.zAxis, -1) : axisFrame.zAxis,
                radius: radialOriginLength,
                sourceSurfaceOfRevolution: source
            }
        }

        if (Math.abs(axialDirection) < 1e-12) {
            // The line sweeps a plane. Its halves on both sides of the axis face opposite directions.
            const side = Vector3.dot(radialOrigin, basisCurve.direction) < 0 ? 1 : -1
            return {
                type: 'plane',
                origin: Vector3.add(axisFrame.origin, Vector3.scale(axisFrame.zAxis, axialOrigin)),
                xAxis: axisFrame.xAxis,
                yAxis: Vector3.scale(axisFrame.yAxis, side),
                zAxis: Vector3.scale(axisFrame.zAxis, side),
                // Only a face without edges needs the parameters of the line.
                parameterSurface: source
            }
        }

        if (radialOriginLength < 1e-12) {
            return null
        }

        const radialUnit = radialOrigin.map((value) => value / radialOriginLength)
        const meridianSkew = GeometryMath.vectorLength(Vector3.cross(radialUnit, Vector3.normalize(radialDirectionVector)))
        if (meridianSkew > 1e-6) {
            return null
        }

        const radialSlope = Vector3.dot(radialDirectionVector, radialUnit) / axialDirection
        return {
            type: 'cone',
            ...axisFrame,
            origin: Vector3.add(axisFrame.origin, Vector3.scale(axisFrame.zAxis, axialOrigin)),
            radius: radialOriginLength,
            semiAngle: Math.atan(radialSlope),
            sourceSurfaceOfRevolution: source
        }
    }

    /**
     * Describes a STEP `RECTANGULAR_TRIMMED_SURFACE` as its basis surface with finite UV domains.
     *
     * The trim entity supplies explicit parameter bounds for otherwise unbounded surfaces such as
     * `SURFACE_OF_LINEAR_EXTRUSION`. Keeping the basis descriptor and attaching the rectangular domain
     * lets full-domain geometric-set sampling use the same surface evaluator as regular faces.
     *
     * @param {object|null} surfaceEntity STEP surface entity.
     * @returns {object|null} Basis surface descriptor with finite domains, or `null`.
     * @private
     */
    static #describeRectangularTrimmedSurface(surfaceEntity) {
        if (surfaceEntity?.name !== 'RECTANGULAR_TRIMMED_SURFACE') {
            return null
        }

        const basis = surfaceEntity.linkedArgs?.[1]
        const basisSurface = AnalyticGeometry.describeSurface(surfaceEntity.faceTransfer && basis
            ? AnalyticGeometry.markSurfaceForFaceTransfer(basis, surfaceEntity.faceTransferLengthScale, surfaceEntity.planeAngleUnitScale)
            : basis)
        const uFirst = Number(surfaceEntity.linkedArgs?.[2])
        const uLast = Number(surfaceEntity.linkedArgs?.[3])
        const vFirst = Number(surfaceEntity.linkedArgs?.[4])
        const vLast = Number(surfaceEntity.linkedArgs?.[5])
        if (
            !basisSurface ||
            !Number.isFinite(uFirst) ||
            !Number.isFinite(uLast) ||
            !Number.isFinite(vFirst) ||
            !Number.isFinite(vLast) ||
            uFirst === uLast ||
            vFirst === vLast ||
            exceedsSplineTrimBounds(basisSurface, uFirst, uLast, vFirst, vLast)
        ) {
            return null
        }

        const sourceKind = basisSurface.sourceKind ?? 'rectangular_trimmed'
        // A straight profile sweeps a plane, cone or cylinder. The limits belong to the parameters of the profile.
        const source = resolveParameterSurface(basisSurface)
        if (source.type === 'surface_of_revolution') {
            const revolution = describeRevolutionTrim(source, surfaceEntity)
            return { ...(AnalyticGeometry.#describeRevolvedLine(revolution) ?? revolution), sourceKind }
        }
        const isExtrusion = source.type === 'linear_extrusion'
        const trimmed = {
            ...source,
            sourceKind,
            rectangularTrimmed: true,
            uDomain: [Math.min(uFirst, uLast), Math.max(uFirst, uLast)],
            vDomain: [Math.min(vFirst, vLast), Math.max(vFirst, vLast)],
            ...(isExtrusion
                ? ExtrusionParameterTransfer.describeRectangularExtrusionTrim(source, surfaceEntity)
                : describeRectangularAnalyticTrim(source, surfaceEntity))
        }
        if (!surfaceEntity.faceTransfer) {
            return trimmed
        }
        return source.type === 'bspline_surface' ? restoreSplinePeriods(trimmed) : { ...describeSweptPlane(trimmed), sourceKind }
    }

    /**
     * Constructs one curve without changing STEP data or another descriptor's geometry.
     * @param {object} curveEntity Input curve entity supplying name, `repairedBsplineCurve`, `reversedBsplineCurve`.
     * @returns {object|null} Value, or null when unavailable.
     */
    static #describeCurveGeometry(curveEntity) {
        if (curveEntity?.name === 'OFFSET_CURVE_3D') {
            return describeOffsetCurve(curveEntity, AnalyticGeometry.describeCurve)
        }
        if (curveEntity?.repairedBsplineCurve) {
            return curveEntity.repairedBsplineCurve
        }
        if (curveEntity?.reversedBsplineCurve) {
            return curveEntity.reversedBsplineCurve
        }
        if (curveEntity?.name === 'TRIMMED_CURVE') {
            const basisCurve = AnalyticGeometry.describeCurve(curveEntity.linkedArgs?.[1] ?? null)
            return basisCurve ? applyTrimmedCurveDomain(basisCurve, curveEntity) : null
        }

        const bsplineCurve = StepBsplineGeometry.describeBsplineCurve(curveEntity)
        if (bsplineCurve) {
            return bsplineCurve
        }

        const resolvedCurve = StepBsplineGeometry.resolveNamedEntityPart(curveEntity, [
            'LINE',
            'CIRCLE',
            'ELLIPSE',
            'HYPERBOLA',
            'PARABOLA',
            'B_SPLINE_CURVE_WITH_KNOTS'
        ])
        if (!resolvedCurve || typeof resolvedCurve !== 'object') {
            return null
        }

        switch (resolvedCurve.name) {
            case 'LINE': {
                const vector = resolvedCurve.linkedArgs?.[2]
                const magnitude = Number(vector?.linkedArgs?.[2])
                if (!Number.isFinite(magnitude)) {
                    return null
                }
                const stepDirection = GeometryMath.directionValue(vector?.linkedArgs?.[1], [1, 0, 0])
                const geomDirection = AnalyticGeometry.#normalizeStepAxis(stepDirection)
                if (!geomDirection) {
                    return null
                }
                const vectorDirection = AnalyticGeometry.#computeUnitDirection(geomDirection)
                return {
                    type: 'line',
                    origin: resolvedCurve.displacedLineTransfer?.origin ?? GeometryMath.cartesianPointValue(resolvedCurve.linkedArgs?.[1]),
                    ...(resolvedCurve.displacedLineTransfer
                        ? { displacedLineTransfer: resolvedCurve.displacedLineTransfer }
                        : {}),
                    direction: resolvedCurve.displacedLineTransfer?.workingDirection ?? Vector3.scale(vectorDirection, magnitude),
                    stepDirection: resolvedCurve.displacedLineTransfer?.workingDirection ?? stepDirection,
                    vectorMagnitude: resolvedCurve.displacedLineTransfer?.workingDirection ? 1 : magnitude
                }
            }
            case 'CIRCLE':
            case 'ELLIPSE':
            case 'HYPERBOLA':
            case 'PARABOLA':
                return describeConicCurve(resolvedCurve, AnalyticGeometry.axisPlacementFrame(resolvedCurve.linkedArgs?.[1]))
            default:
                return null
        }
    }

    /**
     * Applies unit direction construction for one STEP direction triple.
     *
     * Divide the STEP direction ratios by the square root of the squared norm
     * even if that norm is already close to one. Keeping
     * this first transfer normalization separate is important because line transfer normalizes the
     * resulting scale-bearing vector a second time.
     *
     * @param {number[]} direction STEP direction coordinates.
     * @returns {number[]|null} Transferred direction coordinates, or null when STEP geometry conversion rejects them.
     * @private
     */
    static #normalizeStepAxis(direction) {
        const [x, y, z] = direction
        // Direction normalization rejects infinite parameter test components
        // before constructing unit direction. Its caller chooses a placement
        // default or declines a curve whose mandatory vector cannot be made.
        const squaredLength = x * x + y * y + z * z
        if (!(squaredLength > 0) || (squaredLength >= 1e200 && Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) >= 1e100)) {
            return null
        }

        const length = Math.sqrt(squaredLength)
        return [direction[0] / length, direction[1] / length, direction[2] / length]
    }

    /**
     * Extracts the unit direction of a transferred vector.
     *
     * The solver keeps already unit-length coordinates only when their squared modulus is exactly one;
     * otherwise it performs another direct square-root normalization. That second stage can change a
     * component by one binary64 ULP after the initial normalization of the STEP ratios.
     *
     * @param {number[]} direction Direction coordinates produced by unit direction.
     * @returns {number[]} Coordinates retained by the constructed unit direction.
     * @private
     */
    static #computeUnitDirection(direction) {
        const squaredLength = direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2]
        if (!(squaredLength > 0)) {
            return [1, 0, 0]
        }
        if (squaredLength === 1) {
            return direction.slice()
        }

        const length = Math.sqrt(squaredLength)
        return [direction[0] / length, direction[1] / length, direction[2] / length]
    }

    /**
     * Projects one point onto a surface of revolution.
     *
     * @param {object} surface Surface of revolution descriptor.
     * @param {number[]} point 3D point.
     * @returns {number[]} Surface `[u, v]` parameters.
     * @private
     */
    static #projectPointToSurfaceOfRevolution(surface, point) {
        const lineParameters = LineRevolutionGeometry.projectOntoLine(surface, point)
        if (lineParameters) {
            return lineParameters
        }
        const seedAngles = [0, AnalyticGeometry.pointAngleOnFrame(surface, point), Math.PI / 2, Math.PI, -Math.PI / 2]
        // The seeds soon meet at the same angles. An angle always leads to the same profile point, so it is searched only once.
        /** @type {Map<number, {u: number, v: number}>} */
        const steps = new Map()
        const candidates = []
        for (const seedAngle of seedAngles) {
            let step = { u: seedAngle, v: 0 }
            for (let iteration = 0; iteration < 6; iteration += 1) {
                const { u } = step
                step = steps.get(u)
                if (!step) {
                    const unrotatedPoint = LineRevolutionGeometry.rotateRevolutionPoint(surface, point, -u)
                    const v = CurveGeometry.findClosestParameter(surface.basisCurve, unrotatedPoint)
                    const basePoint = CurveGeometry.evaluatePoint(surface.basisCurve, v)
                    step = { u: AnalyticGeometry.#signedRevolutionAngle(surface, basePoint, point), v }
                    steps.set(u, step)
                }
            }

            const { v } = step
            const normalizedU = AnalyticGeometry.normalizePeriodicAngle(step.u)
            if (candidates.some((candidate) => candidate.u === normalizedU && candidate.v === v)) {
                continue
            }
            const evaluatedPoint = AnalyticSurfaceSample.revolution(surface, normalizedU, v).position
            candidates.push({
                u: normalizedU,
                v,
                residual: GeometryMath.vectorLength(Vector3.subtract(evaluatedPoint, point))
            })
        }
        const scale = Math.max(GeometryMath.vectorLength(Vector3.subtract(point, surface.origin)), 1)
        const equivalentResidualTolerance = scale * 256 * Number.EPSILON
        candidates.sort((left, right) => {
            if (Math.abs(left.residual - right.residual) <= equivalentResidualTolerance) {
                return left.u - right.u
            }
            return left.residual - right.residual
        })
        const best = candidates[0]
        if (!best) {
            return [0, 0]
        }

        return [best.u, best.v]
    }

    /**
     * Computes the rotation angle from a basis-curve point to a target point around the surface axis.
     *
     * @param {object} surface Surface of revolution descriptor.
     * @param {number[]} basePoint Point on the unrotated basis curve.
     * @param {number[]} targetPoint Target point on the revolved surface.
     * @returns {number} Signed rotation angle, or 0 for a target on the axis.
     * @private
     */
    static #signedRevolutionAngle(surface, basePoint, targetPoint) {
        const target = AnalyticGeometry.#offsetFromAxis(surface, targetPoint)
        let base = AnalyticGeometry.#offsetFromAxis(surface, basePoint)
        if (GeometryMath.vectorLength(base) < 1e-9 * GeometryMath.vectorLength(target)) {
            // A tip lies on no side of the axis. Its rounding error would lead the search to any side, where it stays in the tip. The rest of
            // the profile shows the right side.
            base = CurveGeometry.evaluateInside(surface.basisCurve)
                .map((place) => AnalyticGeometry.#offsetFromAxis(surface, place))
                .reduce((widest, offset) => (Vector3.dot(offset, offset) > Vector3.dot(widest, widest) ? offset : widest))
        }
        const [baseRadial, targetRadial] = [base, target].map((offset) => Vector3.normalize(offset))
        if (GeometryMath.vectorLength(baseRadial) < 1e-12 || GeometryMath.vectorLength(targetRadial) < 1e-12) {
            return 0
        }

        return AnalyticGeometry.signedAngleWithReference(baseRadial, targetRadial, surface.zAxis)
    }

    /**
     * Measures how far one point lies beside a surface axis.
     *
     * @param {object} surface Surface frame.
     * @param {number[]} point Input point.
     * @returns {number[]} Vector from the axis to the point, at a right angle to the axis.
     * @private
     */
    static #offsetFromAxis(surface, point) {
        const delta = Vector3.subtract(point, surface.origin)
        return Vector3.subtract(point, Vector3.add(surface.origin, Vector3.scale(surface.zAxis, Vector3.dot(delta, surface.zAxis))))
    }

    /**
     * Resolves the STEP/fallback X direction for placements without ref-direction.
     *
     * STEP coordinate frame construction calls the two-argument orthonormal frame constructor when
     * the optional ref-direction is absent or parallel to the main direction. That constructor
     * selects a perpendicular direction from the smallest absolute main-axis component.
     *
     * @param {number[]} zAxis Normalized main direction.
     * @returns {number[]} Ordered fallback X direction.
     * @private
     */
    static #resolveDefaultAxisPlacementXDirection(zAxis) {
        const [a, b, c] = zAxis
        const aAbs = Math.abs(a)
        const bAbs = Math.abs(b)
        const cAbs = Math.abs(c)

        if (bAbs <= aAbs && bAbs <= cAbs) {
            return AnalyticGeometry.#computeUnitDirection(aAbs > cAbs ? [-c, 0, a] : [c, 0, -a])
        }
        if (aAbs <= bAbs && aAbs <= cAbs) {
            return AnalyticGeometry.#computeUnitDirection(bAbs > cAbs ? [0, -c, b] : [0, c, -b])
        }

        return AnalyticGeometry.#computeUnitDirection(aAbs > bAbs ? [-b, a, 0] : [b, -a, 0])
    }

    /**
     * Combines a conic frame as `Vector3.add(origin, Vector3.add(Vector3.scale(xAxis, xScale), Vector3.scale(yAxis, yScale)))`.
     * @param {number[]} origin Frame location.
     * @param {number[]} xAxis First frame direction.
     * @param {number} xScale Coefficient of the first direction.
     * @param {number[]} yAxis Second frame direction.
     * @param {number} yScale Coefficient of the second direction.
     * @returns {number[]} New three-component point with the axis terms summed before the origin is added.
     * @private
     */
    static #combineFramePoint(origin, xAxis, xScale, yAxis, yScale) {
        return [
            origin[0] + (xAxis[0] * xScale + yAxis[0] * yScale),
            origin[1] + (xAxis[1] * xScale + yAxis[1] * yScale),
            origin[2] + (xAxis[2] * xScale + yAxis[2] * yScale)
        ]
    }

    /**
     * Computes vector triple product, `vector x (first x second)`.
     *
     * @param {number[]} vector Outer cross-product operand.
     * @param {number[]} first First inner cross-product operand.
     * @param {number[]} second Second inner cross-product operand.
     * @returns {number[]} Cross-cross product.
     * @private
     */
    static #crossCrossVector3(vector, first, second) {
        const inner = Vector3.cross(first, second)
        return Vector3.cross(vector, inner)
    }
}
