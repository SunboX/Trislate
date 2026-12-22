import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { PeriodicReplacementRange } from '../../../periodic/replacement-range.mjs'
import { WorkingPoint } from '../../../geometry/working-point.mjs'
import {
    approximateSphericalMeridianCurve,
    evaluateSphericalMeridianSample,
    resolveSphericalMeridianParameters
} from './meridian.mjs'
import { NumericOrder } from '../../../../../runtime/numeric-order.mjs'

const PERIOD = Math.PI * 2

/**
 * Builds both pcurves of the shared generated seam and its degenerate pole bridge.
 * @param {object} surface Spherical support.
 * @param {object} settings Meshing and transfer settings.
 * @param {number} seam shell assembly grid U.
 * @param {object} end Previous trim endpoint.
 * @param {object} start Following trim endpoint.
 * @param {number} poleV Singular latitude.
 * @param {number[]} [rangeU=[seam,seam+2pi]] Retained rectangular support bounds.
 * @returns {{physical: object[], classifier: object[]}|null} Physical edge allocation and oriented classifier walk.
 */
export function buildSphericalPoleMeridian(surface, settings, seam, end, start, poleV, rangeU = [seam, seam + PERIOD]) {
    // Missing seam repair constructs the physical vertex before wire assignment to surface patches
    // copies its pcurve range. Edge range copy can move the parameter by one ULP;
    // that later parameter belongs to tessellation, not to vertex position.
    const vertexPoleV = poleV
    const endDeviation = end.uv[0] - seam - Math.round((end.uv[0] - seam) / PERIOD) * PERIOD
    const startDeviation = start.uv[0] - seam - Math.round((start.uv[0] - seam) / PERIOD) * PERIOD
    // Line intersection parameters averages both line parameters when
    // adjacent pcurve endpoints lie on the cutting line within parameter tolerance.
    // Wire splitting along a line retains 2D curve intersection's parameter on the cutting line before
    // trimming or copying either pcurve. Its adaptor value can differ from
    // the later local position evaluation endpoint used by the mesh polygon.
    const endV = end.compositionLineParameter ?? end.uv[1]
    const startV = start.compositionLineParameter ?? start.uv[1]
    let seamV = Math.abs(endDeviation) < 1e-9 && Math.abs(startDeviation) < 1e-9 ? 0.5 * (endV + startV) : endV
    // Wire assignment to surface patches copies the seam representation before 3D edge curve reconstruction.
    // Edge range copy evaluates alpha=0 and beta=1 even for the complete interval.
    // Keep the resulting endpoint rounding before approximation and sampling.
    const lower = Math.min(seamV, poleV)
    const upper = Math.max(seamV, poleV)
    const copied = PeriodicReplacementRange.copyEdgeReplacementRange(lower, upper, lower, upper)
    const poleFirst = poleV < seamV
    seamV = copied[poleFirst ? 1 : 0]
    poleV = copied[poleFirst ? 0 : 1]
    // Pcurve reassignment moves the first seam occurrence onto the patch.
    // 3D edge curve reconstruction visits the remaining original-support representation,
    // selected by missing seam repair's oriented fictive pole wire: the
    // lower U branch for a north pole and the upper branch for a south pole.
    const supportU = rangeU[poleV < seamV ? 1 : 0]
    const endpointVertices = [end.position, AnalyticGeometry.evaluateSurface(surface, [vertexPoleV > 0 ? PERIOD : 0, vertexPoleV]).position]
    const parameters = resolveSphericalMeridianParameters(surface, seamV, poleV, settings, supportU, rangeU, endpointVertices)
    if (parameters.length < 2) {
        return null
    }
    const approximation = approximateSphericalMeridianCurve(surface, seamV, poleV, settings, supportU)
    const ascending = NumericOrder.ascending(parameters)
    // Missing seam repair creates its degenerate pole vertex from surface point evaluation
    // before boundary construction approximates the new 3D meridian. Curve tessellation retains
    // that topological endpoint, independently of approximation residuals.
    const poleUv = [vertexPoleV > 0 ? PERIOD : 0, vertexPoleV]
    const scale = Number(settings.lengthUnitScale) || 1
    const polePosition = AnalyticGeometry.evaluateSurface(surface, poleUv).position
    const workingPolePosition = AnalyticGeometry.evaluateSurface(
        {
            ...surface,
            origin: surface.origin.map((value) => value * scale),
            radius: surface.radius * scale
        },
        poleUv
    ).position
    WorkingPoint.retain(polePosition, workingPolePosition, scale)
    /**
     * Evaluates one stored meridian pcurve in increasing three-dimensional curve order.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {object} vertex Input vertex supplying `position`.
     * @returns {{ parameter: number, position: unknown, uv: number[] }[]} Value.
     */
    const samples = (u, vertex) =>
        ascending.map((v) => ({
            ...evaluateSphericalMeridianSample(surface, [u, v], approximation, seamV, poleV, supportU),
            ...(v === poleV ? { position: polePosition } : {}),
            ...(v === seamV ? { position: vertex.position } : {}),
            parameter: v
        }))
    const firstSamples = samples(rangeU[Math.round((end.uv[0] - seam) / PERIOD)], end)
    const secondSamples = samples(rangeU[Math.round((start.uv[0] - seam) / PERIOD)], start)
    const down = poleV < seamV
    const firstOriented = down ? firstSamples.toReversed() : firstSamples
    const secondOriented = down ? secondSamples : secondSamples.toReversed()
    const bridge = [firstOriented.at(-1), secondOriented[0]]
    const physical = [
        { samples: firstSamples, reversed: down },
        { samples: secondSamples, reversed: !down },
        { samples: bridge, reversed: false }
    ]
    return { physical, classifier: [physical[0], physical[2], physical[1]] }
}
