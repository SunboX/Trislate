import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { assertReferenceRenderedFace, extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

/**
 * Builds a planar cap sharing a circular rail with a cone's singular vertex-loop wire.
 * @param {number} radius Base radius in millimetres.
 * @param {number} height Distance from the base to the apex.
 * @param {number[]} permutation Proper permutation of coordinate axes.
 * @returns {Uint8Array} STEP cone and cap sharing a circular edge.
 */
function singularConeCapFixture(radius, height, permutation) {
    // A rounded angle measure leaves the source rail inside transfer tolerance,
    // while shell assembly's new vertex belongs to the conical support itself.
    const angle = Math.atan(radius / height) - 2.1e-10
    return buildStepFaceSubsetFixture(
        `ISO-10303-21;HEADER;ENDSEC;DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=CARTESIAN_POINT('',(0.,0.,${-height}));
#3=CARTESIAN_POINT('',(${radius},0.,${-height}));
#4=DIRECTION('',(0.,0.,1.));
#5=DIRECTION('',(0.,0.,-1.));
#6=DIRECTION('',(1.,0.,0.));
#7=DIRECTION('',(-1.,0.,0.));
#8=AXIS2_PLACEMENT_3D('',#2,#4,#6);
#9=CIRCLE('',#8,${radius});
#10=VERTEX_POINT('',#3);
#11=EDGE_CURVE('',#10,#10,#9,.T.);
#12=ORIENTED_EDGE('',*,*,#11,.F.);
#13=EDGE_LOOP('',(#12));
#14=FACE_BOUND('',#13,.T.);
#15=AXIS2_PLACEMENT_3D('',#2,#5,#7);
#16=PLANE('',#15);
#17=ADVANCED_FACE('',(#14),#16,.T.);
#18=ORIENTED_EDGE('',*,*,#11,.T.);
#19=EDGE_LOOP('',(#18));
#20=FACE_BOUND('',#19,.T.);
#21=VERTEX_POINT('',#1);
#22=VERTEX_LOOP('',#21);
#23=FACE_BOUND('',#22,.T.);
#24=AXIS2_PLACEMENT_3D('',#1,#5,#7);
#25=CONICAL_SURFACE('',#24,0.,${angle});
#26=ADVANCED_FACE('',(#20,#23),#25,.T.);
ENDSEC;END-ISO-10303-21;`,
        [17, 26],
        { permutation, translation: [7.1, -4.3, 13.7] }
    )
}

test('planar caps retain support-evaluated split vertices introduced by singular conical wires', async (context) => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    for (const [radius, height, permutation] of [
        [2.7, 9.3, [0, 1, 2]],
        [4.1, 13.7, [1, 2, 0]],
        [1.9, 6.3, [2, 0, 1]]
    ]) {
        const bytes = singularConeCapFixture(radius, height, permutation)
        for (const params of [null, { linearUnit: 'inch' }, { linearUnit: 'foot' }]) {
            await context.test(JSON.stringify({ radius, height, params }), async () => {
                const expected = reference.ReadStepFile(bytes, params)
                const actual = await ReadStepFile(bytes, params)
                assert.equal(actual.success, true)
                assert.equal(expected.success, true)
                assertReferenceRenderedFace(extractPublicFace(actual.meshes[0], 0), extractPublicFace(expected.meshes[0], 0))
            })
        }
    }
})
