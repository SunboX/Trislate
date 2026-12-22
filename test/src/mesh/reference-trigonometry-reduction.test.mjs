import { Trigonometry } from '../../../src/brep/surfaces/analytic/numeric/trigonometry.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { reduceLargeAngle } from '../../../src/brep/surfaces/analytic/numeric/large-angle-reduction.mjs'

/** Restores signed zeros captured from the reference numerical oracle. */
function restoreNumber(key, value) {
    return value === '__negative_zero__' ? -0 : value
}
const fixture = JSON.parse(readFileSync(new URL('../helpers/reference-libm-samples.json', import.meta.url), 'utf8'), restoreNumber)

test('full-range trigonometry and large remainders retain compiled-reference binary64 values', () => {
    for (const sample of fixture.samples) {
        assert.ok(Object.is(Trigonometry.sin(sample.argument), sample.sine), `sin(${sample.argument})`)
        assert.ok(Object.is(Trigonometry.cos(sample.argument), sample.cosine), `cos(${sample.argument})`)
        assert.ok(Object.is(Trigonometry.tan(sample.argument), sample.tangent), `tan(${sample.argument})`)
        assert.deepEqual(Trigonometry.sinCos(sample.argument), [sample.sine, sample.cosine])
        if (sample.reduction) assert.deepEqual(reduceLargeAngle(sample.argument), sample.reduction)
    }
})

test('trigonometric kernels preserve interleaved arguments and ordinary coercions', () => {
    for (const order of [fixture.samples, fixture.samples.toReversed(), fixture.samples])
        for (const sample of order) {
            for (let repeat = 0; repeat < 2; repeat++) {
                assert.ok(Object.is(Trigonometry.cos(sample.argument), sample.cosine))
                assert.ok(Object.is(Trigonometry.tan(sample.argument), sample.tangent))
                assert.ok(Object.is(Trigonometry.sin(sample.argument), sample.sine))
            }
        }
    for (const [fn, key] of [
        [Trigonometry.sin, 'sine'],
        [Trigonometry.cos, 'cosine'],
        [Trigonometry.tan, 'tangent']
    ]) {
        for (const x of [NaN, Infinity, -Infinity]) assert.ok(Number.isNaN(fn(x)))
        let reads = 0
        const input = {
            valueOf() {
                reads++
                return 2.13
            }
        }
        const expected = fixture.samples.find((e) => e.argument === 2.13)[key]
        assert.ok(Object.is(fn(input), expected))
        const firstReads = reads
        assert.ok(firstReads > 0)
        assert.ok(Object.is(fn(input), expected))
        assert.equal(reads, firstReads * 2)
    }
})
