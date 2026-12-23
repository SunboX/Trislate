import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

test('STEP vertex coordinates retain reference zero signs through transfer and identity export', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    const fixture = buildStepFaceSubsetFixture(
        `ISO-10303-21;HEADER;ENDSEC;DATA;
#1=CARTESIAN_POINT('',(0.,0.,-0.));
#2=CARTESIAN_POINT('',(2.,0.,0.));
#3=CARTESIAN_POINT('',(0.,3.,0.));
#4=DIRECTION('',(0.,0.,1.));
#5=DIRECTION('',(1.,0.,0.));
#6=AXIS2_PLACEMENT_3D('',#1,#4,#5);
#7=PLANE('',#6);
#8=VERTEX_POINT('',#1);
#11=VERTEX_POINT('',#2);
#12=VERTEX_POINT('',#3);
#13=DIRECTION('',(-2.,3.,0.));
#14=DIRECTION('',(0.,-1.,0.));
#15=VECTOR('',#5,2.);
#16=VECTOR('',#13,3.605551275463989);
#17=VECTOR('',#14,3.);
#18=LINE('',#1,#15);
#19=LINE('',#2,#16);
#20=LINE('',#3,#17);
#21=EDGE_CURVE('',#8,#11,#18,.T.);
#22=EDGE_CURVE('',#11,#12,#19,.T.);
#23=EDGE_CURVE('',#12,#8,#20,.T.);
#24=ORIENTED_EDGE('',*,*,#21,.T.);
#25=ORIENTED_EDGE('',*,*,#22,.T.);
#26=ORIENTED_EDGE('',*,*,#23,.T.);
#27=EDGE_LOOP('',(#24,#25,#26));
#9=FACE_OUTER_BOUND('',#27,.T.);
#10=ADVANCED_FACE('',(#9),#7,.T.);
ENDSEC;END-ISO-10303-21;`,
        10
    )
    // The subset helper's optional rigid placement serializes coordinates with
    // String(), which canonicalizes -0. Restore this deliberately signed input
    // after placement so both importers receive the exact STEP token under test.
    const bytes = new TextEncoder().encode(
        new TextDecoder().decode(fixture).replace(/#1=CARTESIAN_POINT\([^;]*;/, "#1=CARTESIAN_POINT('',(0.,0.,-0.));")
    )
    for (const parameters of [null, { linearUnit: 'inch' }, { linearUnit: 'meter' }]) {
        const expected = reference.ReadStepFile(bytes, parameters)
        const actual = await ReadStepFile(bytes, parameters)
        assert.equal(expected.success, true)
        assert.ok(expected.meshes.some((mesh) => mesh.attributes.position.array.some((value) => Object.is(value, -0))))
        const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
        assert.equal(comparison.equal, true, JSON.stringify({ parameters, comparison }))
    }
})
