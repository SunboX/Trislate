/**
 * Creates a code-owned planar face bounded by a circular arc and its straight chord.
 *
 * @param {{radius?: number, sweep?: number, unit?: string}} options Analytic geometry and STEP length unit.
 * @returns {Uint8Array} Self-contained STEP document.
 */
export function buildCircularCapStep({ radius = 1, sweep = 1, unit = '.MILLI.' } = {}) {
    const first = [radius, 0, 0]
    const last = [radius * Math.cos(sweep), radius * Math.sin(sweep), 0]
    const chord = first.map((value, axis) => value - last[axis])
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Synthetic circular cap'),'2;1');
FILE_NAME('synthetic','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=APPLICATION_CONTEXT('mechanical design');
#2=PRODUCT_CONTEXT('',#1,'mechanical');
#3=PRODUCT('circular-cap','circular-cap','',(#2));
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
#17=EDGE_CURVE('',#20,#21,#29,.T.);
#18=EDGE_CURVE('',#21,#20,#25,.T.);
#20=VERTEX_POINT('',#22);
#21=VERTEX_POINT('',#23);
#22=CARTESIAN_POINT('',(${first.join(',')}));
#23=CARTESIAN_POINT('',(${last.join(',')}));
#25=LINE('',#23,#26);
#26=VECTOR('',#27,${Math.hypot(...chord)});
#27=DIRECTION('',(${chord.join(',')}));
#29=CIRCLE('',#31,${radius});
#30=PLANE('',#31);
#31=AXIS2_PLACEMENT_3D('',#32,#33,#34);
#32=CARTESIAN_POINT('',(0.,0.,0.));
#33=DIRECTION('',(0.,0.,1.));
#34=DIRECTION('',(1.,0.,0.));
#40=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#44))GLOBAL_UNIT_ASSIGNED_CONTEXT((#41,#42,#43))REPRESENTATION_CONTEXT('',''));
#41=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(${unit},.METRE.));
#42=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#43=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT());
#44=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),#41,'','');
ENDSEC;
END-ISO-10303-21;`)
}
