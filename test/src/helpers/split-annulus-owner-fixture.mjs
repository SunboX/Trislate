import { buildNarrowPlanarAnnulusFixture } from './narrow-planar-annulus-fixture.mjs'
import { buildParametricAnnulusFixture } from './parametric-annulus-fixture.mjs'

/** Builds an annular wire whose inner circular edge is also owned by a periodic cylinder. */
export function buildSplitAnnulusOwnerFixture({
    radius = 8.3,
    gap = 0.018,
    phase = 0.37,
    rotated = false,
    reverse = false,
    height = 3,
    upperPhase = 0,
    parametric = false
} = {}) {
    const options = { radius, gap, phase, rotated }
    const base = parametric
        ? buildParametricAnnulusFixture({ ...options, uScale: 0.7, vScale: 1.3 })
        : buildNarrowPlanarAnnulusFixture(options)
    const innerRadius = radius - gap
    /** Places one synthetic fixture point in the chosen rigid frame. */
    const point = (coordinates) =>
        (rotated ? [coordinates[2], coordinates[0], coordinates[1]] : coordinates)
            .map((value, axis) => value + [1.7, -2.3, 0.9][axis])
            .join(',')
    const extra = [
        "#400=ADVANCED_FACE('',(#401,#402),#403,.T.);",
        "#401=FACE_BOUND('',#404,.T.);",
        "#402=FACE_BOUND('',#405,.T.);",
        "#404=EDGE_LOOP('',(#406));",
        "#405=EDGE_LOOP('',(#407));",
        `#406=ORIENTED_EDGE('',*,*,#31,.${reverse ? 'T' : 'F'}.);`,
        "#407=ORIENTED_EDGE('',*,*,#408,.T.);",
        `#403=CYLINDRICAL_SURFACE('',#21,${innerRadius});`,
        "#408=EDGE_CURVE('',#409,#409,#410,.T.);",
        "#409=VERTEX_POINT('',#411);",
        `#411=CARTESIAN_POINT('',(${point([innerRadius * Math.cos(upperPhase), innerRadius * Math.sin(upperPhase), height])}));`,
        `#412=CARTESIAN_POINT('',(${point([0, 0, height])}));`,
        "#413=AXIS2_PLACEMENT_3D('',#412,#110,#111);",
        `#410=CIRCLE('',#413,${innerRadius});`
    ].join('\n')
    const oldShell = parametric ? "#11=OPEN_SHELL('',(#12,#112));" : "#11=OPEN_SHELL('',(#12));"
    const newShell = parametric ? "#11=OPEN_SHELL('',(#12,#112,#400));" : "#11=OPEN_SHELL('',(#12,#400));"
    const source = new TextDecoder()
        .decode(base)
        .replace(oldShell, newShell)
        .replace('ENDSEC;\nEND-ISO-10303-21;', `${extra}\nENDSEC;\nEND-ISO-10303-21;`)
    return new TextEncoder().encode(source)
}
