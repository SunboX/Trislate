import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceMesh } from '../../../tools/lib/reference-parity.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

for (const variant of [
    { major: 7.3, minor: 2.1, phase: 0.37, sameSense: true, permutation: [0, 1, 2] },
    { major: 4.7, minor: 1.3, phase: 1.17, sameSense: false, permutation: [1, 2, 0] },
    { major: 2.9, minor: 2.2, phase: 5.73, sameSense: true, permutation: [2, 0, 1] }
]) {
    test(`closed ellipse wires retain reference terminal parameters under ${JSON.stringify(variant)}`, async () => {
        const bytes = closedEllipseFixture(variant)
        for (const parameters of [null, { linearDeflectionType: 'absolute_value', linearDeflection: 0.073, angularDeflection: 0.41 }]) {
            const expected = (await referencePromise).ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            assert.equal(actual.success, true)
            assert.equal(expected.success, true)
            const report = compareReferenceMesh(actual.meshes[0], expected.meshes[0])
            assert.equal(report.equal, true, JSON.stringify(report))
        }
    })
}

/**
 * Builds a single complete ellipse with a non-quadrant topological closure point.
 * @param {{major:number, minor:number, phase:number, sameSense:boolean, permutation:number[]}} options Radii, seam, normal and frame.
 * @returns {Uint8Array} Planar face with one complete elliptic edge.
 */
function closedEllipseFixture({ major, minor, phase, sameSense, permutation }) {
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=DIRECTION('',(0.,0.,1.));
#3=DIRECTION('',(1.,0.,0.));
#4=AXIS2_PLACEMENT_3D('',#1,#2,#3);
#5=PLANE('',#4);
#6=ELLIPSE('',#4,${major},${minor});
#7=CARTESIAN_POINT('',(${major * Math.cos(phase)},${minor * Math.sin(phase)},0.));
#8=VERTEX_POINT('',#7);
#9=EDGE_CURVE('',#8,#8,#6,.T.);
#10=ORIENTED_EDGE('',*,*,#9,.T.);
#11=EDGE_LOOP('',(#10));
#12=FACE_OUTER_BOUND('',#11,.T.);
#13=ADVANCED_FACE('',(#12),#5,.${sameSense ? 'T' : 'F'}.);
ENDSEC;END-ISO-10303-21;`
    return buildStepFaceSubsetFixture(source, 13, { permutation, translation: [19.7, -8.2, 3.1] })
}
