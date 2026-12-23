import { BsplineEvaluationTrace } from '../brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import { StepMeshingScope } from '../brep/transfer/step-meshing-scope.mjs'
import { SurfacePointAdaptorContext } from '../brep/surfaces/bspline/adaptors/surface-adaptor.mjs'
import { StepGeometryScope } from '../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { PcurveCache } from './sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import { withExtremaWorkspaceCache } from '../brep/surfaces/bspline/extrema/extrema-workspace-cache.mjs'

/**
 * Creates an independent surface adaptor for checking edge parameter consistency.
 * Only an internal producer over private serial inputs can request coefficient
 * retention. Foreign helpers, exposed custom-runner jobs and diagnostics retain
 * their original property reads and evaluation lifetimes.
 * @param {object} surface Read-only converted support owned by this import.
 * @returns {SurfacePointAdaptorContext|null} Fresh validation-local adaptor.
 */
export function createValidationSurfaceContext(surface) {
    if (!StepMeshingScope.hasPrivateStepGeometryInput(surface) || surface.type !== 'bspline_surface') {
        return null
    }
    const flags = BsplineEvaluationTrace.resolveTraceFlags()
    if (flags.bsplineCache || flags.curveCache || flags.isoCache || flags.replayPoint) {
        return null
    }
    return new SurfacePointAdaptorContext(surface)
}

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
