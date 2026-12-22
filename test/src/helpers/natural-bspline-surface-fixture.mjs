/** Builds an independent cubic tensor-product surface, optionally moved and uniformly scaled. */
export function buildNaturalBsplineSurfaceFixture(scale = 1, moved = false, closedAxis = null) {
    const points = []
    const rows = []
    for (let u = 0; u < 4; u += 1) {
        const row = []
        for (let v = 0; v < 4; v += 1) {
            const loop = [
                [2.4, 0],
                [2.4, 3.1],
                [-1.7, 2.2],
                [2.4, 0]
            ]
            const original =
                closedAxis === 0
                    ? [loop[u][0], loop[u][1], v * 1.5]
                    : closedAxis === 1
                      ? [u * 2, loop[v][0], loop[v][1]]
                      : [u * 2, v * 1.5, (u === 1 || u === 2 ? 0.7 : 0) * (v === 1 ? 1 : -0.25)]
            const point = moved
                ? [-original[1] * scale + 13, original[0] * scale - 8, original[2] * scale + 4]
                : original.map((value) => value * scale)
            const id = 100 + points.length
            row.push(`#${id}`)
            points.push(`#${id}=CARTESIAN_POINT('',(${point.join(',')}));`)
        }
        rows.push(`(${row.join(',')})`)
    }
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Synthetic finite surface'),'2;1');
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
#11=B_SPLINE_SURFACE_WITH_KNOTS('',3,3,(${rows.join(',')}),.UNSPECIFIED.,.F.,.F.,.F.,(4,4),(4,4),(0.,1.),(0.,1.),.UNSPECIFIED.);
#40=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#44))GLOBAL_UNIT_ASSIGNED_CONTEXT((#41,#42,#43))REPRESENTATION_CONTEXT('',''));
#41=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#42=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#43=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT());
#44=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),#41,'','');
${points.join('\n')}
ENDSEC;
END-ISO-10303-21;`)
}
