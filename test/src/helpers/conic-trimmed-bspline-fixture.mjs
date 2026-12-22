import { buildStepFaceSubsetFixture } from './step-face-subset-fixture.mjs'

/**
 * Builds a polynomial B-spline face trimmed by two parabola or hyperbola edges.
 * The parabola matches a curved support iso. The hyperbola runs across a planar
 * support. Straight rails can be represented by either STEP lines or degree-one splines.
 * @param {{hyperbola?:boolean, swapped?:boolean, reverse?:boolean, splineRails?:boolean, degrees?:number[], curvature?:number}} [options={}] Geometry and orientation.
 * @returns {Uint8Array} One code-owned surface face with source identifier 80.
 */
export function buildConicTrimmedBsplineFixture({
    hyperbola = false,
    swapped = false,
    reverse = false,
    splineRails = true,
    degrees = [3, 2],
    curvature = 0.5
} = {}) {
    const [uDegree, vDegree] = degrees
    const points = hyperbola ? [[0, 1, 0], [0, 2, 0], [0.75, 2.25, 0], [0.75, 1.25, 0]] :
        [[0, 0, 0], [4, 0, 0], [4, 2, 4 * curvature], [0, 2, 4 * curvature]]
    const entities = []
    for (const [index, point] of points.entries()) {
        entities.push(`#${10 + index}=CARTESIAN_POINT('',(${point.join(',')}));`, `#${20 + index}=VERTEX_POINT('',#${10 + index});`)
    }

    const supportDegrees = swapped ? [vDegree, uDegree] : [uDegree, vDegree]
    const rows = []
    for (let row = 0; row <= supportDegrees[0]; row += 1) {
        const poles = []
        for (let col = 0; col <= supportDegrees[1]; col += 1) {
            const [u, v] = swapped ? [col, row] : [row, col]
            // A quadratic polynomial's Bernstein ordinate is j*(j-1)/(n*(n-1)).
            const point = hyperbola ? [0.75 * u / uDegree, 1 + 1.25 * v / vDegree, 0] :
                [4 * u / uDegree, 2 * v / vDegree, 4 * curvature * v * (v - 1) / (vDegree * (vDegree - 1))]
            const id = 100 + row * (supportDegrees[1] + 1) + col
            entities.push(`#${id}=CARTESIAN_POINT('',(${point.join(',')}));`)
            poles.push(`#${id}`)
        }
        rows.push(`(${poles.join(',')})`)
    }
    const [nu, nv] = supportDegrees.map((degree) => degree + 1)
    entities.push(`#72=B_SPLINE_SURFACE_WITH_KNOTS('',${supportDegrees.join(',')},(${rows.join(',')}),.UNSPECIFIED.,.F.,.F.,.F.,` +
        `(${nu},${nu}),(${nv},${nv}),(0.,1.),(0.,1.),.UNSPECIFIED.);`)
    if (hyperbola) {
        // t=0 and t=log(2) give the exact endpoint pairs (cosh(t), sinh(t))=(1,0), (1.25,0.75).
        entities.push(
            "#15=CARTESIAN_POINT('',(0.,1.,0.));", "#16=CARTESIAN_POINT('',(0.,0.,0.));",
            "#17=DIRECTION('',(0.,0.,-1.));", "#18=DIRECTION('',(0.,1.,0.));",
            "#37=AXIS2_PLACEMENT_3D('',#15,#17,#18);", "#38=AXIS2_PLACEMENT_3D('',#16,#17,#18);",
            "#39=HYPERBOLA('',#37,1.,1.);", "#40=HYPERBOLA('',#38,1.,1.);"
        )
    } else {
        const focal = 1 / (4 * curvature)
        entities.push(
            "#17=DIRECTION('',(-1.,0.,0.));", "#18=DIRECTION('',(0.,0.,1.));",
            "#37=AXIS2_PLACEMENT_3D('',#11,#17,#18);", "#38=AXIS2_PLACEMENT_3D('',#10,#17,#18);",
            `#39=PARABOLA('',#37,${focal});`, `#40=PARABOLA('',#38,${focal});`
        )
    }
    if (splineRails) {
        entities.push("#35=B_SPLINE_CURVE_WITH_KNOTS('',1,(#10,#11),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.);",
            "#36=B_SPLINE_CURVE_WITH_KNOTS('',1,(#12,#13),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.);")
    } else {
        entities.push(
            `#30=DIRECTION('',(${hyperbola ? '0.,1.,0.' : '1.,0.,0.'}));`,
            `#31=DIRECTION('',(${hyperbola ? '0.,-1.,0.' : '-1.,0.,0.'}));`,
            "#33=VECTOR('',#30,1.);", "#34=VECTOR('',#31,1.);", "#35=LINE('',#10,#33);", "#36=LINE('',#12,#34);"
        )
    }
    const edges = [[0, 1, 35], [1, 2, 39], [2, 3, 36], [0, 3, 40]]
    for (const [index, [start, end, curve]] of edges.entries()) {
        entities.push(`#${50 + index}=EDGE_CURVE('',#${20 + start},#${20 + end},#${curve},.T.);`,
            `#${60 + index}=ORIENTED_EDGE('',*,*,#${50 + index},${index === 3 ? '.F.' : '.T.'});`)
    }
    entities.push("#70=EDGE_LOOP('',(#60,#61,#62,#63));", "#71=FACE_OUTER_BOUND('',#70,.T.);",
        `#80=ADVANCED_FACE('',(#71),#72,${reverse ? '.F.' : '.T.'});`)
    return buildStepFaceSubsetFixture(`ISO-10303-21;HEADER;ENDSEC;DATA;\n${entities.join('\n')}\nENDSEC;END-ISO-10303-21;`, 80)
}
