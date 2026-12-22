import { PlanarCurveIntersections } from '../../../src/brep/intersections/curve-intersections.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

/** Converts code-owned synthetic pcurves into ordered two-dimensional adaptors. */
function adapt(descriptor) {
    const curve = {
        type: 'bspline_curve',
        degree: descriptor.degree,
        knotVector: descriptor.knots.flatMap((value, index) => Array(descriptor.multiplicities[index]).fill(value)),
        domain: [0, 1],
        controlPoints: descriptor.controlPoints.map(([x, y]) => [x, y, 0]),
        ...(descriptor.weights ? { weights: descriptor.weights } : {})
    }
    return {
        ...curve,
        value: (parameter) => BsplineCurve.evaluateAdaptorPoint(curve, parameter, curve.domain).slice(0, 2),
        derivatives: (parameter) => {
            const [point, d1, d2] = BsplineCurve.evaluateDerivatives(curve, parameter, 2, {
                clampParameter: false,
                adaptorBounds: curve.domain
            })
            return { point: point.slice(0, 2), d1: d1.slice(0, 2), d2: d2.slice(0, 2) }
        }
    }
}

const cases = JSON.parse(await readFile(new URL('./reference-planar-intersection-extended-synthetic.json', import.meta.url), 'utf8'))
for (const entry of cases) {
    test(`reference intersection parity for ${entry.name}`, () => {
        assert.deepEqual(
            PlanarCurveIntersections.intersect(adapt(entry.firstCurve), entry.firstRange, adapt(entry.secondCurve), entry.secondRange, {
                tolerance: entry.tolerance
            }),
            entry.expected
        )
    })
}
