import { PcurveApproximation } from '../bspline/projected-pcurves/approximation.mjs'
import { CylinderSupportBounds } from '../geometry/bounds/cylinder-support-bounds.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { AnalyticPcurveInterpolation } from '../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { resolveConicalWirePcurveBoundingUvs } from '../cone/wire-pcurve-bounds.mjs'
import { resolveConicalRangeSupportBounds } from '../geometry/bounds/conical-support-bounds.mjs'
import { resolveCylinderWirePcurveBoundingUvs } from '../cylinder/wire-pcurve-bounds.mjs'
import { resolveRevolutionSupportBounds } from './revolution-support-bounds.mjs'

/**
 * Resolves the ordered surface support box for a trimmed cylinder or cone face.
 *
 * Shape bounding box expansion uses a restricted face surface adaptor, whose UV bounds
 * unions every stored pcurve after wire repair period placement. A spline pole hull
 * can extend the support box beyond the visible edge, while analytic wires use the same path.
 *
 * @param {object} face Topology face descriptor.
 * @param {object} surface Cylinder or cone surface descriptor.
 * @param {object} [options={}] Transfer precision and working length scale.
 * @returns {{min: number[], max: number[]}|null} Surface support bounding box.
 */
export function resolveTrimmedRuledAnalyticFaceBoundingBox(face, surface, options = {}) {
    const revolution = resolveRevolutionSupportBounds(face, surface, options)
    if (revolution) {
        return revolution
    }
    const bounds = resolveTrimmedRuledAnalyticFaceBoundingUvs(face, surface, options)
    if (!bounds) {
        return null
    }
    const { uvMin, uvMax } = bounds
    if (surface.type === 'cylinder') {
        return CylinderSupportBounds.resolveCylinderRangeSupportBounds(surface, uvMin, uvMax)
    }
    if (surface.type === 'cone') {
        const workingScale = options.workingLengthScale ?? options.lengthUnitScale ?? 1
        return resolveConicalRangeSupportBounds(surface, uvMin, uvMax, workingScale)
    }
    return null
}

/**
 * Resolves the restricted adaptor's UV bounds independently of its placed 3D support.
 * Shape bounding box calculation retains these pcurves while transforming the cylinder or cone itself.
 * @param {object} face Transferred topology face.
 * @param {object} surface Original cylinder or cone support.
 * @param {object} [options={}] Transfer precision and units.
 * @returns {{uvMin:number[],uvMax:number[]}|null} Retained pcurve hull bounds.
 */
export function resolveTrimmedRuledAnalyticFaceBoundingUvs(face, surface, options = {}) {
    if ((face.computedNaturalBoundary || face.sourceKind === 'geometric_set_surface') &&
        [surface.uDomain, surface.vDomain].every((domain) => domain?.length === 2 && domain.every(Number.isFinite))) {
        return { uvMin: [surface.uDomain[0], surface.vDomain[0]], uvMax: [surface.uDomain[1], surface.vDomain[1]] }
    }
    const uvMin = [Infinity, Infinity]
    const uvMax = [-Infinity, -Infinity]
    let hasStoredPcurveTrim = false
    const endpointUvs = []

    for (const bound of face?.bounds ?? []) {
        const storedWireUvs =
            surface.type === 'cone'
                ? resolveConicalWirePcurveBoundingUvs(bound, surface, { ...options, computedFaceSameSense: face.sameSense })
                : resolveCylinderWirePcurveBoundingUvs(bound, surface, {
                      ...options,
                      computedFace: face,
                      computedFaceSameSense: face.sameSense
                  })
        if (storedWireUvs) {
            hasStoredPcurveTrim = true
            for (const uv of storedWireUvs) {
                accumulateSurfaceBoundingUv(uv, uvMin, uvMax)
            }
            continue
        }
        for (const edge of bound?.edges ?? []) {
            endpointUvs.push(AnalyticGeometry.projectToSurface(surface, edge.start), AnalyticGeometry.projectToSurface(surface, edge.end))

            const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
            if (edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS' && curve?.type === 'bspline_curve') {
                hasStoredPcurveTrim = true
                for (const uv of resolveProjectedBsplinePcurveControlUvs(curve, surface, options)) {
                    accumulateSurfaceBoundingUv(uv, uvMin, uvMax)
                }
            }
        }
    }

    if (!hasStoredPcurveTrim || !Number.isFinite(uvMin[0]) || !Number.isFinite(uvMax[0])) {
        return null
    }

    // Pcurve construction keeps the generated pcurve's periodic interval. Inverse
    // projection returns canonical atan2 U, which may differ by a full period.
    // Lift endpoints into the stored pole hull's interval before UV bounding box expansion;
    // mixing equivalent periods would introduce an artificial full cylinder.
    const storedMiddleU = (uvMin[0] + uvMax[0]) / 2
    const period = Math.PI * 2
    for (const uv of endpointUvs) {
        const u = uv[0] + Math.round((storedMiddleU - uv[0]) / period) * period
        accumulateSurfaceBoundingUv([u, uv[1]], uvMin, uvMax)
    }
    return { uvMin, uvMax }
}

/**
 * Resolves ordered stored pcurve control UVs for a projected B-spline edge.
 *
 * @param {object} curve B-spline curve descriptor.
 * @param {object} surface Hosting analytic surface.
 * @param {object} options Transfer precision and working length scale.
 * @returns {number[][]} Projected pcurve control UVs.
 * @private
 */
function resolveProjectedBsplinePcurveControlUvs(curve, surface, options) {
    // Planar B-spline bounds calculation bounds the transferred pcurve poles. Use
    // the same curve projection interpolation as edge sampling instead of a second fit.
    const settings = { ...options, lengthUnitScale: options.workingLengthScale ?? options.lengthUnitScale ?? 1 }
    const pcurve =
        surface.type === 'cone'
            ? AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve(curve, surface, settings)
            : PcurveApproximation.build(curve, surface, settings)
    return (pcurve?.controlPoints ?? []).map((point) => point.slice(0, 2))
}

/**
 * Adds one UV sample to a mutable UV bounding box.
 *
 * @param {number[]} uv UV coordinate.
 * @param {number[]} uvMin Mutable minimum UV.
 * @param {number[]} uvMax Mutable maximum UV.
 * @returns {void}
 * @private
 */
function accumulateSurfaceBoundingUv(uv, uvMin, uvMax) {
    if (!Array.isArray(uv) || uv.length < 2 || !Number.isFinite(uv[0]) || !Number.isFinite(uv[1])) {
        return
    }

    uvMin[0] = Math.min(uvMin[0], uv[0])
    uvMin[1] = Math.min(uvMin[1], uv[1])
    uvMax[0] = Math.max(uvMax[0], uv[0])
    uvMax[1] = Math.max(uvMax[1], uv[1])
}
