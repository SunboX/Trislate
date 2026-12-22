/** Builds a planar face whose tiny circular edge degenerates during reference transfer. */
export function buildEmptyPlanarFaceFixture({ normal = [0, 0, 1], radius = 1e-8, includeBoundedFace = false } = {}) {
    const xAxis = normal[1] === 1 ? [1, 0, 0] : [0, 1, 0]
    const extra = includeBoundedFace
        ? `#100=ADVANCED_FACE('',(#101),#30,.T.); #101=FACE_BOUND('',#102,.T.); #102=EDGE_LOOP('',(#103));
#103=ORIENTED_EDGE('',*,*,#104,.T.); #104=EDGE_CURVE('',#105,#105,#108,.T.); #105=VERTEX_POINT('',#106);
#106=CARTESIAN_POINT('',(${xAxis.join(',')})); #108=CIRCLE('',#21,1.);`
        : ''
    return new TextEncoder().encode(`ISO-10303-21; HEADER;
FILE_DESCRIPTION(('Synthetic plane'),'2;1'); FILE_NAME('','',(''),(''),'','',''); FILE_SCHEMA(('AUTOMOTIVE_DESIGN')); ENDSEC; DATA;
#1=APPLICATION_CONTEXT('mechanical design'); #2=PRODUCT_CONTEXT('',#1,'mechanical'); #3=PRODUCT('x','x','',(#2));
#4=PRODUCT_DEFINITION_FORMATION('','',#3); #5=PRODUCT_DEFINITION_CONTEXT('',#1,'design'); #6=PRODUCT_DEFINITION('','',#4,#5); #7=PRODUCT_DEFINITION_SHAPE('','',#6); #8=SHAPE_DEFINITION_REPRESENTATION(#7,#9);
#9=MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(#10),#40); #10=SHELL_BASED_SURFACE_MODEL('',(#11)); #11=OPEN_SHELL('',(#12${includeBoundedFace ? ',#100' : ''}));
#12=ADVANCED_FACE('',(#13),#30,.T.); #13=FACE_BOUND('',#14,.T.); #14=EDGE_LOOP('',(#15)); #15=ORIENTED_EDGE('',*,*,#16,.T.); #16=EDGE_CURVE('',#17,#17,#20,.T.); #17=VERTEX_POINT('',#18);
#18=CARTESIAN_POINT('',(${xAxis.map((value) => value * radius).join(',')})); #20=CIRCLE('',#21,${radius}); #21=AXIS2_PLACEMENT_3D('',#22,#23,#24); #22=CARTESIAN_POINT('',(0.,0.,0.)); #23=DIRECTION('',(${normal.join(',')})); #24=DIRECTION('',(${xAxis.join(',')})); #30=PLANE('',#21);
#40=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#44))GLOBAL_UNIT_ASSIGNED_CONTEXT((#41,#42,#43))REPRESENTATION_CONTEXT('',''));
#41=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.)); #42=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.)); #43=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT()); #44=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-6),#41,'',''); ${extra} ENDSEC; END-ISO-10303-21;`)
}
