import { CylinderWirePcurveContext } from './wire-pcurve-context.mjs'
import { StoredPcurveOwner } from '../bspline/rails/stored-pcurve-owner.mjs'
import { PcurveApproximation } from '../bspline/projected-pcurves/approximation.mjs'
import { ValidatedCylinderFace } from './validated-cylinder-face.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { resolveTrimmedCurveParameterRange } from '../geometry/bounds/curve-parameters.mjs'
import { measureSharedParameterPcurveTolerance } from '../pcurves/shared-parameter-validation.mjs'

/**
 * Measures a cylinder's actual generated spline pcurve instead of a fresh nearest projection.
 * Edge validation retains the deviation of that stored representation. Evaluating a
 * newly projected point can differ by several ULPs and changes the shape-box gap.
 * @param {object} edge Source B-spline edge owner.
 * @param {object} surface Source cylindrical support.
 * @param {object} options Transfer units and projection precision.
 * @returns {number|null} Owner tolerance in document units, or another transfer path.
 */
export function resolveCylinderOwnerTolerance(edge, surface, options = {}) {
    const curve = AnalyticGeometry.describeCurve(edge?.curve)
    if (surface?.type !== 'cylinder' || curve?.type !== 'bspline_curve') {
        return null
    }
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const face = options.owningFace
    if (face) {
        const workingTolerance = ValidatedCylinderFace.readValidatedOwnerTolerance(face, surface, options, edge)
        if (workingTolerance !== null) {
            return workingTolerance / scale
        }
        // Only the validated private transfer above owns a reusable distance. A
        // caller may change either support, the wire order or a pcurve between reads.
        const context = CylinderWirePcurveContext.buildContext(face, surface, options)
        const entry = context?.entries.find((candidate) =>
            candidate.edge === edge || StoredPcurveOwner.orientedEdgeOccurrencesMatch(candidate.edge, edge))
        if (entry) {
            const tolerance = measureSharedParameterPcurveTolerance(entry.workingCurve, context.workingSurface, entry.pcurve, {
                domain: entry.domain
            })
            return tolerance === null ? null : tolerance / scale
        }
    }
    const domain = resolveTrimmedCurveParameterRange(edge, curve, { ...options, lengthUnitScale: scale })
    const workingCurve = { ...curve, domain, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    const workingOptions = {
        ...options,
        lengthUnitScale: 1,
        modelPrecision: options.modelPrecision === undefined ? undefined : options.modelPrecision * scale,
        repairPrecision: options.repairPrecision === undefined ? undefined : options.repairPrecision * scale
    }
    const pcurve = PcurveApproximation.build(workingCurve, workingSurface, workingOptions)
    const tolerance = pcurve ? measureSharedParameterPcurveTolerance(workingCurve, workingSurface, pcurve, { domain }) : null
    return tolerance === null ? null : tolerance / scale
}
