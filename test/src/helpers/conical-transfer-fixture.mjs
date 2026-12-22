/** Builds free conical shell items with independently declared angle units and optional planar companions. */
export function buildConicalTransferFixture(items) {
    const records = items.map(conicalTransferItem).join('\n')
    return new TextEncoder().encode(`ISO-10303-21;HEADER;
FILE_DESCRIPTION(('Synthetic cone'),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;DATA;${records}ENDSEC;END-ISO-10303-21;`)
}

/** Writes one representation with its own independent STEP labels and assigned unit context. */
function conicalTransferItem({ angle = 1, radius = 2, unit = 'radian', point = [2, 0, 0], sibling = false, badEdge = false }, index) {
    const plane = sibling ? `#70=ADVANCED_FACE('',(#71),#72,.T.);#71=FACE_OUTER_BOUND('',#73,.T.);#72=PLANE('',#21);
#73=EDGE_LOOP('',(#74));#74=ORIENTED_EDGE('',*,*,#75,.T.);#75=EDGE_CURVE('',#76,#76,#78,.T.);
#76=VERTEX_POINT('',#77);#77=CARTESIAN_POINT('',(1.,0.,0.));#78=CIRCLE('',#21,1.);` : ''
    const wire = badEdge ? `#90=CIRCLE('',#21,-1.);#91=EDGE_CURVE('',#16,#16,#90,.T.);#92=ORIENTED_EDGE('',*,*,#91,.T.);#93=EDGE_LOOP('',(#92));` : ''
    const step = `#1=APPLICATION_CONTEXT('mechanical design');#2=PRODUCT_CONTEXT('',#1,'mechanical');#3=PRODUCT('part${index}','part${index}','',(#2));
#4=PRODUCT_DEFINITION_FORMATION('','',#3);#5=PRODUCT_DEFINITION_CONTEXT('',#1,'design');#6=PRODUCT_DEFINITION('','',#4,#5);
#7=PRODUCT_DEFINITION_SHAPE('','',#6);#8=SHAPE_DEFINITION_REPRESENTATION(#7,#9);
#9=MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(#10),#40);#10=SHELL_BASED_SURFACE_MODEL('',(#11));
#11=OPEN_SHELL('',(#12${sibling ? ',#70' : ''}));#12=ADVANCED_FACE('',(#13),#30,.T.);#13=FACE_BOUND('',${badEdge ? '#93' : '#14'},.T.);
#14=VERTEX_LOOP('',#16);#16=VERTEX_POINT('',#17);#17=CARTESIAN_POINT('',(${point.map(stepNumber).join(',')}));
#21=AXIS2_PLACEMENT_3D('',#22,#23,#24);#22=CARTESIAN_POINT('',(0.,0.,0.));#23=DIRECTION('',(0.,0.,1.));#24=DIRECTION('',(1.,0.,0.));
#30=CONICAL_SURFACE('',#21,${stepNumber(radius)},${stepNumber(angle)});
#40=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#44))GLOBAL_UNIT_ASSIGNED_CONTEXT((#41,${unit === 'missing' ? '' : '#42,'}#43))REPRESENTATION_CONTEXT('',''));
#41=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));#43=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT());
#44=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-6),#41,'','');${angleUnit(unit)}${plane}${wire}`
    return step.replace(/#(\d+)/g, (token, number) => '#' + (Number(number) + index * 1000))
}

/** Declares the selected unit in the representation's GLOBAL_UNIT_ASSIGNED_CONTEXT. */
function angleUnit(unit) {
    if (unit === 'missing') return ''
    if (unit === 'degree') return `#42=(CONVERSION_BASED_UNIT('angle',#50)NAMED_UNIT(#52)PLANE_ANGLE_UNIT());
#50=PLANE_ANGLE_MEASURE_WITH_UNIT(PLANE_ANGLE_MEASURE(${Math.PI / 180}),#51);
#51=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));#52=DIMENSIONAL_EXPONENTS(0.,0.,0.,0.,0.,0.,0.);`
    return `#42=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT(${unit === 'milliradian' ? '.MILLI.' : '$'},.RADIAN.));`
}

/** Formats exponent notation as a STEP real. */
function stepNumber(value) {
    return String(value).replace(/^(\-?\d+)e/i, '$1.E').replace('e', 'E')
}
