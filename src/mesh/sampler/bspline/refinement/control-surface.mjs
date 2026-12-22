import { CachedSurfaceEvaluation } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { BsplineRevolution } from '../../../../brep/surfaces/bspline/adaptors/revolution-evaluation.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AffineTransform } from '../../../../brep/placement/transforms.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { StepMeshingScope } from '../../../../brep/transfer/private-step-meshing-scope.mjs'
import { evaluateBsplineExtrusionAdaptorPoint } from '../../../../brep/surfaces/bspline/adaptors/extrusion-adaptor.mjs'
import { evaluateBsplineRegularNormal } from '../../../../brep/surfaces/bspline/evaluation/normal.mjs'
import { regularNormalFromSurfaceTangents } from '../../../../brep/surfaces/analytic/evaluation/regular-surface-normal.mjs'

/** Evaluates B-spline control points and normals for tessellation refinement. */
export class ControlSurfaceEvaluation {
    /**
     * Unclamped surface point evaluation options shared by every evaluation in this class. The surface
     * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
     * @type {Readonly<{clampUv: false}>}
     */
    static #UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

    /**
     * Local coordinates of a point on a placed B-spline face, consumed immediately by the placement transform.
     * @type {Float64Array}
     */
    static #placementScratch = new Float64Array(3)

    /**
     * Evaluates the surface position needed by deflection probes.
     * Triangle centers, link midpoints and minimum-distance probes do not
     * need a normal. Keep the same cached polynomial arithmetic and
     * placement order as the full evaluator.
     * @param {object} surface Analytic surface descriptor.
     * @param {number[]} uv Surface parameter.
     * @param {object|undefined} evaluationOptions Surface-evaluation options.
     * @param {number[][]|null} supportTransform Optional face location.
     * @returns {number[]} Independently owned surface position.
     */
    static evaluateControlPoint(surface, uv, evaluationOptions, supportTransform = null) {
        if (supportTransform && surface?.type === 'bspline_surface') {
            // The placed point is a new array computed from three coordinates, so the untransformed
            // point need not be materialized: writeCachedPoint runs the statements of evaluateCachedPoint and stores
            // its X, Y and Z in the scratch, which AffineTransform.point reads before anything else evaluates.
            const scratch = ControlSurfaceEvaluation.#placementScratch
            const length = CachedSurfaceEvaluation.writeCachedPoint(
                surface,
                uv,
                0,
                ControlSurfaceEvaluation.#UNCLAMPED_SURFACE_VALUE,
                scratch,
                0
            )
            if (length === 3) {
                return AffineTransform.point(scratch, supportTransform)
            }
            // No cached point, or a point of another length: the general path below evaluates it again, a pure
            // repetition that leaves the adaptor on the span it already selected.
        }
        let position
        if (surface?.type === 'bspline_surface') {
            position = CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, ControlSurfaceEvaluation.#UNCLAMPED_SURFACE_VALUE)
        } else if (surface?.type === 'linear_extrusion' && surface.basisCurve?.type === 'bspline_curve') {
            position = evaluateBsplineExtrusionAdaptorPoint(surface, uv)
        } else if (surface?.type === 'surface_of_revolution' && surface.basisCurve?.type === 'bspline_curve') {
            position = BsplineRevolution.evaluateParametricPosition(surface, uv)
        }
        if (position == null && StepMeshingScope.surfacePolynomialState(surface) && surface.type === 'linear_extrusion') {
            // Surface point evaluation on an extrusion needs only the basis point
            // translated along V. splitLinks requests the tangent separately at its endpoints.
            const basisPoint = CurveGeometry.evaluatePoint(surface.basisCurve, uv[0])
            position = Vector3.add(basisPoint, Vector3.scale(surface.extrusionVector, uv[1]))
        }
        position ??= AnalyticGeometry.evaluateSurface(surface, uv, evaluationOptions).position
        return supportTransform ? AffineTransform.point(position, supportTransform) : position
    }

    /**
     * Resolves only the normal consumed by angular link checks.
     * Meshing compares normals when surface normal estimation reports a regular point on
     * the raw support. Swept B-spline supports obtain first derivative from their basis curve.
     * @param {object} surface Analytic support.
     * @param {number[]} uv Stored surface parameter.
     * @param {object|undefined} evaluationOptions Surface-evaluation options.
     * @returns {number[]|null} Regular normal, or null when the solver skips the check.
     */
    static evaluateControlNormal(surface, uv, evaluationOptions) {
        if (surface?.type === 'bspline_surface') {
            return evaluateBsplineRegularNormal(surface, uv, evaluationOptions?.workingUnitScale)
        }
        if (surface?.type === 'surface_of_revolution' && surface.basisCurve?.type === 'bspline_curve') {
            return BsplineRevolution.evaluateRegularNormal(surface, uv)
        }
        if (surface?.type === 'linear_extrusion' && surface.basisCurve?.type === 'bspline_curve') {
            // First-order extrusion evaluation asks the raw basis curve for its tangent.
            const [, tangent] = BsplineCurve.evaluateFirstDerivative(surface.basisCurve, uv[0])
            return regularNormalFromSurfaceTangents(tangent, surface.extrusionVector)
        }
        return AnalyticGeometry.evaluateSurface(surface, uv, evaluationOptions).normal
    }
}
