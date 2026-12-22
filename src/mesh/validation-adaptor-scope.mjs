import { BsplineEvaluationTrace } from '../brep/surfaces/bspline/evaluation/evaluation-trace-context.mjs'
import { StepMeshingScope } from '../brep/transfer/private-step-meshing-scope.mjs'
import { SurfacePointAdaptorContext } from '../brep/surfaces/bspline/adaptors/surface-point-adaptor-context.mjs'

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
