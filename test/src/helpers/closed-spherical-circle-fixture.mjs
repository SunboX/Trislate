import { buildStepFaceSubsetFixture } from './step-face-subset-fixture.mjs'

/**
 * Builds a code-owned latitude cap whose two circular edges need a pole seam.
 * @param {{radius?: number, latitude?: number, phase?: number, translation?: number[], permutation?: number[], singleEdge?: boolean, sameSense?: boolean, sphereAxis?: number[]}} [options={}] Geometry and placement.
 * @returns {Uint8Array} Standalone STEP surface model.
 */
export function buildClosedSphericalCircleFixture({
    radius = 2.3,
    latitude = 0.31,
    phase = 0.23,
    singleEdge = false,
    sameSense = true,
    sphereAxis = [0, 0, 1],
    translation = [1.3, -2.7, 4.1],
    permutation = [0, 1, 2]
} = {}) {
    const radial = radius * Math.cos(latitude)
    const height = radius * Math.sin(latitude)
    const x = Math.cos(phase)
    const y = Math.sin(phase)
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=DIRECTION('',(${sphereAxis.join(',')}));
#3=DIRECTION('',(1.,0.,0.));
#4=AXIS2_PLACEMENT_3D('',#1,#2,#3);
#5=SPHERICAL_SURFACE('',#4,${radius});
#6=CIRCLE('',#16,${radial});
#7=VERTEX_POINT('',#20);
#8=EDGE_CURVE('',#7,#${singleEdge ? 7 : 17},#6,.T.);
#9=ORIENTED_EDGE('',*,*,#8,.T.);
#10=EDGE_LOOP('',(${singleEdge ? '#9' : '#9,#19'}));
#11=FACE_OUTER_BOUND('',#10,.T.);
#12=ADVANCED_FACE('',(#11),#5,.${sameSense ? 'T' : 'F'}.);
#13=CARTESIAN_POINT('',(0.,0.,${height}));
#14=DIRECTION('',(${x},${y},0.));
#16=AXIS2_PLACEMENT_3D('',#13,#22,#14);
#17=VERTEX_POINT('',#21);
#18=EDGE_CURVE('',#17,#7,#6,.T.);
#19=ORIENTED_EDGE('',*,*,#18,.T.);
#20=CARTESIAN_POINT('',(${radial * x},${radial * y},${height}));
#21=CARTESIAN_POINT('',(${-radial * x},${-radial * y},${height}));
#22=DIRECTION('',(0.,0.,1.));
ENDSEC;END-ISO-10303-21;`
    return buildStepFaceSubsetFixture(source, 12, { translation, permutation })
}
