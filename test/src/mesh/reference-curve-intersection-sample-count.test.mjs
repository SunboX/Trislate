import { startsWithEvent } from '../helpers/diagnostic-output.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import path from 'node:path'
import { prepareCurveIntersectionPolygons } from '../../../src/brep/intersections/curve-intersection-polygons.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)

/** Builds a straight, cubic B-spline with uniformly spaced interior knots. */
function makeCurve(knotCount, offset) {
    const degree = 3
    const knots = Array.from({ length: knotCount }, (_, index) => (index * 3) / (knotCount - 1))
    const multiplicities = knots.map((_, index) => (index === 0 || index === knotCount - 1 ? degree + 1 : 1))
    const knotVector = knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
    const controlPoints = Array.from({ length: knotCount + degree - 1 }, (_, index) => [
        (knotVector[index + 1] + knotVector[index + 2] + knotVector[index + 3]) / 3,
        offset,
        0
    ])
    return { type: 'bspline_curve', degree, knots, multiplicities, knotVector, controlPoints, domain: [0, 3] }
}

/** Supplies the full reference 2D adaptor and independent constructor inputs. */
function adapt(curve) {
    return { ...curve, value: (parameter) => BsplineCurve.evaluateAdaptorPoint(curve, parameter, curve.domain).slice(0, 2) }
}

/** Converts the generated three-dimensional descriptor into reference 2D poles. */
function referenceDescriptor(curve) {
    return {
        degree: curve.degree,
        knots: curve.knots,
        multiplicities: curve.multiplicities,
        controlPoints: curve.controlPoints.map((point) => point.slice(0, 2))
    }
}

test('trim-scaled spline polygon sampling matches reference integer multiplication order', async () => {
    const records = []
    const reference = await referenceFactory({
        print: (line) => {
            if (startsWithEvent(line, 'CURVE_POLYGON_INTERFERENCE|')) records.push(JSON.parse(line.split('|')[1]))
        },
        printErr: () => {}
    })
    for (const knotCount of [25, 28, 31]) {
        const first = makeCurve(knotCount, 0), second = makeCurve(knotCount, 1)
        for (const end of [1, 2]) {
            const range = [0, end]
            records.length = 0
            const result = reference.TracePlanarCurveIntersection({
                firstCurve: referenceDescriptor(first), secondCurve: referenceDescriptor(second),
                firstRange: range, secondRange: range, traceHealing: true
            })
            assert.equal(result.success, true)
            assert.equal(records.length, 1)
            const polygon = prepareCurveIntersectionPolygons(adapt(first), range, adapt(second), range)
            assert.equal(polygon.firstCount, records[0].first.points.length)
            assert.equal(polygon.secondCount, records[0].second.points.length)
            assert.deepEqual(polygon.first.parameters, records[0].first.parameters)
            assert.deepEqual(polygon.second.parameters, records[0].second.parameters)
        }
    }
})
