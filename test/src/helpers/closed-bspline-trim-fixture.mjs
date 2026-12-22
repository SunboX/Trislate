import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'

/** Builds a closed or tolerance-closed supporting curve trimmed across its parameter origin. */
export function createClosedBsplineTrimFixture(gap, sameSense, { parameters = [0.8, 0.3], weights = null } = {}) {
    const curve = {
        type: 'bspline_curve', degree: 3, controlPoints: [[0, 0, 0], [4, 5, 0], [-4, 5, 0], [gap, 0, 0]],
        knotVector: [0, 0, 0, 0, 1, 1, 1, 1], domain: [0, 1], weights
    }
    const points = parameters.map((parameter) => BsplineCurve.evaluatePoint(curve, parameter))
    if (!sameSense) points.reverse()
    const chord = points[0].map((value, axis) => value - points[1][axis])
    const source = `ISO-10303-21;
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
#12=ADVANCED_FACE('',(#13),#30,.T.);
#13=FACE_OUTER_BOUND('',#14,.T.);
#14=EDGE_LOOP('',(#15,#16));
#15=ORIENTED_EDGE('',*,*,#17,.T.);
#16=ORIENTED_EDGE('',*,*,#18,.T.);
#17=EDGE_CURVE('',#20,#21,#29,.${sameSense ? 'T' : 'F'}.);
#18=EDGE_CURVE('',#21,#20,#25,.T.);
#20=VERTEX_POINT('',#22);
#21=VERTEX_POINT('',#23);
#22=CARTESIAN_POINT('',(${points[0].join(',')}));
#23=CARTESIAN_POINT('',(${points[1].join(',')}));
#25=LINE('',#23,#26);
#26=VECTOR('',#27,1.);
#27=DIRECTION('',(${chord.join(',')}));
${weights ? `#29=(BOUNDED_CURVE()B_SPLINE_CURVE(3,(#50,#51,#52,#53),.UNSPECIFIED.,.F.,.F.)
B_SPLINE_CURVE_WITH_KNOTS((4,4),(0.,1.),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()
RATIONAL_B_SPLINE_CURVE((${weights.join(',')}))REPRESENTATION_ITEM(''));` :
    "#29=B_SPLINE_CURVE_WITH_KNOTS('',3,(#50,#51,#52,#53),.UNSPECIFIED.,.F.,.F.,(4,4),(0.,1.),.UNSPECIFIED.);"}
#30=PLANE('',#31);
#31=AXIS2_PLACEMENT_3D('',#32,#33,#34);
#32=CARTESIAN_POINT('',(0.,0.,0.));
#33=DIRECTION('',(0.,0.,1.));
#34=DIRECTION('',(1.,0.,0.));
#40=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#44))GLOBAL_UNIT_ASSIGNED_CONTEXT((#41,#42,#43))REPRESENTATION_CONTEXT('',''));
#41=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#42=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#43=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT());
#44=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-3),#41,'','');
${curve.controlPoints.map((pole, index) => `#${50 + index}=CARTESIAN_POINT('',(${pole.join(',')}));`).join('\n')}
ENDSEC;
END-ISO-10303-21;`
    return { bytes: new TextEncoder().encode(source), source, points, curve }
}
