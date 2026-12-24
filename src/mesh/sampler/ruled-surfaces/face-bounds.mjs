import { CircularRevolutionParameters, LineRevolutionGeometry } from '../../../brep/surfaces/analytic/adaptors/revolution-parameters.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/step-meshing-scope.mjs'
import { resolveCylinderPcurveDomain } from '../cylinder/wire-pcurve-context.mjs'
import { PcurveApproximation } from '../bspline/projected-pcurves/approximation.mjs'
import { CylinderSupportBounds, resolveConicalRangeSupportBounds } from '../geometry/bounds/curve-geometry-bounds.mjs'
import { AnalyticPcurveInterpolation } from '../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { resolveConicalWirePcurveBoundingUvs } from '../cone/seam-insertion.mjs'
import { resolveCylinderWirePcurveBoundingUvs } from '../cylinder/boundary-pcurves.mjs'
import { LongLists } from '../../../runtime/data-utils.mjs'

/**
 * Bounds an analytic trim on a revolution with surface bounds's
 * generic 33 by 33 grid. The mesher retains the revolution adaptor even when its
 * support can be recognized geometrically as a cone. Conservative 3D edge boxes
 * cannot replace the bounded surface grid used for relative meshing deflection.
 * @param {object} face Source face with analytic rails and meridians.
 * @param {object} surface Recognized support retaining its revolution provenance.
 * @param {object} [options={}] Working units and projection precision.
 * @returns {object|null} Document-space support box, or unsupported trim.
 */
function resolveRevolutionSupportBounds(face, surface, options = {}) {
    const source = surface.sourceSurfaceOfRevolution ?? (surface.type === 'surface_of_revolution' ? surface : null)
    if (!['line', 'circle'].includes(source?.basisCurve?.type)) {
        return null
    }
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const settings = { ...options, lengthUnitScale: scale }
    const working = {
        ...source,
        origin: source.origin.map((value) => value * scale),
        basisCurve: {
            ...source.basisCurve,
            origin: source.basisCurve.origin.map((value) => value * scale),
            ...(source.basisCurve.type === 'line'
                ? { direction: resolveTransferredLineDirection(source.basisCurve, scale) }
                : { radius: source.basisCurve.radius * scale })
        }
    }
    const chains = []
    let reference = null
    for (const edge of face.bounds.flatMap((bound) => bound.edges ?? [])) {
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        if (!['circle', 'line'].includes(curve?.type)) {
            return null
        }
        let points
        if (curve.type === 'circle') {
            const range = CircularRailSampling.resolveTransferredEdgeRange(edge, curve, settings)
            const first = Math.min(range.startParameter, range.endParameter)
            const last = Math.max(range.startParameter, range.endParameter)
            // Closed rails need the healed missing-seam support interval.
            if (last - first >= Math.PI * 2 - 1e-9) {
                return null
            }
            const circle = { ...curve, origin: curve.origin.map((value) => value * scale), radius: curve.radius * scale }
            const step = (last - first) / 22
            points = Array.from({ length: 23 }, (_, index) => AnalyticGeometry.evaluateCirclePoint(circle, index === 22 ? last : first + index * step))
        } else {
            const { workingCurveDomain: domain } = resolveCylinderPcurveDomain(edge, curve, settings)
            const direction = resolveTransferredLineDirection(curve, scale)
            points = domain.map((parameter) => curve.origin.map((value, axis) => value * scale + parameter * direction[axis]))
        }
        const uvs = points.map((point) =>
            source.basisCurve.type === 'line'
                ? LineRevolutionGeometry.projectLineRevolutionParameters(working, point)
                : CircularRevolutionParameters.projectOntoGeometry(working, point)
        )
        if (uvs.some((uv) => !uv)) {
            return null
        }
        for (let index = 1; index < uvs.length; index += 1) {
            const previous = uvs[index - 1][0]
            uvs[index][0] += Math.PI * 2 * Math.round((previous - uvs[index][0]) / (Math.PI * 2))
        }
        if (curve.type === 'circle' && reference === null) {
            reference = 0.5 * (uvs[0][0] + uvs.at(-1)[0])
        }
        chains.push(uvs)
    }
    if (reference === null) {
        return null
    }
    const all = chains.flatMap((chain) => {
        const middle = 0.5 * (chain[0][0] + chain.at(-1)[0])
        const shift = Math.PI * 2 * Math.round((reference - middle) / (Math.PI * 2))
        return chain.map(([u, v]) => [u + shift, v])
    })
    const ranges = [0, 1].map((axis) => [LongLists.minimum(all.map((uv) => uv[axis])), LongLists.maximum(all.map((uv) => uv[axis]))])
    const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
    // Surface sample count along U / sample count along V default to 33. Add's grid
    // multiplies each interval by the integer station before division by 32.
    for (let i = 0; i < 33; i += 1) {
        const u = ranges[0][0] + ((ranges[0][1] - ranges[0][0]) * i) / 32
        for (let j = 0; j < 33; j += 1) {
            const v = ranges[1][0] + ((ranges[1][1] - ranges[1][0]) * j) / 32
            const basis =
                working.basisCurve.type === 'line'
                    ? working.basisCurve.origin.map((value, axis) => value + v * working.basisCurve.direction[axis])
                    : AnalyticGeometry.evaluateCirclePoint(working.basisCurve, v)
            const point = LineRevolutionGeometry.rotateRevolutionPoint(working, basis, u)
            for (let axis = 0; axis < 3; axis += 1) {
                box.min[axis] = Math.min(box.min[axis], point[axis] / scale)
                box.max[axis] = Math.max(box.max[axis], point[axis] / scale)
            }
        }
    }
    return box
}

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
    if (surface.type !== 'cylinder' && surface.type !== 'cone') {
        return null
    }
    const bounds = resolveTrimmedRuledAnalyticFaceBoundingUvs(face, surface, options)
    if (!bounds) {
        return null
    }
    const { uvMin, uvMax } = bounds
    if (surface.type === 'cylinder') {
        return CylinderSupportBounds.resolveCylinderRangeSupportBounds(surface, uvMin, uvMax)
    }
    const workingScale = options.workingLengthScale ?? options.lengthUnitScale ?? 1
    return resolveConicalRangeSupportBounds(surface, uvMin, uvMax, workingScale)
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
