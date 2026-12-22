import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { buildConicalMeridianCurve } from '../../../src/mesh/sampler/cone/meridian-curve.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

for (const frame of [
    { xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
    { xAxis: [0, 1, 0], zAxis: [1, 0, 0] },
    { xAxis: [1, 2, -1], zAxis: [2, -1, 3] }
]) {
    test(`conical meridian conversion retains reference stored poles and cached points: ${JSON.stringify(frame)}`, async () => {
        const reference = await referencePromise
        for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
            for (const semiAngle of [0.31, -0.47]) {
                const inputSurface = {
                    type: 'cone', ...frame, origin: [1.37, -2.19, 0.71].map((value) => value * scale),
                    radius: 2.3 * scale, semiAngle
                }
                // The conversion consumes an already-constructed reference 3D coordinate frame.
                // Frame normalization is covered independently by STEP placement tests.
                const placement = reference.TraceAnalyticSurfaceParameters({ surface: inputSurface, points: [inputSurface.origin] })
                assert.equal(placement.success, true)
                const surface = { ...inputSurface, ...placement.surface }
                for (const u of [0, 0.23, 2 * Math.PI]) {
                    const domain = [-0.7 * scale, 4.1 * scale]
                    const parameters = [domain[0], domain[0] + (domain[1] - domain[0]) * 0.31, domain[1]]
                    const expected = reference.TraceAnalyticSurfaceParameters({
                        surface: inputSurface, points: [inputSurface.origin], iso: { parameter: u, domain }, parameters
                    })
                    assert.equal(expected.success, true)
                    const actual = buildConicalMeridianCurve(surface, u, domain)
                    assert.equal(actual.degree, expected.curve.degree)
                    assert.deepEqual(actual.controlPoints, expected.curve.controlPoints)
                    assert.deepEqual(parameters.map((parameter) => BsplineCurve.evaluatePoint(actual, parameter)), expected.evaluations)
                }
            }
        }
    })
}

test('analytic isoline diagnostic accepts reference singular cone references and rejects invalid domains', async () => {
    const reference = await referencePromise
    const surface = {
        type: 'cone', origin: [1, -2, 3], xAxis: [1, 0, 0], zAxis: [0, 0, 1], radius: 0, semiAngle: -0.47
    }
    const input = { surface, points: [surface.origin], iso: { parameter: 0.23, domain: [-0.7, 4.1] }, parameters: [0, 1] }
    const expected = reference.TraceAnalyticSurfaceParameters(input)
    assert.equal(expected.success, true)
    const placement = reference.TraceAnalyticSurfaceParameters({ surface, points: [surface.origin] })
    const actual = buildConicalMeridianCurve({ ...surface, ...placement.surface }, input.iso.parameter, input.iso.domain)
    assert.deepEqual(actual.controlPoints, expected.curve.controlPoints)
    for (const invalid of [
        { ...input, iso: { ...input.iso, domain: [1, 0] } },
        { ...input, iso: { ...input.iso, parameter: Infinity } },
        { ...input, surface: { ...surface, semiAngle: 0 } },
        { ...input, surface: { ...surface, radius: -1 } }
    ]) assert.equal(reference.TraceAnalyticSurfaceParameters(invalid).success, false)
})
