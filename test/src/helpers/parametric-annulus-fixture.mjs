import { buildNarrowPlanarAnnulusFixture } from './narrow-planar-annulus-fixture.mjs'
/** Builds a code-owned annular B-spline support sharing its outer circular edge with a plane. */
export function buildParametricAnnulusFixture({ radius, gap, phase, rotated, uScale = 1, vScale = 1, faceSameSense = true }) {
    const extent = 2 * radius,
        rotate = (p) => (rotated ? [p[2], p[0], p[1]] : p),
        xyz = (p) =>
            rotate(p)
                .map((v, a) => v + [1.7, -2.3, 0.9][a])
                .join(','),
        points = [
            [-extent, -extent, 0],
            [-extent, extent, 0],
            [extent, -extent, 0],
            [extent, extent, 0]
        ]
    let step = new TextDecoder().decode(buildNarrowPlanarAnnulusFixture({ radius, gap, phase, rotated }))
    step = step.replace("#11=OPEN_SHELL('',(#12));", "#11=OPEN_SHELL('',(#12,#112));")
    step = step.replace(
        "#20=PLANE('',#21);",
        `#20=B_SPLINE_SURFACE_WITH_KNOTS('',1,1,((#201,#202),(#203,#204)),.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(${-extent * uScale},${extent * uScale}),(${-extent * vScale},${extent * vScale}),.UNSPECIFIED.);`
    )
    if (!faceSameSense) step = step.replace("#12=ADVANCED_FACE('',(#13,#14),#20,.T.);", "#12=ADVANCED_FACE('',(#13,#14),#20,.F.);")
    const extra = [
        ...points.map((p, i) => `#${201 + i}=CARTESIAN_POINT('',(${xyz(p)}));`),
        "#112=ADVANCED_FACE('',(#113),#120,.T.);",
        "#113=FACE_BOUND('',#15,.T.);",
        "#120=PLANE('',#21);"
    ]
    return new TextEncoder().encode(step.replace('ENDSEC;\nEND-ISO-10303-21;', extra.join('\n') + '\nENDSEC;\nEND-ISO-10303-21;'))
}
