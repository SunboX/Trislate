import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_MODULE)
const degree = 3
const knots = Array.from({ length: 17 }, (_, index) => index / 8)
const multiplicities = knots.map((_, index) => (index === 0 || index === knots.length - 1 ? degree + 1 : 1))
const knotVector = knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))

/** Creates two related but independent smooth curves with several potential crossings. */
function buildCurve(index, variant) {
    const phase = variant * 0.31
    const shift = [0.00001, 0.001, 0.02][variant % 3]
    return {
        type: 'bspline_curve',
        degree,
        knotVector,
        domain: [0, 2],
        controlPoints: Array.from({ length: 19 }, (_, pole) => {
            const t = (knotVector[pole + 1] + knotVector[pole + 2] + knotVector[pole + 3]) / 3
            return [
                t + 0.013 * Math.sin(pole * 0.4 + phase),
                0.3 * Math.sin(pole * 0.71 + phase) + (index ? shift * Math.cos(pole * 0.53 + phase) : 0),
                0
            ]
        })
    }
}

/** Forms two closed wires using independently trimmed portions of the generated curves. */
function buildFixture(variant, angle = null) {
    const curves = [buildCurve(0, variant), buildCurve(1, variant)]
    const ranges = [
        [0.05 + (variant % 3) * 0.05, 1.7 + (variant % 2) * 0.1],
        [0.1, 1.9]
    ]
    const ends = curves.map((curve, index) =>
        ranges[index].map((parameter) => BsplineCurve.evaluateAdaptorPoint(curve, parameter, curve.domain))
    )
    const offset = (point, amount) => point.map((value, axis) => value + (axis === 1 ? amount : 0))
    const points = [
        ...ends[0], offset(ends[0][1], -0.5), offset(ends[0][0], -0.5),
        ...ends[1], offset(ends[1][1], 0.5), offset(ends[1][0], 0.5)
    ]
    const transform = angle === null
        ? (point) => point
        : (point) => [
              point[0] * Math.cos(angle) - point[1] * Math.sin(angle) + 3.7,
              point[0] * Math.sin(angle) + point[1] * Math.cos(angle) - 2.1,
              point[2]
          ]
    const edgeCurves = Object.fromEntries(
        curves.map((curve, index) => [index * 4, { type: 'bspline', degree, knots, multiplicities, poles: curve.controlPoints.map(transform) }])
    )
    return createPlanarWireFixture(points.map(transform), [[0, 1, 2, 3], [4, 5, 6, 7]], { edgeCurves }).bytes
}

test('planar curved-wire crossings retain reference physical edges and complete raw mesh', async () => {
    const reference = await referenceFactory({ print() {}, printErr() {} })
    const cases = [
        [1, null], [2, { linearUnit: 'inch' }], [3, null], [5, { linearUnit: 'inch' }], [7, null], [9, null], [11, null]
    ]
    for (const [variant, parameters] of cases) {
        const input = buildFixture(variant)
        const expected = reference.ReadStepFile(input, parameters)
        const actual = await ReadStepFile(input, parameters)
        assert.equal(expected.success, true)
        assert.deepStrictEqual(actual, expected, `generated phase ${variant}, parameters ${JSON.stringify(parameters)}`)
    }
})

test('rotated crossing wires retain the reference split topology and full mesh', async () => {
    const reference = await referenceFactory({ print() {}, printErr() {} })
    const input = buildFixture(1, 0.37)
    const expected = reference.ReadStepFile(input, null)
    const actual = await ReadStepFile(input, null)
    assert.equal(expected.success, true)
    assert.deepStrictEqual(actual, expected)
})
