import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'

/**
 * Evaluates a copied pcurve through 2D curve evaluator's actual trim bounds.
 * Local position evaluation uses the stored spline at either trim endpoint and its polynomial
 * span cache only inside; the complete knot basis survives edge range copy.
 * @param {object} pcurve Stored line or B-spline, optionally in working UV units.
 * @param {number} parameter Source 3D curve parameter.
 * @param {number[]} domain Copied increasing edge range.
 * @returns {number[]} Retained document-coordinate UV.
 */
export function evaluateTrimmedPeriodicPcurveUv(pcurve, parameter, domain) {
    if (pcurve.type === 'line') {
        return ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
    }
    const working = pcurve.workingUnitPcurve ?? pcurve
    const uv = BsplineCurve.evaluateAdaptorPoint(working, parameter, domain).slice(0, 2)
    return pcurve.workingUnitPcurve && pcurve.parameterScaleFactor
        ? WorkingUv.retain(
              uv.map((value, axis) => value / pcurve.parameterScaleFactor[axis]),
              uv,
              pcurve.parameterScaleFactor
          )
        : uv
}
