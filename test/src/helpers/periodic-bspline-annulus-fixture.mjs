import { buildParametricAnnulusFixture } from './parametric-annulus-fixture.mjs'

/**
 * Builds a narrow, shared annulus whose rational closed trims have independent seam positions.
 * @param {{radius: number, gap: number, phase: number, rotated: boolean, seamQuarterTurns: number}} options Geometric variation.
 * @returns {Uint8Array} Code-owned STEP fixture.
 */
export function buildPeriodicBsplineAnnulusFixture({ radius, gap, phase, rotated, seamQuarterTurns }) {
    const radial = [
        [1, 0],
        [1, 1],
        [0, 1],
        [-1, 1],
        [-1, 0],
        [-1, -1],
        [0, -1],
        [1, -1]
    ]
    const weights = Array.from({ length: 9 }, (_, index) => (index % 2 ? Math.SQRT1_2 : 1))
    let step = new TextDecoder().decode(buildParametricAnnulusFixture({ radius, gap, phase, rotated }))
    const points = []
    for (const [curveId, curveRadius, pointId] of [
        [22, radius, 300],
        [24, radius - gap, 320]
    ]) {
        for (let index = 0; index < 9; index += 1) {
            const [x, y] = radial[(index + 2 * seamQuarterTurns) % radial.length]
            const point = rotated ? [0, curveRadius * x, curveRadius * y] : [curveRadius * x, curveRadius * y, 0]
            points.push(
                `#${pointId + index}=CARTESIAN_POINT('',(${point.map((value, axis) => value + [1.7, -2.3, 0.9][axis]).join(',')}));`
            )
        }
        const poles = Array.from({ length: 9 }, (_, index) => `#${pointId + index}`).join(',')
        const knots = [0, Math.PI / 2, Math.PI, 1.5 * Math.PI, 2 * Math.PI].join(',')
        const spline = `#${curveId}=(BOUNDED_CURVE()B_SPLINE_CURVE(2,(${poles}),.UNSPECIFIED.,.T.,.F.)B_SPLINE_CURVE_WITH_KNOTS((3,2,2,2,3),(${knots}),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE((${weights.join(',')}))REPRESENTATION_ITEM(''));`
        step = step.replace(new RegExp(`#${curveId}=CIRCLE\\([^;]+;`), spline)
    }
    return new TextEncoder().encode(step.replace('ENDSEC;\nEND-ISO-10303-21;', `${points.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`))
}
