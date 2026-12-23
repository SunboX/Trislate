import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = createRequire(import.meta.url)(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })

/** Builds independent STEP item, shell and product ownership around two planar disk faces. */
function circularTransfer({ owner = 'shell', radius = '-0.25', curve = '#20', support = '#30', declarations = '', frame = '#21' } = {}) {
    const sameShell = owner === 'shell' || owner === 'shell-reverse'
    const separateItem = ['items', 'shared-face', 'roots', 'representations'].includes(owner)
    const shared = owner === 'shared-face'
    const shapeItems = owner === 'items' || shared ? '#10,#110' : owner === 'auxiliary' ? '#110,#130' : '#10'
    const shellFaces = sameShell ? (owner === 'shell' ? '#12,#100' : '#100,#12') : owner === 'unreferenced' ? '#100' : shared ? '#100,#12' : '#12'
    const modelShells = owner === 'shells' ? '#111,#11' : '#11'
    const product = (p, r, name) => `#${p}=PRODUCT('${name}','${name}','',(#2));
#${p + 1}=PRODUCT_DEFINITION_FORMATION('','',#${p}); #${p + 2}=PRODUCT_DEFINITION('','',#${p + 1},#5);
#${p + 3}=PRODUCT_DEFINITION_SHAPE('','',#${p + 2}); #${p + 4}=SHAPE_DEFINITION_REPRESENTATION(#${p + 3},#${r});`
    return new TextEncoder().encode(`ISO-10303-21;HEADER;
FILE_DESCRIPTION(('Synthetic circular transfer'),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));ENDSEC;DATA;
#1=APPLICATION_CONTEXT('mechanical design'); #2=PRODUCT_CONTEXT('',#1,'mechanical'); #5=PRODUCT_DEFINITION_CONTEXT('',#1,'design');
${product(70, 9, 'one')}
#9=MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(${shapeItems}),#40); #10=SHELL_BASED_SURFACE_MODEL('',(${modelShells})); #11=OPEN_SHELL('',(${shellFaces}));
#12=ADVANCED_FACE('',(#13),${support},.T.); #13=FACE_BOUND('',#14,.T.); #14=EDGE_LOOP('',(#15)); #15=ORIENTED_EDGE('',*,*,#16,.T.);
#16=EDGE_CURVE('',#17,#17,${curve},.T.); #17=VERTEX_POINT('',#18); #18=CARTESIAN_POINT('',(0.,0.25,0.));
#20=CIRCLE('',${frame},${radius}); #21=AXIS2_PLACEMENT_3D('',#22,#23,#24); #22=CARTESIAN_POINT('',(0.,0.,0.));
#23=DIRECTION('',(0.,0.,1.)); #24=DIRECTION('',(0.,1.,0.)); #30=PLANE('',#21);
#100=ADVANCED_FACE('',(#101),#30,.T.); #101=FACE_BOUND('',#102,.T.); #102=EDGE_LOOP('',(#103)); #103=ORIENTED_EDGE('',*,*,#104,.T.);
#104=EDGE_CURVE('',#105,#105,#108,.T.); #105=VERTEX_POINT('',#106); #106=CARTESIAN_POINT('',(0.,1.,0.)); #108=CIRCLE('',#21,1.);
${separateItem || owner === 'auxiliary' ? "#110=SHELL_BASED_SURFACE_MODEL('',(#111));" : ''}
${separateItem || owner === 'shells' || owner === 'auxiliary' ? "#111=OPEN_SHELL('',(#100));" : ''}
${owner === 'roots' || owner === 'representations' ? "#109=MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(#110),#40);" : ''}
${owner === 'roots' ? product(170, 109, 'two') : owner === 'representations' ? '#180=SHAPE_DEFINITION_REPRESENTATION(#73,#109);' : ''}
${owner === 'auxiliary' ? "#130=GEOMETRIC_CURVE_SET('',(#20));" : ''} ${declarations}
#40=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#44))GLOBAL_UNIT_ASSIGNED_CONTEXT((#41,#42,#43))REPRESENTATION_CONTEXT('',''));
#41=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.)); #42=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#43=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT()); #44=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-6),#41,'','');ENDSEC;END-ISO-10303-21;`)
}

/** Checks complete public bounds-dependent geometry, IEEE values, labels and transfer status. */
async function compareCircularTransfer(options, parameters = {}) {
    const bytes = circularTransfer(options)
    const original = (await reference).ReadStepFile(bytes, parameters)
    assert.equal(original.success, true)
    assert.deepStrictEqual(await ReadStepFile(bytes, parameters), original)
    return original
}

test('a failed circle construction discards its transferred item and preserves independent shapes', async () => {
    for (const owner of ['shell', 'shell-reverse', 'shells', 'items', 'shared-face', 'roots', 'representations', 'unreferenced']) {
        for (const parameters of [{}, { linearUnit: 'centimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.01 }]) {
            const result = await compareCircularTransfer({ owner }, parameters)
            assert.equal(result.meshes.length, ['shell', 'shell-reverse', 'shells'].includes(owner) ? 0 : 1)
        }
    }
})

test('circle transfer follows only the geometric basis reached by an owning reference constructor', async () => {
    const frame2d = "#51=CARTESIAN_POINT('',(0.,0.)); #52=AXIS2_PLACEMENT_2D('',#51,$);"
    await compareCircularTransfer({ curve: '#50', declarations: "#50=TRIMMED_CURVE('',#20,(PARAMETER_VALUE(0.)),(PARAMETER_VALUE(2.)),.T.,.PARAMETER.);" })
    await compareCircularTransfer({ curve: '#50', declarations: "#50=INTERSECTION_CURVE('',#20,(#30),.CURVE_3D.);" })
    await compareCircularTransfer({ frame: '#52', declarations: frame2d })
    await compareCircularTransfer({ support: '#50', declarations: "#50=SURFACE_OF_LINEAR_EXTRUSION('',#20,#51); #51=VECTOR('',#23,1.);" })
    await compareCircularTransfer({ support: '#50', declarations: "#50=PLANE('',#52);" + frame2d })
    await compareCircularTransfer({ owner: 'auxiliary', frame: '#52',
        declarations: "#51=CARTESIAN_POINT('',(60.,-30.,14.)); #52=AXIS2_PLACEMENT_3D('',#51,#23,#24);" })
    await compareCircularTransfer({ curve: '#50', frame: '#52', declarations: frame2d +
        "#50=SURFACE_CURVE('',#108,(#53),.CURVE_3D.); #53=PCURVE('',#30,#54); #54=DEFINITIONAL_REPRESENTATION('',(#20),#55);" +
        "#55=(GEOMETRIC_REPRESENTATION_CONTEXT(2)PARAMETRIC_REPRESENTATION_CONTEXT()REPRESENTATION_CONTEXT('',''));" })
})

test('circle construction rejects a negative working radius after unit conversion', async () => {
    for (const linearUnit of ['millimeter', 'meter']) {
        for (const radius of ['-0.', '1.E-8', '-1.E-8', '-5.E-324']) {
            const result = await compareCircularTransfer({ radius }, { linearUnit })
            const rejected = radius === '-1.E-8' || (radius === '-5.E-324' && linearUnit === 'millimeter')
            assert.equal(result.meshes.length, rejected ? 0 : 2)
        }
    }
})
