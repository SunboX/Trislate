import { CircularTorusPcurve } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/circular-pcurve.mjs'
import { CylinderWirePcurveContext } from '../../../src/mesh/sampler/cylinder/wire-pcurve-context.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { createRequire } from 'node:module'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'
import { evaluateProjectionCurveEndpoints } from '../../../src/mesh/sampler/bspline/rails/projection-curve-endpoints.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Suppresses optional reference oracle diagnostics. */
function silence() {}

const require = createRequire(import.meta.url)
let referencePromise

/** Gives synthetic immutable geometry the same synchronous ownership used by linked STEP descriptors. */
function own(kind, value) {
    return StepGeometryScope.resolveDescriptor(kind, { linkedArgs: retainLinkedStepArguments([]) }, () => structuredClone(value))
}

/** Builds a meridian circle and its hosting torus in one generic rigid frame. */
function geometry() {
    return {
        surface: {
            type: 'torus',
            origin: [2.5, -1.3, 4],
            xAxis: [1, 0, 0],
            yAxis: [0, 1, 0],
            zAxis: [0, 0, 1],
            majorRadius: 3,
            minorRadius: 1
        },
        curve: { type: 'circle', origin: [5.5, -1.3, 4], xAxis: [1, 0, 0], yAxis: [0, 0, 1], zAxis: [0, -1, 0], radius: 1 }
    }
}

/** Scales only the reference length fields while preserving angular parameters and directions. */
function working(value, scale) {
    return {
        ...value,
        origin: value.origin.map((coordinate) => coordinate * scale),
        ...(value.type === 'torus'
            ? { majorRadius: value.majorRadius * scale, minorRadius: value.minorRadius * scale }
            : { radius: value.radius * scale })
    }
}

for (const scale of [0.1, 1, 25.4]) {
    test(`owned toroidal chord reuse retains compiled-reference UVs after periodic continuation at scale ${scale}`, async () => {
        referencePromise ??= require(REFERENCE_DIAGNOSTIC_MODULE)({
            print: silence,
            printErr: silence
        })
        const reference = await referencePromise
        const input = geometry()
        const domain = [0.13, 0.43]
        const parameters = [domain[0], domain[0] + (domain[1] - domain[0]) / 4, (domain[0] + domain[1]) / 2, domain[1]]
        for (const seedDomain of [
            [6.1, 6.5],
            [-0.2, 0.2],
            [0.12, 0.44],
            [2.1, 2.6]
        ]) {
            const expected = reference.TraceAnalyticSurfaceParameters({
                surface: working(input.surface, scale),
                curve: { ...working(input.curve, scale), domain },
                precision: 0.02 * scale,
                points: [[0, 0, 0]],
                parameters,
                seedDomain
            })
            assert.equal(expected.success, true)
            StepGeometryScope.withScope(() =>
                PcurveCache.withScope(() => {
                    const surface = own('surface', input.surface)
                    const curve = own('curve', input.curve)
                    const settings = { lengthUnitScale: scale, modelPrecision: 0.02 }
                    const previous = CircularTorusPcurve.describe(surface, curve, ...seedDomain, settings)
                    assert.ok(previous.projectionEndpointUvs)
                    const points = evaluateProjectionCurveEndpoints(curve, seedDomain, scale)
                    const cache = CylinderWirePcurveContext.updateProjectionEndpointCache([], points, previous.projectionEndpointUvs)
                    const unrelated = { point: [1000, 2000, 3000], uv: [-0, 0.7] }
                    for (const endpointProjectionCache of [cache, [unrelated, ...cache], [...cache, unrelated], cache]) {
                        const actual = CircularTorusPcurve.describe(surface, curve, ...domain, { ...settings, endpointProjectionCache })
                        assert.ok(actual)
                        assert.deepEqual(
                            parameters.map((parameter) => CircularTorusPcurve.evaluate(actual, parameter)),
                            expected.uvs
                        )
                        assert.ok(Object.isFrozen(actual.projectionEndpointUvs))
                        if (actual.origin) actual.origin.fill(1000)
                        if (actual.controlPoints) actual.controlPoints[0].fill(1000)
                    }
                })
            )
        }
    })
}

test('owned chord caching preserves ordinary foreign option accessors and symbol transport', () => {
    const input = geometry()
    for (const lengthUnitScale of [1, 25.4]) {
        /** Builds accessors whose reads must remain on the original calculation path. */
        const makeOptions = (counter) => {
            const options = { lengthUnitScale }
            Object.defineProperty(options, 'modelPrecision', {
                enumerable: true,
                /** Counts the original precision reads. */ get() {
                    counter.precision += 1
                    return 0.02
                }
            })
            Object.defineProperty(options, Symbol('extra'), {
                enumerable: true,
                /** Counts option-spread symbol reads. */ get() {
                    counter.symbol += 1
                    return null
                }
            })
            return options
        }
        const expectedReads = { precision: 0, symbol: 0 }
        const options = makeOptions(expectedReads)
        const expected = CircularTorusPcurve.describe(input.surface, input.curve, 0.13, 0.43, options)
        CircularTorusPcurve.describe(input.surface, input.curve, 0.13, 0.43, options)
        const actualReads = { precision: 0, symbol: 0 }
        StepGeometryScope.withScope(() =>
            PcurveCache.withScope(() => {
                const surface = own('surface', input.surface)
                const curve = own('curve', input.curve)
                const settings = makeOptions(actualReads)
                for (let iteration = 0; iteration < 2; iteration += 1) {
                    const actual = CircularTorusPcurve.describe(surface, curve, 0.13, 0.43, settings)
                    assert.deepEqual(
                        [0.13, 0.43].map((p) => CircularTorusPcurve.evaluate(actual, p)),
                        [0.13, 0.43].map((p) => CircularTorusPcurve.evaluate(expected, p))
                    )
                }
            })
        )
        assert.deepEqual(actualReads, expectedReads)
    }
})

/** Builds a cache with an observable custom traversal-property read. */
function customTraversalOptions(counter) {
    const cache = []
    Object.defineProperty(cache, 'find', {
        /** Counts each projector traversal without changing its result. */
        get() {
            counter.reads++
            return Array.prototype.find
        }
    })
    return { modelPrecision: 0.02, endpointProjectionCache: cache }
}

/** Builds a seed array whose inherited coordinate is an observable caller hook. */
function inheritedSeedOptions(counter) {
    const prototype = Object.create(Array.prototype)
    Object.defineProperty(prototype, 0, {
        /** Counts endpoint-only seed reads. */
        get() {
            counter.reads++
            return [0, 0.2]
        }
    })
    return { modelPrecision: 0.02, endpointProjectionSeeds: Object.setPrototypeOf([], prototype) }
}

test('custom cache traversal and inherited seed hooks retain ordinary reads and UVs', () => {
    const input = geometry()
    for (const factory of [customTraversalOptions, inheritedSeedOptions]) {
        const expectedReads = { reads: 0 },
            actualReads = { reads: 0 }
        const expectedOptions = factory(expectedReads)
        const expected = CircularTorusPcurve.describe(input.surface, input.curve, 0.13, 0.43, expectedOptions)
        CircularTorusPcurve.describe(input.surface, input.curve, 0.13, 0.43, expectedOptions)
        StepGeometryScope.withScope(() =>
            PcurveCache.withScope(() => {
                const surface = own('surface', input.surface),
                    curve = own('curve', input.curve),
                    options = factory(actualReads)
                for (let iteration = 0; iteration < 2; iteration++) {
                    const actual = CircularTorusPcurve.describe(surface, curve, 0.13, 0.43, options)
                    assert.deepEqual(
                        [0.13, 0.43].map((p) => CircularTorusPcurve.evaluate(actual, p)),
                        [0.13, 0.43].map((p) => CircularTorusPcurve.evaluate(expected, p))
                    )
                }
            })
        )
        assert.deepEqual(actualReads, expectedReads)
    }
})
