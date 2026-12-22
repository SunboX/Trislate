import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'


const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE

/** Builds a synthetic B-spline cap whose two endpoint neighborhoods contain competing minima. */
function createProjectionFixture(reverse = false) {
    const poles = [[0, 0, 0], [10, 0, 0], [3e-5, 10, 0], [3e-5, 0, 0]]
    const curve = {
        type: 'bspline_curve',
        degree: 3,
        controlPoints: reverse ? poles.toReversed() : poles,
        knotVector: [0, 0, 0, 0, 1, 1, 1, 1],
        domain: [0, 1]
    }
    const point = [2e-5, 1e-6, 0]
    const other = BsplineCurve.evaluatePoint(curve, 0.5)
    const chord = point.map((value, axis) => value - other[axis])
    const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Synthetic curve projection'),'2;1');
FILE_NAME('synthetic','',(''),(''),'','','');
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
#12=ADVANCED_FACE('',(#13),#30,.T.);
#13=FACE_OUTER_BOUND('',#14,.T.);
#14=EDGE_LOOP('',(#15,#16));
#15=ORIENTED_EDGE('',*,*,#17,.T.);
#16=ORIENTED_EDGE('',*,*,#18,.T.);
#17=EDGE_CURVE('',#${reverse ? 21 : 20},#${reverse ? 20 : 21},#29,.T.);
#18=EDGE_CURVE('',#${reverse ? 20 : 21},#${reverse ? 21 : 20},#25,.${reverse ? 'F' : 'T'}.);
#20=VERTEX_POINT('',#22);
#21=VERTEX_POINT('',#23);
#22=CARTESIAN_POINT('',(${point.join(',')}));
#23=CARTESIAN_POINT('',(${other.join(',')}));
#25=LINE('',#23,#26);
#26=VECTOR('',#27,${Math.hypot(...chord)});
#27=DIRECTION('',(${chord.join(',')}));
#29=B_SPLINE_CURVE_WITH_KNOTS('',3,(#50,#51,#52,#53),.UNSPECIFIED.,.F.,.F.,(4,4),(0.,1.),.UNSPECIFIED.);
#30=PLANE('',#31);
#31=AXIS2_PLACEMENT_3D('',#32,#33,#34);
#32=CARTESIAN_POINT('',(0.,0.,0.));
#33=DIRECTION('',(0.,0.,1.));
#34=DIRECTION('',(1.,0.,0.));
#40=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#44))GLOBAL_UNIT_ASSIGNED_CONTEXT((#41,#42,#43))REPRESENTATION_CONTEXT('',''));
#41=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#42=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#43=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT());
#44=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),#41,'','');
${curve.controlPoints.map((pole, index) => `#${50 + index}=CARTESIAN_POINT('',(${pole.join(',')}));`).join('\n')}
ENDSEC;
END-ISO-10303-21;`
    return { curve, point, bytes: new TextEncoder().encode(source) }
}

for (const reverse of [false, true]) {
    test(`B-spline closest-point selection compares refined minima at both parameter ends (reverse=${reverse})`, async () => {
        const reference = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
        const { curve, point, bytes } = createProjectionFixture(reverse)
        const result = reference.TraceStepTopology(bytes, { faceIds: [12] })
        assert.equal(result.success, true)
        const edge = result.faces[0].wires.flatMap((wire) => wire.edges).find((edge) => edge.sourceId === 17)
        assert.ok(edge)
        const expected = reverse ? edge.lastParameter : edge.firstParameter
        const actual = CurveGeometry.findClosestParameter(curve, point)
        assert.ok(Math.abs(actual - expected) <= 1e-9, `${actual} differs from reference ${expected}`)
    })
}
