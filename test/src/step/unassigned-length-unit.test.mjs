import assert from 'node:assert/strict'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'

/**
 * Writes one square face of side 2 with a chosen representation context.
 * @param {string} context Context entities, the last of them numbered 90.
 * @param {string} [reference='#90'] Context argument of the representation.
 * @returns {Uint8Array} STEP exchange.
 */
function squareFace(context, reference = '#90') {
    const points = ['0.,0.,0.', '2.,0.,0.', '2.,2.,0.', '0.,2.,0.']
    const directions = ['1.,0.,0.', '0.,1.,0.', '-1.,0.,0.', '0.,-1.,0.']
    const edges = points.map((point, index) => {
        const base = 10 + index
        return `#${base}=CARTESIAN_POINT('',(${point}));
#${base + 10}=VERTEX_POINT('',#${base});
#${base + 20}=DIRECTION('',(${directions[index]}));
#${base + 30}=VECTOR('',#${base + 20},1.);
#${base + 40}=LINE('',#${base},#${base + 30});
#${base + 50}=EDGE_CURVE('',#${base + 10},#${10 + ((index + 1) % 4) + 10},#${base + 40},.T.);
#${base + 60}=ORIENTED_EDGE('',*,*,#${base + 50},.T.);`
    })
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
${edges.join('\n')}
${context}
#100=EDGE_LOOP('',(#70,#71,#72,#73));
#101=FACE_OUTER_BOUND('',#100,.T.);
#102=DIRECTION('',(0.,0.,1.));
#103=AXIS2_PLACEMENT_3D('',#10,#102,#30);
#104=PLANE('',#103);
#105=ADVANCED_FACE('',(#101),#104,.T.);
#106=OPEN_SHELL('',(#105));
#107=SHELL_BASED_SURFACE_MODEL('',(#106));
#108=SHAPE_REPRESENTATION('',(#107),${reference});
#109=APPLICATION_CONTEXT('design');
#110=PRODUCT_CONTEXT('',#109,'mechanical');
#111=PRODUCT('part','part','',(#110));
#112=PRODUCT_DEFINITION_FORMATION('','',#111);
#113=PRODUCT_DEFINITION_CONTEXT('part definition',#109,'design');
#114=PRODUCT_DEFINITION('','',#112,#113);
#115=PRODUCT_DEFINITION_SHAPE('','',#114);
#116=SHAPE_DEFINITION_REPRESENTATION(#115,#108);
ENDSEC;
END-ISO-10303-21;
`)
}

/**
 * Imports the face and reads its size.
 * @param {Uint8Array} bytes STEP exchange.
 * @param {string} linearUnit Requested output unit.
 * @returns {Promise<number>} Largest coordinate.
 */
async function importedSize(bytes, linearUnit) {
    const result = await ReadStepFile(bytes, {
        linearUnit,
        linearDeflectionType: 'bounding_box_ratio',
        linearDeflection: 0.001,
        angularDeflection: 0.5
    })
    assert.equal(result.success, true)
    return Math.max(...result.meshes[0].attributes.position.array)
}

test('coordinates without an assigned length unit count in the requested unit', async () => {
    const contexts = [
        ["#90=REPRESENTATION_CONTEXT('','3D');", '$'],
        ["#90=REPRESENTATION_CONTEXT('','3D');", '#90'],
        ["#90=(GEOMETRIC_REPRESENTATION_CONTEXT(3)REPRESENTATION_CONTEXT('','3D'));", '#90']
    ]
    for (const [context, reference] of contexts) {
        for (const unit of ['millimeter', 'inch', 'meter']) {
            assert.equal(await importedSize(squareFace(context, reference), unit), 2)
        }
    }
})

test('the last of several assigned length units counts', async () => {
    const millimetre = '(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))'
    const centimetre = '(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.CENTI.,.METRE.))'
    for (const [units, size] of [
        [[millimetre, centimetre], 20],
        [[centimetre, millimetre], 2]
    ]) {
        const context = `#88=${units[0]};\n#89=${units[1]};\n#90=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#88,#89))REPRESENTATION_CONTEXT('','3D'));`
        assert.equal(await importedSize(squareFace(context), 'millimeter'), size)
    }
})
