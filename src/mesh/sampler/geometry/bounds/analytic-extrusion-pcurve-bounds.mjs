import { StraightPcurve } from '../../bspline/projected-pcurves/straight-pcurve.mjs'
import { PeriodicExtrusionBands } from '../../extrusion/boundaries/periodic-analytic-bands.mjs'
import { DenseExtrusionStrips } from '../../extrusion/dense-strips.mjs'
import { WorkingUv } from '../working-uv.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { PcurveEvaluation } from '../../bspline/rails/curve-on-surface-evaluation.mjs'
import { PeriodicSeam } from '../../periodic/missing-seam.mjs'
import { EdgePointAccess } from '../../sampling/overrides/edge-point-access.mjs'
import { ProjectedPcurveEvaluation } from '../../bspline/projected-pcurves/iso-pcurve.mjs'
import { resolveFaceRepairSettings } from '../../wires/face-topology-repair-precision.mjs'
import { buildOwnerAnalyticPcurve } from '../../pcurves/owner-analytic-pcurve.mjs'
import { resolvePlanarBsplineBounds } from '../../../../brep/planar/geometry/bspline-bounds.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../periodic/analytic-edge-domain.mjs'

/**
 * Bounds the retained pcurves of a periodic analytic extrusion after missing-seam healing.
 * UV bounding box expansion delegates each restricted pcurve to 2D curve bounds;
 * a closed support's natural period does not determine the healed edge interval.
 * @param {object} face Original topology face.
 * @param {object} surface Circle- or ellipse-based extrusion in source units.
 * @param {object} [options={}] Transfer scale, precision and complete owner scope.
 * @returns {object|null} Restricted UV rectangle, or unavailable pcurve transfer.
 */
export function resolveAnalyticExtrusionPcurveBounds(face, surface, options = {}) {
    if (surface?.type !== 'linear_extrusion' || !['circle', 'ellipse'].includes(surface.basisCurve?.type)) {
        return null
    }
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const settings = {
        ...options,
        lengthUnitScale: scale,
        edgeOwnerSamplingInputs:
            options.edgeOwnerSamplingInputs ?? EdgePointAccess.buildEdgeOwnerSamplingInputs(options.pcurveBoundingFaces ?? [face])
    }
    // UV bounding box expansion visits physical edge occurrences, including both seam pcurves
    // and any copied rail intervals, after shell assembly dispatches the wire.
    const wire = PeriodicExtrusionBands.resolveComposedExtrusionPcurveWire(face, surface, settings)
    if (wire) {
        const minimum = [Infinity, Infinity]
        const maximum = [-Infinity, -Infinity]
        for (const { samples } of wire) {
            if (!accumulateStoredExtrusionPcurveBounds(samples, scale, minimum, maximum)) {
                return null
            }
        }
        const vScale = options.workingUvOutput ? 1 : scale
        return { uMin: minimum[0], uMax: maximum[0], vMin: minimum[1] / vScale, vMax: maximum[1] / vScale }
    }
    const period = Math.PI * 2
    const cut = PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, surface, period, { ...settings, includeSingleClosedRail: true })
    // Closed wires with an explicit seam need no additional periodic branch cut.
    const hasCut = Number.isFinite(cut)
    const minimum = [Infinity, Infinity]
    const maximum = [-Infinity, -Infinity]
    for (const bound of face.bounds ?? []) {
        for (const edge of bound.edges ?? []) {
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            let domain, pcurve
            if (curve?.type === 'line') {
                // Boundary analysis bounds a retained straight connector at both edge
                // parameters. Preserve line fitting's transferred UV arithmetic;
                // omitting line owners forces the whole shape back to a source-unit box.
                const samples = DenseExtrusionStrips.sampleLinearExtrusionConnectorLinePcurve(edge, surface, settings, [edge.start, edge.end])
                if (samples.length !== 2) {
                    return null
                }
                for (const sample of samples) {
                    const uv = WorkingUv.read(sample.uv, [1, scale]) ?? [sample.uv[0], sample.uv[1] * scale]
                    for (let axis = 0; axis < 2; axis++) {
                        minimum[axis] = Math.min(minimum[axis], uv[axis])
                        maximum[axis] = Math.max(maximum[axis], uv[axis])
                    }
                }
                continue
            }
            if (['circle', 'ellipse'].includes(curve?.type)) {
                domain = resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
                if (domain) {
                    pcurve = buildOwnerAnalyticPcurve(edge, curve, surface, domain, settings)
                }
            } else if (curve?.type === 'bspline_curve') {
                pcurve = PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, settings)?.pcurve
                domain = pcurve?.domain ?? curve.domain
            }
            if (!pcurve || !domain) {
                return null
            }
            const splits =
                hasCut && ['circle', 'ellipse'].includes(curve.type)
                    ? PeriodicExtrusionBands.resolvePeriodicOwnerSplitParameters(edge, curve, settings, domain, period)
                    : []
            const intervals = [domain[0], ...splits, domain[1]]
            for (let index = 0; index + 1 < intervals.length; index++) {
                const first = intervals[index],
                    last = intervals[index + 1]
                const working = pcurve.workingUnitPcurve ?? pcurve
                const box = boundPcurve(working, first, last)
                if (!box) {
                    return null
                }
                const midpoint = ProjectedPcurveEvaluation.evaluateUv(pcurve, (first + last) / 2)
                // Topology repair's whole-curve period placement precedes UV bounding box expansion.
                // Parameter tolerance (1e-9) identifies coincident periodic cuts.
                const shift = hasCut ? Math.ceil((cut - midpoint[0] - 1e-9) / period) * period : 0
                for (let axis = 0; axis < 2; axis++) {
                    const factor = axis === 1 && !pcurve.workingUnitPcurve ? scale : 1
                    minimum[axis] = Math.min(minimum[axis], box.min[axis] * factor + (axis === 0 ? shift : 0))
                    maximum[axis] = Math.max(maximum[axis], box.max[axis] * factor + (axis === 0 ? shift : 0))
                }
            }
        }
    }
    if (![...minimum, ...maximum].every(Number.isFinite)) {
        return null
    }
    const vScale = options.workingUvOutput ? 1 : scale
    return { uMin: minimum[0], uMax: maximum[0], vMin: minimum[1] / vScale, vMax: maximum[1] / vScale }
}

/**
 * Bounds the stored pcurves of a spline extrusion after periodic wire shift correction. Boundary analysis
 * does not clip U to the natural range of a periodic support. A winding wire
 * still needs the separate topology constructed by missing seam repair.
 * @param {object} face Original extrusion face and ordered edge occurrences.
 * @param {object} surface Transferred periodic B-spline extrusion.
 * @param {object} options Transfer precision, scale, and supporting faces.
 * @returns {object|null} Restricted UV box or unavailable transferred topology.
 */
export function resolvePeriodicBsplineExtrusionPcurveBounds(face, surface, options = {}) {
    const basis = surface?.basisCurve
    if (surface?.type !== 'linear_extrusion' || basis?.type !== 'bspline_curve' || basis.periodic !== true) {
        return null
    }
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const settings = resolveFaceRepairSettings(face, {
        ...options,
        lengthUnitScale: scale,
        edgeOwnerSamplingInputs: options.edgeOwnerSamplingInputs ?? EdgePointAccess.buildEdgeOwnerSamplingInputs(options.pcurveBoundingFaces ?? [face])
    })
    const period = basis.domain[1] - basis.domain[0]
    const minimum = [Infinity, Infinity]
    const maximum = [-Infinity, -Infinity]
    for (const bound of face.bounds) {
        const wire = DenseExtrusionStrips.prepareExtrusionPcurveChains(face, surface, settings, true, bound)
        if (!wire) {
            return null
        }
        let walk = 0
        for (const chain of wire.shifted) {
            if (!accumulateStoredExtrusionPcurveBounds(chain, scale, minimum, maximum)) {
                return null
            }
            const first = chain[0]
            const last = chain.at(-1)
            walk += ProjectedPcurveEvaluation.evaluateParameters(first.pcurve, last.parameter)[0] -
                ProjectedPcurveEvaluation.evaluateParameters(first.pcurve, first.parameter)[0]
        }
        // Wire validation uses the sum of oriented 2D curve end displacements.
        if (Math.abs(Math.abs(walk) - period) < 0.1 * period) {
            return null
        }
    }
    if (![...minimum, ...maximum].every(Number.isFinite)) {
        return null
    }
    const vScale = options.workingUvOutput ? 1 : scale
    return { uMin: minimum[0], uMax: maximum[0], vMin: minimum[1] / vScale, vMax: maximum[1] / vScale }
}

/**
 * Adds UV bounding box expansion for one physical occurrence with its own stored 2D curve.
 * Topology access returns its increasing physical edge range regardless of wire traversal.
 * @param {object[]} samples Occurrence in wire order, with the physical edge parameters.
 * @param {number} scale Working units per source length.
 * @param {number[]} minimum Working lower corner.
 * @param {number[]} maximum Working upper corner.
 * @returns {boolean} Whether the stored geometry supports exact bounding.
 */
function accumulateStoredExtrusionPcurveBounds(samples, scale, minimum, maximum) {
    const first = samples[0]
    const last = samples.at(-1)
    const pcurve = first?.pcurve
    if (!pcurve || !Number.isFinite(first.parameter) || !Number.isFinite(last.parameter)) {
        return false
    }
    const stored = pcurve.workingUnitPcurve ?? pcurve
    const factor = pcurve.parameterUnitScale ?? 1
    const box = boundPcurve(stored, Math.min(first.parameter, last.parameter) * factor, Math.max(first.parameter, last.parameter) * factor)
    if (!box) {
        return false
    }
    const vScale = pcurve.workingUnitPcurve ? 1 : scale
    minimum[0] = Math.min(minimum[0], box.min[0])
    maximum[0] = Math.max(maximum[0], box.max[0])
    minimum[1] = Math.min(minimum[1], box.min[1] * vScale)
    maximum[1] = Math.max(maximum[1], box.max[1] * vScale)
    return true
}

/**
 * Bounds one retained line or B-spline pcurve over its edge interval with zero enlargement.
 * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates.
 * @param {number} first First scalar in the calculation.
 * @param {number} last Last scalar in the calculation.
 * @returns {{ min: number[], max: number[] }|null} Value, or null when unavailable.
 */
function boundPcurve(pcurve, first, last) {
    if (pcurve.type === 'bspline_curve') {
        return resolvePlanarBsplineBounds(pcurve, first, last, 0)
    }
    if (pcurve.type !== 'line') {
        return null
    }
    const points = [first, last].map((parameter) => StraightPcurve.evaluateSurfaceCurve(pcurve, parameter))
    return {
        min: [0, 1].map((axis) => Math.min(...points.map((point) => point[axis]))),
        max: [0, 1].map((axis) => Math.max(...points.map((point) => point[axis])))
    }
}
