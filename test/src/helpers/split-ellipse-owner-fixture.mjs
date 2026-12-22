import { buildSplitAnnulusOwnerFixture } from './split-annulus-owner-fixture.mjs'

/** Builds synthetic elliptical annulus and extrusion faces sharing one periodic edge. */
export function buildSplitEllipseOwnerFixture({
    radius = 8.3,
    gap = 0.018,
    phase = 0.37,
    rotated = false,
    reverse = false,
    height = 3,
    upperPhase = 0,
    ratio = 0.6,
    reverseCurve = false,
    reverseFace = false
} = {}) {
    const original = new TextDecoder().decode(buildSplitAnnulusOwnerFixture({ radius, gap, phase, rotated, reverse, height, upperPhase }))
    const inner = radius - gap
    /** Places a synthetic point in the same rigid frame as the circular fixture. */
    const place = (value) =>
        (rotated ? [value[2], value[0], value[1]] : value).map((coordinate, axis) => coordinate + [1.7, -2.3, 0.9][axis]).join(',')
    const source = original
        .replace(`#22=CIRCLE('',#21,${radius});`, `#22=ELLIPSE('',#21,${radius},${radius * ratio});`)
        .replace(`#24=CIRCLE('',#21,${inner});`, `#24=ELLIPSE('',#21,${inner},${inner * ratio});`)
        .replace(`#410=CIRCLE('',#413,${inner});`, `#410=ELLIPSE('',#413,${inner},${inner * ratio});`)
        .replace(`#403=CYLINDRICAL_SURFACE('',#21,${inner});`, "#403=SURFACE_OF_LINEAR_EXTRUSION('',#24,#414);")
        .replace(
            /^#104=CARTESIAN_POINT\([^\n]+/m,
            `#104=CARTESIAN_POINT('',(${place([inner * Math.cos(phase), inner * ratio * Math.sin(phase), 0])}));`
        )
        .replace(
            /^#411=CARTESIAN_POINT\([^\n]+/m,
            `#411=CARTESIAN_POINT('',(${place([inner * Math.cos(upperPhase), inner * ratio * Math.sin(upperPhase), height])}));`
        )
        .replace('ENDSEC;\nEND-ISO-10303-21;', "#414=VECTOR('',#110,1.);\nENDSEC;\nEND-ISO-10303-21;")
    const oriented = source
        .replace("#31=EDGE_CURVE('',#34,#34,#24,.T.);", `#31=EDGE_CURVE('',#34,#34,#24,.${reverseCurve ? 'F' : 'T'}.);`)
        .replace("#400=ADVANCED_FACE('',(#401,#402),#403,.T.);", `#400=ADVANCED_FACE('',(#401,#402),#403,.${reverseFace ? 'F' : 'T'}.);`)
    return new TextEncoder().encode(oriented)
}
