import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildFiniteExtrusionFixture } from '../helpers/finite-extrusion-fixture.mjs'

/** Asserts that one public mesh vertex coincides with the analytic STEP point. */
function assertHasPoint(mesh, expected) {
    const values = mesh.attributes.position.array
    for (let i = 0; i < values.length; i += 3) {
        if (expected.every((value, axis) => Math.abs(values[i + axis] - value) < 1e-8)) return
    }
    assert.fail(`Missing corner ${JSON.stringify(expected)}`)
}

test('a rectangular sweep retains its physical corners, normals and dimensions across STEP and output units', async () => {
    for (const inches of [true, false]) {
        const toSource = inches ? 1 : 25.4
        const source = new TextDecoder().decode(buildFiniteExtrusionFixture(inches, 'line'))
            .replace('#12,0.,1.,0.,0.6', '#12,0.25,1.25,-0.5,1.5')
            .replace("VECTOR('',#22,1.)", `VECTOR('',#22,${3 * toSource})`)
            .replace("VECTOR('',#15,1.)", `VECTOR('',#15,${2.5 * toSource})`)
            .replace("DIRECTION('',(0.,0.,1.))", "DIRECTION('',(0.,3.,4.))")
        for (const [linearUnit, toOutput] of [['millimeter', 25.4], ['inch', 1], ['centimeter', 2.54]]) {
            for (const linearDeflectionType of ['bounding_box_ratio', 'absolute_value']) {
                const result = await ReadStepFile(source, { linearUnit, linearDeflectionType, linearDeflection: 0.01, angularDeflection: 0.5 })
                assert.equal(result.success, true)
                const [mesh] = result.meshes
                for (const x of [0.75, 3.75]) {
                    for (const [y, z] of [[-0.75, -1], [2.25, 3]]) assertHasPoint(mesh, [x, y, z].map((value) => value * toOutput))
                }
                const normals = mesh.attributes.normal.array
                assert.ok(normals.every((value, index) => Math.abs(value - [0, -0.8, 0.6][index % 3]) < 1e-6))
            }
        }
    }
})

test('a rectangular extrusion retains the angle unit of its elliptical profile', async () => {
    const source = new TextDecoder().decode(buildFiniteExtrusionFixture(true, 'ellipse'))
        .replace('#12,0.,1.,0.,0.6', '#12,0.,90.,0.,0.6')
        .replace("#42=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));", `#42=(CONVERSION_BASED_UNIT('degree',#49)NAMED_UNIT(#50)PLANE_ANGLE_UNIT());
#48=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#49=PLANE_ANGLE_MEASURE_WITH_UNIT(PLANE_ANGLE_MEASURE(0.017453292519943295),#48);
#50=DIMENSIONAL_EXPONENTS(0.,0.,0.,0.,0.,0.,0.);`)
    const result = await ReadStepFile(source, null)
    assert.equal(result.success, true)
    const [mesh] = result.meshes
    for (const height of [0, 15.24]) {
        assertHasPoint(mesh, [25.4, 0, height])
        assertHasPoint(mesh, [0, 15.24, height])
    }
    assert.ok(mesh.attributes.position.array.every((value) => value > -1e-8), 'Only the first quadrant of the ellipse is present')
})

test('a related extrusion takes its profile and sweep length from the owning representation', async () => {
    const source = new TextDecoder().decode(buildFiniteExtrusionFixture(false))
        .replace("GEOMETRIC_SET('',(#11))", "GEOMETRIC_SET('',(#100))")
        .replace('ENDSEC;\nEND-ISO-10303-21;', `#201=SHAPE_REPRESENTATION_RELATIONSHIP('','',#9,#202);
#202=GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION('',(#210),#203);
#203=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#204,#42,#43))REPRESENTATION_CONTEXT('',''));
#204=(CONVERSION_BASED_UNIT('inch',#47)LENGTH_UNIT()NAMED_UNIT(#46));
#210=GEOMETRIC_SET('',(#11));
ENDSEC;
END-ISO-10303-21;`)
    const result = await ReadStepFile(source, null)
    assert.equal(result.success, true)
    assert.equal(result.meshes.length, 1)
    assertHasPoint(result.meshes[0], [0, 0, 15.24])
    assertHasPoint(result.meshes[0], [25.4, 0, 15.24])
})

test('a rectangular extrusion of a parabola maps the STEP multiplier to its physical ordinate', async () => {
    const source = new TextDecoder().decode(buildFiniteExtrusionFixture(true, 'circle'))
        .replace("CIRCLE('',#20,1.)", "PARABOLA('',#20,0.5)")
        .replace('#12,0.,1.,0.,0.6', '#12,-1.,1.,0.,0.6')
    const result = await ReadStepFile(source, null)
    assert.equal(result.success, true)
    for (const height of [0, 15.24]) {
        assertHasPoint(result.meshes[0], [12.7, -25.4, height])
        assertHasPoint(result.meshes[0], [12.7, 25.4, height])
    }
})
