import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'

import { assertReferenceFaceGraph } from '../helpers/reference-oriented-face-graph.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Builds one obfuscated apex-cone STEP face with configurable geometry and trim origin. */
function coneFixture({ radius, angle, parameter, forward, origin = [3, -2, 1], x = [0, 1, 0], z = [0.6, 0, 0.8] }) {
    const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]]
    const apex = origin.map((value, axis) => value - (radius / Math.tan(angle)) * z[axis])
    const start = origin.map((value, axis) => value + radius * (Math.cos(parameter) * x[axis] + Math.sin(parameter) * y[axis]))
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=APPLICATION_CONTEXT('mechanical design');
#2=PRODUCT_CONTEXT('',#1,'mechanical');
#3=PRODUCT('sample','sample','',(#2));
#4=PRODUCT_DEFINITION_FORMATION('','',#3);
#5=PRODUCT_DEFINITION_CONTEXT('',#1,'design');
#6=PRODUCT_DEFINITION('','',#4,#5);
#7=PRODUCT_DEFINITION_SHAPE('','',#6);
#8=SHAPE_DEFINITION_REPRESENTATION(#7,#9);
#9=MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(#10),#40);
#10=SHELL_BASED_SURFACE_MODEL('',(#11));
#11=OPEN_SHELL('',(#12));
#12=ADVANCED_FACE('',(#13,#14),#30,.${forward ? 'T' : 'F'}.);
#13=FACE_BOUND('',#15,.T.);
#14=FACE_BOUND('',#16,.T.);
#15=VERTEX_LOOP('',#20);
#16=EDGE_LOOP('',(#17));
#17=ORIENTED_EDGE('',*,*,#18,.T.);
#18=EDGE_CURVE('',#21,#21,#29,.T.);
#20=VERTEX_POINT('',#22);
#21=VERTEX_POINT('',#23);
#22=CARTESIAN_POINT('',(${apex.join(',')}));
#23=CARTESIAN_POINT('',(${start.join(',')}));
#29=CIRCLE('',#31,${radius});
#30=CONICAL_SURFACE('',#31,${radius},${angle});
#31=AXIS2_PLACEMENT_3D('',#32,#33,#34);
#32=CARTESIAN_POINT('',(${origin.join(',')}));
#33=DIRECTION('',(${z.join(',')}));
#34=DIRECTION('',(${x.join(',')}));
#40=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#44))GLOBAL_UNIT_ASSIGNED_CONTEXT((#41,#42,#43))REPRESENTATION_CONTEXT('',''));
#41=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#42=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#43=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT());
#44=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-6),#41,'','');
ENDSEC;
END-ISO-10303-21;`)
}

test('synthetic apex cones preserve the reference frontier under placement, trim and orientation changes', async (context) => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    for (const [index, descriptor] of [
        { radius: 2, angle: 0.63, parameter: 0, forward: false, origin: [0, 0, 0], x: [1, 0, 0], z: [0, 0, 1] },
        { radius: 1.2, angle: 0.41, parameter: 0.47, forward: true },
        { radius: 3, angle: 0.81, parameter: 2.1, forward: false },
        { radius: 3, angle: -0.81, parameter: 2.1, forward: false }
    ].entries()) {
        const bytes = coneFixture(descriptor)
        for (const linearUnit of ['millimeter', 'inch', 'foot']) {
            const parameters = { linearUnit, linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.7 }
            const expected = reference.ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            assert.equal(actual.success, true)
            await context.test(`synthetic ${index}, ${linearUnit}`, () => {
                if (descriptor.angle < 0) {
                    assert.deepEqual(actual, expected, 'Reference empty mesh, face range and hierarchy are retained')
                } else {
                    assertReferenceFaceGraph(actual.meshes[0], expected.meshes[0], 0)
                    const comparison = compareReferenceResults(actual, expected)
                    assert.equal(comparison.equal, true, JSON.stringify(comparison))
                    for (const mesh of comparison.meshes) assert.ok(mesh.attributes.normal.maximumDistance < 1e-7)
                }
            })
        }
    }
})

test('STEP conical angles retain the reference positive-angle transfer clamp', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({
        print: () => {},
        printErr: () => {}
    })
    for (const angle of [-0.81, 1e-14, 0.81]) {
        const bytes = coneFixture({ radius: 3, angle, parameter: 2.1, forward: false })
        const expected = reference.TraceStepTopology(bytes, { faceIds: [12], disableShapeProcessing: true })
        assert.equal(expected.success, true)
        const cone = expected.faces[0].localCone
        assert.ok(cone)
        const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const actual = AnalyticGeometry.describeSurface(document.entities.get(30))
        assert.equal(actual.semiAngle, cone.semiAngle)
        assert.equal(actual.radius, cone.radius)
    }
})
