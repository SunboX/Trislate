import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { CylinderEndpointPcurve } from '../../../src/mesh/sampler/cylinder/generated-endpoint-pcurve.mjs'
import { ProjectedPcurveEvaluation } from '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { evaluateProjectionCurveEndpoints } from '../../../src/mesh/sampler/bspline/rails/projection-curve-endpoints.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {},
    printErr() {}
})

/** Creates an oppositely parameterized coaxial circle and cylinder with private STEP geometry ownership. */
function geometry(radius) {
    return StepEntityLinker.link(parseStep(`ISO-10303-21;HEADER;ENDSEC;DATA;
    #1=CARTESIAN_POINT('',(0.,0.,0.));#2=DIRECTION('',(0.,0.,1.));#3=DIRECTION('',(1.,0.,0.));
    #4=AXIS2_PLACEMENT_3D('',#1,#2,#3);#5=CYLINDRICAL_SURFACE('',#4,${radius});
    #6=DIRECTION('',(0.,0.,-1.));#7=AXIS2_PLACEMENT_3D('',#1,#6,#3);#8=CIRCLE('',#7,${radius});
    ENDSEC;END-ISO-10303-21;`)).entities
}

test('cylindrical line fitting uses the last cached projection hit among its four reference probes', () => {
    for (const radius of [0.1, 0.5]) {
        const entities = geometry(radius)
        withMeshEvaluationScope(() => {
            const curve = AnalyticGeometry.describeCurve(entities.get(8))
            const surface = AnalyticGeometry.describeSurface(entities.get(5))
            for (const first of [-4e-10, 4.2e-9]) {
                const seedDomain = [-0.6, first]
                const domain = [first, 0.8]
                const parameters = [first, (first + domain[1]) / 2, domain[1]]
                const points = evaluateProjectionCurveEndpoints(curve, seedDomain, 1)
                let generated = 0
                const precisions = [0.0001, 0.0002, 0.01, 0.015, 0.1]
                for (const precision of precisions) {
                    const expected = reference.TraceAnalyticSurfaceParameters({
                        surface, curve: { ...curve, domain }, seedDomain, precision, parameters, points: [[0, 0, 0]]
                    })
                    assert.equal(expected.success, true)
                    const seed = CylinderEndpointPcurve.buildOrderedPcurve(curve, surface, seedDomain, { modelPrecision: precision })
                    const probes = seed.endpointLineProjectionState.probes
                    const options = {
                        modelPrecision: precision,
                        workingCurveAlreadyTransferred: true,
                        endpointProjectionSeeds: [probes[3], null],
                        endpointProjectionCache: [{ point: points.last, uv: probes[3] }, { point: points.first, uv: probes[0] }]
                    }
                    const pcurve = PcurveCache.resolveOwnedCylinderEndpointPcurve(curve, surface, 1, domain, options, () => {
                        generated++
                        return CylinderEndpointPcurve.buildOrderedPcurve(curve, surface, domain, options)
                    }, { tracing: false, hasCallback: false, hasStableToleranceInputs: true, hasPrivateEndpointCache: true })
                    assert.equal(pcurve.type, expected.type)
                    assert.deepEqual(parameters.map((parameter) => ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter)), expected.uvs)
                }
                assert.ok(generated < precisions.length)
            }
        })
    }
})
