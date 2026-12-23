import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { encodePhysicalExtrusionBounds } from '../helpers/physical-extrusion-bounds.mjs'
import { buildFiniteExtrusionFixture } from '../helpers/finite-extrusion-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()

/**
 * Places a swept profile in an inch representation related to a point-only millimetre representation.
 * @param {string} basis Profile type supported by the standalone extrusion fixture.
 * @param {number} height Upper V parameter of its rectangular trim.
 * @returns {Uint8Array} A STEP product with two directly transferred assembly representations.
 */
function relatedExtrusion(basis, height = 0.6) {
    const text = new TextDecoder().decode(buildFiniteExtrusionFixture(false, basis))
        .replace("GEOMETRIC_SET('',(#11))", "GEOMETRIC_SET('',(#100))")
        .replace('#12,0.,1.,0.,0.6', `#12,0.,1.,0.,${height}`)
        .replace('ENDSEC;\nEND-ISO-10303-21;', `#201=SHAPE_REPRESENTATION_RELATIONSHIP('','',#9,#202);
#202=GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION('',(#210),#203);
#203=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#204,#42,#43))REPRESENTATION_CONTEXT('',''));
#204=(CONVERSION_BASED_UNIT('custom length',#47)LENGTH_UNIT()NAMED_UNIT(#46));
#210=GEOMETRIC_SET('',(#11));
ENDSEC;
END-ISO-10303-21;`)
    return new TextEncoder().encode(text)
}

test('a related extrusion transfers its raw poles and axis into the requested assembly unit before meshing', async () => {
    for (const basis of ['bspline', 'rational-bspline', 'ellipse']) {
        const bytes = relatedExtrusion(basis)
        for (const [linearUnit, linearDeflectionType] of [
            ['inch', 'absolute_value'],
            ['inch', 'bounding_box_ratio'],
            ['centimeter', 'absolute_value'],
            ['foot', 'absolute_value']
        ]) {
            const parameters = {
                linearUnit,
                linearDeflectionType,
                linearDeflection: linearDeflectionType === 'absolute_value' ? 0.014 : 0.003,
                angularDeflection: 0.7
            }
            const expected = reference.ReadStepFile(encodePhysicalExtrusionBounds(bytes, parameters), parameters)
            assert.equal(expected.meshes.length, 1)
            assert.deepStrictEqual(await ReadStepFile(bytes, parameters), expected)
            const parallelMesh = { runMeshJobs: (jobs, run) => Promise.all(structuredClone(jobs).map(run)) }
            assert.deepStrictEqual(await ReadStepFile(bytes, parameters, { parallelMesh }), expected)
        }
    }
})

test('authored extrusion lengths use the same direct transfer as the owning spline poles', async () => {
    const parameters = { linearUnit: 'centimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.014, angularDeflection: 0.7 }
    const roundedHeight = 0.6 * (25.4 / 10)
    const expected = reference.ReadStepFile(relatedExtrusion('bspline', roundedHeight), parameters)
    assert.equal(expected.meshes.length, 1)
    assert.deepStrictEqual(await ReadStepFile(relatedExtrusion('bspline'), parameters), expected)
})
