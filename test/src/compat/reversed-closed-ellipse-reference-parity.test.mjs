import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/** Builds a closed ellipse with independently reversed edge and supporting-face occurrences. */
function buildEllipseFixture(major, minor, phase, reversed, faceSense) {
    const x = Math.cos(phase)
    const y = Math.sin(phase)
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=DIRECTION('',(0.,0.,1.));
#3=DIRECTION('',(${x},${y},0.));
#4=AXIS2_PLACEMENT_3D('',#1,#2,#3);
#5=PLANE('',#4);
#6=ELLIPSE('',#4,${major},${minor});
#7=CARTESIAN_POINT('',(${major * x},${major * y},0.));
#8=VERTEX_POINT('',#7);
#9=EDGE_CURVE('',#8,#8,#6,.T.);
#10=ORIENTED_EDGE('',*,*,#9,.${reversed ? 'F' : 'T'}.);
#11=EDGE_LOOP('',(#10));
#12=FACE_OUTER_BOUND('',#11,.T.);
#13=ADVANCED_FACE('',(#12),#5,.${faceSense ? 'T' : 'F'}.);
ENDSEC;END-ISO-10303-21;`
    return buildStepFaceSubsetFixture(source, 13, { translation: [1.3, -2.7, 4.1] })
}

for (const reversed of [false, true]) {
    for (const faceSense of [false, true]) {
        for (const [major, minor, phase] of [[1.7, 0.43, 0], [3.1, 0.81, 0.39]]) {
            test(`closed planar ellipses retain both reference endpoint parameters: ${reversed}, ${faceSense}, ${phase}`, async () => {
                const bytes = buildEllipseFixture(major, minor, phase, reversed, faceSense)
                for (const [linearUnit, scale] of [['millimeter', 1], ['inch', 1 / 25.4], ['foot', 1 / 304.8]]) {
                    const parameters = {
                        linearUnit,
                        linearDeflectionType: 'absolute_value',
                        linearDeflection: major * 0.004 * scale,
                        angularDeflection: 0.37
                    }
                    const expected = (await referencePromise).ReadStepFile(bytes, parameters)
                    const actual = await ReadStepFile(bytes, parameters)
                    const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                    assert.equal(comparison.equal, true, JSON.stringify({ linearUnit, comparison }))
                }
            })
        }
    }
}
