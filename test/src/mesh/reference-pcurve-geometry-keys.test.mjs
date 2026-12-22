import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { createExactDataKey } from '../../../src/runtime/exact-data-key.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { PcurveRetentionCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve-retention.mjs'
import { PcurveGeometryKeys } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve-geometry-keys.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'

/** Creates an operation token resolver sharing a small, deterministic scratch budget. */
function geometryKeys(bytes = 4096) {
    return new PcurveGeometryKeys(new PcurveRetentionCache(bytes))
}

test('foreign geometry is encoded afresh without rounding, ignoring fields or invoking hooks', () => {
    const keys = geometryKeys()
    const value = { type: 'line', origin: [1, -0, 3], domain: [0, 1] }
    const first = keys.resolve(value)
    assert.deepEqual(keys.resolve(structuredClone(value)), first)
    value.origin[1] = 0
    assert.notDeepEqual(keys.resolve(value), first)
    const positiveZero = keys.resolve(value)
    value.origin[0] += Number.EPSILON
    assert.notDeepEqual(keys.resolve(value), positiveZero)
    const moved = keys.resolve(value)
    value.extra = undefined
    assert.notDeepEqual(keys.resolve(value), moved)
    assert.notDeepEqual(keys.resolve({ seeds: new Array(2) }), keys.resolve({ seeds: [undefined, undefined] }))
    let reads = 0
    const accessor = {
        /** Counts reads that exact key inspection must never perform. */
        get pole() {
            reads += 1
            return [0, 1]
        }
    }
    assert.deepEqual(keys.resolve(accessor), ['data', accessor])
    assert.equal(reads, 0)
})

test('only converted operation-owned geometry uses identity; clones remain mutable inputs', () => {
    const keys = geometryKeys()
    const entity = { linkedArgs: retainLinkedStepArguments([]) }
    const data = { type: 'line', origin: [0, 1, 2], direction: [1, 0, 0] }
    let owned
    let first
    StepGeometryScope.withScope(() => {
        owned = StepGeometryScope.resolveDescriptor('curve', entity, () => structuredClone(data))
        assert.notEqual(StepGeometryScope.descriptorOwner(owned), null)
        first = keys.resolve(owned)
        assert.deepEqual(keys.resolve(owned), first)
        const clone = structuredClone(owned)
        assert.equal(StepGeometryScope.descriptorOwner(clone), null)
        assert.deepEqual(keys.resolve(clone), first)
        clone.origin[0] = 1
        assert.notDeepEqual(keys.resolve(clone), first)
    })
    assert.equal(StepGeometryScope.descriptorOwner(owned), null)
    owned.origin[0] = 2
    assert.notDeepEqual(keys.resolve(owned), first, 'expired ownership must observe a later mutation')
    StepGeometryScope.withScope(() => {
        const other = StepGeometryScope.resolveDescriptor('curve', entity, () => ({ ...data, origin: [3, 1, 2] }))
        assert.notDeepEqual(keys.resolve(other), first, 'independent descriptor scopes cannot recycle IDs into the active pcurve cache')
        const original = StepGeometryScope.resolveDescriptor('curve', { ...entity, original: true }, () => structuredClone(data))
        assert.deepEqual(keys.resolve(original), first)
    })
})

test('storage eviction never recycles an operation token into a different live projection key', () => {
    const keys = geometryKeys(1024)
    const first = keys.resolve({ coordinate: 1 })
    const seen = new Set([JSON.stringify(first)])
    for (let coordinate = 2; coordinate < 30; coordinate += 1) {
        const key = JSON.stringify(keys.resolve({ coordinate, poles: Array(64).fill(coordinate) }))
        assert.equal(seen.has(key), false)
        seen.add(key)
    }
    const repeated = keys.resolve({ coordinate: 1 })
    assert.notDeepEqual(repeated, first, 'the evicted canonical encoding gets a fresh ID rather than colliding with live keys')
    assert.equal(seen.has(JSON.stringify(repeated)), false)
})

test('a descriptor re-owned after its old scope ends must encode its new coefficients', () => {
    const keys = geometryKeys()
    const entity = { linkedArgs: retainLinkedStepArguments([]) }
    const descriptor = { type: 'line', origin: [0, 1, 2], direction: [1, 0, 0] }
    let first
    StepGeometryScope.withScope(() => {
        const owned = StepGeometryScope.resolveDescriptor('curve', entity, () => descriptor)
        first = keys.resolve(owned)
    })
    descriptor.origin[0] = 3
    StepGeometryScope.withScope(() => {
        const owned = StepGeometryScope.resolveDescriptor('curve', entity, () => descriptor)
        assert.notDeepEqual(keys.resolve(owned), first)
        assert.deepEqual(keys.resolve(structuredClone(owned)), keys.resolve(owned))
    })
})

test('retained geometry tokens release source descriptors and their coefficient arrays', async () => {
    const { execFileSync } = await import('node:child_process')
    const keysUrl = new URL('../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve-geometry-keys.mjs', import.meta.url).href
    const retentionUrl = new URL('../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve-retention.mjs', import.meta.url).href
    const scopeUrl = new URL('../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs', import.meta.url).href
    const ownershipUrl = new URL('../../../src/step/linked-entity-ownership.mjs', import.meta.url).href
    const script = `
        import { setImmediate } from 'node:timers/promises'
        import { PcurveGeometryKeys } from ${JSON.stringify(keysUrl)}
        import { PcurveRetentionCache } from ${JSON.stringify(retentionUrl)}
        import { StepGeometryScope } from ${JSON.stringify(scopeUrl)}
        import { retainLinkedStepArguments } from ${JSON.stringify(ownershipUrl)}
        /** Drops every ordinary reference while retaining the interner and its scratch cache. */
        function createProbe() {
            const keys = new PcurveGeometryKeys(new PcurveRetentionCache())
            const descriptor = { type: 'line', origin: [0, 1, 2], direction: [1, 0, 0] }
            const entity = { linkedArgs: retainLinkedStepArguments([]) }
            const references = [descriptor, descriptor.origin, entity, entity.linkedArgs].map(value => new WeakRef(value))
            let token
            StepGeometryScope.withScope(() => {
                token = keys.resolve(StepGeometryScope.resolveDescriptor('curve', entity, () => descriptor))
            })
            return { keys, references, token }
        }
        const probe = createProbe()
        for (let index = 0; index < 8; index += 1) { await setImmediate(); global.gc() }
        await setImmediate()
        console.log(JSON.stringify({
            collected: probe.references.map(reference => reference.deref() === undefined),
            tokenValid: JSON.stringify(probe.keys.resolve({ type: 'line', origin: [0, 1, 2], direction: [1, 0, 0] })) === JSON.stringify(probe.token)
        }))
    `
    const result = execFileSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 30000 })
    assert.deepEqual(JSON.parse(result), { collected: [true, true, true, true], tokenValid: true })
})

test('independent projection caches share one private face encoding and keep separate token sequences', () => {
    const projection = geometryKeys()
    const extrema = geometryKeys()
    extrema.resolve({ type: 'line' })
    let traversals = 0
    const poles = new Proxy([[1, -0, 3]], {
        /**
         * Counts full pole array inspections without changing their keys.
         * @param {number[][]} target Original coordinates.
         * @returns {(string|symbol)[]} All coordinates and metadata keys in stored order.
         */
        ownKeys(target) {
            traversals += 1
            return Reflect.ownKeys(target)
        }
    })
    const source = { type: 'bspline_surface', controlPoints: poles }
    StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
        const surface = StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => source)
        const adaptor = StepGeometryScope.copyForIndependentEvaluation(surface)
        const raw = createExactDataKey(source)
        traversals = 0
        assert.equal(projection.resolve(surface, true), 1)
        assert.equal(extrema.resolve(adaptor, true), 2)
        assert.equal(PcurveGeometryKeys.supportKey(surface), raw)
        assert.equal(traversals, 1)

        // Trace/progress observers can edit both shared coefficients and the separately owned adaptor root.
        StepMeshingScope.exposeGeometry()
        poles[0][1] = 0
        Object.defineProperty(adaptor, 'extra', { value: -0 })
        assert.notEqual(projection.resolve(surface, true), 1)
        assert.notEqual(extrema.resolve(adaptor, true), 2)
        assert.equal(PcurveGeometryKeys.supportKey(adaptor), createExactDataKey(adaptor))
        assert.notEqual(PcurveGeometryKeys.supportKey(surface), raw)
    }))
})

test('foreign and externally re-used supports are inspected at every transfer lifetime', () => {
    const keys = geometryKeys()
    const data = { controlPoints: [[1, -0, 3]] }
    const first = keys.resolve(data, true)
    const originalKey = PcurveGeometryKeys.supportKey(data)
    data.controlPoints[0][1] = 0
    assert.notEqual(keys.resolve(data, true), first)
    assert.notEqual(PcurveGeometryKeys.supportKey(data), originalKey)
    StepGeometryScope.withScope(() => {
        const surface = StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => data)
        const before = StepMeshingScope.withPrivateStepMeshingInputs(() => PcurveGeometryKeys.supportKey(surface))
        Object.defineProperty(surface.controlPoints, 'hidden', { value: Number.MIN_VALUE })
        const after = StepMeshingScope.withPrivateStepMeshingInputs(() => PcurveGeometryKeys.supportKey(surface))
        assert.notEqual(after, before)
        assert.equal(after, createExactDataKey(surface))
    })
})
