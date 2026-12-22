import { PcurveCopyFactory } from '../../../src/mesh/sampler/bspline/projected-pcurves/pcurve-copy-factory.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-uv.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'

test('cached pcurve copies snapshot every coefficient without sharing caller-owned arrays', () => {
    const source = {
        type: 'bspline_curve',
        degree: 2,
        controlPoints: [
            [-0, 0],
            [0.3, -0.7],
            [1, 1]
        ],
        knotVector: [0, 0, 0, 1, 1, 1],
        weights: null,
        domain: [0, 1]
    }
    const expected = structuredClone(source)
    const copy = PcurveCopyFactory.create(source)
    source.controlPoints[1][0] = 123
    source.domain[0] = -1
    const first = copy()
    assert.deepEqual(first, expected)
    first.controlPoints[0][0] = 456
    first.knotVector.reverse()
    assert.deepEqual(copy(), expected)
    assert.equal(Object.is(copy().controlPoints[0][0], -0), true)
})

test('curve copies retain hidden probes, frozen metadata and sparse arrays with exact property flags', () => {
    const probes = Object.freeze([Object.freeze([-0, 0]), Object.freeze([1, 1])])
    const sparse = new Array(4)
    Object.defineProperty(sparse, '1', { value: [2, 3], enumerable: false, writable: false })
    Object.defineProperty(sparse, 'note', { value: { flag: true }, configurable: true })
    Object.preventExtensions(sparse)
    const source = Object.create(null)
    Object.defineProperty(source, 'projectionEndpointUvs', { value: probes })
    Object.defineProperty(source, 'sparse', { value: sparse, enumerable: true })
    Object.preventExtensions(source)
    const copy = PcurveCopyFactory.create(source)
    const first = copy()
    const second = copy()
    assert.deepEqual(first, source)
    assert.equal(Object.getPrototypeOf(first), null)
    assert.equal(Object.isExtensible(first), false)
    assert.equal(Object.isFrozen(first.projectionEndpointUvs), true)
    assert.equal(Object.isFrozen(first.projectionEndpointUvs[0]), true)
    assert.notEqual(first.projectionEndpointUvs, source.projectionEndpointUvs)
    assert.notEqual(first.projectionEndpointUvs[0], second.projectionEndpointUvs[0])
    assert.deepEqual(Reflect.ownKeys(first.sparse), Reflect.ownKeys(sparse))
    assert.equal(0 in first.sparse, false)
    assert.equal(Object.getOwnPropertyDescriptor(first.sparse, '1').writable, false)
    assert.equal(Object.isExtensible(first.sparse), false)
    first.sparse[1][0] = 123
    first.sparse.note.flag = false
    assert.deepEqual(copy(), second)
})

test('curve copy plans preserve accessors and prototype properties without executing hooks', () => {
    let reads = 0
    const source = { constructor: [1, 2] }
    Object.defineProperty(source, '__proto__', { value: { numeric: -0 }, enumerable: true })
    const key = Symbol('probe')
    Object.defineProperty(source, key, { value: [3, 4] })
    Object.defineProperty(source, 'probe', {
        /** Counts actual reads, which copy construction must never perform. */
        get() {
            reads += 1
            return 7
        }
    })
    const copy = PcurveCopyFactory.create(source)
    const result = copy()
    assert.equal(reads, 0)
    assert.deepEqual(Object.getOwnPropertyDescriptors(result), Object.getOwnPropertyDescriptors(source))
    assert.equal(Object.getPrototypeOf(result), Object.prototype)
    assert.notEqual(result.__proto__, source.__proto__)
    assert.notEqual(result[key], source[key])
    assert.equal(result.probe, 7)
    assert.equal(reads, 1)
})

test('retained copy factories release the original curve and all original pole arrays', () => {
    const moduleUrl = new URL(
        '../../../src/mesh/sampler/bspline/projected-pcurves/pcurve-copy-factory.mjs',
        import.meta.url
    ).href
    const script = `
        import { PcurveCopyFactory } from ${JSON.stringify(moduleUrl)}
        import { setImmediate } from 'node:timers/promises'
        import { WorkingUv } from ${JSON.stringify(new URL('../../../src/mesh/sampler/geometry/working-uv.mjs', import.meta.url).href)}
        /** Leaves the retained factory as the only possible owner of the original source. */
        function createProbe() {
            let source = {
                type: 'bspline_curve', degree: 1, domain: [0, 999], weights: null,
                controlPoints: Array.from({ length: 1000 }, (_, index) => [index / 1000, -0]),
                knotVector: [0, 0, ...Array.from({ length: 998 }, (_, index) => index + 1), 999, 999]
            }
            source.controlPoints[0][0] = -0
            source.controlPoints[0][1] = 0.91 * 304.8
            WorkingUv.retain(source.controlPoints[0], [-0, 0.91], [1, 1 / 304.8])
            const references = [source, source.controlPoints, source.controlPoints[0]].map(value => new WeakRef(value))
            const copy = PcurveCopyFactory.create(source, { bytes: 0 })
            source = null
            return { references, copy }
        }
        const probe = createProbe()
        // WeakRef targets stay alive through the current job. Collect only after
        // crossing event-loop turns, while keeping the factory itself live.
        for (let index = 0; index < 8; index += 1) {
            await setImmediate()
            global.gc()
        }
        await setImmediate()
        const result = probe.copy()
        console.log(JSON.stringify({
            collected: probe.references.map(reference => reference.deref() === undefined),
            poles: result.controlPoints.length,
            negativeZero: Object.is(result.controlPoints[0][0], -0),
            workingUvRetained: WorkingUv.read(result.controlPoints[0], [1, 1 / 304.8])?.[1] === 0.91
        }))
    `
    const result = execFileSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', script], {
        encoding: 'utf8',
        timeout: 30000
    })
    assert.deepEqual(JSON.parse(result), { collected: [true, true, true], poles: 1000, negativeZero: true, workingUvRetained: true })
})

test('cache copies retain exact working UVs through mutable and frozen probe arrays', () => {
    const scale = [1, 1 / 304.8]
    const probes = [false, true].map((frozen) => {
        const uv = WorkingUv.retain([-0, 0.91 / scale[1]], [-0, 0.91], scale)
        return frozen ? Object.freeze(uv) : uv
    })
    const copy = PcurveCopyFactory.create({ probes }, { bytes: 0 })
    probes[0][1] = 999
    const first = copy()
    const second = copy()
    for (const [index, uv] of first.probes.entries()) {
        assert.deepEqual(WorkingUv.read(uv, scale), [-0, 0.91])
        const working = WorkingUv.read(uv, scale)
        working[1] = 123
        assert.deepEqual(WorkingUv.read(second.probes[index], scale), [-0, 0.91])
    }
    first.probes[0][1] = 123
    assert.equal(WorkingUv.read(first.probes[0], scale), null)
    assert.deepEqual(WorkingUv.read(second.probes[0], scale), [-0, 0.91])
    assert.equal(Object.isFrozen(first.probes[1]), true)
})


test('frozen projection arrays with hidden ordinates or holes preserve their complete property layout', () => {
    const pair = [-0, 1]
    Object.defineProperty(pair, '1', { enumerable: false })
    Object.freeze(pair)
    const sparse = Object.freeze([, pair])
    const copy = PcurveCopyFactory.create(Object.freeze([pair, sparse]))
    const result = copy()
    assert.deepEqual(Object.getOwnPropertyDescriptors(result[0]), Object.getOwnPropertyDescriptors(pair))
    assert.equal(Object.hasOwn(result[1], 0), false)
    assert.equal(Object.isFrozen(result[1]), true)
    assert.notEqual(result[0], pair)
    assert.notEqual(result[1][1], copy()[1][1])
})

test('copied pole tables retain independent rows, working coordinates and nonstandard property layouts', () => {
    for (const width of [2, 3]) {
        const point = [-0, Number.MIN_VALUE, Math.PI].slice(0, width)
        const source = Object.freeze([point, point])
        const copy = PcurveCopyFactory.create(source)
        point[0] = 7
        const poles = copy()
        assert.equal(Object.isFrozen(poles), true)
        assert.deepEqual(poles[0], [-0, Number.MIN_VALUE, Math.PI].slice(0, width))
        assert.notEqual(poles[0], poles[1])
        poles[0][1] = 2
        assert.equal(copy()[0][1], Number.MIN_VALUE)
    }
    const scale = [1, 0.01]
    const retained = WorkingUv.retain([0, 1.1], [0, 0.011], scale)
    const uneven = [3, 4]
    const tag = Symbol('projection')
    Object.defineProperty(uneven, tag, { value: [5, 6] })
    const rows = [[0, 0], retained, uneven, [, 7]]
    const result = PcurveCopyFactory.create(rows)()
    assert.deepEqual(WorkingUv.read(result[1], scale), [0, 0.011])
    assert.deepEqual(Object.getOwnPropertyDescriptor(result[2], tag), Object.getOwnPropertyDescriptor(uneven, tag))
    assert.notEqual(result[2][tag], uneven[tag])
    assert.equal(0 in result[3], false)
})

test('curve record copies retain mixed property order and exclude changes made to earlier copies', () => {
    let reads = 0
    const source = { type: 'line', origin: [0, -0] }
    Object.defineProperty(source, 'probe', {
        /** @returns {number} Number of reads of the diagnostic probe. */
        get() {
            return ++reads
        }
    })
    Object.defineProperty(source, '__proto__', { configurable: true, enumerable: true, writable: true, value: { scale: 1 } })
    const tag = Symbol('frozen range')
    Object.defineProperty(source, tag, { value: [2, 4] })
    const create = PcurveCopyFactory.create(source)
    const first = create()
    assert.equal(reads, 0)
    assert.equal(Object.getPrototypeOf(first), Object.prototype)
    assert.deepEqual(Reflect.ownKeys(first), Reflect.ownKeys(source))
    assert.deepEqual(Object.getOwnPropertyDescriptors(first), Object.getOwnPropertyDescriptors(source))
    first.origin[1] = 9
    first.__proto__.scale = 3
    first[tag][0] = 7
    assert.deepEqual(Object.getOwnPropertyDescriptors(create()), Object.getOwnPropertyDescriptors(source))
})
