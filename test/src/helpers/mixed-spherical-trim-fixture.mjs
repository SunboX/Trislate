/**
 * Creates a spherical lune bounded by a rational quadratic semicircle and a circular semicircle.
 *
 * The two equivalent topological representations exercise forward and reversed oriented edges.
 * The support axis lies outside the lune, so this closed wire needs no artificial pole seam.
 * @param {boolean} [reverseCircleEdge=false] Whether to reverse the underlying circular edge representation.
 * @param {{radius?: number, sphereAxis?: number[]}} [options={}] Independent spherical geometry.
 * @returns {Uint8Array} Self-contained code-owned STEP geometry.
 */
export function buildMixedSphericalTrimStep(reverseCircleEdge = false, { radius = 2, sphereAxis = [0, 1, -1] } = {}) {
    const poles = [[radius, 0, 0], [radius, radius, 0], [0, radius, 0], [-radius, radius, 0], [-radius, 0, 0]]
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Synthetic spherical trim'),'2;1');
FILE_NAME('synthetic','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=APPLICATION_CONTEXT('mechanical design');
#2=PRODUCT_CONTEXT('',#1,'mechanical');
#3=PRODUCT('spherical-trim','spherical-trim','',(#2));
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
#16=ORIENTED_EDGE('',*,*,#18,.${reverseCircleEdge ? 'F' : 'T'}.);
#17=EDGE_CURVE('',#20,#21,#29,.T.);
#18=EDGE_CURVE('',${reverseCircleEdge ? '#20,#21,#25,.T.' : '#21,#20,#25,.F.'});
#20=VERTEX_POINT('',#50);
#21=VERTEX_POINT('',#54);
#25=CIRCLE('',#60,${radius});
#29=(BOUNDED_CURVE()B_SPLINE_CURVE(2,(#50,#51,#52,#53,#54),.UNSPECIFIED.,.F.,.F.)B_SPLINE_CURVE_WITH_KNOTS((3,2,3),(0.,0.5,1.),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE((1.,${Math.SQRT1_2},1.,${Math.SQRT1_2},1.))REPRESENTATION_ITEM(''));
#30=SPHERICAL_SURFACE('',#31,${radius});
#31=AXIS2_PLACEMENT_3D('',#32,#33,#34);
#32=CARTESIAN_POINT('',(0.,0.,0.));
#33=DIRECTION('',(${sphereAxis.join(',')}));
#34=DIRECTION('',(1.,0.,0.));
#40=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#44))GLOBAL_UNIT_ASSIGNED_CONTEXT((#41,#42,#43))REPRESENTATION_CONTEXT('',''));
#41=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#42=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#43=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT());
#44=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),#41,'','');
${poles.map((pole, index) => `#${50 + index}=CARTESIAN_POINT('',(${pole.join(',')}));`).join('\n')}
#60=AXIS2_PLACEMENT_3D('',#32,#61,#34);
#61=DIRECTION('',(0.,-1.,0.));
ENDSEC;
END-ISO-10303-21;`)
}
