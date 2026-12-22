import { PlanarEdgeAmplification } from '../planar/edge-amplification.mjs'
import { WorkingTangentialCurve } from './rails/working-tangential-curve-evaluation.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'

/**
 * Reads the final shared 3D curve polygon after all mesh repair rounds.
 * Every owner evaluates its own 2D curve on these same parameters. A completed
 * polygon must not enter curve tessellation's owner-split pass a second time.
 * @param {object} edge Topological edge occurrence.
 * @param {object} curve B-spline 3D curve descriptor.
 * @param {object} settings Shared owner map, units and mesh budget.
 * @returns {object[]|null} Final samples in topological edge order, or no amplification.
 */
export function resolveAmplifiedBsplineEdgeSamples(edge, curve, settings) {
    const amplification = PlanarEdgeAmplification.resolveSharedEdgeAmplification(edge, settings)
    if (!amplification || curve?.type !== 'bspline_curve') {
        return null
    }
    const parameters = edge.curveMatchesEdgeOrientation === false ? amplification.parameters.toReversed() : amplification.parameters
    const scale = Number(settings.lengthUnitScale) || 1
    const workingCurve = WorkingTangentialCurve.buildOrderedCurve(curve, scale)
    const bounds = [Math.min(...parameters), Math.max(...parameters)]
    return parameters.map((parameter, index) => {
        let position = index === 0 ? edge.start : index === parameters.length - 1 ? edge.end : null
        if (!position) {
            const point = BsplineCurve.evaluateAdaptorPoint(workingCurve, parameter, bounds)
            position = WorkingPoint.retain(
                point.map((value) => value / scale),
                point,
                scale
            )
        }
        return { parameter, position }
    })
}
