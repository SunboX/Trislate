import { BsplineCurveProjection } from '../../../src/brep/surfaces/bspline/projection/curve-projection.mjs'
import { BsplineIsoProjection } from '../../../src/brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import { StepEdgeParameters } from '../../../src/brep/transfer/edge-parameter.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'


const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

// Minimal polynomial iso and off-curve target isolated from repo-owned public CAD data.
// The nearly collinear poles make global and local roots retain distinct parameters
// at the same geometric point, exercising curve projection's independent sampled distance.
const poles = [
    [0.01868921067589134, 0.006066102269459696, -0.0024192518171141848],
    [0.019032959641668762, 0.006066102269459696, -0.0024192518171141848],
    [0.019376708607446173, 0.006066102269459696, -0.0024192518171141848],
    [0.019720457573223667, 0.006066102269459696, -0.0024192518171141848]
]
const target = [0.01968503937007874, 0.006069553805774278, -0.0024278215223097113]
const domain = [-0.07539271226236, 1.075392712262]

for (const scale of [1, 3.7, 1 / 25.4]) {
    for (const translation of [
        [0, 0, 0],
        [0.13, -0.27, 0.19]
    ]) {
        test(`reference projection retains its local point independently of sampled distance: ${scale}/${translation}`, async () => {
            const curve = {
                type: 'bspline_curve',
                degree: 3,
                controlPoints: poles.map((pole) => pole.map((value, axis) => value * scale + translation[axis])),
                domain,
                knots: domain,
                multiplicities: [4, 4],
                knotVector: [...new Array(4).fill(domain[0]), ...new Array(4).fill(domain[1])]
            }
            const point = target.map((value, axis) => value * scale + translation[axis])
            const precision = 6.09825e-6 * scale
            const expected = (await referencePromise).TraceBSplineCurveProjection({ curve, point, precision })
            assert.equal(expected.success, true)
            const extremum = expected.extrema
                .filter((entry) => entry.isMinimum)
                .sort((first, last) => first.distanceSquared - last.distanceSquared)[0]
            assert.ok(extremum)
            const actual = BsplineCurveProjection.resolveGeometricCurveProjection(
                curve,
                point,
                {
                    parameter: extremum.parameter,
                    point: extremum.point,
                    residual: 0,
                    distance: extremum.distanceSquared
                },
                expected.extendedBounds,
                precision
            )
            assert.equal(actual.parameter, expected.parameter)
            assert.deepEqual(actual.point, expected.projectedPoint)
            const retained = StepEdgeParameters.projectGeometricBsplineCurve(curve, point, { modelPrecision: precision })
            assert.equal(retained.parameter, expected.parameter)
            assert.deepEqual(retained.point, expected.projectedPoint)
            const surface = {
                type: 'bspline_surface',
                uDegree: 1,
                vDegree: curve.degree,
                uDomain: [0, 1],
                vDomain: domain,
                uKnotVector: [0, 0, 1, 1],
                vKnotVector: curve.knotVector,
                controlPoints: [curve.controlPoints, curve.controlPoints.map((pole) => [pole[0], pole[1] + scale, pole[2]])]
            }
            const iso = BsplineIsoProjection.projectPointToIsoLine(surface, point, 0, 0, { precision })
            assert.equal(iso.uv[1], expected.parameter)
            assert.equal(Math.sqrt(iso.distance), expected.distance, 'Isocurve projection must compare curve projection’s returned distance')
        })
    }
}
