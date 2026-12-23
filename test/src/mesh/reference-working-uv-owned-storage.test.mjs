import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

test('retained provenance can be replaced on frozen coordinates and stays outside public array data', () => {
    for (const uv of [WorkingUv.create(1, 2, 10, 20, 10, 10), [1, 2]]) {
        Object.freeze(uv)
        WorkingUv.retain(uv, [7, -0], [3, 4])
        assert.equal(Object.getPrototypeOf(uv), Array.prototype)
        assert.deepEqual(Reflect.ownKeys(uv), ['0', '1', 'length'])
        assert.equal(WorkingUv.read(uv, [10, 10]), null)
        assert.deepEqual(WorkingUv.read(uv, [3, 4]), [7, -0])
        assert.equal(WorkingUv.read(structuredClone(uv), [3, 4]), null)

        const target = Object.freeze(WorkingUv.create(1, 2, 1, 2, 1, 1))
        WorkingUv.createRetainer(uv)(target)
        assert.deepEqual(WorkingUv.read(target, [3, 4]), [7, -0])
        assert.equal(WorkingUv.read(target, [1, 1]), null)
    }
})

test('owned UV provenance preserves exact transferred numbers and independent mutable results', () => {
    for (const scale of [1, 25.4, 0.001]) {
        for (const u of [-0, 0, 0.13, Math.PI, NaN, Infinity]) {
            for (const v of [-0, 0, -0.43, 100, NaN, -Infinity]) {
                const reference = WorkingUv.retain([u, v / scale], [u, v], [1, scale])
                const owned = WorkingUv.create(u, v / scale, u, v, 1, scale)
                assert.deepEqual(owned, reference)
                assert.deepEqual(WorkingUv.read(owned, [1, scale]), WorkingUv.read(reference, [1, scale]))
                const result = WorkingUv.read(owned, [1, scale])
                if (result) result.fill(999)
                assert.deepEqual(WorkingUv.read(owned, [1, scale]), WorkingUv.read(reference, [1, scale]))
                const copy = WorkingUv.clone(owned)
                const referenceCopy = WorkingUv.clone(reference)
                owned[0] = reference[0] = 91
                assert.deepEqual(WorkingUv.read(owned, [1, scale]), WorkingUv.read(reference, [1, scale]))
                assert.deepEqual(WorkingUv.read(copy, [1, scale]), WorkingUv.read(referenceCopy, [1, scale]))
            }
        }
    }
})

test('private UV copy plans retain signed zeros and validate edited arrays independently', () => {
    const owned = WorkingUv.create(0, -0, -0, 0, 1, 1)
    const install = WorkingUv.createRetainer(owned)
    assert.equal(typeof install, 'function')
    const copy = install(owned.slice())
    owned[0] = 123
    assert.deepEqual(WorkingUv.read(copy, [1, 1]), [-0, 0])
    assert.equal(WorkingUv.createRetainer(owned), null)
    copy[1] = 0.13
    assert.equal(WorkingUv.read(copy, [1, 1]), null)

    for (const edit of [
        (uv) => {
            uv.length = 0
        },
        (uv) => {
            delete uv[0]
        },
        (uv) => {
            uv.push(undefined)
        },
        (uv) => {
            uv.push(3)
        },
        (uv) => {
            uv[0] = -0
        }
    ]) {
        const reference = WorkingUv.retain([0, -0], [-0, 0], [1, 25.4])
        const candidate = WorkingUv.create(0, -0, -0, 0, 1, 25.4)
        edit(reference)
        edit(candidate)
        assert.deepEqual(WorkingUv.read(candidate, [1, 25.4]), WorkingUv.read(reference, [1, 25.4]))
        assert.deepEqual(
            WorkingUv.read(WorkingUv.clone(candidate), [1, 25.4]),
            WorkingUv.read(WorkingUv.clone(reference), [1, 25.4])
        )
        assert.equal(typeof WorkingUv.createRetainer(candidate), typeof WorkingUv.createRetainer(reference))
    }
})


test('provenance requires every original own coordinate and exact signed working units', () => {
    const creators = [
        () => WorkingUv.create(0, -0, -0, 0, 1, -0),
        () => WorkingUv.retain([0, -0], [-0, 0], [1, -0]),
        () => WorkingUv.retain([0, -0, 3], [-0, 0], [1, -0])
    ]
    for (const create of creators) {
        const scale = [1, -0]
        assert.deepEqual(WorkingUv.read(create(), scale), [-0, 0])
        for (const edit of [
            (uv) => { uv.length = 0 },
            (uv) => { uv.length = 1 },
            (uv) => { delete uv[1] },
            (uv) => { uv.push(undefined) },
            (uv) => { uv[0] = -0 },
            (uv) => { uv[1] = 0 },
            (uv) => {
                Object.setPrototypeOf(uv, Object.assign(Object.create(Array.prototype), { 0: 0 }))
                delete uv[0]
            }
        ]) {
            const uv = create()
            edit(uv)
            assert.equal(WorkingUv.read(uv, scale), null)
            assert.equal(WorkingUv.read(WorkingUv.clone(uv), scale), null)
            assert.equal(WorkingUv.createRetainer(uv), null)
        }
        const uv = create()
        const missingScale = [1, -0]
        delete missingScale[1]
        for (const invalidScale of [[], [1], [1, 0], [1, -0, undefined], missingScale]) {
            assert.equal(WorkingUv.read(uv, invalidScale), null)
        }
        const copied = WorkingUv.createRetainer(uv)(uv.slice())
        uv[0] = 0.19
        assert.deepEqual(WorkingUv.read(copied, scale), [-0, 0])
        copied[0] = -0
        assert.equal(WorkingUv.read(copied, scale), null)
    }
    const incomplete = [1, 2]
    delete incomplete[1]
    WorkingUv.retain(incomplete, [1, 2], [1, 1])
    incomplete[1] = undefined
    assert.equal(WorkingUv.read(incomplete, [1, 1]), null)
    assert.equal(WorkingUv.createRetainer(incomplete), null)
    assert.equal(WorkingUv.read(WorkingUv.create(NaN, 0, 3, 4, 1, 1), [1, 1]), null)
})

test('working vectors with three stored components retain their type and independent values', () => {
    const coordinates = [0.3, -0, 0]
    const working = new Float64Array([0.3, -0, 1.25])
    const scale = [1, 25.4]
    const source = WorkingUv.retain(coordinates, working, scale)
    const copied = WorkingUv.clone(source)
    working.fill(9)
    coordinates[2] = 4
    scale[0] = 0
    assert.equal(WorkingUv.read(source, [1, 25.4]), null)
    const retained = WorkingUv.read(copied, [1, 25.4])
    assert.ok(retained instanceof Float64Array)
    assert.deepEqual(retained, new Float64Array([0.3, -0, 1.25]))
    retained[1] = 3
    assert.ok(Object.is(WorkingUv.read(copied, [1, 25.4])[1], -0))
})

test('working curve points retain the exact two reference ordinates and caller scale layout', () => {
    const point = [0.29, -0, 0]
    for (const scale of [[25.4, 10], [25.4, 10, 1], Object.freeze([1, 25.4])]) {
        const expected = WorkingUv.retain(point.slice(0, 2).map((value, index) => value / scale[index]), point.slice(0, 2), scale)
        const uv = WorkingUv.fromWorkingPoint(point, scale, true)
        const temporary = WorkingUv.fromWorkingPoint(point, scale, false)
        assert.deepEqual(uv, expected)
        assert.deepEqual(temporary, expected)
        assert.deepEqual(WorkingUv.read(uv, scale), WorkingUv.read(expected, scale))
        assert.deepEqual(WorkingUv.read(uv, [scale[0], scale[1]]), WorkingUv.read(expected, [scale[0], scale[1]]))
        assert.equal(WorkingUv.read(temporary, scale), null)
        const proxy = new Proxy(uv, {})
        assert.equal(WorkingUv.read(proxy, scale), null)
        WorkingUv.retain(proxy, [3, 4], scale)
        assert.deepEqual(WorkingUv.read(proxy, scale), [3, 4])
        assert.deepEqual(WorkingUv.read(uv, scale), point.slice(0, 2))
    }
})
