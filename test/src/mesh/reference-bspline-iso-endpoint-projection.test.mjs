import { BsplineIsoProjection } from '../../../src/brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('bounded isocurve projection checks endpoints against the linear tolerance before extending the search', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    for (const scale of [5e-8, 1e-5, 0.03]) {
        const surface = {
            type: 'bspline_surface',
            uDegree: 3,
            vDegree: 3,
            uDomain: [0, 1],
            vDomain: [0, 1],
            uKnotVector: [0, 0, 0, 0, 1, 1, 1, 1],
            vKnotVector: [0, 0, 0, 0, 1, 1, 1, 1],
            controlPoints: Array.from({ length: 4 }, (_, u) =>
                Array.from({ length: 4 }, (_, v) => [(u * scale) / 3, (v * scale) / 3, (u * v * scale) / 30])
            )
        }
        for (const fixedAxis of [0, 1]) {
            const fixedValue = 0.35
            const iso = BsplineIsoProjection.resolveIsoCurvePoles(surface, fixedAxis, fixedValue)
            const curve = {
                type: 'bspline_curve',
                degree: iso.degree,
                controlPoints: iso.poles,
                knotVector: iso.knotVector,
                domain: [0, 1],
                knots: [0, 1],
                multiplicities: [4, 4]
            }
            for (const endpoint of [0, 1]) {
                const point = BsplineCurve.evaluateAdaptorPoint(curve, endpoint).map((value, axis) => value + (axis === 2 ? 4e-8 : 0))
                for (const precision of [1e-10, 1e-8, 3e-7]) {
                    const expected = reference.TraceBSplineCurveProjection({ curve, point, precision })
                    assert.equal(expected.success, true)
                    const actual = BsplineIsoProjection.projectPointToIsoLine(surface, point, fixedAxis, fixedValue, { precision })
                    const variable = actual.uv[fixedAxis === 0 ? 1 : 0]
                    assert.equal(variable, expected.parameter, JSON.stringify({ scale, fixedAxis, endpoint, precision }))
                    assert.equal(Math.sqrt(actual.distance), expected.distance, 'Iso callers must retain the reference returned distance')
                }
            }
        }
    }
})
