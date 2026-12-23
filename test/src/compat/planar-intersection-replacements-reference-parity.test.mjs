import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/** Builds independent trimmed polynomial wires with either straight or polynomial closing edges. */
function curvedWires({ degree, multiplicity, phase, scale, offset, firstRange, angle, curvedClosures = false, faceOptions = {} }) {
    const knots = [0, 0.13, 0.37, 0.68, 1.1, 1.6, 2]
    const multiplicities = knots.map((unused, index) => (index === 0 || index === knots.length - 1 ? degree + 1 : multiplicity))
    const knotVector = knots.flatMap((value, index) => Array(multiplicities[index]).fill(value))
    const curves = [0, 1].map((second) => ({
        type: 'bspline_curve',
        degree,
        knotVector,
        domain: [0, 2],
        controlPoints: Array.from({ length: knotVector.length - degree - 1 }, (unused, index) => {
            const parameter = knotVector.slice(index + 1, index + degree + 1).reduce((a, b) => a + b, 0) / degree
            return [
                scale * (parameter + 0.013 * Math.sin(index * 0.4 + phase)),
                scale * (0.3 * Math.sin(index * 0.71 + phase) + (second ? offset * Math.cos(index * 0.53 + phase) : 0)),
                0
            ]
        })
    }))
    const ranges = [firstRange, [0.1, 1.9]]
    const ends = curves.map((curve, index) =>
        ranges[index].map((parameter) => BsplineCurve.evaluateAdaptorPoint(curve, parameter, curve.domain))
    )
    const points = ends.flatMap((pair, index) => [
        ...pair,
        pair[1].map((value, axis) => value + (axis === 1 ? (index ? 0.5 : -0.5) * scale : 0)),
        pair[0].map((value, axis) => value + (axis === 1 ? (index ? 0.5 : -0.5) * scale : 0))
    ])
    /** Rotates and translates every pole and vertex by the same rigid placement. */
    const transform = (point) => [
        point[0] * Math.cos(angle) - point[1] * Math.sin(angle) + 3.7,
        point[0] * Math.sin(angle) + point[1] * Math.cos(angle) - 2.1,
        point[2]
    ]
    const edgeCurves = Object.fromEntries(
        curves.map((curve, index) => [
            index * 4,
            { type: 'bspline', degree, knots, multiplicities, poles: curve.controlPoints.map(transform) }
        ])
    )
    const loops = [
        [0, 1, 2, 3],
        [4, 5, 6, 7]
    ]
    if (curvedClosures)
        for (const loop of loops)
            for (let index = 1; index < loop.length; index++) {
                const first = loop[index],
                    last = loop[(index + 1) % loop.length]
                edgeCurves[first] = {
                    type: 'bspline',
                    degree: 1,
                    knots: [0, 1],
                    multiplicities: [2, 2],
                    poles: [transform(points[first]), transform(points[last])]
                }
            }
    return createPlanarWireFixture(points.map(transform), loops, { edgeCurves, ...faceOptions }).bytes
}

/** Compares complete public output, including raw numbers, empty meshes and ordering. */
async function compareReference(input, parameters) {
    const reference = await referencePromise
    const expected = reference.ReadStepFile(input, parameters)
    assert.equal(expected.success, true)
    assert.deepStrictEqual(await ReadStepFile(input, parameters), expected)
    return expected
}

test('intersection replacement preserves reference full-adaptor vertex coordinates across units', async () => {
    for (const angle of [0, 0.37, 1.23])
        for (const parameters of [null, { linearUnit: 'inch' }, { linearUnit: 'foot' }])
            await compareReference(
                curvedWires({ degree: 2, multiplicity: 2, phase: 1.24, scale: 100, offset: 0.001, firstRange: [0.1, 1.7], angle }),
                parameters
            )
})

test('large spline overlap retains reference shared edge replacements and vertex unions', async () => {
    for (const angle of [0, 0.37, 1.23])
        for (const parameters of [null, { linearUnit: 'inch' }, { linearUnit: 'foot' }])
            await compareReference(
                curvedWires({ degree: 5, multiplicity: 1, phase: 19.53, scale: 10, offset: 0.00001, firstRange: [0.05, 1.8], angle }),
                parameters
            )
})

test('self-wire repair defers orientation until reference inter-wire replacements finish', async () => {
    for (const angle of [0, 0.37, 1.23])
        for (const parameters of [null, { linearUnit: 'inch' }, { linearUnit: 'foot' }]) {
            await compareReference(
                curvedWires({ degree: 2, multiplicity: 2, phase: 12 * 0.31, scale: 1, offset: 0.00001, firstRange: [0.05, 1.7], angle }),
                parameters
            )
        }
})

test('checking outer loops first preserves empty faces bounded entirely by polynomial curves', async () => {
    for (const angle of [0, 0.37, 1.23]) {
        const result = await compareReference(
            curvedWires({
                degree: 4,
                multiplicity: 4,
                phase: 9.3,
                scale: 0.01,
                offset: 0.00001,
                firstRange: [0.05, 1.7],
                angle,
                curvedClosures: true
            }),
            null
        )
        assert.equal(result.meshes.length, 1)
        assert.deepStrictEqual(result.meshes[0].attributes.position.array, [])
        assert.deepStrictEqual(result.meshes[0].index.array, [])
    }
})


test('reference multiwire cleanup retains surviving triangle direction before Poly normal computation', async () => {
    for (const angle of [0, 0.37, 1.23]) {
        for (const parameters of [null, { linearUnit: 'inch' }, { linearUnit: 'foot' }]) {
            await compareReference(
                curvedWires({
                    degree: 5,
                    multiplicity: 3,
                    phase: 51 * 0.31,
                    scale: 0.1,
                    offset: 0.00001,
                    firstRange: [0.05, 1.8],
                    angle
                }),
                parameters
            )
        }
    }
})

test('registered UV nodes retain reference identity when physical vertex coordinates coincide', async () => {
    for (const angle of [0, 0.37, 1.23]) {
        for (const linearUnit of ['inch', 'foot']) {
            const result = await compareReference(
                curvedWires({
                    degree: 2,
                    multiplicity: 1,
                    phase: 64 * 0.31,
                    scale: 100,
                    offset: 0.001,
                    firstRange: [0.1, 1.7],
                    angle
                }),
                { linearUnit }
            )
            const coordinates = result.meshes[0].attributes.position.array
            const seen = new Set()
            let duplicate = false
            for (let index = 0; index < coordinates.length; index += 3) {
                const key = coordinates.slice(index, index + 3).join(',')
                if (seen.has(key)) duplicate = true
                seen.add(key)
            }
            assert.equal(duplicate, true)
        }
    }
})

test('degree-one closing pcurves retain reference direct orientation probes across working units', async () => {
    for (const angle of [0, 0.37, 1.23]) {
        for (const parameters of [null, { linearUnit: 'inch' }, { linearUnit: 'foot' }]) {
            await compareReference(
                curvedWires({
                    degree: 2,
                    multiplicity: 1,
                    phase: 0,
                    scale: 0.01,
                    offset: 0.00001,
                    firstRange: [0.05, 1.7],
                    angle,
                    curvedClosures: true
                }),
                parameters
            )
        }
    }
})

test('composed face and bound senses retain reference overlap cuts and published local wire ownership', async () => {
    for (const angle of [0, 0.37, 1.23]) {
        for (const faceOptions of [{}, { faceSameSense: false }, { boundSameSense: false }, { faceSameSense: false, boundSameSense: false }]) {
            for (const parameters of [null, { linearUnit: 'inch' }, { linearUnit: 'foot' }]) {
                await compareReference(
                    curvedWires({
                        degree: 2,
                        multiplicity: 2,
                        phase: 1.24,
                        scale: 100,
                        offset: 0.001,
                        firstRange: [0.1, 1.7],
                        angle,
                        faceOptions
                    }),
                    parameters
                )
            }
        }
    }
})
