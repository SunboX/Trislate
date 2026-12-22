import { buildStepFaceSubsetFixture } from './step-face-subset-fixture.mjs'

/** Builds an independent rational NURBS band with circular rails and a curved axial profile. */
export function buildPeriodicBsplineCircleBandFixture({
    scale = 1,
    reverseBounds = false,
    permutation = [0, 1, 2],
    splineRails = false,
    railQuarterTurns = [0, 0],
    planarCaps = false,
    uvSwapped = false,
    reverseFace = false,
    parameterOffset = 0
} = {}) {
    const radial = [
        [1, 0],
        [1, 1],
        [0, 1],
        [-1, 1],
        [-1, 0],
        [-1, -1],
        [0, -1],
        [1, -1],
        [1, 0]
    ]
    const weights = radial.map((unused, index) => (index % 2 ? Math.SQRT1_2 : 1))
    const points = []
    const rows = [2, 2.7, 3.1].map(
        (radius, row) =>
            `(${radial
                .map(([x, y], column) => {
                    const id = 100 + row * radial.length + column
                    points.push(`#${id}=CARTESIAN_POINT('',(${radius * scale * x},${radius * scale * y},${(row - 1) * scale}));`)
                    return `#${id}`
                })
                .join(',')})`
    )
    const transposedRows = radial.map((unused, column) => `(${[0, 1, 2].map((row) => `#${100 + row * radial.length + column}`).join(',')})`)
    const poleRows = uvSwapped ? transposedRows : rows
    const weightRows = uvSwapped ? weights.map((weight) => `(${[weight, weight, weight].join(',')})`) : rows.map(() => `(${weights.join(',')})`)
    const knotCounts = uvSwapped ? '(3,2,2,2,3),(3,3)' : '(3,3),(3,2,2,2,3)'
    const periodicKnots = `(${[0, Math.PI / 2, Math.PI, Math.PI * 1.5, Math.PI * 2].map((value) => value + parameterOffset).join(',')})`
    const knotValues = uvSwapped ? `${periodicKnots},(0.,1.)` : `(0.,1.),${periodicKnots}`
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;
#1=(BOUNDED_SURFACE()B_SPLINE_SURFACE(2,2,(${poleRows.join(',')}),.UNSPECIFIED.,${uvSwapped ? '.T.,.F.' : '.F.,.T.'},.F.)B_SPLINE_SURFACE_WITH_KNOTS(${knotCounts},${knotValues},.UNSPECIFIED.)GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_SURFACE((${weightRows.join(',')}))REPRESENTATION_ITEM('')SURFACE());
#2=CARTESIAN_POINT('',(0.,0.,${-scale}));
#3=CARTESIAN_POINT('',(0.,0.,${scale}));
#4=DIRECTION('',(0.,0.,1.));
#5=DIRECTION('',(1.,0.,0.));
#6=AXIS2_PLACEMENT_3D('',#2,#4,#5);
#7=AXIS2_PLACEMENT_3D('',#3,#4,#5);
#8=${splineRails ? rationalRail(0, weights, railQuarterTurns[0]) : `CIRCLE('',#6,${2 * scale})`};
#9=${splineRails ? rationalRail(2, weights, railQuarterTurns[1]) : `CIRCLE('',#7,${3.1 * scale})`};
#10=CARTESIAN_POINT('',(${2 * scale * radial[2 * railQuarterTurns[0]][0]},${2 * scale * radial[2 * railQuarterTurns[0]][1]},${-scale}));
#11=CARTESIAN_POINT('',(${3.1 * scale * radial[2 * railQuarterTurns[1]][0]},${3.1 * scale * radial[2 * railQuarterTurns[1]][1]},${scale}));
#12=VERTEX_POINT('',#10);
#13=VERTEX_POINT('',#11);
#14=EDGE_CURVE('',#12,#12,#8,.T.);
#15=EDGE_CURVE('',#13,#13,#9,.T.);
#16=ORIENTED_EDGE('',*,*,#14,.T.);
#17=ORIENTED_EDGE('',*,*,#15,.F.);
#18=EDGE_LOOP('',(#16));
#19=EDGE_LOOP('',(#17));
#20=FACE_BOUND('',#18,.T.);
#21=FACE_BOUND('',#19,.T.);
#22=ADVANCED_FACE('',(${reverseBounds ? '#20,#21' : '#21,#20'}),#1,${reverseFace ? '.F.' : '.T.'});
#23=PLANE('',#6);
#24=ADVANCED_FACE('',(#20),#23,.F.);
#25=PLANE('',#7);
#26=ADVANCED_FACE('',(#21),#25,.F.);
${points.join('\n')}
ENDSEC;END-ISO-10303-21;`
    return buildStepFaceSubsetFixture(source, planarCaps ? [22, 24, 26] : 22, { translation: [1.3, -2.7, 4.1], permutation })
}

/** Builds an exact rational circle from the independently owned surface boundary poles. */
function rationalRail(row, weights, quarterTurns) {
    const poles = weights.map((unused, index) => `#${100 + row * weights.length + (index + 2 * quarterTurns) % (weights.length - 1)}`).join(',')
    return `(BOUNDED_CURVE()B_SPLINE_CURVE(2,(${poles}),.UNSPECIFIED.,.T.,.F.)B_SPLINE_CURVE_WITH_KNOTS((3,2,2,2,3),(0.,${Math.PI / 2},${Math.PI},${Math.PI * 1.5},${Math.PI * 2}),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE((${weights.join(',')}))REPRESENTATION_ITEM(''))`
}
