import { PlanarCurveIntersections } from '../../../src/brep/intersections/curve-intersections.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

/** Supplies the same full-basis 2D curve adaptor evaluation used by the reference intersector. */
function adaptCurve(curve) {
    const domain = [curve.knotVector[curve.degree], curve.knotVector[curve.knotVector.length - curve.degree - 1]]
    return {
        ...curve,
        value: (parameter) => BsplineCurve.evaluateAdaptorPoint(curve, parameter, domain).slice(0, 2),
        derivatives: (parameter) => {
            const [point, d1, d2] = BsplineCurve.evaluateDerivatives(curve, parameter, 2, {
                clampParameter: false,
                adaptorBounds: domain
            })
            return { point: point.slice(0, 2), d1: d1.slice(0, 2), d2: d2.slice(0, 2) }
        }
    }
}

test('near-tangent general pcurves retain the reference exact-intersection root', async () => {
    // Synthetic pcurves and intervals recorded from a generated periodic-surface
    // fixture. Polyline intersection and intersection point refinement
    // produced this result in the reference shape-healing trace.
    const data = JSON.parse(await readFile(new URL('./reference-planar-intersection-synthetic.json', import.meta.url), 'utf8'))
    const actual = PlanarCurveIntersections.intersect(adaptCurve(data.firstCurve), data.firstRange, adaptCurve(data.secondCurve), data.secondRange)
    assert.deepEqual(actual, { points: [[0.22967318256462121, 3.3712884441684792, 0, 0]], segments: [] })
})
