/**
 * Reports whether a settings record carries a caller-supplied callback among its own enumerable values.
 *
 * Equivalent to `Object.values(settings).some((value) => typeof value === 'function')` without
 * materializing the value array of a meshing settings record (about sixty fields per call).
 * `for...in` visits the own enumerable string keys first, in the same order as Object.values.
 * Every own value is still read, in that order, after a callback is found, so accessor reads match
 * Object.values. Only a function value asks whether its key is inherited: a settings record rarely
 * holds one, and the ownership test costs several times the read that decides it.
 * @param {object} settings Meshing or projection settings.
 * @returns {boolean} Whether at least one own enumerable value is a function.
 * @throws {TypeError} When `settings` is null or undefined, as Object.values does.
 */
export function hasCallbackSetting(settings) {
    if (settings === null || settings === undefined) {
        throw new TypeError('Cannot convert undefined or null to object')
    }
    let found = false
    for (const key in settings) {
        if (typeof settings[key] === 'function' && Object.hasOwn(settings, key)) {
            found = true
        }
    }
    return found
}
