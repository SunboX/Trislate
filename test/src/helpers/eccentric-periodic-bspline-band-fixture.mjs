import { buildPeriodicBsplineCircleBandFixture } from './periodic-bspline-circle-band-fixture.mjs'

/**
 * Builds a closed periodic surface with two independently parameterized circular trims.
 *
 * The radii, offset and orientation are geometric inputs; the generated STEP data is
 * deliberately synthetic and shares no geometry or identifiers with external models.
 * @param {{radius?: number, gap: number, offset?: number, angle?: number, center?: number[], quarterTurns?: number[], reverseFace?: boolean}} options Geometry.
 * @returns {Uint8Array} STEP bytes.
 */
export function buildEccentricPeriodicBsplineBandFixture({
    radius = 2,
    gap,
    offset = 0.006,
    angle = 0,
    center = [1.3, -2.7, 4.1],
    quarterTurns = [1, 3],
    reverseFace = false
}) {
    const radial = [
        [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]
    ].map(([x, y]) => [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle)])
    let text = new TextDecoder().decode(
        buildPeriodicBsplineCircleBandFixture({ splineRails: true, planarCaps: true, railQuarterTurns: quarterTurns, reverseFace })
    )

    /** Replaces a Cartesian point owned by the generated base fixture. */
    function replacePoint(id, point) {
        text = text.replace(new RegExp(`#${id}=CARTESIAN_POINT\\([^;]+;`), `#${id}=CARTESIAN_POINT('',(${point.join(',')}));`)
    }

    replacePoint(3, [center[0], center[1], center[2] - 1])
    for (let row = 0; row < 3; row += 1) {
        for (let index = 0; index < 9; index += 1) {
            const rowRadius = [radius * 1.1, radius, radius * 0.9][row]
            replacePoint(100 + row * 9 + index, [
                center[0] + rowRadius * radial[index][0],
                center[1] + rowRadius * radial[index][1],
                center[2] - 1
            ])
        }
    }
    const points = []
    for (const [curve, firstPoint, railRadius, quarter, vertex] of [
        [8, 500, radius, quarterTurns[0], 10],
        [9, 520, radius - gap, quarterTurns[1], 11]
    ]) {
        const poles = []
        for (let index = 0; index < 9; index += 1) {
            const [x, y] = radial[(index + 2 * quarter) % 8]
            const point = [center[0] + offset * Math.cos(angle) + railRadius * x, center[1] + offset * Math.sin(angle) + railRadius * y, center[2] - 1]
            points.push(`#${firstPoint + index}=CARTESIAN_POINT('',(${point.join(',')}));`)
            poles.push(`#${firstPoint + index}`)
            if (index === 0) replacePoint(vertex, point)
        }
        text = text.replace(new RegExp(`(#${curve}=\\(BOUNDED_CURVE\\(\\)B_SPLINE_CURVE\\(2,\\()[^)]*`), `$1${poles.join(',')}`)
    }
    text = text.replace('ENDSEC;\nEND-ISO-10303-21;', `${points.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`)
    return new TextEncoder().encode(text)
}
