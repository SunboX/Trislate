import { CachedSurfaceEvaluation } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { BsplineSurfaceBasisCache } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-basis-cache.mjs'
import {
    BsplineSurfaceEvaluationContext,
    resolveBsplineSurfaceEvaluationContext
} from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { resolveSurfaceCacheSpans } from '../../../brep/surfaces/bspline/evaluation/surface-cache-span-state.mjs'
import { resolveOrderedWorkingBsplineSurface } from '../../../brep/surfaces/bspline/adaptors/working-surface.mjs'

/**
 * Owns the first XYZ associated with every registered surface node.
 * Evaluate the surface before every insertion, including repeated registrations.
 * Store only the first position of each node. Triangle collection can reorder
 * the serialized coordinates without reevaluating them.
 * @param {object} surface B-spline support in source coordinates.
 * @param {number} scale Source-to-working length scale.
 * @param {object[]} boundaryLoop Already allocated frontier UV/position samples.
 * @returns {{register: function(number[], number[]=): void, read: function(number[]): number[]|undefined, readWorking: function(number[]): number[]|undefined}} Operation-owned node positions.
 */
export function createBsplineNodePositions(surface, scale, boundaryLoop) {
    const workingSurface = resolveOrderedWorkingBsplineSurface(surface, scale)
    // Retain polynomial coefficients independently of the adaptor's last span.
    // Surface grid evaluation and transferred coordinates must not alter scalar point evaluation history.
    const workingOptions = { evaluationContext: new BsplineSurfaceEvaluationContext() }
    const positions = new Map()
    /**
     * Stores one point without replacing its first registered XYZ.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @param {number[]|null} position Position used by the operation.
     * @param {number[]|null} workingPoint Working point used by the operation.
     * @returns {void}
     */
    function retain(uv, position, workingPoint) {
        let row = positions.get(uv[0])
        if (!row) {
            positions.set(uv[0], (row = new Map()))
        }
        if (!row.has(uv[1])) {
            row.set(uv[1], { position, workingPoint })
        }
    }
    for (const sample of boundaryLoop) {
        retain(sample.uv, sample.position, WorkingPoint.read(sample.position, scale) ?? sample.position.map((value) => value * scale))
    }
    return {
        /**
         * Evaluates every registration before the UV inspector resolves/reuses its ID.
         * @param {number[]} uv Point in the support surface’s UV parameter space.
         * @param {number[]|undefined} [registeredUv] Registered UV used by the operation.
         * @returns {void}
         */
        register(uv, registeredUv = uv) {
            const [u, v] = BsplineSurfaceBasisCache.resolveEvaluationUv(surface, uv, false)
            const entry = resolveBsplineSurfaceEvaluationContext(surface)?.resolveSurface(surface)
            const [uSpan, vSpan] = entry?.resolveAdaptorSpans(u, v) ?? resolveSurfaceCacheSpans(surface, u, v, null)
            const position = CachedSurfaceEvaluation.evaluateCachedPointAtSpans(surface, u, v, uSpan, vSpan)
            const workingPoint =
                workingSurface === surface
                    ? position
                    : CachedSurfaceEvaluation.evaluateCachedPointAtSpans(workingSurface, u, v, uSpan, vSpan, workingOptions)
            retain(registeredUv, position, workingPoint)
        },
        /**
         * Reads the retained first registration; no surface evaluation occurs here.
         * @param {number[]} uv Point in the support surface’s UV parameter space.
         * @returns {unknown} Value produced by the current operation.
         */
        read(uv) {
            return positions.get(uv[0])?.get(uv[1])?.position
        },
        /**
         * Reads the stored working XYZ in registration order, without reconstructing it.
         * @param {number[]} uv Point in the support surface’s UV parameter space.
         * @returns {unknown} Value produced by the current working.
         */
        readWorking(uv) {
            return positions.get(uv[0])?.get(uv[1])?.workingPoint
        }
    }
}
