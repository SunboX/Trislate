import test from 'node:test'
import assert from 'node:assert/strict'

import { StraightPcurve } from '../../../src/mesh/sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-point.mjs'

/**
 * Fits a straight pcurve using separate temporary coordinates as a comparison baseline.
 * @param {number[]} firstUv First projected endpoint in source UV units.
 * @param {number[]} lastUv Last projected endpoint in source UV units.
 * @param {number} firstParameter First curve parameter.
 * @param {number} lastParameter Last curve parameter.
 * @param {number[]} [uvScale=[1, 1]] Reference units per source UV unit.
 * @returns {object} Line or degree-one spline descriptor.
 */
function referenceBuild(firstUv, lastUv, firstParameter, lastParameter, uvScale = [1, 1]) {
    const first = WorkingUv.read(firstUv, uvScale) ?? firstUv.map((value, axis) => value * uvScale[axis])
    const last = WorkingUv.read(lastUv, uvScale) ?? lastUv.map((value, axis) => value * uvScale[axis])
    const delta = [last[0] - first[0], last[1] - first[1]]
    const length = Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1])
    if (length > 0 && Math.abs(length - (lastParameter - firstParameter)) <= 1e-9) {
        const direction = delta.map((value) => value / length)
        const origin = first.map((value, axis) => (value - firstParameter * direction[axis]) / uvScale[axis])
        const magnitude = Math.sqrt(direction[0] * direction[0] + direction[1] * direction[1])
        const workingPcurve = {
            type: 'line',
            origin: [...first.map((value, axis) => value - firstParameter * direction[axis]), 0],
            direction: [...direction.map((value) => value / magnitude), 0],
            domain: [firstParameter, lastParameter]
        }
        return {
            type: 'line',
            origin: [...origin, 0],
            direction: [...direction.map((value, axis) => value / magnitude / uvScale[axis]), 0],
            domain: [firstParameter, lastParameter],
            projectionEndpointUvs: [WorkingUv.clone(firstUv), WorkingUv.clone(lastUv)],
            ...(uvScale.some((value) => value !== 1) ? { workingUnitPcurve: workingPcurve, parameterScaleFactor: uvScale.slice() } : {})
        }
    }
    return {
        type: 'bspline_curve',
        degree: 1,
        controlPoints: [firstUv, lastUv].map((uv) => [uv[0], uv[1], 0]),
        knotVector: [firstParameter, firstParameter, lastParameter, lastParameter],
        weights: null,
        domain: [firstParameter, lastParameter],
        projectionEndpointUvs: [WorkingUv.clone(firstUv), WorkingUv.clone(lastUv)],
        ...(uvScale.some((value) => value !== 1)
            ? {
                  workingUnitPcurve: {
                      type: 'bspline_curve',
                      degree: 1,
                      controlPoints: [first, last].map((uv) => [...uv, 0]),
                      knotVector: [firstParameter, firstParameter, lastParameter, lastParameter],
                      weights: null,
                      domain: [firstParameter, lastParameter]
                  },
                  parameterScaleFactor: uvScale.slice()
              }
            : {})
    }
}

/**
 * Compares two descriptors structurally with Object.is on every scalar, including key order,
 * array kinds, holes and the working-UV provenance of every nested array.
 * @param {unknown} actual Current builder output.
 * @param {unknown} expected Reference output.
 * @param {string} [path='$'] Location for failure messages.
 * @returns {void}
 */
function assertSameDescriptor(actual, expected, path = '$') {
    if (!expected || typeof expected !== 'object') {
        assert.ok(Object.is(actual, expected), `${path}: ${String(actual)} !== ${String(expected)}`)
        return
    }
    assert.equal(Object.getPrototypeOf(actual), Object.getPrototypeOf(expected), `${path}: prototype`)
    assert.deepEqual(Reflect.ownKeys(actual), Reflect.ownKeys(expected), `${path}: keys`)
    for (const key of Reflect.ownKeys(expected)) {
        assert.deepEqual(
            { ...Object.getOwnPropertyDescriptor(actual, key), value: undefined },
            { ...Object.getOwnPropertyDescriptor(expected, key), value: undefined },
            `${path}.${String(key)}: flags`
        )
        assertSameDescriptor(actual[key], expected[key], `${path}.${String(key)}`)
    }
    if (Array.isArray(expected) || ArrayBuffer.isView(expected)) {
        for (const scale of [
            [1, 1],
            [2, 0.5],
            [3, 1]
        ]) {
            assert.deepEqual(WorkingUv.read(actual, scale), WorkingUv.read(expected, scale), `${path}: provenance`)
        }
    }
}

/**
 * Runs both builders and compares their results or thrown errors.
 * @param {() => unknown[]} buildArguments Fresh argument factory, so neither run sees the other's arrays.
 * @param {string} label Case description.
 * @returns {void}
 */
function assertEquivalent(buildArguments, label) {
    let expected
    let expectedError = null
    try {
        expected = referenceBuild(...buildArguments())
    } catch (error) {
        expectedError = error
    }
    if (expectedError) {
        assert.throws(
            () => StraightPcurve.buildOrderedPcurve(...buildArguments()),
            { name: expectedError.name, message: expectedError.message },
            label
        )
        return
    }
    assertSameDescriptor(StraightPcurve.buildOrderedPcurve(...buildArguments()), expected, label)
}

const SCALES = [
    undefined,
    [1, 1],
    [1, 2],
    [2.5, 1],
    [0.1, 3],
    [-0, 1],
    [1, 1, 2],
    // eslint-disable-next-line no-sparse-arrays
    [1, , 1],
    [NaN, 1],
    [1, 3]
]
const PAIRS = [
    [
        [0, 0],
        [3, 4]
    ],
    [
        [-0, -0],
        [0, 1]
    ],
    [
        [0.1, 0.2],
        [0.30000000000000004, -0.7]
    ],
    [
        [1e-300, 5e-324],
        [-1e-300, 2]
    ],
    [
        [1, 1],
        [1, 1]
    ],
    [
        [NaN, 0],
        [1, 1]
    ],
    [
        [Infinity, 0],
        [1, -Infinity]
    ],
    [
        [Number.MAX_VALUE, 0],
        [-Number.MAX_VALUE, 0]
    ],
    // Chords whose normalized direction has a magnitude one ULP from 1, so the order of the
    // two final divisions is observable.
    [
        [2.9196101654771076, 2.8714186363232086],
        [2.6215323781124074, 1.3277944419379237]
    ],
    [
        [0.7680648512193273, 2.1438452694759533],
        [1.3944938800102906, 0.2727312473052812]
    ]
]

/**
 * Lists parameter ranges that select the line branch (span equal to the working chord) and the
 * spline branch for one pair and scale, including signed-zero and non-finite ranges.
 * @param {number[]} first First source UV.
 * @param {number[]} last Last source UV.
 * @param {number[]|undefined} scale UV scale argument.
 * @returns {number[][]} Parameter pairs.
 */
function parameterRanges(first, last, scale) {
    const factor = scale ?? [1, 1]
    const du = last[0] * factor[0] - first[0] * factor[0]
    const dv = last[1] * factor[1] - first[1] * factor[1]
    const chord = Math.sqrt(du * du + dv * dv)
    return [
        [0, chord],
        [-0, chord],
        [2, 2 + chord],
        [-1.5, -1.5 + chord + 5e-10],
        [0, 1],
        [-0, -0],
        [1, 0],
        [NaN, 1],
        [0, Infinity]
    ]
}

test('straight pcurve builder matches the reference for plain UV pairs and scales', () => {
    for (const [first, last] of PAIRS) {
        for (const scale of SCALES) {
            for (const [firstParameter, lastParameter] of parameterRanges(first, last, scale)) {
                const args = () =>
                    scale === undefined
                        ? [first.slice(), last.slice(), firstParameter, lastParameter]
                        : [first.slice(), last.slice(), firstParameter, lastParameter, scale.slice()]
                assertEquivalent(args, `${first}|${last}|${firstParameter}|${lastParameter}|${scale}`)
            }
        }
    }
})

test('straight pcurve builder matches the reference for retained working UVs', () => {
    const scale = [2, 0.5]
    const make = () => [WorkingUv.create(0.25, 2, 0.5, 1, 2, 0.5), WorkingUv.create(1.75, 6, 3.5, 3, 2, 0.5)]
    const chord = Math.sqrt(3 * 3 + 2 * 2)
    for (const [firstParameter, lastParameter] of [
        [0, chord],
        [1, 2]
    ]) {
        for (const uvScale of [scale, [2, 0.5000000000000001], [1, 1]]) {
            assertEquivalent(() => [...make(), firstParameter, lastParameter, uvScale.slice()], `retained ${firstParameter} ${uvScale}`)
        }
    }
})

test('straight pcurve builder keeps the reference behavior for non-pair inputs', () => {
    const typedScale = () => new Float64Array([1, 2])
    const arrayLikeScale = () => ({ 0: 1, 1: 1, length: 2 })
    const cases = [
        ['three-entry UV', () => [[0, 0, 7], [3, 4, 8], 0, 5]],
        ['three-entry scaled UV', () => [[0, 0, 7], [3, 4, 8], 0, 1, [1, 2]]],
        // eslint-disable-next-line no-sparse-arrays
        ['sparse UV', () => [[, 0], [3, 4], 0, 5]],
        // eslint-disable-next-line no-sparse-arrays
        ['sparse scaled UV', () => [[0, 0], [3, , 4], 0, 1, [1, 2]]],
        ['one-entry UV', () => [[1], [3, 4], 0, 1]],
        ['typed scale, line', () => [[0, 0], [3, 2], 0, 5, typedScale()]],
        ['typed scale, spline', () => [[0, 0], [3, 2], 0, 1, typedScale()]],
        ['typed UVs', () => [new Float64Array([0, 0]), new Float64Array([3, 4]), 0, 5]],
        ['array-like scale, line', () => [[0, 0], [3, 4], 0, 5, arrayLikeScale()]],
        ['array-like scale, spline', () => [[0, 0], [3, 4], 0, 1, arrayLikeScale()]]
    ]
    for (const [label, args] of cases) {
        assertEquivalent(args, label)
    }
})

test('straight pcurve builder returns fresh arrays that never alias its inputs', () => {
    const first = [0.5, 0.25]
    const last = [1.5, 0.25]
    const scale = [2, 1]
    const line = StraightPcurve.buildOrderedPcurve(first, last, 0, 2, scale)
    const spline = StraightPcurve.buildOrderedPcurve(first, last, 0, 1, scale)
    for (const pcurve of [line, spline]) {
        assert.notEqual(pcurve.parameterScaleFactor, scale)
        assert.notEqual(pcurve.projectionEndpointUvs[0], first)
        assert.notEqual(pcurve.projectionEndpointUvs[1], last)
    }
    assert.notEqual(spline.controlPoints[0], first)
    assert.equal(line.type, 'line')
    assert.equal(spline.type, 'bspline_curve')
})
