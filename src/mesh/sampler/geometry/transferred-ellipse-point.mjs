import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { WorkingPoint } from './working-point.mjs'

/**
 * Retains ellipse point evaluation after STEP scales its frame and radii into working units.
 * Evaluating first and scaling the resulting point changes cancellation and
 * the triangle area vectors used by indexed triangulation's stored normals.
 * @param {object} ellipse Ellipse descriptor in source units.
 * @param {number} parameter Retained curve parameter.
 * @param {object} settings Unit transfer settings.
 * @returns {number[]} Source point carrying the original transferred XYZ.
 */
export function evaluateTransferredEllipsePoint(ellipse, parameter, settings) {
    const scale = Number(settings.lengthUnitScale) || 1
    const working = {
        ...ellipse,
        origin: ellipse.origin.map((value) => value * scale),
        majorRadius: ellipse.majorRadius * scale,
        minorRadius: ellipse.minorRadius * scale
    }
    return WorkingPoint.retain(AnalyticGeometry.evaluateEllipsePoint(ellipse, parameter), AnalyticGeometry.evaluateEllipsePoint(working, parameter), scale)
}
