import { buildSplitPeriodicBsplineBandFixture } from './split-periodic-bspline-band-fixture.mjs'

/**
 * Builds a code-owned periodic spline band with rectangular inner wires on its support.
 * The wire corners lie on exact spline isoparametric curves; each meridian is a
 * rational quadratic B-spline and each latitude is an analytic circular arc.
 * @param {{scale?: number, reverseFace?: boolean, uvSwapped?: boolean, holes?: {quarterTurn: number, first: number, last: number, reversed?: boolean}[]}} options Fixture settings.
 * @returns {Uint8Array} Complete synthetic STEP document.
 */
export function buildPeriodicBsplineInnerWiresFixture({
    scale = 1,
    reverseFace = false,
    uvSwapped = false,
    holes = [{ quarterTurn: 1, first: 0.25, last: 0.75 }]
} = {}) {
    let source = new TextDecoder().decode(buildSplitPeriodicBsplineBandFixture({ planarCaps: true, uvSwapped, railSplits: [[1], [2]] }))
    const directions = [[1, 0], [0, 1], [-1, 0], [0, -1]]
    const radius = (parameter) => 2 * (1 - parameter) ** 2 + 5.4 * parameter * (1 - parameter) + 3.1 * parameter ** 2
    const point = (id, coordinates) => `#${id}=CARTESIAN_POINT('',(${coordinates.join(',')}));`
    const entities = []
    const bounds = []
    for (const [index, hole] of holes.entries()) {
        const base = 10000 + index * 1000
        const firstDirection = directions[((hole.quarterTurn % 4) + 4) % 4]
        const lastDirection = directions[(((hole.quarterTurn + 1) % 4) + 4) % 4]
        const lowRadius = radius(hole.first)
        const highRadius = radius(hole.last)
        const lowZ = 3.1 + 2 * hole.first
        const highZ = 3.1 + 2 * hole.last
        const corner = (direction, radial, z) => [1.3 + radial * direction[0], -2.7 + radial * direction[1], z]
        entities.push(
            point(base, corner(firstDirection, lowRadius, lowZ)),
            point(base + 1, corner(lastDirection, lowRadius, lowZ)),
            point(base + 2, corner(lastDirection, highRadius, highZ)),
            point(base + 3, corner(firstDirection, highRadius, highZ))
        )
        for (let cornerIndex = 0; cornerIndex < 4; cornerIndex += 1) {
            entities.push(`#${base + 10 + cornerIndex}=VERTEX_POINT('',#${base + cornerIndex});`)
        }
        entities.push(
            point(base + 20, [1.3, -2.7, lowZ]),
            point(base + 21, [1.3, -2.7, highZ]),
            `#${base + 22}=AXIS2_PLACEMENT_3D('',#${base + 20},#4,#5);`,
            `#${base + 23}=AXIS2_PLACEMENT_3D('',#${base + 21},#4,#5);`,
            `#${base + 24}=CIRCLE('',#${base + 22},${lowRadius});`,
            `#${base + 25}=CIRCLE('',#${base + 23},${highRadius});`
        )
        for (const [axis, direction] of [firstDirection, lastDirection].entries()) {
            for (const [row, radial] of [2, 2.7, 3.1].entries()) {
                entities.push(point(base + 30 + axis * 3 + row, corner(direction, radial, 3.1 + row)))
            }
            entities.push(
                `#${base + 40 + axis}=(BOUNDED_CURVE()B_SPLINE_CURVE(2,(#${base + 30 + axis * 3},#${base + 31 + axis * 3},#${base + 32 + axis * 3}),.UNSPECIFIED.,.F.,.F.)B_SPLINE_CURVE_WITH_KNOTS((3,3),(0.,1.),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE((1.,1.,1.))REPRESENTATION_ITEM(''));`
            )
        }
        entities.push(
            `#${base + 50}=EDGE_CURVE('',#${base + 10},#${base + 11},#${base + 24},.T.);`,
            `#${base + 51}=EDGE_CURVE('',#${base + 11},#${base + 12},#${base + 41},.T.);`,
            `#${base + 52}=EDGE_CURVE('',#${base + 13},#${base + 12},#${base + 25},.T.);`,
            `#${base + 53}=EDGE_CURVE('',#${base + 10},#${base + 13},#${base + 40},.T.);`
        )
        for (let edge = 0; edge < 4; edge += 1) {
            entities.push(`#${base + 60 + edge}=ORIENTED_EDGE('',*,*,#${base + 50 + edge},${edge < 2 ? '.T.' : '.F.'});`)
        }
        entities.push(
            `#${base + 70}=EDGE_LOOP('',(#${base + 60},#${base + 61},#${base + 62},#${base + 63}));`,
            `#${base + 71}=FACE_BOUND('',#${base + 70},${hole.reversed ? '.F.' : '.T.'});`
        )
        bounds.push(`#${base + 71}`)
    }
    source = source
        .replace(/#22=ADVANCED_FACE\('',\(([^)]*)\),#1,\.T\.\);/, `#22=ADVANCED_FACE('',($1${bounds.length ? ',' + bounds.join(',') : ''}),#1,${reverseFace ? '.F.' : '.T.'});`)
        .replace(/ENDSEC;\s*END-ISO-10303-21;/, `${entities.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`)
    if (scale !== 1) {
        source = source
            .replace(/CARTESIAN_POINT\('',\(([-+.\dEe]+),([-+.\dEe]+),([-+.\dEe]+)\)\)/g, (match, x, y, z) =>
                `CARTESIAN_POINT('',(${Number(x) * scale},${Number(y) * scale},${Number(z) * scale}))`
            )
            .replace(/(CIRCLE\('',#\d+,)([-+.\dEe]+)(\))/g, (match, prefix, value, suffix) => `${prefix}${Number(value) * scale}${suffix}`)
    }
    return new TextEncoder().encode(source)
}
