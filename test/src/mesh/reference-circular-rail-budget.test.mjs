import { CircularRailSampling } from '../../../src/mesh/sampler/bands/circular-rail-parameters.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

for (const workingRadius of [1e-9, 1e-7, 0.001, 0.3, 3, 50]) {
    test(`circular rail budgets use reference deflection and minimum length at radius ${workingRadius}`, async () => {
        const reference = await referencePromise
        for (const scale of [1, 25.4]) {
            for (const arcAngle of [0.03, Math.PI / 2, Math.PI, Math.PI * 2 - 0.017]) {
                for (const precise of [false, true]) {
                    for (const minimumLength of [1e-8, 0.05]) {
                        const settings = {
                            lengthUnitScale: scale,
                            linearDeflection: 0.01 / scale,
                            angularDeflection: 0.5,
                            minimumCurveLength: minimumLength / scale,
                            usesPreciseCurveMeshingSettings: precise
                        }
                        // The diagnostic enters through meshing's unhalved edge budget.
                        const expected = reference.TraceCircularCurveTessellation({
                            radius: workingRadius,
                            first: 0.37,
                            last: 0.37 + arcAngle,
                            linearDeflection: 0.01 * (precise ? 2 : 1),
                            angularDeflection: 0.5 * (precise ? 2 : 1),
                            minimumLength
                        })
                        assert.equal(expected.success, true)
                        const span = (0.37 + arcAngle) - 0.37
                        for (const resolve of [
                            CircularRailSampling.resolveCircleSegmentCount,
                            CircularRailSampling.resolveCurveLevelCircleSegmentCount
                        ]) {
                            assert.equal(resolve(workingRadius / scale, span, settings), expected.parameters.length - 1,
                                JSON.stringify({ workingRadius, arcAngle, scale, precise, minimumLength, resolver: resolve.name }))
                        }
                    }
                }
            }
        }
    })
}

for (const placementScale of [1.7, 0.37, -1.3]) {
    test('a located circular edge uses its transferred circle radius at scale ' + placementScale, async () => {
        const reference = await referencePromise
        for (const unitScale of [1, 0.1, 1 / 25.4]) {
            for (const workingMinimum of [1e-7, 0.17]) {
                const settings = {
                    lengthUnitScale: unitScale,
                    triangulationWorkingLocation: { uniformScale: placementScale },
                    angularDeflection: 0.37,
                    linearDeflection: 0.0017 / unitScale,
                    workingDeflectionSource: 0.0017 / unitScale,
                    workingLinearDeflection: 0.0017,
                    minimumCurveLength: workingMinimum / unitScale,
                    workingMinimumCurveLengthSource: workingMinimum / unitScale,
                    workingMinimumCurveLength: workingMinimum
                }
                const first = 0.13
                const last = 1.57
                const sample = reference.TraceCircularCurveTessellation({
                    radius: 2.3 * unitScale * Math.abs(placementScale),
                    first,
                    last,
                    linearDeflection: settings.workingLinearDeflection,
                    angularDeflection: settings.angularDeflection,
                    minimumLength: workingMinimum
                })
                assert.equal(sample.success, true)
                assert.equal(CircularRailSampling.resolveCurveLevelCircleSegmentCount(2.3, last - first, settings), sample.parameters.length - 1)
            }
        }
    })
}
