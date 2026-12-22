import { CircularCurveParameters } from '../../../src/brep/curves/circular-point-parameter.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'


const referencePromise = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print: () => {},
    printErr: () => {}
})

test('analytic circle extrema retain the same reference signed direction angle as a torus meridian', async () => {
    const referenceBuild = await referencePromise
    const surface = {
        type: 'torus', origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1], majorRadius: 4, minorRadius: 1
    }
    const circle = { origin: [4, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 0, 1], zAxis: [0, -1, 0], radius: 1 }
    const points = Array.from({ length: 80 }, (_, index) => [
        4 + (((index + 1) * 37) % 89 - 44) * 0.027,
        0,
        (((index + 1) * 17) % 89 - 44) * 0.031
    ])
    const expected = referenceBuild.TraceAnalyticSurfaceParameters({ surface, points })
    assert.equal(expected.success, true)
    for (const [index, point] of points.entries()) {
        assert.equal(expected.samples[index].rawUv[0], 0)
        assert.equal(CircularCurveParameters.projectPointParameter(circle, point), expected.samples[index].rawUv[1], `Direction ${index}`)
    }
})

test('shared direction angles preserve reference inverse-trig rounding for arbitrary normalized directions', async () => {
    const { CircularCurveParameters } = await import('../../../src/brep/curves/circular-point-parameter.mjs')
    const { Trigonometry } = await import('../../../src/brep/surfaces/analytic/numeric/trigonometry.mjs')
    const referenceBuild = await referencePromise
    const descriptor = {
        type: 'torus', origin: [-2, 5, 3], xAxis: [2, -1, 1], zAxis: [3, 4, 5], majorRadius: 2.3, minorRadius: 0.7
    }
    const points = Array.from({ length: 80 }, (_, index) => descriptor.origin.map((coordinate, axis) =>
        coordinate + (((index + 1) * [37, 17, 29][axis]) % 89 - 44) * [0.071, 0.053, 0.031][axis]
    ))
    const expected = referenceBuild.TraceAnalyticSurfaceParameters({ surface: descriptor, points })
    assert.equal(expected.success, true)
    /** Constructs unit directions from the reference local point and U coordinate. */
    const normalize = (vector) => {
        const magnitude = Math.sqrt(vector[0] * vector[0] + vector[1] * vector[1] + vector[2] * vector[2])
        return vector.map((value) => value / magnitude)
    }
    for (const [index, sample] of expected.samples.entries()) {
        const cosine = Trigonometry.cos(sample.rawUv[0])
        const sine = Trigonometry.sin(sample.rawUv[0])
        const first = normalize([cosine, sine, 0])
        const second = normalize([
            sample.localPoint[0] - descriptor.majorRadius * cosine,
            sample.localPoint[1] - descriptor.majorRadius * sine,
            sample.localPoint[2]
        ])
        const reference = normalize([first[1], -first[0], 0])
        let actual = CircularCurveParameters.directionAngleWithReference(first, second, reference)
        if (actual < -Number.EPSILON) actual += Math.PI * 2
        if (actual < 0) actual = 0
        assert.equal(actual, sample.rawUv[1], `Reference direction angle ${index}`)
    }
})
