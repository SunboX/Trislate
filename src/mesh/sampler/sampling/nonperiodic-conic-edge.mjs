import { Hyperbola } from '../../../brep/surfaces/analytic/conics/hyperbola.mjs'
import { Parabola } from '../../../brep/surfaces/analytic/conics/parabola.mjs'
import { NonperiodicConicPcurve } from '../pcurves/nonperiodic-conic-owner-pcurves.mjs'
import { AffineTransform } from '../../../brep/placement/transforms.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { WorkingTangentialCurve } from '../bspline/rails/working-tangential-curve-evaluation.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { resolveStepNonperiodicConicWorkingRange } from '../../../brep/transfer/nonperiodic-conic-range.mjs'

/**
 * Samples a finite hyperbola or parabola trim with tangential deflection sampling parameters.
 *
 * curve tessellator imposes four retained points on all nondegenerate conics. Hyperbola
 * and parabola trims have no period: negative parameters and reversed orientation remain signed intervals.
 *
 * @param {object} edge Oriented topological edge.
 * @param {object} curve Hyperbola or parabola descriptor in source units.
 * @param {object} settings Edge meshing settings.
 * @returns {number[][]} Sampled points in topological traversal order.
 */
export function sampleNonperiodicConicWithTangentialDeflection(edge, curve, settings) {
    return sampleNonperiodicConicEdgeSamples(edge, curve, settings).map((sample) => sample.position)
}

/**
 * Retains the original tessellator parameter independently of off-curve vertices.
 * @param {object} edge Oriented edge.
 * @param {object} curve Conic in source units.
 * @param {object} settings Meshing context.
 * @returns {{position: number[], parameter: number, workingParameter: number}[]} Source parameters and the retained 3D curve parameters in working units.
 */
export function sampleNonperiodicConicEdgeSamples(edge, curve, settings) {
    const isParabola = curve.type === 'parabola'
    const evaluatePoint = isParabola ? Parabola.point : Hyperbola.point
    const evaluateDerivativeState = isParabola ? Parabola.derivatives : Hyperbola.derivatives
    const workingScale = Math.max(LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1), 1e-12)
    const parameterScale = isParabola ? workingScale : 1
    const [firstParameter, lastParameter] = resolveStepNonperiodicConicWorkingRange(edge, curve, workingScale)
    if (!Number.isFinite(firstParameter) || !Number.isFinite(lastParameter)) {
        return []
    }
    if (lastParameter === firstParameter) {
        return [
            { position: edge.start, parameter: firstParameter / parameterScale, workingParameter: firstParameter },
            { position: edge.end, parameter: lastParameter / parameterScale, workingParameter: lastParameter }
        ]
    }

    const workingCurve = {
        ...curve,
        origin: curve.origin.map((component) => component * workingScale),
        domain: curve.domain?.map((parameter) => parameter * parameterScale),
        ...(isParabola
            ? { focalLength: curve.focalLength * workingScale }
            : { majorRadius: curve.majorRadius * workingScale, minorRadius: curve.minorRadius * workingScale })
    }
    const transform = WorkingTangentialCurve.resolveTransform(
        settings?.supportTransform,
        workingScale,
        settings?.workingSurfaceTransform
    )
    const evaluationOptions = {
        minimumPointCount: 4,
        evaluation: {
            coordinatesInWorkingUnits: true,
            derivativesInWorkingUnits: true,
            /** @param {number} parameter Curve parameter. @returns {number[]} Working-space point. */
            evaluatePoint(parameter) {
                const point = evaluatePoint(workingCurve, parameter)
                return transform ? AffineTransform.point(point, transform) : point
            },
            /** @param {number} parameter Curve parameter. @returns {object} Working-space derivative state. */
            evaluateDerivativeState(parameter) {
                const state = evaluateDerivativeState(workingCurve, parameter)
                return transform
                    ? {
                          point: AffineTransform.point(state.point, transform),
                          tangent: transformVector(state.tangent, transform),
                          secondDerivative: transformVector(state.secondDerivative, transform)
                      }
                    : state
            },
            /** @param {number} first Interval start. @param {number} last Interval end. @returns {number[]} Continuity interval. */
            resolveContinuityIntervals(first, last) {
                return [Math.min(first, last), Math.max(first, last)]
            }
        }
    }
    const parameters = TangentialDeflection.resolveBsplineParameters(
        workingCurve,
        firstParameter,
        lastParameter,
        settings,
        evaluationOptions
    )
    const refined = NonperiodicConicPcurve.refineOwnerParameters(edge, curve, parameters, settings)
    return refined.map((parameter, index) => ({
        parameter: parameter / parameterScale,
        workingParameter: parameter,
        position:
            index === 0
                ? edge.start
                : index === refined.length - 1
                  ? edge.end
                  : retainTransferredConicPoint(evaluatePoint(workingCurve, parameter), workingScale)
    }))
}

/**
 * Keeps curve tessellation's transferred point evaluation before conversion into source units.
 * @param {number[]} workingPoint Working point used by the operation.
 * @param {number} scale Multiplier between the source and working coordinate spaces.
 * @returns {number[]} Value.
 */
function retainTransferredConicPoint(workingPoint, scale) {
    return WorkingPoint.retain(
        workingPoint.map((value) => value / scale),
        workingPoint,
        scale
    )
}

/**
 * Applies only the linear part of a placement to a curve derivative.
 *
 * @param {number[]} vector Source derivative.
 * @param {number[][]} transform Affine placement.
 * @returns {number[]} Placed derivative.
 */
function transformVector(vector, transform) {
    return transform.slice(0, 3).map((row) => row[0] * vector[0] + row[1] * vector[1] + row[2] * vector[2])
}
