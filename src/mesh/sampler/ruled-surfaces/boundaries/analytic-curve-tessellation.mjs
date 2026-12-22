import { EllipseSampleParameters } from '../../sampling/ellipse-sample-parameters.mjs'
import { CircularCurveParameters } from '../../../../brep/curves/circular-point-parameter.mjs'
import { CircleSampleParameters } from '../../sampling/circular-sample-parameters.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { StepMeshingScope } from '../../../../brep/transfer/private-step-meshing-scope.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../periodic/analytic-edge-domain.mjs'

/** Tessellates analytic boundary curves with range and deflection rules. */
export class AnalyticCurveTessellation {
    /**
     * Samples a full circle or trimmed arc using a fixed segment count.
     *
     * @param {object} circle Analytic circle descriptor.
     * @param {number[]} startPoint Start point on the circle.
     * @param {number} segmentCount Number of sampling segments.
     * @param {boolean} closed Whether the circle is closed.
     * @param {number[]} [endPoint=startPoint] End point for trimmed arcs.
     * @param {?number} [explicitSweep=null] Optional signed sweep for trimmed arcs.
     * @param {number} [angularDenominator=segmentCount] Denominator used for normalized circle parameters.
     * @param {?number} [explicitStartParameter=null] Optional stored periodic start parameter.
     * @param {?number} [explicitEndParameter=null] Optional authoritative retained end parameter.
     * @param {number|null} [workingUnitScale=null] Optional transfer scale applied before circle evaluation.
     * @returns {number[][]} Sampled points on the circle.
     * @internal
     */
    static sampleCircleWithCount(
        circle,
        startPoint,
        segmentCount,
        closed,
        endPoint = startPoint,
        explicitSweep = null,
        angularDenominator = segmentCount,
        explicitStartParameter = null,
        explicitEndParameter = null,
        workingUnitScale = null
    ) {
        const identicalWorkingCircle = workingUnitScale === 1 && StepMeshingScope.getUnobservedGeometryState(circle) !== null
        const workingCircle = workingUnitScale === null || identicalWorkingCircle ? null : {
            ...circle,
            origin: circle.origin.map((value) => value * workingUnitScale),
            radius: circle.radius * workingUnitScale
        }
        const count = Math.max(3, segmentCount)
        const denominator = Math.max(Number(angularDenominator) || count, 1)
        const rawStartAngle = Number.isFinite(explicitStartParameter)
            ? explicitStartParameter
            : CircularCurveParameters.projectPointParameter(circle, startPoint)
        const hasRetainedEnd = Number.isFinite(explicitEndParameter)
        const startAngle = rawStartAngle < 0 && !hasRetainedEnd ? rawStartAngle + Math.PI * 2 : rawStartAngle
        // The transferred topology access range already determines both ends of this curve sampling walk.
        const endAngle =
            hasRetainedEnd && explicitSweep != null ? null : CircularCurveParameters.projectPointParameter(circle, endPoint)
        const sweep = closed ? Math.PI * 2 : (explicitSweep ?? CircularRailSampling.normalizeSweep(startAngle, endAngle))

        // Circular arc sampling evaluates ascending parameters by
        // repeatedly adding Du. Reverse the retained chain only after discretizing the curve.
        const endParameter = hasRetainedEnd
            ? explicitEndParameter
            : closed
              ? startAngle + sweep
              : endAngle + Math.PI * 2 * Math.round((startAngle + sweep - endAngle) / (Math.PI * 2))
        let firstParameter = sweep < 0 ? endParameter : startAngle
        let lastParameter = sweep < 0 ? startAngle : endParameter
        if (firstParameter < 0 && !hasRetainedEnd) {
            firstParameter += Math.PI * 2
            lastParameter += Math.PI * 2
        }
        const step = (lastParameter - firstParameter) / denominator
        const parameters = []
        let parameter = firstParameter
        for (let sampleIndex = 0; sampleIndex <= count; sampleIndex += 1) {
            if (closed && sampleIndex === count) {
                break
            }
            const retainedParameter = sampleIndex === count && denominator === count ? lastParameter : parameter
            parameters.push(retainedParameter)
            parameter += step
        }
        if (sweep < 0) {
            parameters.reverse()
        }
        // 3D edge sampling stores vertex position for the endpoint
        // vertices, including the first node of a topologically closed edge.
        return parameters.map((retainedParameter, index) => {
            if (index === 0 || (!closed && index === parameters.length - 1)) {
                const vertex = index === 0 ? startPoint : endPoint
                if (workingUnitScale !== null) {
                    const working = WorkingPoint.read(vertex, workingUnitScale) ?? vertex.map((value) => value * workingUnitScale)
                    WorkingPoint.retain(vertex, working, workingUnitScale)
                }
                return CircleSampleParameters.retainParameter(vertex, circle, retainedParameter)
            }
            const point = AnalyticGeometry.evaluateCirclePoint(circle, retainedParameter)
            if (workingUnitScale !== null) {
                const working = identicalWorkingCircle ? point : AnalyticGeometry.evaluateCirclePoint(workingCircle, retainedParameter)
                WorkingPoint.retainEvaluated(point, working, workingUnitScale)
            }
            return CircleSampleParameters.retainEvaluatedParameter(point, circle, retainedParameter)
        })
    }

    /**
     * Samples one trimmed ellipse with the same tangential-deflection walk used for edge curves.
     *
     * The mesher first keeps ellipse edges as analytic conics, then retains the non-uniform parameters from
     * tangential deflection sampling. Reusing the same walk already used for B-spline curve-on-surface
     * rails keeps ellipse-trimmed cylindrical faces in the face order and point budget.
     *
     * @param {{start: number[], end: number[], curveMatchesEdgeOrientation?: boolean}} edge Oriented topological endpoints.
     * @param {{type: string, origin: number[], xAxis: number[], yAxis: number[], majorRadius: number, minorRadius: number}} ellipse
     * Analytic ellipse in document units.
     * @param {{linearDeflection: number, angularDeflection: number, minimumCurveLength?: number, lengthUnitScale?: number}} settings
     * Meshing budget and scale from document to working units.
     * @returns {number[][]} Sampled points in edge orientation, with the original topological endpoints.
     * @internal
     */
    static sampleEllipseWithTangentialDeflection(edge, ellipse, settings) {
        const closed = PlanarGeometry.pointsEqual(edge.start, edge.end)
        const curveMatchesEdgeOrientation = edge?.curveMatchesEdgeOrientation !== false
        const [startParameter, endParameter] = resolvePeriodicAnalyticEdgeDomain(edge, ellipse, settings)
        // 3D curve evaluator accepts an unwrapped analytic interval beyond 2pi. Merely crossing that
        // parameter boundary does not split the topological edge, so curve sampling keeps one continuous walk.
        // Shape-healing splits are replayed earlier from their actual owner-surface topology signal.
        const parameters = AnalyticCurveTessellation.resolveEllipseTangentialDeflectionParameters(
            ellipse,
            startParameter,
            endParameter,
            settings
        )
        const scale = Number(settings.lengthUnitScale) || 1
        // With identical units the two point evaluations use the same frame and arithmetic.
        // Foreign or observed inputs can change between evaluations, so keep both queries there.
        const identical = scale === 1 && StepMeshingScope.getUnobservedGeometryState(ellipse) !== null
        const workingEllipse = identical
            ? null
            : {
                  ...ellipse,
                  origin: ellipse.origin.map((value) => value * scale),
                  majorRadius: ellipse.majorRadius * scale,
                  minorRadius: ellipse.minorRadius * scale
              }
        const points = parameters.map((parameter) => {
            const point = AnalyticGeometry.evaluateEllipsePoint(ellipse, parameter)
            const working = identical ? point : AnalyticGeometry.evaluateEllipsePoint(workingEllipse, parameter)
            return EllipseSampleParameters.retainParameter(WorkingPoint.retainEvaluated(point, working, scale), ellipse, parameter)
        })
        if (!curveMatchesEdgeOrientation) {
            points.reverse()
        }

        if (points.length === 0) {
            return closed ? [edge.start] : [edge.start, edge.end]
        }

        points[0] = EllipseSampleParameters.retainParameter(edge.start, ellipse, curveMatchesEdgeOrientation ? parameters[0] : parameters.at(-1))
        if (closed) {
            if (points.length > 1 && PlanarGeometry.pointsEqual(points[0], points[points.length - 1])) {
                points.pop()
            }
        } else {
            points[points.length - 1] = EllipseSampleParameters.retainParameter(
                edge.end,
                ellipse,
                curveMatchesEdgeOrientation ? parameters.at(-1) : parameters[0]
            )
        }
        return points
    }

    /**
     * Resolves the parameters retained by the tangential-deflection walk for one ellipse interval.
     *
     * Shape healing can split one analytic edge before curve tessellator sees it. Exposing
     * the interval-level primitive lets periodic face healers replay each resulting subedge with its
     * own four-point minimum instead of sampling the original unsplit curve and cutting its
     * polyline afterward.
     *
     * @param {{type: string, origin: number[], xAxis: number[], yAxis: number[], majorRadius: number, minorRadius: number}} ellipse
     * Analytic ellipse in document units.
     * @param {number} startParameter First curve parameter.
     * @param {number} endParameter Last curve parameter.
     * @param {{linearDeflection: number, angularDeflection: number, minimumCurveLength?: number, lengthUnitScale?: number}} settings
     * Meshing budget and scale from document to working units.
     * @returns {number[]} Retained curve parameters in caller orientation.
     */
    static resolveEllipseTangentialDeflectionParameters(ellipse, startParameter, endParameter, settings) {
        return TangentialDeflection.resolveEllipseParameters(ellipse, startParameter, endParameter, settings)
    }
}
