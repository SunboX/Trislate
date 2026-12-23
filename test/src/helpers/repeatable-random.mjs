/**
 * Creates a repeatable source of random numbers.
 * @param {number} seed Unsigned 32-bit seed.
 * @returns {() => number} Generator of numbers in [0, 1).
 */
export function createRandom(seed) {
    let state = seed >>> 0
    return () => {
        state = (state + 0x6d2b79f5) >>> 0
        let value = Math.imul(state ^ (state >>> 15), state | 1)
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296
    }
}
