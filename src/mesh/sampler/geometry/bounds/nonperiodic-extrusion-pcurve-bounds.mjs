import { StraightPcurve } from '../../bspline/projected-pcurves/straight-pcurve.mjs'
import { BsplineRailSampling } from '../../bspline/rails/sampling-core.mjs'
import { DenseExtrusionStrips } from '../../extrusion/dense-strips.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { PcurveEvaluation } from '../../bspline/rails/curve-on-surface-evaluation.mjs'
import { EdgePointAccess } from '../../sampling/overrides/edge-point-access.mjs'
import { resolveFaceRepairSettings } from '../../wires/face-topology-repair-precision.mjs'
import { resolvePlanarBsplineBounds } from '../../../../brep/planar/geometry/bspline-bounds.mjs'

/**
 * Bounds retained pcurves and clips each nonperiodic edge box like UV bounding box expansion.
 * @param {object} face Transferred face or face occurrence being processed with `bounds`.
 * @param {object} surface Support surface descriptor for this operation with `basisCurve`.
 * @param {object} [options={}] Optional overrides for this operation with `workingLengthScale`, `lengthUnitScale`, `workingUvOutput`.
 * @returns {{ uMin: number, uMax: number, vMin: number, vMax: number }|null} Nonperiodic extrusion pcurve bounds, or null when unavailable.
 */
export function resolveNonperiodicExtrusionPcurveBounds(face, surface, options = {}) {
    const basis = surface?.basisCurve
    if (surface?.type !== 'linear_extrusion' || basis?.type !== 'bspline_curve' || basis.periodic === true) {
        return null
    }
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const settings = resolveFaceRepairSettings(face, {
        ...options,
        lengthUnitScale: scale,
        edgeOwnerSamplingInputs: EdgePointAccess.buildEdgeOwnerSamplingInputs([face])
    })
    const minimum = [Infinity, Infinity],
        maximum = [-Infinity, -Infinity]
    for (const bound of face.bounds ?? []) {
        for (const edge of bound.edges ?? []) {
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            const endpointProjectionSeeds = BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface)
            const reverseProjectionWalk = BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(edge, settings, surface)
            let pcurve
            if (curve?.type === 'line') {
                const samples = DenseExtrusionStrips.sampleLinearExtrusionConnectorLinePcurve(edge, surface, settings, [edge.start, edge.end], {
                    reverseProjectionWalk,
                    endpointProjectionSeeds:
                        edge.curveMatchesEdgeOrientation === false ? endpointProjectionSeeds.slice().reverse() : endpointProjectionSeeds
                })
                pcurve = samples[0]?.pcurve
            } else if (curve?.type === 'bspline_curve') {
                pcurve = PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, {
                    ...settings,
                    endpointProjectionSeeds,
                    reverseProjectionWalk
                })?.pcurve
            }
            if (!pcurve) {
                return null
            }
            const working = pcurve.workingUnitPcurve ?? pcurve
            const domain = pcurve.domain ?? curve.domain
            let box
            // UV bounding box expansion dispatches on the stored 2D geometry. A 3D
            // connector line can project to a cubic with an interior U or V extremum.
            if (working.type === 'bspline_curve') {
                box = resolvePlanarBsplineBounds(working, domain[0], domain[1], 0)
            } else if (working.type === 'line') {
                const points = domain.map((parameter) => StraightPcurve.evaluateSurfaceCurve(working, parameter))
                box = {
                    min: [0, 1].map((axis) => Math.min(points[0][axis], points[1][axis])),
                    max: [0, 1].map((axis) => Math.max(points[0][axis], points[1][axis]))
                }
            }
            if (box && !pcurve.workingUnitPcurve) {
                box = { min: [box.min[0], box.min[1] * scale], max: [box.max[0], box.max[1] * scale] }
            }
            if (!box) {
                return null
            }
            // The extruded surface is not a B-spline surface; its nonperiodic
            // U clipping uses the basis domain without B-spline-surface closure probes.
            const [first, last] = basis.domain
            if (box.min[0] < first && first < box.max[0]) {
                box.min[0] = first
            }
            if (box.min[0] < last && last < box.max[0]) {
                box.max[0] = last
            }
            for (let axis = 0; axis < 2; axis++) {
                minimum[axis] = Math.min(minimum[axis], box.min[axis])
                maximum[axis] = Math.max(maximum[axis], box.max[axis])
            }
        }
    }
    if (![...minimum, ...maximum].every(Number.isFinite)) {
        return null
    }
    const vScale = options.workingUvOutput ? 1 : scale
    const result = { uMin: minimum[0], uMax: maximum[0], vMin: minimum[1] / vScale, vMax: maximum[1] / vScale }
    return result
}
