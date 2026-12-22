import { BsplineEvaluationTrace } from '../brep/surfaces/bspline/evaluation/evaluation-trace-context.mjs'
import { StepGeometryScope } from '../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { PcurveCache } from './sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import { withExtremaWorkspaceCache } from '../brep/surfaces/bspline/extrema/extrema-workspace-cache.mjs'

/**
 * Owns read-only converted geometry, generated pcurves and diagnostics during one synchronous mesh operation.
 * @template T
 * @param {function(): T} operation Import preparation or one independent mesh job.
 * @param {number} [lengthUnitScale=1] STEP transfer factor for this operation.
 * @returns {T} Operation result.
 */
export function withMeshEvaluationScope(operation, lengthUnitScale = 1) {
    return StepGeometryScope.withScope(
        () => BsplineEvaluationTrace.withTraceContext(() => withExtremaWorkspaceCache(() => PcurveCache.withScope(operation))),
        lengthUnitScale
    )
}
