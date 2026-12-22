import { readFileSync } from 'node:fs'
import { buildPeriodicBsplineInnerWiresFixture } from './periodic-bspline-inner-wires-fixture.mjs'

// These pcurves are generated from the code-owned synthetic spline band. They
// describe its quarter-turn inner wire in both surface parameter orientations.
const pcurvesByAxis = JSON.parse(readFileSync(new URL('./periodic-bspline-stored-pcurves.json', import.meta.url), 'utf8'))

/**
 * Attaches explicit line and B-spline pcurves to a synthetic inner wire.
 * @param {{uvSwapped?: boolean, reverseFace?: boolean, reversed?: boolean, linearPolylines?: boolean,
 *   readUncertainty?: number, interiorPoleOffset?: number}} [options] Surface and wire orientations, STEP precision and first circular trim's middle pole offset.
 * @returns {Uint8Array} Synthetic STEP bytes with stored 2D curve representations.
 */
export function buildPeriodicBsplineStoredPcurvesFixture({
    uvSwapped = false, reverseFace = false, reversed = false, linearPolylines = false, readUncertainty, interiorPoleOffset = 0
} = {}) {
    const geometry = buildPeriodicBsplineInnerWiresFixture({
        uvSwapped,
        reverseFace,
        holes: [{ quarterTurn: 1, first: 0.25, last: 0.75, reversed }]
    })
    let source = new TextDecoder().decode(geometry)
    const entities = []
    if (readUncertainty !== undefined) {
        source = source.replace(/(UNCERTAINTY_MEASURE_WITH_UNIT\(LENGTH_MEASURE\()[^)]*/, (_, prefix) =>
            prefix + readUncertainty.toExponential(16).toUpperCase()
        )
    }
    const pcurves = pcurvesByAxis[uvSwapped ? 'swapped-interior' : 'interior']
    for (let index = 0; index < pcurves.length; index += 1) {
        const pcurve = pcurves[index]
        const base = 20000 + index * 100
        let curveId
        if (pcurve.type === 'line' && linearPolylines) {
            const end = pcurve.origin.map((value, axis) => value + pcurve.direction[axis])
            entities.push(
                `#${base}=CARTESIAN_POINT('',(${pcurve.origin.join(',')}));`,
                `#${base + 1}=CARTESIAN_POINT('',(${end.join(',')}));`,
                `#${base + 3}=POLYLINE('',(#${base},#${base + 1}));`
            )
            curveId = base + 3
        } else if (pcurve.type === 'line') {
            entities.push(
                `#${base}=CARTESIAN_POINT('',(${pcurve.origin.join(',')}));`,
                `#${base + 1}=DIRECTION('',(${pcurve.direction.join(',')}));`,
                `#${base + 2}=VECTOR('',#${base + 1},1.);`,
                `#${base + 3}=LINE('',#${base},#${base + 2});`
            )
            curveId = base + 3
        } else {
            const knots = []
            const multiplicities = []
            for (const knot of pcurve.knotVector) {
                if (knots.length && knot === knots.at(-1)) multiplicities[multiplicities.length - 1] += 1
                else {
                    knots.push(knot)
                    multiplicities.push(1)
                }
            }
            for (let pointIndex = 0; pointIndex < pcurve.controlPoints.length; pointIndex += 1) {
                const point = pcurve.controlPoints[pointIndex].slice()
                if (index === 0 && pointIndex === Math.floor(pcurve.controlPoints.length / 2) && interiorPoleOffset !== 0) {
                    point[uvSwapped ? 1 : 0] += interiorPoleOffset
                }
                entities.push(`#${base + pointIndex}=CARTESIAN_POINT('',(${point.join(',')}));`)
            }
            curveId = base + 60
            const points = pcurve.controlPoints.map((point, pointIndex) => `#${base + pointIndex}`).join(',')
            entities.push(
                `#${curveId}=B_SPLINE_CURVE_WITH_KNOTS('',${pcurve.degree},(${points}),.UNSPECIFIED.,.F.,.F.,(${multiplicities.join(',')}),(${knots.join(',')}),.UNSPECIFIED.);`
            )
        }
        const contextId = base + 80
        const representationId = base + 90
        const pcurveId = base + 91
        const surfaceCurveId = base + 92
        const edgeId = 10050 + index
        const edgePattern = new RegExp(`(#${edgeId}=EDGE_CURVE\\('',#\\d+,#\\d+,)#(\\d+)(,\\.T\\.\\);)`)
        const edge = source.match(edgePattern)
        if (!edge) throw new Error('Synthetic inner edge is missing')
        entities.push(
            `#${contextId}=(GEOMETRIC_REPRESENTATION_CONTEXT(2)REPRESENTATION_CONTEXT('',''));`,
            `#${representationId}=DEFINITIONAL_REPRESENTATION('',(#${curveId}),#${contextId});`,
            `#${pcurveId}=PCURVE('',#1,#${representationId});`,
            `#${surfaceCurveId}=SURFACE_CURVE('',#${edge[2]},(#${pcurveId}),.CURVE_3D.);`
        )
        source = source.replace(edgePattern, `$1#${surfaceCurveId}$3`)
    }
    source = source.replace(/ENDSEC;\s*END-ISO-10303-21;/, `${entities.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`)
    return new TextEncoder().encode(source)
}
