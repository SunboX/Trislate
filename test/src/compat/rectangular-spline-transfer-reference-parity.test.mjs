import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildFiniteExtrusionFixture } from '../helpers/finite-extrusion-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/** Builds a finite spline rectangle, optionally placing a point or a curve in the same geometric set. */
function makeRectangle(kind, limits, auxiliary) {
    let source = new TextDecoder().decode(buildFiniteExtrusionFixture(false))
    if (kind === 'surface') {
        source = source.replace(
            "SURFACE_OF_LINEAR_EXTRUSION('',#13,#14)",
            "B_SPLINE_SURFACE_WITH_KNOTS('',1,1,((#100,#101),(#102,#103)),.UNSPECIFIED.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.)"
        )
    }
    return new TextEncoder().encode(
        source.replace('#12,0.,1.,0.,0.6,', '#12,' + limits.join(',') + ',').replace("GEOMETRIC_SET('',(#11))", "GEOMETRIC_SET('',(#11" + auxiliary + '))')
    )
}

for (const [kind, limits, retained] of [
    ['extrusion', ['0.1', '0.9', '0.', '0.6'], true],
    ['extrusion', ['-1.E-10', '1.0000000001', '0.', '0.6'], true],
    ['extrusion', ['-1.E-8', '1.', '0.', '0.6'], false],
    ['surface', ['0.', '1.', '0.', '1.0001'], false],
    ['surface', ['1.0001', '0.', '0.', '1.'], false],
    ['surface', ['0.5', '0.5', '0.', '1.'], false]
]) {
    test(`rectangular ${kind} follows reference support limits ${limits.join(', ')}`, async () => {
        const reference = await referencePromise
        for (const auxiliary of retained ? [''] : ['', ',#100', ',#13']) {
            const bytes = makeRectangle(kind, limits, auxiliary)
            for (const parameters of [{}, { linearDeflectionType: 'absolute_value', linearDeflection: 0.1, angularDeflection: 0.5 }]) {
                const expected = reference.ReadStepFile(bytes, parameters)
                assert.equal(expected.success, true)
                assert.equal(expected.meshes.length, Number(retained))
                assert.deepEqual(await ReadStepFile(bytes, parameters), expected)
            }
        }
    })
}
