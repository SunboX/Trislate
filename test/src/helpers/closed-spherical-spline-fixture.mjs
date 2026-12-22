import { buildStepFaceSubsetFixture } from './step-face-subset-fixture.mjs'

/**
 * Builds a code-owned spherical cap with one closed rational latitude curve.
 * @param {{radius?: number, latitude?: number, phase?: number, sameSense?: boolean, translation?: number[], permutation?: number[]}} [options={}] Geometry and placement.
 * @returns {Uint8Array} Standalone STEP surface model.
 */
export function buildClosedSphericalSplineFixture({
    radius = 3.7,
    latitude = 0.27,
    phase = 0.37,
    sameSense = true,
    translation = [1.3, -2.7, 4.1],
    permutation = [0, 1, 2]
} = {}) {
    const radial = radius * Math.cos(latitude)
    const height = radius * Math.sin(latitude)
    const controls = [[1, 0], [1, -1], [0, -1], [-1, -1], [-1, 0], [-1, 1], [0, 1], [1, 1], [1, 0]]
    const points = controls.map(([x, y], index) => {
        const px = radial * (Math.cos(phase) * x - Math.sin(phase) * y)
        const py = radial * (Math.sin(phase) * x + Math.cos(phase) * y)
        return `#${20 + index}=CARTESIAN_POINT('',(${px},${py},${height}));`
    })
    const weights = controls.map((unused, index) => index % 2 === 0 ? 1 : Math.SQRT1_2)
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=DIRECTION('',(0.,0.,1.));
#3=DIRECTION('',(1.,0.,0.));
#4=AXIS2_PLACEMENT_3D('',#1,#2,#3);
#5=SPHERICAL_SURFACE('',#4,${radius});
#6=(BOUNDED_CURVE()B_SPLINE_CURVE(2,(${controls.map((unused, index) => `#${20 + index}`).join(',')}),.UNSPECIFIED.,.T.,.F.)B_SPLINE_CURVE_WITH_KNOTS((3,2,2,2,3),(0.,1.,2.,3.,4.),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE((${weights.join(',')}))REPRESENTATION_ITEM(''));
#7=VERTEX_POINT('',#20);
#8=EDGE_CURVE('',#7,#7,#6,.T.);
#9=ORIENTED_EDGE('',*,*,#8,.T.);
#10=EDGE_LOOP('',(#9));
#11=FACE_OUTER_BOUND('',#10,.T.);
#12=ADVANCED_FACE('',(#11),#5,.${sameSense ? 'T' : 'F'}.);
${points.join('\n')}
ENDSEC;END-ISO-10303-21;`
    return buildStepFaceSubsetFixture(source, 12, { translation, permutation })
}
