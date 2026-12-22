import { ExtrusionIsoProjection } from '../../../../brep/surfaces/analytic/adaptors/analytic-extrusion-isos.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineSurfaceExtrema } from '../../../../brep/surfaces/bspline/extrema/surface-extrema.mjs'
import { projectPointOnAnalyticExtrusion } from '../../../../brep/surfaces/analytic/adaptors/analytic-extrusion-point-projection.mjs'
import { normalizeClosedProjectionWalk } from './closed-projection-walk.mjs'

/**
 * Projects a conic onto an extrusion in working units. The endpoint chord test supplies
 * independent endpoint projections. Interior samples extrapolate the preceding raw UVs
 * before the periodic coordinates are normalized.
 * @param {object} curve Transferred circular or elliptic 3D curve descriptor.
 * @param {object} surface Transferred analytic extrusion.
 * @param {object[]} source Uniform parameter/point lattice with global endpoint projections.
 * @param {number[][]} probes Endpoint and interior probes after periodic repair.
 * @param {boolean} recompute Whether line fitting requires endpoint recomputation.
 * @param {object} settings Working projection precision and predecessor endpoint cache.
 * @returns {object[]} Interpolation lattice after periodic normalization.
 */
export function sampleAnalyticExtrusionProjectionWalk(curve, surface, source, probes, recompute, settings) {
    const precision = Number(settings.modelPrecision) > 0 ? Number(settings.modelPrecision) : 1e-7
    const samples = []
    let seed = null
    let previous = null
    // The chord test visits the penultimate probe last. Reusing the first endpoint
    // preserves that gap for the first interior projection.
    let gap = pointDistance(source.at(-2).point, AnalyticGeometry.evaluateSurface(surface, probes[2]).position)
    for (let step = 0; step < source.length; step += 1) {
        const index = settings.reverseProjectionWalk === true ? source.length - 1 - step : step
        const sample = source[index]
        const endpoint = index === 0 || index === source.length - 1
        let uv = endpoint ? (recompute ? sample.uv : probes[index === 0 ? 0 : 3]).slice() : null
        if (!uv && seed) {
            uv = BsplineSurfaceExtrema.refinePointToLinearExtrusionFromSeed(surface, sample.point, seed, { precision })
            if (uv) {
                const distance = pointDistance(sample.point, AnalyticGeometry.evaluateSurface(surface, uv).position)
                // Seeded surface projection guards Newton with the previous gap.
                if (distance - (1e-7 + 1000 * gap) > 1e-7) {
                    const iso = ExtrusionIsoProjection.refineFromIsoCurves(surface, sample.point, uv, precision)
                    if (distance >= iso.distance) {
                        uv = iso.uv
                    }
                }
            }
        }
        uv ??= projectPointOnAnalyticExtrusion(surface, sample.point, precision)?.uv ?? sample.uv
        samples[index] = { ...sample, uv }
        if (step !== 0 || recompute) {
            gap = pointDistance(sample.point, AnalyticGeometry.evaluateSurface(surface, uv).position)
        }
        seed = previous ? uv.map((value, axis) => 2 * value - previous[axis]) : uv.slice()
        previous = uv
    }
    const evaluatePoint = curve.type === 'circle' ? AnalyticGeometry.evaluateCirclePoint : AnalyticGeometry.evaluateEllipsePoint
    return normalizeClosedProjectionWalk(
        { ...surface, uDomain: surface.basisCurve.domain ?? [0, Math.PI * 2], vDomain: [-1000, 1000], uPeriodic: true },
        samples,
        {
            modelPrecision: precision,
            closedAxes: [true, false],
            firstEndpointFromCache: !!settings.endpointProjectionSeeds?.[0],
            cachedFirstUv: settings.endpointProjectionSeeds?.[0],
            /**
             * Evaluates the source conic at a seam probe.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} XYZ position at the requested parameter.
             */
            evaluatePoint: (parameter) => evaluatePoint(curve, parameter),
            /**
             * Projects a seam probe onto the extrusion.
             * @param {number[]} point 3D position in working units.
             * @returns {number[]} Surface coordinates of the projected point.
             */
            projectPoint: (point) =>
                projectPointOnAnalyticExtrusion(surface, point, precision)?.uv ?? AnalyticGeometry.projectToSurface(surface, point)
        }
    )
}

/**
 * Computes the Euclidean distance by accumulating squared offsets in XYZ order.
 * @param {number[]} first First point in working units.
 * @param {number[]} last Second point in working units.
 * @returns {number} Euclidean distance between the two XYZ points.
 */
function pointDistance(first, last) {
    const x = first[0] - last[0]
    const y = first[1] - last[1]
    const z = first[2] - last[2]
    return Math.sqrt(x * x + y * y + z * z)
}
