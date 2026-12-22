/**
 * Builds a code-owned spherical sector with a rational latitude rail and two meridians.
 * Topology repair must insert a degenerate pcurve between the meridians' distinct pole UVs.
 * @param {{radius?: number, latitude?: number, wireRotation?: number}} [options={}] Sphere geometry and cyclic wire origin.
 * @returns {Uint8Array} Self-contained STEP bytes.
 */
export function buildPolarSphericalTrimFixture({ radius = 2, latitude = -1.15, wireRotation = 0 } = {}) {
    const edges = [15, 16, 19]
    const rotation = ((wireRotation % edges.length) + edges.length) % edges.length
    const loop = [...edges.slice(rotation), ...edges.slice(0, rotation)].map((id) => `#${id}`).join(',')
    const height = radius * Math.sin(latitude)
    const railRadius = radius * Math.cos(latitude)
    const poles = [
        [railRadius, 0, height], [railRadius, railRadius, height], [0, railRadius, height],
        [-railRadius, railRadius, height], [-railRadius, 0, height]
    ]
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Synthetic pole sector'),'2;1');
FILE_NAME('synthetic','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=APPLICATION_CONTEXT('mechanical design');
#2=PRODUCT_CONTEXT('',#1,'mechanical');
#3=PRODUCT('sector','sector','',(#2));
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
#14=EDGE_LOOP('',(${loop}));
#15=ORIENTED_EDGE('',*,*,#17,.T.);
#16=ORIENTED_EDGE('',*,*,#18,.T.);
#19=ORIENTED_EDGE('',*,*,#28,.T.);
#17=EDGE_CURVE('',#20,#22,#25,.T.);
#18=EDGE_CURVE('',#22,#21,#25,.T.);
#28=EDGE_CURVE('',#21,#20,#29,.T.);
#20=VERTEX_POINT('',#50);
#21=VERTEX_POINT('',#54);
#22=VERTEX_POINT('',#55);
#25=CIRCLE('',#60,${radius});
#29=(BOUNDED_CURVE()B_SPLINE_CURVE(2,(#54,#53,#52,#51,#50),.UNSPECIFIED.,.F.,.F.)B_SPLINE_CURVE_WITH_KNOTS((3,2,3),(0.,0.5,1.),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE((1.,${Math.SQRT1_2},1.,${Math.SQRT1_2},1.))REPRESENTATION_ITEM(''));
#30=SPHERICAL_SURFACE('',#31,${radius});
#31=AXIS2_PLACEMENT_3D('',#32,#33,#34);
#32=CARTESIAN_POINT('',(0.,0.,0.));
#33=DIRECTION('',(0.,0.,1.));
#34=DIRECTION('',(1.,0.,0.));
#40=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#44))GLOBAL_UNIT_ASSIGNED_CONTEXT((#41,#42,#43))REPRESENTATION_CONTEXT('',''));
#41=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#42=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#43=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT());
#44=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),#41,'','');
${poles.map((pole, index) => `#${50 + index}=CARTESIAN_POINT('',(${pole.join(',')}));`).join('\n')}
#55=CARTESIAN_POINT('',(0.,0.,${-radius}));
#60=AXIS2_PLACEMENT_3D('',#32,#61,#34);
#61=DIRECTION('',(0.,1.,0.));
ENDSEC;
END-ISO-10303-21;`)
}
