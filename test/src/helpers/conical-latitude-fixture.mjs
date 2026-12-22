/**
 * Builds a code-owned cone bounded by two independently phased closed latitude wires.
 * @param {{radius?:number,height?:number,angle?:number,phase?:number,upperPhase?:number,upperFirst?:boolean,faceSameSense?:boolean,rotated?:boolean,origin?:number[],unit?:string}} [options={}]
 * @returns {Uint8Array} Minimal cone STEP face with fixed face identity 12.
 */
export function buildConicalLatitudeFixture({
    radius = 2.7, height = 3.1, angle = 0.37, phase = 0.23, upperPhase = phase + 0.41,
    upperFirst = false, faceSameSense = true, rotated = false, origin = [1.3, -2.7, 4.1], unit = 'millimeter'
} = {}) {
    /** Applies a proper cyclic axis rotation. */
    const rotate = (value) => rotated ? [value[2], value[0], value[1]] : value
    /** Converts an unplaced point into the synthetic frame. */
    const point = (value) => rotate(value).map((coordinate, axis) => coordinate + origin[axis]).join(',')
    const upperRadius = radius + height * Math.tan(angle)
    const unitDefinition = unit === 'meter' ? 'SI_UNIT($,.METRE.)' : 'SI_UNIT(.MILLI.,.METRE.)'
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=APPLICATION_CONTEXT('mechanical design');
#2=PRODUCT_CONTEXT('',#1,'mechanical');
#3=PRODUCT('surface','surface','',(#2));
#4=PRODUCT_DEFINITION_FORMATION('','',#3);
#5=PRODUCT_DEFINITION_CONTEXT('',#1,'design');
#6=PRODUCT_DEFINITION('','',#4,#5);
#7=PRODUCT_DEFINITION_SHAPE('','',#6);
#8=SHAPE_DEFINITION_REPRESENTATION(#7,#9);
#9=MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(#10),#40);
#10=SHELL_BASED_SURFACE_MODEL('',(#11));
#11=OPEN_SHELL('',(#12));
#12=ADVANCED_FACE('',(${upperFirst ? '#14,#13' : '#13,#14'}),#20,.${faceSameSense ? 'T' : 'F'}.);
#13=FACE_BOUND('',#15,.T.);
#14=FACE_BOUND('',#16,.T.);
#15=EDGE_LOOP('',(#17));
#16=EDGE_LOOP('',(#18));
#17=ORIENTED_EDGE('',*,*,#30,.T.);
#18=ORIENTED_EDGE('',*,*,#31,.F.);
#20=CONICAL_SURFACE('',#21,${radius},${angle});
#21=AXIS2_PLACEMENT_3D('',#100,#110,#111);
#22=CIRCLE('',#21,${radius});
#24=CIRCLE('',#25,${upperRadius});
#25=AXIS2_PLACEMENT_3D('',#101,#110,#111);
#30=EDGE_CURVE('',#33,#33,#22,.T.);
#31=EDGE_CURVE('',#34,#34,#24,.T.);
#33=VERTEX_POINT('',#102);
#34=VERTEX_POINT('',#103);
#100=CARTESIAN_POINT('',(${point([0, 0, 0])}));
#101=CARTESIAN_POINT('',(${point([0, 0, height])}));
#102=CARTESIAN_POINT('',(${point([radius * Math.cos(phase), radius * Math.sin(phase), 0])}));
#103=CARTESIAN_POINT('',(${point([upperRadius * Math.cos(upperPhase), upperRadius * Math.sin(upperPhase), height])}));
#110=DIRECTION('',(${rotate([0, 0, 1]).join(',')}));
#111=DIRECTION('',(${rotate([1, 0, 0]).join(',')}));
#40=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#44))GLOBAL_UNIT_ASSIGNED_CONTEXT((#41,#42,#43))REPRESENTATION_CONTEXT('',''));
#41=(LENGTH_UNIT()NAMED_UNIT(*)${unitDefinition});
#42=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#43=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT());
#44=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-9),#41,'','');
ENDSEC;
END-ISO-10303-21;`)
}
