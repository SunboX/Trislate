import { buildStepFaceSubsetFixture } from './step-face-subset-fixture.mjs'

/**
 * Builds a planar wire with one numeric STEP trim extending outside a bounded spline.
 * @param {{degree?: number, rational?: boolean, first?: number, last?: number}} [options={}] Curve and trim controls.
 * @returns {Uint8Array} Code-owned STEP face with a shared clamped natural interval.
 */
export function buildTrimmedBsplineBoundaryFixture({ degree = 3, rational = false, first = -1e-11, last = 1 + 1e-11 } = {}) {
    const poles = Array.from({ length: degree + 1 }, (_, index) => {
        const u = index / degree
        return `#${100 + index}=CARTESIAN_POINT('',(${u},${index === 0 || index === degree ? 0 : 0.23 * (1 + u)},0.));`
    })
    const references = poles.map((_, index) => `#${100 + index}`).join(',')
    const spline = rational
        ? `#10=(BOUNDED_CURVE()B_SPLINE_CURVE(${degree},(${references}),.UNSPECIFIED.,.F.,.F.)` +
            `B_SPLINE_CURVE_WITH_KNOTS((${degree + 1},${degree + 1}),(0.,1.),.UNSPECIFIED.)CURVE()` +
            `GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE((${poles.map((_, i) => 1 + 0.13 * i).join(',')}))REPRESENTATION_ITEM(''));`
        : `#10=B_SPLINE_CURVE_WITH_KNOTS('',${degree},(${references}),.UNSPECIFIED.,.F.,.F.,(${degree + 1},${degree + 1}),(0.,1.),.UNSPECIFIED.);`
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;
${poles.join('\n')}
${spline}
#11=TRIMMED_CURVE('',#10,(${first}),(${last}),.T.,.PARAMETER.);
#20=CARTESIAN_POINT('',(0.,0.,0.));
#21=CARTESIAN_POINT('',(1.,0.,0.));
#22=CARTESIAN_POINT('',(1.,1.,0.));
#23=CARTESIAN_POINT('',(0.,1.,0.));
#24=DIRECTION('',(0.,1.,0.));
#25=DIRECTION('',(-1.,0.,0.));
#26=DIRECTION('',(0.,-1.,0.));
#27=DIRECTION('',(0.,0.,1.));
#28=DIRECTION('',(1.,0.,0.));
#30=VERTEX_POINT('',#20);
#31=VERTEX_POINT('',#21);
#32=VERTEX_POINT('',#22);
#33=VERTEX_POINT('',#23);
#40=VECTOR('',#24,1.);
#41=VECTOR('',#25,1.);
#42=VECTOR('',#26,1.);
#43=LINE('',#21,#40);
#44=LINE('',#22,#41);
#45=LINE('',#23,#42);
#50=EDGE_CURVE('',#30,#31,#11,.T.);
#51=EDGE_CURVE('',#31,#32,#43,.T.);
#52=EDGE_CURVE('',#32,#33,#44,.T.);
#53=EDGE_CURVE('',#33,#30,#45,.T.);
#60=ORIENTED_EDGE('',*,*,#50,.T.);
#61=ORIENTED_EDGE('',*,*,#51,.T.);
#62=ORIENTED_EDGE('',*,*,#52,.T.);
#63=ORIENTED_EDGE('',*,*,#53,.T.);
#70=EDGE_LOOP('',(#60,#61,#62,#63));
#71=FACE_OUTER_BOUND('',#70,.T.);
#72=AXIS2_PLACEMENT_3D('',#20,#27,#28);
#73=PLANE('',#72);
#80=ADVANCED_FACE('',(#71),#73,.T.);
ENDSEC;END-ISO-10303-21;`
    return buildStepFaceSubsetFixture(source, 80)
}
