import { buildPeriodicBsplineCircleBandFixture } from './periodic-bspline-circle-band-fixture.mjs'

/**
 * Splits periodic B-spline rails and optionally attaches shared analytic pcurves.
 * This generated STEP data describes a synthetic surface with independent caps.
 * @param {object} options Fixture construction settings.
 * @param {number[][]} [options.railSplits] Quarter-turn cuts on each rail.
 * @param {number[]} [options.quarterTurns] Start direction of each rail.
 * @param {boolean} [options.reverseFace] Reverse the support occurrence.
 * @param {boolean} [options.uvSwapped] Transpose the support parameters.
 * @param {number} [options.scale] Geometric size.
 * @param {number} [options.parameterOffset] Periodic knot-domain shift.
 * @param {boolean} [options.storedPcurves] Include explicit 2D lines.
 * @param {number} [options.lineShift] Shift the 2D line's parameter origin.
 * @param {number} [options.lineDirection] Direction of the 2D line.
 * @returns {Uint8Array} Synthetic STEP document.
 */
export function buildSplitPeriodicBsplineBandFixture({
    railSplits = [[1], []],
    quarterTurns = [0, 0],
    reverseFace = false,
    uvSwapped = false,
    scale = 1,
    parameterOffset = 0,
    storedPcurves = false,
    lineShift = 0,
    lineDirection = 1
} = {}) {
    let source = new TextDecoder().decode(
        buildPeriodicBsplineCircleBandFixture({
            splineRails: true,
            planarCaps: true,
            reverseFace,
            uvSwapped,
            scale,
            parameterOffset,
            railQuarterTurns: quarterTurns
        })
    )
    const extra = []
    let next = 900
    for (let rail = 0; rail < 2; rail += 1) {
        const vertex = rail ? 13 : 12
        const edge = rail ? 15 : 14
        const oriented = rail ? 17 : 16
        const wire = rail ? 19 : 18
        const curve = rail ? 9 : 8
        const firstPole = rail ? 118 : 100
        const vertices = [vertex]
        for (const cut of railSplits[rail]) {
            const nextVertex = next++
            const pole = firstPole + ((2 * quarterTurns[rail] + 2 * cut) % 8)
            extra.push(`#${nextVertex}=VERTEX_POINT('',#${pole});`)
            vertices.push(nextVertex)
        }
        vertices.push(vertex)
        const orientedEdges = []
        for (let index = 0; index + 1 < vertices.length; index += 1) {
            const edgeId = index ? next++ : edge
            const orientedId = index ? next++ : oriented
            const edgeDefinition = `#${edgeId}=EDGE_CURVE('',#${vertices[index]},#${vertices[index + 1]},#${curve},.T.);`
            const orientedDefinition = `#${orientedId}=ORIENTED_EDGE('',*,*,#${edgeId},.${rail ? 'F' : 'T'}.);`
            if (index) {
                extra.push(edgeDefinition, orientedDefinition)
            } else {
                source = source.replace(new RegExp(`#${edge}=EDGE_CURVE\\([^;]+;`), edgeDefinition)
                source = source.replace(new RegExp(`#${oriented}=ORIENTED_EDGE\\([^;]+;`), orientedDefinition)
            }
            orientedEdges.push(`#${orientedId}`)
        }
        if (rail) orientedEdges.reverse()
        source = source.replace(new RegExp(`#${wire}=EDGE_LOOP\\([^;]+;`), `#${wire}=EDGE_LOOP('',(${orientedEdges.join(',')}));`)
    }
    if (storedPcurves) {
        for (let rail = 0; rail < 2; rail += 1) {
            const id = 1100 + rail * 10
            const periodicOrigin = parameterOffset + (quarterTurns[rail] * Math.PI) / 2 + lineShift
            const origin = uvSwapped ? [periodicOrigin, rail] : [rail, periodicOrigin]
            const direction = uvSwapped ? [lineDirection, 0] : [0, lineDirection]
            extra.push(
                `#${id}=CARTESIAN_POINT('',(${origin.join(',')}));`,
                `#${id + 1}=DIRECTION('',(${direction.join(',')}));`,
                `#${id + 2}=VECTOR('',#${id + 1},1.);`,
                `#${id + 3}=LINE('',#${id},#${id + 2});`,
                `#${id + 4}=(GEOMETRIC_REPRESENTATION_CONTEXT(2)PARAMETRIC_REPRESENTATION_CONTEXT()REPRESENTATION_CONTEXT('',''));`,
                `#${id + 5}=DEFINITIONAL_REPRESENTATION('',(#${id + 3}),#${id + 4});`,
                `#${id + 6}=PCURVE('',#1,#${id + 5});`,
                `#${id + 7}=SURFACE_CURVE('',#${rail ? 9 : 8},(#${id + 6}),.CURVE_3D.);`
            )
            const curve = rail ? 9 : 8
            source = source.replace(new RegExp(`(#\\d+=EDGE_CURVE\\([^;]*,)#${curve}(,\\.T\\.\\);)`, 'g'), `$1#${id + 7}$2`)
            for (let index = 0; index < extra.length; index += 1) {
                if (extra[index].includes('EDGE_CURVE(')) {
                    extra[index] = extra[index].replace(new RegExp(`,#${curve},\\.T\\.\\);`), `,#${id + 7},.T.);`)
                }
            }
        }
    }
    source = source.replace('ENDSEC;\nEND-ISO-10303-21;', `${extra.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`)
    return new TextEncoder().encode(source)
}
