import { CachedSurfaceEvaluation } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineProjectionResolution } from '../../../brep/surfaces/bspline/projection/surface-projection-resolution.mjs'
import { WorkingTangentialCurve } from './rails/working-tangential-curve-evaluation.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'

/**
 * Checks whether the cut can reuse a vertex without splitting the wire.
 * A monotone rail has no earlier interior cuts, so the two physical endpoints
 * bracket the candidate. Keep the original edge only when the UV resolution,
 * 3D curve deviation and support midpoint all agree.
 * @param {object} rail Source edge and retained physical samples.
 * @param {object} curve Source 3D curve descriptor.
 * @param {object} surface Supporting B-spline in working coordinates.
 * @param {object} evaluation Direct retained pcurve evaluator.
 * @param {number[]} domain Original increasing physical interval.
 * @param {number} root Intersection parameter.
 * @param {number} closedAxis Closed support axis.
 * @param {number} period Composite patch interval length.
 * @param {number} scale Working units per source coordinate.
 * @returns {{position: number[], discardCut: boolean}|null} Reused physical vertex and UV cut decision, or null for a new vertex.
 */
export function resolveBsplineComposedCutEndpoint(rail, curve, surface, evaluation, domain, root, closedAxis, period, scale) {
    if (curve?.type !== 'bspline_curve') {
        return null
    }
    const workingCurve = WorkingTangentialCurve.buildOrderedCurve(curve, scale)
    const cutUv = evaluation.evaluateParameters(root)
    const cutPoint = surfacePoint(surface, cutUv)
    const curvePoint = BsplineCurve.evaluateParametricPosition(workingCurve, root, { clampParameter: false })
    const resolutions = [0, 1].map((axis) => BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, axis, 1))
    for (const endpoint of [1, 0]) {
        const sample = rail.samples.find((entry) => entry.parameter === domain[endpoint])
        if (!sample) {
            continue
        }
        const sourceIndex = rail.edge.curveMatchesEdgeOrientation === false ? 1 - endpoint : endpoint
        const tolerance = Number(rail.edge.vertexTolerances?.[sourceIndex]) * scale
        if (!(tolerance > 0)) {
            continue
        }
        const vertex = WorkingPoint.read(sample.position, scale) ?? sample.position.map((value) => value * scale)
        const endpointUv = evaluation.evaluateParameters(domain[endpoint])
        const endpointPoint = surfacePoint(surface, endpointUv)
        const middleUv = evaluation.evaluateParameters(0.5 * (root + domain[endpoint]))
        const middlePoint = surfacePoint(surface, middleUv)
        if (
            squaredDistance(cutPoint, vertex) > tolerance * tolerance ||
            squaredDistance(curvePoint, vertex) > (tolerance + 2e-7) ** 2 ||
            squaredDistance(middlePoint, endpointPoint) > tolerance * tolerance
        ) {
            continue
        }
        const uvTolerances = resolutions.map((resolution, axis) =>
            Math.max(1e-10, axis === closedAxis ? Math.min(resolution * tolerance, period / 3) : resolution * tolerance)
        )
        const discardCut = [cutUv, middleUv].every((uv) =>
            uv.every((value, axis) => Math.abs(value - endpointUv[axis]) <= uvTolerances[axis])
        )
        // Wire splitting reuses the vertex even when the UV condition still requires
        // a physical child. Face repair subsequently removes small closed children.
        return { position: sample.position, discardCut }
    }
    return null
}

/**
 * Evaluates the composite patch directly on its B-spline support.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {unknown} uv Point in the support surface’s UV parameter space.
 * @returns {number[]} Value.
 */
function surfacePoint(surface, uv) {
    return CachedSurfaceEvaluation.evaluateLocalDerivativeState(surface, uv, { clampUv: false, derivativeOrder: 0 }).point
}

/**
 * Measures squared 3D distance in the solver axis order.
 * @param {number[]} first First sequence in the calculation.
 * @param {number[]} second Second sequence in the calculation.
 * @returns {number} Value.
 */
function squaredDistance(first, second) {
    const x = first[0] - second[0],
        y = first[1] - second[1],
        z = first[2] - second[2]
    return x * x + y * y + z * z
}
