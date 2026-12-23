import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = createRequire(import.meta.url)(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })

/**
 * Builds one open shell with one face whose edge loop can be damaged.
 * @param {object} [options={}] Parts of the face under test.
 * @param {string} [options.surface="PLANE('',#21)"] STEP text of the supporting surface.
 * @param {string} [options.edges=''] References listed by the edge loop.
 * @param {string} [options.vertexPoint='#22'] Reference or value used as geometry of the first vertex.
 * @param {string} [options.curve='#18'] Reference used as geometry of the edge.
 * @returns {Uint8Array} STEP file bytes.
 */
function damagedFace({ surface = "PLANE('',#21)", edges = '', vertexPoint = '#22', curve = '#18' } = {}) {
    return new TextEncoder().encode(`ISO-10303-21;HEADER;
FILE_DESCRIPTION(('Synthetic face'),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));ENDSEC;DATA;
#1=APPLICATION_CONTEXT('mechanical design'); #2=PRODUCT_CONTEXT('',#1,'mechanical'); #5=PRODUCT_DEFINITION_CONTEXT('',#1,'design');
#70=PRODUCT('one','one','',(#2)); #71=PRODUCT_DEFINITION_FORMATION('','',#70); #72=PRODUCT_DEFINITION('','',#71,#5);
#73=PRODUCT_DEFINITION_SHAPE('','',#72); #74=SHAPE_DEFINITION_REPRESENTATION(#73,#9);
#9=MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(#10),#40); #10=SHELL_BASED_SURFACE_MODEL('',(#11)); #11=OPEN_SHELL('',(#12));
#12=ADVANCED_FACE('',(#13),#30,.T.); #13=FACE_OUTER_BOUND('',#14,.T.); #14=EDGE_LOOP('',(${edges})); #15=ORIENTED_EDGE('',*,*,#16,.T.);
#16=EDGE_CURVE('',#17,#27,${curve},.T.); #17=VERTEX_POINT('',${vertexPoint}); #27=VERTEX_POINT('',#25);
#18=LINE('',#22,#19); #19=VECTOR('',#24,1.);
#21=AXIS2_PLACEMENT_3D('',#22,#23,#24); #22=CARTESIAN_POINT('',(0.,0.,0.)); #25=CARTESIAN_POINT('',(1.,0.,0.));
#23=DIRECTION('',(0.,0.,1.)); #24=DIRECTION('',(1.,0.,0.)); #30=${surface};
#40=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#44))GLOBAL_UNIT_ASSIGNED_CONTEXT((#41,#42,#43))REPRESENTATION_CONTEXT('',''));
#41=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.)); #42=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#43=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT()); #44=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-6),#41,'','');ENDSEC;END-ISO-10303-21;`)
}

/**
 * Reads the same bytes with both importers under relative deflection.
 * @param {Uint8Array} bytes STEP file bytes.
 * @returns {Promise<{expected: number[], actual: number[]}>} Index count of every returned mesh.
 */
async function meshSizes(bytes) {
    const sizes = (result) => result.meshes.map((mesh) => mesh.index.array.length)
    return { expected: sizes((await reference).ReadStepFile(bytes, null)), actual: sizes(await ReadStepFile(bytes, null)) }
}

test('a face on an unbounded support stays in its shell when its wire is lost', async () => {
    for (const surface of ["PLANE('',#21)", "CYLINDRICAL_SURFACE('',#21,2.)", "CONICAL_SURFACE('',#21,2.,0.3)"]) {
        const { expected, actual } = await meshSizes(damagedFace({ surface }))
        assert.deepEqual(expected, [0])
        assert.deepEqual(actual, expected)
    }
})

test('an edge without a curve loses the wire but not the face', async () => {
    const { expected, actual } = await meshSizes(damagedFace({ edges: '#15', curve: '$' }))
    assert.deepEqual(expected, [0])
    assert.deepEqual(actual, expected)
})

test('an edge vertex without a point gives no face because the item transfer fails', async () => {
    const { expected, actual } = await meshSizes(damagedFace({ edges: '#15', vertexPoint: '$' }))
    assert.deepEqual(expected, [])
    assert.deepEqual(actual, expected)
})
