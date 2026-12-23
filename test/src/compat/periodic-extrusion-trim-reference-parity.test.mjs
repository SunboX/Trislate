import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildFiniteExtrusionFixture } from '../helpers/finite-extrusion-fixture.mjs'
import { encodePhysicalExtrusionBounds } from '../helpers/physical-extrusion-bounds.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/** Builds an independently parameterized analytic extrusion in an inch representation using degrees for its angular measures. */
function makePeriodicExtrusion(profile, uRange, senses) {
    const text = new TextDecoder().decode(buildFiniteExtrusionFixture(true, profile))
    const source = text
        .replace('#12,0.,1.,0.,0.6,.T.,.T.', `#12,${uRange[0]},${uRange[1]},0.,0.6,${senses[0]},${senses[1]}`)
        .replace('#42=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));', `#42=(CONVERSION_BASED_UNIT('degree',#49)NAMED_UNIT(#50)PLANE_ANGLE_UNIT());
#48=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#49=PLANE_ANGLE_MEASURE_WITH_UNIT(PLANE_ANGLE_MEASURE(0.017453292519943295),#48);
#50=DIMENSIONAL_EXPONENTS(0.,0.,0.,0.,0.,0.,0.);`)
    return new TextEncoder().encode(source)
}

for (const [profile, range, senses] of [
    ['ellipse', ['0.', '90.'], ['.T.', '.T.']],
    ['circle', ['-0.4', '7.8'], ['.T.', '.T.']],
    ['ellipse', ['3.8', '0.47'], ['.F.', '.T.']],
    ['circle', ['5.5', '7.5'], ['.F.', '.F.']]
]) {
    test(`a finite ${profile} extrusion preserves both trim senses and periodic wire ${range.join(' to ')}`, async () => {
        const bytes = makePeriodicExtrusion(profile, range, senses)
        const stock = await reference
        for (const parameters of [
            null,
            { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.014, angularDeflection: 0.7 }
        ]) {
            assert.deepEqual(await ReadStepFile(bytes, parameters), stock.ReadStepFile(encodePhysicalExtrusionBounds(bytes, parameters), parameters))
        }
    })
}
