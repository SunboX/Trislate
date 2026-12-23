import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/** Builds two nearby polynomial supports with independently trimmed four-edge wires. */
function createCurvedPair(variant, angle) {
    const degree = 3
    const knots = Array.from({ length: 17 }, (_, index) => index / 8)
    const multiplicities = knots.map((unused, index) => (index === 0 || index === knots.length - 1 ? degree + 1 : 1))
    const knotVector = knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
    const phase = variant * 0.31
    const shift = [0.00001, 0.001, 0.02][variant % 3]
    const curves = [0, 1].map((second) => ({
        type: 'bspline_curve',
        degree,
        knotVector,
        domain: [0, 2],
        controlPoints: Array.from({ length: 19 }, (unused, index) => {
            const parameter = (knotVector[index + 1] + knotVector[index + 2] + knotVector[index + 3]) / 3
            return [
                parameter + 0.013 * Math.sin(index * 0.4 + phase),
                0.3 * Math.sin(index * 0.71 + phase) + (second ? shift * Math.cos(index * 0.53 + phase) : 0),
                0
            ]
        })
    }))
    const ranges = [
        [0.05 + (variant % 3) * 0.05, 1.7 + (variant % 2) * 0.1],
        [0.1, 1.9]
    ]
    const ends = curves.map((curve, index) =>
        ranges[index].map((parameter) => BsplineCurve.evaluateAdaptorPoint(curve, parameter, curve.domain))
    )
    const points = ends.flatMap((pair, index) => [
        ...pair,
        pair[1].map((value, axis) => value + (axis === 1 ? (index ? 0.5 : -0.5) : 0)),
        pair[0].map((value, axis) => value + (axis === 1 ? (index ? 0.5 : -0.5) : 0))
    ])
    /** Applies the same rigid transform to vertices and polynomial poles. */
    const transform = (point) => [
        point[0] * Math.cos(angle) - point[1] * Math.sin(angle) + 3.7,
        point[0] * Math.sin(angle) + point[1] * Math.cos(angle) - 2.1,
        point[2]
    ]
    const edgeCurves = Object.fromEntries(
        curves.map((curve, index) => [
            index * 4,
            {
                type: 'bspline',
                degree,
                knots,
                multiplicities,
                poles: curve.controlPoints.map(transform)
            }
        ])
    )
    return createPlanarWireFixture(
        points.map(transform),
        [
            [0, 1, 2, 3],
            [4, 5, 6, 7]
        ],
        { edgeCurves }
    ).bytes
}

for (const variant of [0, 4, 8, 15, 17, 19]) {
    test(`curved wire classification and transferred split ranges match reference for variation ${variant}`, async () => {
        const reference = await referencePromise
        for (const angle of [0, 0.37, 1.23])
            for (const parameters of [null, { linearUnit: 'inch' }]) {
                const input = createCurvedPair(variant, angle)
                const expected = reference.ReadStepFile(input, parameters)
                assert.equal(expected.success, true)
                assert.deepStrictEqual(await ReadStepFile(input, parameters), expected, JSON.stringify({ variant, angle, parameters }))
            }
    })
}
