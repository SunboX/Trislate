import { buildStepFaceSubsetFixture } from './step-face-subset-fixture.mjs'

/** Builds independently placed great-circle trims with a shared planar cap. */
export function buildSingularCircleFixture({ radius, phase, sameSense, permutation, sharedLoop = true }) {
    const cosine = Math.cos(phase)
    const sine = Math.sin(phase)
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=DIRECTION('',(0.,0.,1.));
#3=DIRECTION('',(1.,0.,0.));
#4=AXIS2_PLACEMENT_3D('',#1,#2,#3);
#5=SPHERICAL_SURFACE('',#4,${radius});
#6=DIRECTION('',(0.,1.,0.));
#7=DIRECTION('',(${sine},0.,${-cosine}));
#8=AXIS2_PLACEMENT_3D('',#1,#6,#7);
#9=CIRCLE('',#8,${radius});
#10=CARTESIAN_POINT('',(${radius * sine},0.,${-radius * cosine}));
#11=VERTEX_POINT('',#10);
#12=EDGE_CURVE('',#11,#11,#9,.T.);
#13=ORIENTED_EDGE('',*,*,#12,.F.);
#14=EDGE_LOOP('',(#13));
#15=FACE_OUTER_BOUND('',#14,.T.);
#16=ADVANCED_FACE('',(#15),#5,.${sameSense ? 'T' : 'F'}.);
#17=PLANE('',#8);
#18=ADVANCED_FACE('',(#${sharedLoop ? 15 : 20}),#17,.T.);
#19=EDGE_LOOP('',(#13));
#20=FACE_OUTER_BOUND('',#19,.T.);
ENDSEC;END-ISO-10303-21;`
    return buildStepFaceSubsetFixture(source, [16, 18], { permutation, translation: [1.3, -2.7, 4.1] })
}
