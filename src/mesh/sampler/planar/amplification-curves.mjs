import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { WorkingTangentialCurve } from '../bspline/rails/working-tangential-curve-evaluation.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'

/** Evaluates curve data shared by planar edge amplification. */
export class PlanarAmplificationCurves {
    /**
     * Applies circular arc sampling's ascending parameter walk.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `radius`.
     * @param {number} first First scalar in the calculation.
     * @param {number} last Last scalar in the calculation.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @param {number} [minimumPointCount=0] Minimum point count used by the operation.
     * @returns {number[]} Value produced by the current operation.
     */
    static circularParameters(curve, first, last, settings, minimumPointCount = 0) {
        const segments = Math.max(CircularRailSampling.resolveCurveLevelCircleSegmentCount(curve.radius, last - first, settings), minimumPointCount - 1)
        const step = (last - first) / segments
        const parameters = []
        let parameter = first
        for (let index = 0; index <= segments; index += 1) {
            parameters.push(index === segments ? last : parameter)
            parameter += step
        }
        return parameters
    }

    /**
     * Tessellates a physical replacement in its normalized curve range.
     * @param {object} part Input part supplying `computedStart`, `start`, `curve`.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @param {number} [minimumPointCount=0] Minimum point count used by the operation.
     * @returns {void} Updates the supplied settings.
     */
    static samplePhysicalCircle(part, settings, minimumPointCount = 0) {
        const curveParameterValues = PlanarAmplificationCurves.circularParameters(part.curve, part.computedStart, part.computedEnd, settings, minimumPointCount)
        const shift = part.computedStart - part.start
        part.curveParameterValues = curveParameterValues
        part.parameters = curveParameterValues.map((value, index) =>
            index === 0 ? part.start : index === curveParameterValues.length - 1 ? part.end : value - shift
        )
    }

    /**
     * Applies curve sampling adaptive curve sampling independently for each physical ellipse.
     * @param {object} part Input part supplying `curve`, `computedStart`, `start`.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @param {number} [minimumPointCount=4] Minimum point count used by the operation.
     * @returns {void} Updates the supplied settings.
     */
    static samplePhysicalEllipse(part, settings, minimumPointCount = 4) {
        const curveParameterValues = TangentialDeflection.resolveBsplineParameters(part.curve, part.computedStart, part.computedEnd, settings, {
            evaluation: WorkingTangentialCurve.buildEllipseEvaluation(part.curve, settings),
            minimumPointCount
        })
        const shift = part.computedStart - part.start
        part.curveParameterValues = curveParameterValues
        part.parameters = curveParameterValues.map((value, index) =>
            index === 0 ? part.start : index === curveParameterValues.length - 1 ? part.end : value - shift
        )
    }

    /**
     * Evaluates the stored curve parameter without inverse projection of sampled positions.
     * @param {object} curve Transferred curve descriptor.
     * @param {number} parameter 3D curve parameter.
     * @param {boolean} [retainWorkingLine=false] Preserve working point evaluation for a published line polygon vertex.
     * @returns {number[]} Document-coordinate point with the requested working-coordinate retention.
     */
    static evaluateCurvePoint(curve, parameter, retainWorkingLine = false) {
        if (curve.type === 'line') {
            const { origin, direction, scale } = curve.workingLine
            if (retainWorkingLine) {
                // 3D edge sampling uses the curve point in working coordinates directly.
                // A source-unit round trip can move the node before face mesh attachment and normal calculation.
                const working = origin.map((value, axis) => parameter * direction[axis] + value)
                return WorkingPoint.retainEvaluated(scale === 1 ? working : working.map((value) => value / scale), working, scale)
            }
            return origin.map((value, axis) => (parameter * direction[axis] + value) / scale)
        }
        return curve.type === 'circle'
            ? AnalyticGeometry.evaluateCirclePoint(curve, parameter)
            : curve.type === 'ellipse'
              ? AnalyticGeometry.evaluateEllipsePoint(curve, parameter)
              : BsplineCurve.evaluatePoint(curve, parameter)
    }

    /**
     * Implements the 3D distance used to raise edge deflection for displaced vertices.
     * @param {number[]} first XYZ point on the first transferred edge endpoint.
     * @param {number[]} second XYZ point being compared with the first, in the same length unit.
     * @returns {number} Euclidean distance between the two XYZ points.
     */
    static pointDistance(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return Math.sqrt(x * x + y * y + z * z)
    }
}
