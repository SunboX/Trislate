import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { PeriodicSeam } from '../periodic/missing-seam.mjs'
import { measureSharedParameterPcurveTolerance } from '../pcurves/shared-parameter-validation.mjs'
import { CylinderSplineCuts } from './periodic-spline-cuts.mjs'
import { NumericOrder } from '../../../runtime/numeric-order.mjs'

const PERIOD = Math.PI * 2

/**
 * Measures an ellipse which the missing seam of its cylindrical owner cuts into several physical edges.
 *
 * Curve projection onto a surface interpolates the pcurve of an ellipse through 23 projected points.
 * Approximation error check probes 23 stations of the edge range, so on the complete edge every station
 * is an interpolation node and the deviation vanishes. Missing seam repair lets shell assembly cut
 * the edge where its pcurve crosses the new seam. The children keep the trimmed pcurve of the complete edge, and
 * Edge parameter alignment probes each of them on its own range. Those stations lie between the nodes and
 * report the interpolation error, which topology repair stores as the tolerance of the child edge.
 *
 * @param {object} edge Owner-local edge occurrence.
 * @param {object} surface Owner support in document coordinates.
 * @param {{owningFace?: object, workingLengthScale?: number, lengthUnitScale?: number, modelPrecision?: number, repairPrecision?: number}} [options={}]
 * Owner face and transfer context.
 * @returns {number} Largest child tolerance in document units, or zero when the owner keeps the edge complete.
 */
export function resolveEllipseSeamSplitTolerance(edge, surface, options = {}) {
    const face = options.owningFace
    const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
    // Missing seam repair looks for two wires which are open in the periodic direction.
    if (surface?.type !== 'cylinder' || curve?.type !== 'ellipse' || !(face?.bounds?.length > 1)) {
        return 0
    }
    const lengthUnitScale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const seam = PeriodicSeam.preparePeriodicMissingSeam(face, surface, PERIOD, {
        ...options,
        lengthUnitScale,
        includeSingleClosedRail: true
    })
    if (!Number.isFinite(seam.anchor)) {
        return 0
    }

    const scale = LengthUnitUtils.workingUnitScale(lengthUnitScale)
    const workingCurve = {
        ...curve,
        origin: curve.origin.map((value) => value * scale),
        majorRadius: curve.majorRadius * scale,
        minorRadius: curve.minorRadius * scale
    }
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    let tolerance = 0
    for (const { pcurve, domain } of seam.edgePcurves(edge.id)) {
        const cuts = CylinderSplineCuts.resolvePeriodicPcurveCutParameters(pcurve, domain, seam.anchor)
        if (cuts.length === 0) {
            continue
        }
        const limits = [domain[0], ...NumericOrder.ascending(cuts), domain[1]]
        for (let index = 1; index < limits.length; index += 1) {
            const child = measureSharedParameterPcurveTolerance(workingCurve, workingSurface, pcurve.workingUnitPcurve ?? pcurve, {
                domain: [limits[index - 1], limits[index]]
            })
            tolerance = Math.max(tolerance, child ?? 0)
        }
    }
    return tolerance / scale
}
