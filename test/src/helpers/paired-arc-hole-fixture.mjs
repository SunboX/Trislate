import { buildNarrowPlanarAnnulusFixture } from './narrow-planar-annulus-fixture.mjs'

/** Builds a planar circular hole from two arcs with a configurable boundary clearance. */
export function buildPairedArcHoleFixture({ outer = 5, inner = 2, clearance = 0, rotated = false, phase = 0 } = {}) {
    let source = new TextDecoder().decode(buildNarrowPlanarAnnulusFixture({ radius: outer, gap: outer - inner, phase, rotated }))
    const center = outer - inner - clearance
    /** Places one fixture point in the annulus helper's world frame. */
    const point = (coordinates) =>
        (rotated ? [coordinates[2], coordinates[0], coordinates[1]] : coordinates)
            .map((value, axis) => value + [1.7, -2.3, 0.9][axis])
            .join(',')
    const first = point([center + inner * Math.cos(phase), inner * Math.sin(phase), 0])
    const last = point([center - inner * Math.cos(phase), -inner * Math.sin(phase), 0])
    source = source
        .replace(`#24=CIRCLE('',#21,${inner});`, `#24=CIRCLE('',#121,${inner});`)
        .replace("#16=EDGE_LOOP('',(#18));", "#16=EDGE_LOOP('',(#132,#18));")
        .replace("#31=EDGE_CURVE('',#34,#34,#24,.T.);", "#31=EDGE_CURVE('',#34,#130,#24,.T.);")
        .replace(/^#104=CARTESIAN_POINT\([^\n]+/m, `#104=CARTESIAN_POINT('',(${first}));`)
    const extra = [
        `#120=CARTESIAN_POINT('',(${point([center, 0, 0])}));`,
        "#121=AXIS2_PLACEMENT_3D('',#120,#110,#111);",
        `#129=CARTESIAN_POINT('',(${last}));`,
        "#130=VERTEX_POINT('',#129);",
        "#131=EDGE_CURVE('',#130,#34,#24,.T.);",
        "#132=ORIENTED_EDGE('',*,*,#131,.F.);"
    ].join('\n')
    return new TextEncoder().encode(source.replace('ENDSEC;\nEND-ISO-10303-21;', `${extra}\nENDSEC;\nEND-ISO-10303-21;`))
}
