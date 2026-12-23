import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadFile } from '../../../src/api/read-file.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildNarrowPlanarAnnulusFixture } from '../helpers/narrow-planar-annulus-fixture.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { buildRepeatedStepInstanceFixture } from '../helpers/repeated-step-instance-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
const { bytes: plane } = createPlanarWireFixture([[1, 2, 0], [13, 2, 0], [13, 7, 0], [1, 7, 0]], [[0, 1, 2, 3]])
const curved = buildNarrowPlanarAnnulusFixture({ radius: 2.7, gap: 0.7, phase: 0.15, rotated: false })
const absolute = { linearDeflectionType: 'absolute_value' }

/** Compares the complete public import result, including failure status, hierarchy and geometry arrays. */
async function assertReference(bytes, params, options) {
    const expected = (await referencePromise).ReadStepFile(bytes, params)
    const result = await ReadStepFile(bytes, params, options)
    assert.deepStrictEqual(result, expected)
    return result
}

/** Checks reference's numeric exception and both JS public readers, with and without a mesh job runner. */
async function assertInvalid(bytes, params) {
    const reference = await referencePromise
    assert.throws(() => reference.ReadStepFile(bytes, params))
    assert.throws(() => reference.ReadFile('step', bytes, params))
    let dispatches = 0
    const parallelMesh = {
        runMeshJobs() {
            dispatches++
            return []
        }
    }
    await assert.rejects(ReadStepFile(bytes, params), RangeError)
    await assert.rejects(ReadFile('step', bytes, params, { parallelMesh }), RangeError)
    assert.equal(dispatches, 0)
}

test('the incremental mesher rejects values below its working-unit and angular precision, accepting equality', async () => {
    for (const unit of ['millimeter', 'centimeter', 'meter', 'inch', 'foot']) {
        const boundary = { ...absolute, linearUnit: unit, angularDeflection: 1e-12, linearDeflection: 1e-7 }
        assert.equal((await assertReference(plane, boundary)).meshes.length, 1)
        await assertInvalid(plane, { ...boundary, angularDeflection: 1e-12 * (1 - Number.EPSILON) })
        await assertInvalid(plane, { ...boundary, linearDeflection: 1e-7 * (1 - Number.EPSILON) })
    }
    for (const value of [-1, -0, 0]) {
        await assertInvalid(plane, { angularDeflection: value })
        await assertInvalid(plane, { ...absolute, linearDeflection: value })
    }
})

test('both deflection modes inherit the reference numeric defaults and use case-sensitive enum strings', async () => {
    const defaultAbsolute = await assertReference(curved, absolute)
    assert.deepStrictEqual(defaultAbsolute, await assertReference(curved, { ...absolute, linearDeflection: 0.001, angularDeflection: 0.5 }))
    const defaultRatio = await assertReference(curved, null)
    assert.notEqual(defaultAbsolute.meshes[0].index.array.length, defaultRatio.meshes[0].index.array.length)
    for (const params of [
        { linearDeflectionType: 'ABSOLUTE_VALUE' },
        { linearUnit: 'METER' },
        { linearUnit: 'metre' },
        { linearUnit: 'unknown', linearDeflectionType: 'unknown' },
        Object.create({ linearUnit: 'foot', linearDeflectionType: 'absolute_value', linearDeflection: -3, angularDeflection: 0 })
    ]) {
        assert.deepStrictEqual(await assertReference(curved, params), defaultRatio)
    }
})

test('the public binding distinguishes unknown enum strings, byte strings and rejected parameter types before loading the file', async () => {
    const reference = await referencePromise
    const encoder = new TextEncoder()
    const unit = encoder.encode('meter')
    const mode = new Int8Array(encoder.encode('absolute_value'))
    const canonical = await assertReference(plane, { ...absolute, linearUnit: 'meter', angularDeflection: 0.5 })
    for (const value of [unit.buffer, encoder.encode('_meter_').subarray(1, 6), new Uint8ClampedArray(unit), new Int8Array(unit)]) {
        const params = { linearUnit: value, linearDeflectionType: mode, angularDeflection: '0.5' }
        assert.deepStrictEqual(await assertReference(plane, params), canonical)
    }
    const defaults = await assertReference(plane, null)
    for (const value of [encoder.encode('\uFEFFmeter'), encoder.encode('meter\0'), Uint8Array.of(0xff)]) {
        assert.deepStrictEqual(await assertReference(plane, { linearUnit: value }), defaults)
    }
    for (const input of [plane, new Uint8Array()]) {
        for (const key of ['linearUnit', 'linearDeflectionType']) {
            for (const value of [null, undefined, 17, {}, ['meter'], new Uint16Array(3), new DataView(unit.buffer)]) {
                const params = { [key]: value }
                const error = { name: 'BindingError', message: 'Cannot pass non-string to std::string' }
                assert.throws(() => reference.ReadStepFile(input, params), error)
                await assert.rejects(ReadFile('step', input, params), error)
            }
        }
        for (const value of [1n, Symbol('precision')]) {
            assert.throws(() => reference.ReadStepFile(input, { linearDeflection: value }), TypeError)
            await assert.rejects(ReadStepFile(input, { linearDeflection: value }), TypeError)
        }
    }
})

test('signed zero, negative ratios and positive ratios below the tolerance use one millimetre in each output unit', async () => {
    for (const [linearUnit, millimeters] of [['millimeter', 1], ['centimeter', 10], ['meter', 1000], ['inch', 25.4], ['foot', 304.8]]) {
        const fallback = await assertReference(curved, { ...absolute, linearUnit, linearDeflection: 1 / millimeters })
        for (const linearDeflection of [-0.7, -0, 0, 1e-20]) {
            const ratio = await assertReference(curved, { linearUnit, linearDeflection })
            assert.deepStrictEqual(ratio, fallback)
        }
    }
})

/** Combines independent representations with disjoint entity numbers in one transfer. */
function combineRoots(first, second) {
    const data = second.match(/DATA;([\s\S]+?)ENDSEC;/)[1].replace(/#(\d+)/g, (_, id) => `#${1000 + Number(id)}`)
    return first.replace('DATA;', `DATA;${data}`)
}

test('transfer and void free-shape bounds determine whether the reference mesher sees invalid parameters', async () => {
    const text = new TextDecoder().decode(plane)
    const bytes = (source) => new TextEncoder().encode(source)
    const frameId = text.match(/(#\d+)=AXIS2_PLACEMENT_3D/)[1]
    const pointId = text.match(/(#\d+)=CARTESIAN_POINT/)[1]
    const item = (id) => text.replace(/MANIFOLD_SURFACE_SHAPE_REPRESENTATION\('',\(#\d+\),/, `SHAPE_REPRESENTATION('',(${id}),`)
    const frame = item(frameId)
    const standalonePoint = item(pointId)
    const pointSet = item('#990').replace('DATA;', `DATA;\n#990=GEOMETRIC_SET('',(${pointId}));`)
    const empty = text.replace(/DATA;[\s\S]*ENDSEC;/, "DATA;\n#1=APPLICATION_CONTEXT('');\nENDSEC;")
    for (const params of [null, { angularDeflection: 0 }, { ...absolute, linearDeflection: 0 }]) {
        assert.deepStrictEqual(await assertReference(bytes(empty), params), { success: false })
    }
    for (const source of [frame, standalonePoint, combineRoots(frame, standalonePoint)]) {
        assert.deepStrictEqual((await assertReference(bytes(source), { angularDeflection: 0 })).root.children, [])
        await assertInvalid(bytes(source), { ...absolute, angularDeflection: 0 })
    }
    const transferredPoint = await assertReference(bytes(pointSet), null)
    assert.equal(transferredPoint.root.children.length, 1)
    assert.equal(transferredPoint.meshes.length, 0)
    for (const source of [pointSet, combineRoots(text, frame), combineRoots(frame, text)]) {
        await assertInvalid(bytes(source), { angularDeflection: 0 })
    }
})

test('an assembly occurrence can bind an empty compound when its component has no transferred shape', async () => {
    const assembly = buildRepeatedStepInstanceFixture(plane, [{ origin: [3, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }])
    const source = new TextDecoder().decode(assembly).replace(/^#\d+=(?:SHAPE_DEFINITION_REPRESENTATION|CONTEXT_DEPENDENT_SHAPE_REPRESENTATION)\([^;]+;\n/gm, '')
    const bytes = new TextEncoder().encode(source)
    assert.deepStrictEqual((await assertReference(bytes, { angularDeflection: 0 })).root.children, [])
    const result = await assertReference(bytes, absolute)
    assert.equal(result.root.children.length, 1)
    assert.deepStrictEqual(result.root.children[0].children, [])
    await assertInvalid(bytes, { ...absolute, angularDeflection: 0 })
})

test('unrelated runner range errors retain the existing failed-import result', async () => {
    const result = await ReadStepFile(plane, null, {
        parallelMesh: {
            runMeshJobs() {
                throw new RangeError('independent runner error')
            }
        }
    })
    assert.deepStrictEqual(result, { success: false })
})


test('absolute free-shape meshing keeps occurrence placement, edge owners and the numerical extents exposed to mesh jobs', async () => {
    const separated = buildRepeatedStepInstanceFixture(plane, [
        { origin: [42, -7, 3], zAxis: [0, 0, 1], xAxis: [1, 0, 0] },
        { origin: [-25, 5, -4], zAxis: [0, 1, 0], xAxis: [1, 0, 0] }
    ])
    for (const [linearUnit, unitScale] of [['millimeter', 1], ['inch', 25.4], ['meter', 1000]]) {
        const params = { ...absolute, linearUnit, linearDeflection: 0.13 / unitScale, angularDeflection: 0.63 }
        const direct = await assertReference(separated, params)
        let inspected = 0
        const cloned = await assertReference(separated, params, {
            parallelMesh: {
                async runMeshJobs(jobs, run) {
                    for (const job of jobs) {
                        const data = job.options.meshingSettings
                        assert.equal(data.workingLinearDeflection, params.linearDeflection)
                        assert(data.occurrenceAverageBoundingBoxSize > data.topologyAverageBoundingBoxSize)
                        assert(data.occurrenceMaxBoundingBoxSize > data.topologyMaxBoundingBoxSize)
                        assert(data.documentBoundingBoxCenter.every(Number.isFinite))
                        assert(data.edgeOwnerSamplingInputs.size > 0)
                        inspected++
                    }
                    return Promise.all(jobs.toReversed().map((job) => run(structuredClone(job))))
                }
            }
        })
        assert(inspected >= 2)
        assert.deepStrictEqual(cloned, direct)
    }
})

test('absolute sizing retains separate frame, point and edge roots beside a finite face', async () => {
    const encoder = new TextEncoder()
    const source = new TextDecoder().decode(plane)
    const points = [...source.matchAll(/(#\d+)=CARTESIAN_POINT/g)].map((match) => match[1])
    const frame = source.match(/(#\d+)=AXIS2_PLACEMENT_3D/)[1]
    const rootWith = (item) => source.replace(/MANIFOLD_SURFACE_SHAPE_REPRESENTATION\('',\(#\d+\),/, `SHAPE_REPRESENTATION('',(${item}),`)
    const point = rootWith('#970').replace('DATA;', `DATA;\n#970=GEOMETRIC_SET('',(${points[0]}));`)
    const wire = rootWith('#970').replace('DATA;', `DATA;\n#970=GEOMETRIC_CURVE_SET('',(#971));\n#971=POLYLINE('',(${points[1]},${points[2]}));`)
    for (const separate of [rootWith(frame), point, wire]) {
        for (const input of [combineRoots(source, separate), combineRoots(separate, source)]) {
            const result = await assertReference(encoder.encode(input), { ...absolute, linearUnit: 'foot', linearDeflection: 0.0004, angularDeflection: 0.63 })
            assert.equal(result.root.children.length, 2)
            assert.equal(result.meshes.length, 1)
        }
    }
})
