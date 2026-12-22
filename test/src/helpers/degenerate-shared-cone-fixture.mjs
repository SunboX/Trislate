import { buildSeparateCircularCylinderFixture } from './separate-circular-cylinder-fixture.mjs'

/** Builds a conical cap whose small circular trim is shared with a planar face. */
export function buildDegenerateSharedConeFixture({ radius = 2.7, height = 5.3, scale = 1, rotated = false, tiny = 0.00003, ...options } = {}) {
    const base = buildSeparateCircularCylinderFixture({ ...options, radius, height, scale, rotated, apexPredecessor: true })
    const z = -height * 0.4 + tiny / (radius / (height * 0.4))
    /** Places one fixture point in the same frame as the cylinder helper. */
    const point = (coordinates) =>
        (rotated ? [coordinates[2], coordinates[0], coordinates[1]] : coordinates)
            .map((value, axis) => value * scale + [1.3, -2.7, 4.1][axis])
            .join(',')
    const extra = [
        "#3000=ORIENTED_EDGE('',*,*,#3001,.T.);",
        "#3001=EDGE_CURVE('',#3002,#3002,#3003,.T.);",
        "#3002=VERTEX_POINT('',#3004);",
        `#3004=CARTESIAN_POINT('',(${point([tiny, 0, z])}));`,
        `#3005=CARTESIAN_POINT('',(${point([0, 0, z])}));`,
        "#3006=AXIS2_PLACEMENT_3D('',#3005,#110,#111);",
        `#3003=CIRCLE('',#3006,${tiny * scale});`,
        "#3007=PLANE('',#3006);",
        "#3008=ADVANCED_FACE('',(#3009),#3007,.T.);",
        "#3009=FACE_BOUND('',#3010,.T.);",
        "#3010=EDGE_LOOP('',(#3011));",
        "#3011=ORIENTED_EDGE('',*,*,#3001,.F.);"
    ].join('\n')
    const source = new TextDecoder()
        .decode(base)
        .replace("#73=VERTEX_LOOP('',#95);", "#73=EDGE_LOOP('',(#3000));")
        .replace("OPEN_SHELL('',(#70,#12))", "OPEN_SHELL('',(#3008,#70,#12))")
        .replace('ENDSEC;\nEND-ISO-10303-21;', `${extra}\nENDSEC;\nEND-ISO-10303-21;`)
    return new TextEncoder().encode(source)
}
