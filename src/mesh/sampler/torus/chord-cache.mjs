import { PcurveCopyFactory } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { StepGeometryScope } from '../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { createExactDataTupleKey } from '../../../runtime/data-utils.mjs'
import { ExactOperationGeometryKeys as PcurveGeometryKeys } from '../../../brep/surfaces/analytic/exact-operation-geometry-keys.mjs'
import { PcurveRetentionCache } from '../bspline/projected-pcurves/cache/pcurve-retention.mjs'

/** Resolves toroidal chord data and records opt-in probe diagnostics. */
export class TorusChordCache {
    // A STEP descriptor lifetime is synchronous and read-only. Weak ownership keeps
    // this memo from retaining a completed import or interfering with spline caches.
    // PcurveRetentionCache applies its existing 64 MiB accounting policy here.
    static #scopes = new WeakMap()
    static #activeCapture = null

    /**
     * Reports whether one pure toroidal chord currently owns the observer.
     * @returns {boolean} Whether the input meets the collecting toroidal probes condition.
     */
    static isCollectingProbes() {
        return TorusChordCache.#activeCapture !== null && TorusChordCache.#activeCapture.safe
    }

    /**
     * Retains each line fitting cache gate before the canonical analytic projection.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {number} toleranceSquared Tolerance squared used by the operation.
     * @param {number} index Zero-based index in the current sequence.
     * @returns {void}
     */
    static recordProbe(point, toleranceSquared, index) {
        if (!TorusChordCache.#activeCapture) {
            return
        }
        if (point.length !== 3 || !point.every(Number.isFinite) || !Number.isFinite(toleranceSquared)) {
            TorusChordCache.#activeCapture.safe = false
            return
        }
        TorusChordCache.#activeCapture.reads.push({ point: point.slice(), toleranceSquared, index })
    }

    /**
     * Retains an exact final-endpoint comparison and accounts for its private scratch.
     * @param {(lastIndex: unknown, hint: unknown) => boolean} compare Compare used by the operation.
     * @param {number} bytes Bytes used by the operation.
     * @returns {void}
     */
    static recordHintCheck(compare, bytes) {
        if (!TorusChordCache.#activeCapture) {
            return
        }
        TorusChordCache.#activeCapture.compare = compare
        TorusChordCache.#activeCapture.bytes = bytes
    }

    /**
     * Retains one pure circular chord for an exact curve/support/range/precision tuple.
     * Missing pcurve construction keeps its curve on a surface. This memo avoids
     * rebuilding equivalent read-only geometry while preserving fresh mutable 2D curve
     * copies and every effective periodic-repair endpoint. Approximation and
     * shared-owner healing remain outside this construction cache.
     * @param {object} circle Read-only transferred 3D curve.
     * @param {object} surface Read-only toroidal support.
     * @param {number} first First 3D curve parameter.
     * @param {number} last Last 3D curve parameter.
     * @param {number} scale Working length factor.
     * @param {object} options Complete scalar precision and ordered endpoint hints.
     * @param {function():object} generate Ordinary synchronous chord construction.
     * @returns {object} Independently owned chord, or a retained rejection flag.
     */
    static resolveChord(circle, surface, first, last, scale, options, generate) {
        const owner = StepGeometryScope.descriptorOwner(circle)
        if (!owner || StepGeometryScope.descriptorOwner(surface) !== owner || TorusChordCache.#diagnosticsEnabled() || !TorusChordCache.#safeHints(options)) {
            return generate()
        }
        let scope = TorusChordCache.#scopes.get(owner)
        if (!scope) {
            const cache = new PcurveRetentionCache()
            scope = { cache, keys: new PcurveGeometryKeys(cache) }
            TorusChordCache.#scopes.set(owner, scope)
        }
        const key = createExactDataTupleKey(
            'circular-toroidal-chord',
            scope.keys.resolve(circle),
            scope.keys.resolve(surface),
            first,
            last,
            scale,
            options.modelPrecision
        )
        if (key === null) {
            return generate()
        }
        const prior = scope.cache.get(key)
        if (prior && TorusChordCache.#matches(prior, options)) {
            return prior.copy()
        }
        const previous = TorusChordCache.#activeCapture
        const capture = { safe: true, reads: [], compare: null, bytes: 0 }
        TorusChordCache.#activeCapture = capture
        let result
        try {
            result = generate()
        } finally {
            TorusChordCache.#activeCapture = previous
        }
        if (capture.safe && capture.compare) {
            const storage = { bytes: key.length * 2 + 128 }
            const copy = PcurveCopyFactory.create(result, storage)
            const entry = { copy, reads: capture.reads, compare: capture.compare }
            scope.cache.set(key, entry, storage.bytes + capture.bytes + capture.reads.length * 256)
        }
        return result
    }

    /**
     * Checks ordinary indexed UV data without invoking caller accessors.
     * @param {object} uv Point in the support surface’s UV parameter space.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #safeUv(uv) {
        if (uv == null) {
            return true
        }
        if (!Array.isArray(uv) || Object.getPrototypeOf(uv) !== Array.prototype || uv.length !== 2) {
            return false
        }
        for (let index = 0; index < 2; index++) {
            const descriptor = Object.getOwnPropertyDescriptor(uv, index)
            if (!descriptor || !('value' in descriptor) || !Number.isFinite(descriptor.value)) {
                return false
            }
        }
        return true
    }

    /**
     * Checks the exact cache fields used by the canonical analytic projector.
     * @param {object} options Optional overrides for this operation with `endpointProjectionSeeds`, `endpointProjectionCache`.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #safeHints(options) {
        const seeds = options.endpointProjectionSeeds
        if (seeds != null) {
            if (!Array.isArray(seeds) || Object.getPrototypeOf(seeds) !== Array.prototype) {
                return false
            }
            for (let index = 0; index < 2; index++) {
                const descriptor = Object.getOwnPropertyDescriptor(seeds, index)
                if (descriptor ? !('value' in descriptor) || !TorusChordCache.#safeUv(descriptor.value) : index in seeds) {
                    return false
                }
            }
        }
        const cache = options.endpointProjectionCache
        if (cache == null) {
            return true
        }
        if (!Array.isArray(cache) || Object.getPrototypeOf(cache) !== Array.prototype) {
            return false
        }
        const finder = Object.getOwnPropertyDescriptor(cache, 'find') ?? Object.getOwnPropertyDescriptor(Array.prototype, 'find')
        if (!finder || !('value' in finder) || finder.value !== ordinaryFind) {
            return false
        }
        for (let index = 0; index < cache.length; index++) {
            const descriptor = Object.getOwnPropertyDescriptor(cache, index)
            if (!descriptor || !('value' in descriptor) || !descriptor.value) {
                return false
            }
            const entry = descriptor.value
            if (![Object.prototype, null].includes(Object.getPrototypeOf(entry))) {
                return false
            }
            const point = Object.getOwnPropertyDescriptor(entry, 'point'),
                uv = Object.getOwnPropertyDescriptor(entry, 'uv')
            if (
                !point ||
                !('value' in point) ||
                !Array.isArray(point.value) ||
                Object.getPrototypeOf(point.value) !== Array.prototype ||
                point.value.length !== 3
            ) {
                return false
            }
            for (let axis = 0; axis < 3; axis++) {
                const coordinate = Object.getOwnPropertyDescriptor(point.value, axis)
                if (!coordinate || !('value' in coordinate) || !Number.isFinite(coordinate.value)) {
                    return false
                }
            }
            if (uv ? !('value' in uv) || !TorusChordCache.#safeUv(uv.value) : 'uv' in entry) {
                return false
            }
        }
        return true
    }

    /**
     * Applies the first matching endpoint hints and only the last hint consumed by periodic repair.
     * @param {object} entry Entry selected from the current index or cache with `reads`, `compare`.
     * @param {object} options Optional overrides for this operation with `endpointProjectionSeeds`, `endpointProjectionCache`.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #matches(entry, options) {
        let index = -1,
            hint = null
        for (const read of entry.reads) {
            const cached = options.endpointProjectionCache?.find((value) => {
                const x = value.point[0] - read.point[0],
                    y = value.point[1] - read.point[1],
                    z = value.point[2] - read.point[2]
                return x * x + y * y + z * z < read.toleranceSquared
            })
            const seed =
                cached?.uv ??
                (read.index === 0 ? options.endpointProjectionSeeds?.[0] : read.index === 3 ? options.endpointProjectionSeeds?.[1] : null)
            if (seed) {
                index = read.index
                hint = seed
            }
        }
        return entry.compare(index, hint)
    }

    /**
     * Leaves requested diagnostic calculations on their ordinary uncached path.
     * @returns {unknown} Value produced by the current operation.
     */
    static #diagnosticsEnabled() {
        return (
            typeof process !== 'undefined' &&
            (process.env.DEBUG_RATIONAL_REPLAY_FACE_ID ||
                process.env.DEBUG_PROJECTED_PCURVE_EDGE_ID ||
                process.env.DEBUG_PROJECTED_ANALYTIC_PCURVE_EDGE_ID ||
                process.env.DEBUG_BSPLINE_CACHE ||
                process.env.DEBUG_EXTREMA ||
                process.env.DEBUG_CURVE_CACHE_COEFFICIENTS ||
                process.env.DEBUG_ISO_CACHE ||
                process.env.DEBUG_ISO_CURVE_ROOT)
        )
    }
}

const ordinaryFind = Array.prototype.find
