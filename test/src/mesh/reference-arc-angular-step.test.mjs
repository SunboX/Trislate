import { CircularRailSampling } from '../../../src/mesh/sampler/bands/circular-rail-parameters.mjs'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE

test('arc angular steps match the reference math library across varied deflections', async () => {
    const referenceBuild = await require(referenceModulePath)({ print() {}, printErr() {} })
    let state = 9913
    /** Produces repeatable synthetic inputs across the reference acos domain. */
    const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32)
    for (let index = 0; index < 256; index += 1) {
        const radius = 0.1 + random() * 20
        const linearDeflection = radius * (0.0001 + random() * 0.95)
        const angularDeflection = 3.2
        const minimumCurveLength = radius * (0.00001 + random() * 0.001)
        // The reference tracing helper halves these two inputs before invoking
        // Circular arc angular increment.
        const reference = referenceBuild.TraceCircularCurveTessellation({
            radius,
            first: 0,
            last: 1,
            linearDeflection: 2 * linearDeflection,
            angularDeflection: 2 * angularDeflection,
            minimumLength: minimumCurveLength
        })
        assert.equal(reference.success, true)
        assert.equal(
            CircularRailSampling.resolveArcAngularStep(radius, { linearDeflection, angularDeflection, minimumCurveLength, lengthUnitScale: 1 }),
            reference.angularStep,
            `synthetic case ${index}`
        )
    }
})
