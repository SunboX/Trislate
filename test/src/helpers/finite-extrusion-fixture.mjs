/** Builds an independent trimmed extrusion whose basis length unit differs from its trim parameters. */
export function buildFiniteExtrusionFixture(inches, basis = 'bspline') {
    const curves = {
        circle: "#13=CIRCLE('',#20,1.);",
        ellipse: "#13=ELLIPSE('',#20,1.,0.6);",
        line: "#13=LINE('',#100,#21);",
        bspline: "#13=B_SPLINE_CURVE_WITH_KNOTS('',3,(#100,#101,#102,#103),.UNSPECIFIED.,.F.,.F.,(4,4),(0.,1.),.UNSPECIFIED.);",
        'rational-bspline': `#13=(BOUNDED_CURVE() B_SPLINE_CURVE(2,(#100,#101,#102,#103,#104),.UNSPECIFIED.,.F.,.F.)
            B_SPLINE_CURVE_WITH_KNOTS((3,2,3),(0.,0.5,1.),.UNSPECIFIED.) CURVE() GEOMETRIC_REPRESENTATION_ITEM()
            RATIONAL_B_SPLINE_CURVE((1.,1.3,0.75,1.25,1.)) REPRESENTATION_ITEM(''));`
    }
    const curve = curves[basis] ?? curves.bspline
    const unit = inches
        ? "#41=(CONVERSION_BASED_UNIT('inch',#47)LENGTH_UNIT()NAMED_UNIT(#46));"
        : '#41=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));'
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Synthetic finite extrusion'),'2;1');
FILE_NAME('synthetic','',(''),(''),'','','');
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
#9=GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION('',(#10),#40);
#10=GEOMETRIC_SET('',(#11));
#11=RECTANGULAR_TRIMMED_SURFACE('',#12,0.,1.,0.,0.6,.T.,.T.);
#12=SURFACE_OF_LINEAR_EXTRUSION('',#13,#14);
${curve}
#14=VECTOR('',#15,1.);
#15=DIRECTION('',(0.,0.,1.));
#20=AXIS2_PLACEMENT_3D('',#100,#15,#22);
#21=VECTOR('',#22,1.);
#22=DIRECTION('',(1.,0.,0.));
#40=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#44))GLOBAL_UNIT_ASSIGNED_CONTEXT((#41,#42,#43))REPRESENTATION_CONTEXT('',''));
${unit}
#42=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#43=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT());
#44=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),#41,'','');
#45=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#46=DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.);
#47=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#45);
${basis === 'rational-bspline' ? "#104=CARTESIAN_POINT('',(1.2,-0.2,0.1));" : ''}
#100=CARTESIAN_POINT('',(0.,0.,0.));
#101=CARTESIAN_POINT('',(0.25,0.3,0.));
#102=CARTESIAN_POINT('',(0.75,-0.2,0.));
#103=CARTESIAN_POINT('',(1.,0.,0.));
ENDSEC;
END-ISO-10303-21;`)
}
