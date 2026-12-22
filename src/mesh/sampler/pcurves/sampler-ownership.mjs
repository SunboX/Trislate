const ownedSamplers = new WeakSet()

/**
 * Registers an internal sampler that constructs privately owned pcurve chains.
 *
 * @param {Function} sampler Internal chain sampler.
 * @returns {void}
 */
export function registerOwnedPcurveSampler(sampler) {
    ownedSamplers.add(sampler)
}

/**
 * Reports whether a chain sampler cannot expose mutable pcurves to external callbacks.
 *
 * @param {Function} sampler Chain sampler.
 * @returns {boolean} Whether the sampler has private ownership.
 */
export function isOwnedPcurveSampler(sampler) {
    return ownedSamplers.has(sampler)
}
