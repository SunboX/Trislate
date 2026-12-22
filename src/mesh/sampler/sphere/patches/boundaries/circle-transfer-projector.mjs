import { PcurveCopyFactory } from '../../../bspline/projected-pcurves/pcurve-copy-factory.mjs'
import { CylinderWirePcurveContext } from '../../../cylinder/wire-pcurve-context.mjs'
import { StepMeshingScope } from '../../../../../brep/transfer/private-step-meshing-scope.mjs'
import { SphericalCircleProjection } from './projected-circle-pcurves.mjs'

/**
 * Edge repair attaches the generated pcurve to the physical edge. Subsequent shape queries may
 * replay the same owner wire with fresh endpoint state. Reuse only an identical projection from
 * this private STEP import, and give each face independently mutable coefficients and probes.
 * @param {object} surface Spherical support of the privately transferred face.
 * @returns {Function} Circle projection for this single synchronous owner-wire transfer.
 */
export function createSphericalCircleTransferProjector(surface) {
    const lifetime = StepMeshingScope.capturePrivateStepGeometryInput(surface)
    if (!lifetime || CylinderWirePcurveContext.isWireProjectionTracing()) {
        return SphericalCircleProjection.buildProjectedCircleUvEvaluator
    }
    return (circle, support, first, last, settings) => {
        // A geometry descriptor scope can end before its enclosing private importer returns.
        const state = support === surface && StepMeshingScope.capturePrivateStepGeometryInput(support) === lifetime && StepMeshingScope.getPrivateStepGeometryState(circle)
        const context = settings.sphericalProjectionContext
        if (!state || !context || CylinderWirePcurveContext.isWireProjectionTracing()) {
            return SphericalCircleProjection.buildProjectedCircleUvEvaluator(circle, support, first, last, settings)
        }

        // Pcurve construction first reuses a previous occurrence of this circle in the same projector.
        // This read does not reorder or update the two endpoint hints.
        const domain = `${first}:${last}`
        let evaluators = context.evaluators.get(circle)
        const previous = evaluators?.get(domain)
        if (previous) {
            return previous
        }
        const inputs = [first, last, settings.lengthUnitScale, settings.repairPrecision, settings.modelPrecision]
        for (const endpoint of context.endpoints) {
            inputs.push(...endpoint.position, ...endpoint.uv)
        }

        const faces = state.sphericalCircleProjections ??= new WeakMap()
        const retained = faces.get(surface)
        if (
            retained && inputs.length === retained.inputs.length &&
            inputs.every((value, index) => Object.is(value, retained.inputs[index]))
        ) {
            const result = SphericalCircleProjection.createSphericalPcurveEvaluator(retained.copyPcurve())
            context.endpoints = copyEndpoints(retained.endpoints)
            if (!evaluators) {
                context.evaluators.set(circle, (evaluators = new Map()))
            }
            evaluators.set(domain, result)
            return result
        }

        const result = SphericalCircleProjection.buildProjectedCircleUvEvaluator(circle, support, first, last, settings)
        if (result) {
            faces.set(surface, {
                inputs,
                copyPcurve: PcurveCopyFactory.create(result.surfacePcurve),
                endpoints: copyEndpoints(context.endpoints)
            })
        }
        return result
    }
}

/**
 * Copies the ordered raw pcurve construction endpoint probes without sharing their mutable coordinates.
 * @param {number[]} endpoints Endpoints used by the operation.
 * @returns {unknown} Value produced by the current endpoints.
 */
function copyEndpoints(endpoints) {
    return endpoints.map(({ position, uv }) => ({ position: position.slice(), uv: uv.slice() }))
}
