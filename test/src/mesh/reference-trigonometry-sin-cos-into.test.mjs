import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Trigonometry } from '../../../src/brep/surfaces/analytic/numeric/elementary-functions.mjs'

/**
 * Restores signed zeros captured from the reference numerical oracle.
 * @param {string} key JSON property name supplied by JSON.parse.
 * @param {unknown} value Parsed JSON value for that property.
 * @returns {unknown} -0 for the signed-zero marker, otherwise the parsed value unchanged.
 */
function restoreNumber(key, value) {
    return value === '__negative_zero__' ? -0 : value
}

const fixture = JSON.parse(readFileSync(new URL('../helpers/reference-libm-samples.json', import.meta.url), 'utf8'), restoreNumber)

// One binary64 slot reinterpreted as a signed 64-bit integer to step by whole ULPs.
const bitsView = new DataView(new ArrayBuffer(8))

/**
 * Moves a finite binary64 value by a signed number of representable steps along its bit pattern.
 * Steps never cross zero in the tested ranges, so the bit increment is monotonic in magnitude.
 * @param {number} value Finite non-zero starting value.
 * @param {number} steps Signed step count; positive grows the magnitude.
 * @returns {number} The neighbouring binary64 value.
 */
function stepUlps(value, steps) {
    bitsView.setFloat64(0, value)
    bitsView.setBigInt64(0, bitsView.getBigInt64(0) + BigInt(steps))
    return bitsView.getFloat64(0)
}

/**
 * Builds a binary64 value from two 32-bit words, covering every exponent, NaN payload, and infinity.
 * @param {number} high Upper 32 bits (sign, exponent, top mantissa bits).
 * @param {number} low Lower 32 mantissa bits.
 * @returns {number} The binary64 value with that bit pattern.
 */
function fromWords(high, low) {
    bitsView.setUint32(0, high >>> 0)
    bitsView.setUint32(4, low >>> 0)
    return bitsView.getFloat64(0)
}

/**
 * Creates a deterministic mulberry32 generator so the sweep is reproducible across runs.
 * @param {number} seed 32-bit seed.
 * @returns {() => number} Generator yielding unsigned 32-bit integers.
 */
function createGenerator(seed) {
    let state = seed >>> 0
    return function next() {
        state = (state + 0x6d2b79f5) >>> 0
        let mixed = state
        mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
        return (mixed ^ (mixed >>> 14)) >>> 0
    }
}

/**
 * Collects the deterministic angle set: special values, kernel thresholds, (near) multiples of pi/2,
 * reduction-branch boundaries, large magnitudes, fixture oracle arguments, and a seeded sweep.
 * @returns {number[]} Angles in radians, including NaN, infinities, and signed zeros.
 */
function buildAngles() {
    const angles = [0, -0, NaN, Infinity, -Infinity, Number.MIN_VALUE, -Number.MIN_VALUE, Number.EPSILON, -Number.EPSILON]
    angles.push(1e-300, -1e-300, 2 ** -27, -(2 ** -27), 2 ** -26, -(2 ** -26), 2 ** -28, 1e-9, -1e-9, 0.5, -0.5)
    angles.push(Math.PI / 4, -Math.PI / 4, stepUlps(Math.PI / 4, 1), stepUlps(Math.PI / 4, -1))
    for (let k = -80; k <= 80; k++) {
        const multiple = (k * Math.PI) / 2
        angles.push(multiple)
        if (k !== 0) {
            for (const steps of [-3, -1, 1, 3]) {
                angles.push(stepUlps(multiple, steps))
            }
        }
    }
    // Neighbourhood of the 2^20 * (pi/2) boundary between medium and large reduction.
    const mediumLimit = 2 ** 20 * (Math.PI / 2)
    for (const steps of [-2, -1, 0, 1, 2]) {
        angles.push(stepUlps(mediumLimit, steps), -stepUlps(mediumLimit, steps))
    }
    for (const magnitude of [1e6, 1e10, 1e15, 1e22, 1e100, 1e300, Number.MAX_VALUE, 2 ** 52, 2 ** 53 + 2, 2 ** 1023]) {
        angles.push(magnitude, -magnitude)
    }
    for (const sample of fixture.samples) {
        angles.push(sample.argument)
    }
    const next = createGenerator(0x5eed1234)
    for (let index = 0; index < 1500; index++) {
        // Uniform angles within the ordinary and medium reduction ranges.
        angles.push(((next() / 2 ** 32) * 2 - 1) * 20)
        angles.push(((next() / 2 ** 32) * 2 - 1) * 3e6)
        // Raw bit patterns span every exponent, both signs, NaN payloads, and infinities.
        angles.push(fromWords(next(), next()))
    }
    return angles
}

const angles = buildAngles()

test('sinCosInto writes the same binary64 values as sinCos and as separate sin and cos', () => {
    const target = new Float64Array(2)
    for (const angle of angles) {
        target.fill(0.25)
        Trigonometry.sinCosInto(angle, target, 0)
        const pair = Trigonometry.sinCos(angle)
        const sine = Trigonometry.sin(angle)
        const cosine = Trigonometry.cos(angle)
        assert.equal(pair.length, 2)
        assert.ok(Object.is(target[0], pair[0]), `sinCosInto sine vs sinCos at ${angle}: ${target[0]} / ${pair[0]}`)
        assert.ok(Object.is(target[1], pair[1]), `sinCosInto cosine vs sinCos at ${angle}: ${target[1]} / ${pair[1]}`)
        assert.ok(Object.is(target[0], sine), `sinCosInto sine vs sin at ${angle}: ${target[0]} / ${sine}`)
        assert.ok(Object.is(target[1], cosine), `sinCosInto cosine vs cos at ${angle}: ${target[1]} / ${cosine}`)
    }
})

test('sinCosInto preserves signed zeros, tiny-argument shortcuts, and non-finite results', () => {
    const target = new Float64Array(2)
    Trigonometry.sinCosInto(-0, target, 0)
    assert.ok(Object.is(target[0], -0))
    assert.ok(Object.is(target[1], 1))
    Trigonometry.sinCosInto(0, target, 0)
    assert.ok(Object.is(target[0], 0))
    assert.ok(Object.is(target[1], 1))
    // For these angles the sine rounds to the argument and the cosine rounds to one.
    for (const tiny of [Number.MIN_VALUE, -Number.MIN_VALUE, 1e-300, -1e-300, 2 ** -28, -(2 ** -28)]) {
        Trigonometry.sinCosInto(tiny, target, 0)
        assert.ok(Object.is(target[0], tiny), `sine shortcut at ${tiny}`)
        assert.ok(Object.is(target[1], 1), `cosine shortcut at ${tiny}`)
    }
    for (const nonFinite of [NaN, Infinity, -Infinity]) {
        target.fill(7)
        Trigonometry.sinCosInto(nonFinite, target, 0)
        assert.ok(Number.isNaN(target[0]))
        assert.ok(Number.isNaN(target[1]))
    }
})

test('sinCosInto matches the compiled-reference oracle samples', () => {
    const target = new Float64Array(2)
    for (const sample of fixture.samples) {
        Trigonometry.sinCosInto(sample.argument, target, 0)
        assert.ok(Object.is(target[0], sample.sine), `reference sine at ${sample.argument}`)
        assert.ok(Object.is(target[1], sample.cosine), `reference cosine at ${sample.argument}`)
    }
})

test('sinCosInto honours the offset and default offset without touching other slots', () => {
    const length = 9
    const sentinel = (index) => 1000.5 + index
    for (const angle of [1.25, -7.5, 1e22, -0, NaN, 3e6]) {
        const expectedSine = Trigonometry.sin(angle)
        const expectedCosine = Trigonometry.cos(angle)
        for (let offset = 0; offset <= length - 2; offset++) {
            const target = new Float64Array(length)
            for (let index = 0; index < length; index++) {
                target[index] = sentinel(index)
            }
            Trigonometry.sinCosInto(angle, target, offset)
            for (let index = 0; index < length; index++) {
                if (index === offset) {
                    assert.ok(Object.is(target[index], expectedSine), `sine slot ${offset} at ${angle}`)
                } else if (index === offset + 1) {
                    assert.ok(Object.is(target[index], expectedCosine), `cosine slot ${offset + 1} at ${angle}`)
                } else {
                    assert.equal(target[index], sentinel(index), `untouched slot ${index} for offset ${offset}`)
                }
            }
        }
        const defaulted = new Float64Array([sentinel(0), sentinel(1), sentinel(2)])
        Trigonometry.sinCosInto(angle, defaulted)
        assert.ok(Object.is(defaulted[0], expectedSine))
        assert.ok(Object.is(defaulted[1], expectedCosine))
        assert.equal(defaulted[2], sentinel(2))
    }
    // A subarray view writes relative to its own byteOffset and leaves the parent's other slots alone.
    const parent = new Float64Array(6).fill(-2)
    const view = parent.subarray(2, 6)
    Trigonometry.sinCosInto(2.5, view, 1)
    assert.deepEqual(Array.from(parent.subarray(0, 3)), [-2, -2, -2])
    assert.ok(Object.is(parent[3], Trigonometry.sin(2.5)))
    assert.ok(Object.is(parent[4], Trigonometry.cos(2.5)))
    assert.equal(parent[5], -2)
})

test('interleaved and nested trigonometry calls do not corrupt the shared reduction state', () => {
    // Reference values computed one at a time before any interleaving.
    const sweep = angles.slice(0, 400)
    const referenceSine = sweep.map((angle) => Trigonometry.sin(angle))
    const referenceCosine = sweep.map((angle) => Trigonometry.cos(angle))
    const packed = new Float64Array(sweep.length * 2)
    for (let index = 0; index < sweep.length; index++) {
        Trigonometry.sinCosInto(sweep[index], packed, index * 2)
        // Each nested call performs its own reduction between writing this pair and reading it back.
        const nestedSine = Trigonometry.sin(packed[index * 2 + 1] * 1e7 + 3)
        const nestedTangent = Trigonometry.tan(sweep[(index + 1) % sweep.length])
        assert.ok(Object.is(nestedSine, Trigonometry.sin(packed[index * 2 + 1] * 1e7 + 3)))
        assert.ok(Object.is(nestedTangent, Trigonometry.tan(sweep[(index + 1) % sweep.length])))
    }
    for (let index = 0; index < sweep.length; index++) {
        assert.ok(Object.is(packed[index * 2], referenceSine[index]), `packed sine ${index}`)
        assert.ok(Object.is(packed[index * 2 + 1], referenceCosine[index]), `packed cosine ${index}`)
    }
    // sin applied to cos results inside a loop over sinCos pairs, compared with scalar evaluation.
    const target = new Float64Array(2)
    for (let index = 0; index < sweep.length; index++) {
        Trigonometry.sinCosInto(sweep[index], target, 0)
        const cosine = target[1]
        const sineOfCosine = Trigonometry.sin(cosine * 1e5)
        const cosineOfSine = Trigonometry.cos(target[0] * 1e5)
        assert.ok(Object.is(target[1], cosine), 'target unchanged by unrelated scalar calls')
        assert.ok(Object.is(sineOfCosine, Trigonometry.sin(referenceCosine[index] * 1e5)))
        assert.ok(Object.is(cosineOfSine, Trigonometry.cos(referenceSine[index] * 1e5)))
    }
})

test('sinCos returns a fresh array per call that is independent of later calls', () => {
    const first = Trigonometry.sinCos(1e22)
    const firstCopy = first.slice()
    const second = Trigonometry.sinCos(-2.75)
    assert.notStrictEqual(first, second)
    assert.ok(Array.isArray(first))
    assert.deepEqual(first, firstCopy)
    first[0] = 99
    first[1] = 99
    const third = Trigonometry.sinCos(1e22)
    assert.deepEqual(third, firstCopy)
    assert.deepEqual(Trigonometry.sinCos(-2.75), second)
})
