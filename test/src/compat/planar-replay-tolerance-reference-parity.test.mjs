import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/** Makes two independently trimmed spline bands with closely spaced crossing edges. */
function createOverlappingBands(phase, firstBandEnd) {
    const degree = 3
    const knots = Array.from({ length: 17 }, (_, index) => index / 8)
    const multiplicities = knots.map((_value, index) => index === 0 || index === knots.length - 1 ? degree + 1 : 1)
    const knotVector = knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
    const curves = [false, true].map((shifted) => ({
        type: 'bspline_curve', degree, knotVector, domain: [0, 2],
        controlPoints: Array.from({ length: 19 }, (_value, index) => {
            const parameter = (knotVector[index + 1] + knotVector[index + 2] + knotVector[index + 3]) / 3
            return [
                parameter + 0.013 * Math.sin(index * 0.4 + phase),
                0.3 * Math.sin(index * 0.71 + phase) + (shifted ? 1e-5 * Math.cos(index * 0.53 + phase) : 0),
                0
            ]
        })
    }))
    const ranges = [[0.05, firstBandEnd], [0.1, 1.9]]
    const ends = curves.map((curve, index) =>
        ranges[index].map((parameter) => BsplineCurve.evaluateAdaptorPoint(curve, parameter, curve.domain))
    )
    const points = ends.flatMap(([first, last], index) => [
        first, last,
        last.map((value, axis) => value + (axis === 1 ? index === 0 ? -0.5 : 0.5 : 0)),
        first.map((value, axis) => value + (axis === 1 ? index === 0 ? -0.5 : 0.5 : 0))
    ])
    const angle = 1.23
    /** Applies a common rigid plane placement to vertices and spline poles. */
    const transform = ([x, y, z]) => [x * Math.cos(angle) - y * Math.sin(angle) + 3.7, x * Math.sin(angle) + y * Math.cos(angle) - 2.1, z]
    const edgeCurves = Object.fromEntries(curves.map((curve, index) => [index * 4, {
        type: 'bspline', degree, knots, multiplicities, poles: curve.controlPoints.map(transform)
    }]))
    return createPlanarWireFixture(points.map(transform), [[0, 1, 2, 3], [4, 5, 6, 7]], { edgeCurves }).bytes
}

for (const [phase, end] of [[3 * 0.31, 1.7 + 0.1], [6 * 0.31, 1.7]]) {
    test(`planar Watson replay retains reference scaled tolerance for spline phase ${phase}`, async () => {
        const reference = await referencePromise
        const input = createOverlappingBands(phase, end)
        const parameters = { linearUnit: 'inch' }
        const expected = reference.ReadStepFile(input, parameters)
        assert.equal(expected.success, true)
        assert.deepStrictEqual(await ReadStepFile(input, parameters), expected)
    })
}
