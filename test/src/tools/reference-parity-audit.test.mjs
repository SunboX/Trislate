import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createImportResultDigest } from '../../../tools/profile-src-import.mjs'
import { canSerializePublicData, compareReferenceMesh, compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { assertReferenceRenderedFace, extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { auditGallery, parseGalleryAuditArguments, selectGalleryModels } from '../../../tools/audit-gallery-reference-parity.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

test('gallery audit accepts explicit importer settings and rejects malformed parameter documents', () => {
    const parameters = { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.01, angularDeflection: 0.37 }
    assert.deepEqual(parseGalleryAuditArguments(['--parameters', JSON.stringify(parameters)]).parameters, parameters)
    assert.equal(parseGalleryAuditArguments(['--parameters=null']).parameters, null)
    assert.equal(parseGalleryAuditArguments(['--strict-render']).strictRender, true)
    assert.equal(parseGalleryAuditArguments(['--exact-attributes']).exactAttributes, true)
    assert.equal(parseGalleryAuditArguments(['--exact-result']).exactResult, true)
    for (const input of ['[]', 'false', '1', '"inch"', '{']) {
        assert.throws(() => parseGalleryAuditArguments([`--parameters=${input}`]))
    }
})

test('gallery audit compares a complete model with the requested output units', async () => {
    const parameters = { linearUnit: 'inch' }
    const report = await auditGallery({ folder: 'step-scenes', model: 'blue-block', parameters })
    assert.equal(report.complete, true)
    assert.equal(report.equal, true)
    assert.equal(report.auditedModels, 1)
    assert.deepEqual(report.settings.parameters, parameters)
    assert.ok(report.models[0].importTimings.srcMs > 0)
    assert.ok(report.models[0].importTimings.wasmMs > 0)
    assert.match(report.models[0].sourceDigest, /^[a-f0-9]{64}$/)
})

/**
 * Stores a generated model below a nested local manifest directory. The manifest key is
 * intentionally distinct from the on-disk hierarchy so audits must resolve the model URL.
 * @param {import('node:test').TestContext} t Test owning cleanup of the temporary files.
 * @param {Uint8Array} bytes Complete STEP document.
 * @returns {Promise<URL>} File URL of the temporary gallery manifest.
 */
async function localGallery(t, bytes) {
    const directory = await mkdtemp(path.join(tmpdir(), 'step-audit-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const nested = path.join(directory, 'parts', 'gears')
    await mkdir(nested, { recursive: true })
    await writeFile(path.join(nested, 'wheel.step'), bytes)
    const model = { name: 'wheel', fileName: 'wheel.step', path: './parts/gears/wheel.step' }
    const manifest = { defaultModelFolder: 'parts', modelFolders: { parts: { modelCount: 1, models: [model] } } }
    const file = path.join(directory, 'models-manifest.json')
    await writeFile(file, JSON.stringify(manifest))
    return pathToFileURL(file)
}

test('gallery audit compares the public oriented-face result with the shipped WASM output', async (t) => {
    const wheel = await readFile(new URL('../../testfiles/step-scenes/gear.step', import.meta.url), 'utf8')
    // Route the first face through an equivalent, forward-oriented occurrence. Its mesh
    // must survive even when a comparison reader omits that occurrence from the shell.
    const occurrence = 1 + Math.max(...Array.from(wheel.matchAll(/^#(\d+)=/gm), (match) => Number(match[1])))
    const first = wheel.match(/CLOSED_SHELL\('',\((#\d+),/)[1]
    const variant = wheel
        .replace(`CLOSED_SHELL('',(${first},`, `CLOSED_SHELL('',(#${occurrence},`)
        .replace(/ENDSEC;\s*END-ISO/, `#${occurrence}=ORIENTED_FACE('',*,${first},.T.);\nENDSEC;\nEND-ISO`)
    const bytes = new TextEncoder().encode(variant)
    const source = await ReadStepFile(bytes)
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    const expected = compareReferenceResults(source, reference.ReadStepFile(bytes, null), { exactResult: true })
    const report = await auditGallery({ exactResult: true }, await localGallery(t, bytes))

    // Four sides per tooth, six shaft walls, and both caps.
    assert.deepEqual(source.meshes.map((mesh) => mesh.brep_faces.length), [16 * 4 + 6 + 2])
    assert.deepEqual(source, await ReadStepFile(new TextEncoder().encode(wheel)))
    assert.equal(report.complete, true)
    assert.equal(report.models[0].sourceDigest, createImportResultDigest(source))
    assert.equal(report.models[0].equal, expected.equal)
    assert.equal(report.equal, expected.equal)
})

test('gallery audit resolves model URLs relative to the manifest for nested fixture folders', async (t) => {
    const bytes = await readFile(new URL('../../testfiles/step-scenes/gear.step', import.meta.url))
    const report = await auditGallery({ folder: 'parts', model: 'wheel', strictRender: true }, await localGallery(t, bytes))
    assert.equal(report.complete, true)
    assert.equal(report.equal, true)
    assert.equal(report.auditedModels, 1)
    assert.equal(report.models[0].model, 'parts/wheel.step')
})

test('gallery audit decodes escaped file names in manifest model URLs', async () => {
    const report = await auditGallery({ folder: 'step-scenes', model: 'precision bushing', strictRender: true })
    assert.equal(report.complete, true)
    assert.equal(report.equal, true)
    assert.equal(report.auditedModels, 1)
})

/**
 * Creates a tiny public mesh with one intentionally unused vertex.
 * @returns {import('../../../src/api/types.mjs').ImportMesh} Fresh triangle mesh for mutation by a test.
 */
function mesh() {
    return {
        name: 'part',
        color: [1, 0, 0],
        attributes: {
            position: { array: [0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 2, 2] },
            normal: { array: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1] }
        },
        index: { array: [0, 1, 2] },
        brep_faces: [{ first: 0, last: 0, color: null }]
    }
}

/**
 * Applies a node permutation without changing graph, face ownership or retained multiplicities.
 * @param {import('../../../src/api/types.mjs').ImportMesh} source Mesh with position and normal triplets.
 * @param {number[]} order Vertex order, expressed as original indexes.
 * @returns {import('../../../src/api/types.mjs').ImportMesh} Copy of the mesh with corresponding triangle indexes.
 */
function reorder(source, order) {
    const result = structuredClone(source)
    for (const name of ['position', 'normal']) {
        result.attributes[name].array = order.flatMap((index) => source.attributes[name].array.slice(index * 3, index * 3 + 3))
    }
    result.index.array = source.index.array.map((index) => order.indexOf(index))
    return result
}

/**
 * Wraps a mesh in a successful import result.
 * @param {import('../../../src/api/types.mjs').ImportMesh} [value=mesh()] Mesh to expose as a single part.
 * @returns {import('../../../src/api/types.mjs').ImportResult} Test import containing the supplied mesh.
 */
function result(value = mesh()) {
    return { success: true, root: { name: '', meshes: [0], children: [] }, meshes: [value] }
}

test('complete result audit checks the original buffers, signed zeros and public metadata', () => {
    const reference = result()
    const options = { exactResult: true }
    assert.equal(compareReferenceResults(structuredClone(reference), reference, options).equal, true)
    assert.equal(compareReferenceResults(result(reorder(mesh(), [3, 2, 0, 1])), reference, options).equal, false)
    const source = structuredClone(reference)
    source.meshes[0].attributes.normal.array[0] = -0
    source.diagnostics = ['Additional importer diagnostic']
    const report = compareReferenceResults(source, reference, options)
    assert.equal(report.equal, false)
    assert.equal(report.differences.count, 2)
    assert.ok(report.differences.samples.find((s) => s.path === 'meshes[0].attributes.normal.array[0]' && s.sourceNegativeZero))
    assert.ok(report.differences.samples.find((s) => s.path === 'diagnostics' && s.referenceMissing))
    assert.equal(compareReferenceResults({ success: false }, { success: false }, options).equal, false)
})

test('complete result audit reports the first reordered field of each nested record', () => {
    const reference = result()
    const source = structuredClone(reference)
    const { position, normal } = source.meshes[0].attributes
    source.meshes[0].attributes = { normal, position }
    const face = source.meshes[0].brep_faces[0]
    source.meshes[0].brep_faces[0] = { last: face.last, first: face.first, color: face.color }
    assert.equal(compareReferenceResults(source, reference, { strictRender: true, exactAttributes: true }).equal, true)
    const report = compareReferenceResults(source, reference, { exactResult: true })
    assert.equal(report.equal, false)
    assert.equal(report.publicResultEqual, false)
    assert.deepEqual(report.differences, {
        count: 2,
        samples: [
            { path: 'meshes[0].attributes', kind: 'property-order', index: 0, source: 'normal', reference: 'position' },
            { path: 'meshes[0].brep_faces[0]', kind: 'property-order', index: 0, source: 'last', reference: 'first' }
        ]
    })
})

test('complete result audit inspects non-enumerable and symbol keys within mixed arrays', () => {
    const first = Symbol('first')
    const second = Symbol('second')
    const reference = result()
    const source = structuredClone(reference)
    reference.detail = [1, { 'face.data': { [first]: 1, [second]: 2 } }]
    source.detail = [1, { 'face.data': { [second]: 2, [first]: 1 } }]
    Object.defineProperty(source.detail[1], 'extra', { value: undefined })
    const report = compareReferenceResults(source, reference, { exactResult: true })
    assert.equal(report.equal, false)
    assert.deepEqual(report.differences.samples, [
        { path: 'detail[1].extra', source: null, reference: null, referenceMissing: true },
        { path: 'detail[1]["face.data"]', kind: 'property-order', index: 0, source: 'Symbol(second)', reference: 'Symbol(first)' }
    ])
})

test('complete result audit compares indexed accessors and every array descriptor without running getters', () => {
    const source = { success: true, data: [4, 2, undefined] }
    const reference = { success: true, data: [4, 2, undefined] }
    let reads = 0
    /** Fails immediately if the audit reads an indexed or named accessor. */
    function forbidden() {
        reads++
        throw new Error('array getter was invoked')
    }
    for (const object of [source.data, reference.data]) {
        Object.defineProperty(object, '0', { get: forbidden, set: forbidden, enumerable: true, configurable: true })
        Object.defineProperty(object, 'metadata', { get: forbidden, configurable: true })
    }
    const options = { exactResult: true }
    assert.equal(compareReferenceResults(source, reference, options).equal, true)

    Object.defineProperty(source.data, '0', { set: undefined, configurable: true })
    Object.defineProperty(source.data, '1', { writable: false, enumerable: false })
    Object.defineProperty(source.data, '2', { get: forbidden })
    Object.defineProperty(source.data, 'length', { writable: false })
    Object.defineProperty(source.data, 'metadata', { get: undefined })
    const { differences } = compareReferenceResults(source, reference, options)
    assert.deepEqual(
        differences.samples.map(({ path, attribute }) => [path, attribute]),
        [
            ['data[0]', 'set'],
            ['data[1]', 'enumerable'],
            ['data[2]', 'kind'],
            ['data.length', 'writable'],
            ['data.metadata', 'get']
        ]
    )
    Object.defineProperty(reference.data, '1', { enumerable: false })
    assert.ok(
        compareReferenceResults(source, reference, options).differences.samples.some(
            (entry) => entry.path === 'data[1]' && entry.attribute === 'writable'
        )
    )
    assert.equal(reads, 0)
})

test('complete result audit checks hidden string/symbol array metadata in own-key order even when a numeric position also differs', () => {
    const a = Symbol('a')
    const b = Symbol('b')
    const source = { success: true, samples: [0, 7] }
    const reference = { success: true, samples: [0, 7] }
    for (const [object, order] of [
        [source.samples, ['second', 'first', b, a]],
        [reference.samples, ['first', 'second', a, b]]
    ]) {
        for (const key of order) {
            Object.defineProperty(object, key, { value: 2, configurable: true })
        }
    }
    const options = { exactResult: true }
    assert.deepEqual(compareReferenceResults(source, reference, options).differences.samples, [
        { path: 'samples', kind: 'property-order', index: 3, source: 'second', reference: 'first' }
    ])
    Object.defineProperty(source.samples, a, { value: 3 })
    source.samples[0] = -0
    source.samples.extra = undefined
    const differences = compareReferenceResults(source, reference, options).differences
    assert.equal(differences.count, 4)
    assert.ok(differences.samples.some((d) => d.path === 'samples[0]' && d.sourceNegativeZero))
    assert.ok(differences.samples.some((d) => d.path === 'samples[Symbol(a)]' && d.source === 3 && d.reference === 2))
    assert.ok(differences.samples.some((d) => d.path === 'samples.extra' && d.referenceMissing))
})

test('complete result audit distinguishes sparse array holes, owned undefined values and hidden fields at the array index limit', () => {
    const source = { success: true, samples: Array(0xffffffff) }
    const reference = { success: true, samples: Array(0xffffffff) }
    source.samples[0xfffffffe] = reference.samples[0xfffffffe] = 7
    const options = { exactResult: true }
    assert.equal(compareReferenceResults(source, reference, options).equal, true)
    source.samples[2] = undefined
    source.samples[0xfffffffe] = undefined
    reference.samples[19] = undefined
    Object.defineProperty(source.samples, '4294967295', { value: 11 })
    const differences = compareReferenceResults(source, reference, options).differences
    assert.equal(differences.count, 4)
    assert.ok(differences.samples.some((d) => d.path === 'samples[2]' && d.referenceMissing))
    assert.ok(differences.samples.some((d) => d.path === 'samples[19]' && d.sourceMissing))
    assert.ok(differences.samples.some((d) => d.path === 'samples[4294967294]' && d.sourceUndefined && !d.sourceMissing))
    assert.ok(differences.samples.some((d) => d.path === 'samples["4294967295"]' && d.referenceMissing))
})

test('exact-result audit preserves ordinary JSON digests and produces passive diagnostics for accessor-bearing arrays', () => {
    const options = { exactResult: true }
    const shared = { p: [1, -0, undefined] }
    assert.equal(canSerializePublicData({ first: shared, second: shared }), true)
    const sparse = Array(0xffffffff)
    assert.equal(canSerializePublicData(sparse), false)
    const cyclic = []
    cyclic.push(cyclic)
    assert.equal(canSerializePublicData(cyclic), false)
    let reads = 0
    /** JSON serialization must never call this accessor or export hook. */
    function forbidden() {
        reads++
        throw new Error('an accessor was invoked')
    }
    const data = Object.defineProperty([], '0', { get: forbidden })
    const hooked = Object.defineProperty({}, 'toJSON', { value: forbidden })
    const reference = { success: true }
    const source = { success: true, data, hooked }
    assert.equal(canSerializePublicData(source), false)
    assert.equal(canSerializePublicData(hooked), false)
    const comparison = compareReferenceResults(source, reference, options)
    assert.deepEqual(JSON.parse(JSON.stringify(comparison)).differences.samples, [
        { path: 'data', source: '[array]', reference: null, referenceMissing: true },
        { path: 'hooked', source: '[object]', reference: null, referenceMissing: true }
    ])
    assert.equal(reads, 0)
})

test('complete result audit compares hidden metadata values and accessor descriptors without calling getters', () => {
    const reference = result()
    const source = structuredClone(reference)
    let reads = 0
    /**
     * Records accidental reads of metadata accessors.
     * @returns {never} Always fails the test.
     * @throws {Error} On every property read.
     */
    const getter = () => {
        reads++
        throw new Error('metadata getter was invoked')
    }
    const sourceData = { nodes: [{ coordinates: [1, 0] }] }
    const referenceData = { nodes: [{ coordinates: [1, 0] }] }
    for (const [root, data] of [
        [source.root, sourceData],
        [reference.root, referenceData]
    ]) {
        Object.defineProperty(root, 'detail', { value: data })
        Object.defineProperty(data, 'precision', { value: 9, configurable: true })
        Object.defineProperty(data, 'getter', { get: getter, configurable: true })
        Object.defineProperty(root, 'published', { get: getter, enumerable: true })
    }
    const options = { exactResult: true }
    assert.equal(compareReferenceResults(source, reference, options).equal, true)
    sourceData.nodes[0].coordinates[1] = -0
    Object.defineProperty(sourceData, 'precision', { value: 7 })
    let report = compareReferenceResults(source, reference, options)
    assert.equal(report.equal, false)
    assert.equal(report.differences.count, 2)
    assert.ok(report.differences.samples.some((entry) => entry.path === 'root.detail.nodes[0].coordinates[1]' && entry.sourceNegativeZero))
    assert.ok(
        report.differences.samples.some((entry) => entry.path === 'root.detail.precision' && entry.source === 7 && entry.reference === 9)
    )

    Object.defineProperty(sourceData, 'getter', { get: () => 4, configurable: true })
    Object.defineProperty(sourceData, 'only', { get: getter })
    Object.defineProperty(sourceData, 'flag', { value: true, enumerable: true })
    Object.defineProperty(referenceData, 'flag', { value: true })
    report = compareReferenceResults(source, reference, options)
    assert.ok(report.differences.samples.some((entry) => entry.path === 'root.detail.getter' && entry.attribute === 'get'))
    assert.ok(report.differences.samples.some((entry) => entry.path === 'root.detail.only' && entry.referenceMissing))
    assert.ok(report.differences.samples.some((entry) => entry.path === 'root.detail.flag' && entry.attribute === 'enumerable'))
    assert.equal(reads, 0)
})

test('strict audit permits bijective reindexing and cyclic triangle rotation', () => {
    const reference = mesh()
    const source = reorder(reference, [3, 2, 0, 1])
    source.index.array = [3, 1, 2]
    const report = compareReferenceMesh(source, reference)
    assert.equal(report.equal, true)
    assert.deepEqual(report.retainedNodes, { source: 4, reference: 4, sourceUnused: 1, referenceUnused: 1 })
})

test('strict audit rejects reversed winding despite identical vertices, totals and area', () => {
    const source = mesh()
    source.index.array = [0, 2, 1]
    assert.equal(compareReferenceMesh(source, mesh()).connectivity.status, 'different-connectivity')
})

test('strict audit includes unused retained positions and normals', () => {
    for (const name of ['position', 'normal']) {
        const source = mesh()
        source.attributes[name].array[9] += 0.01
        const report = compareReferenceMesh(source, mesh())
        assert.equal(report.equal, false)
        assert.equal(report.unmatchedSourceNodes.count, 1)
        if (name === 'normal') {
            assert.equal(report.positionConnectivity.status, 'equal')
        }
    }
})

test('strict audit cannot collapse duplicate retained vertex/normal multiplicity', () => {
    const reference = mesh()
    reference.attributes.position.array.push(2, 2, 2, 3, 3, 3)
    reference.attributes.normal.array.push(0, 0, 1, 0, 0, 1)
    const source = structuredClone(reference)
    source.attributes.position.array.splice(15, 3, 2, 2, 2)
    assert.equal(compareReferenceMesh(source, reference).equal, false)
})

test('strict audit preserves oriented triangle multiplicity rather than Set membership', () => {
    const reference = mesh()
    reference.index.array = [0, 1, 2, 0, 1, 2, 0, 2, 1]
    reference.brep_faces[0].last = 2
    const source = structuredClone(reference)
    source.index.array = [0, 1, 2, 0, 2, 1, 0, 2, 1]
    assert.equal(compareReferenceMesh(source, reference).equal, false)
})

test('strict audit finds a graph bijection among coincident retained nodes', () => {
    const reference = mesh()
    reference.attributes.position.array.push(0, 0, 0)
    reference.attributes.normal.array.push(0, 0, 1)
    reference.index.array = [0, 1, 2, 4, 2, 1]
    reference.brep_faces[0].last = 1
    const source = reorder(reference, [4, 1, 2, 3, 0])
    assert.equal(compareReferenceMesh(source, reference).equal, true)
    assertReferenceRenderedFace(extractPublicFace(source, 0), extractPublicFace(reference, 0))
    source.index.array = [4, 1, 2, 4, 2, 1]
    assert.equal(compareReferenceMesh(source, reference).equal, false)
})

test('rendered face comparison retains its tighter reference normal tolerance', () => {
    const source = mesh()
    source.attributes.normal.array[0] = 2e-7
    assert.equal(compareReferenceMesh(source, mesh()).equal, true)
    assert.equal(compareReferenceMesh(source, mesh(), { normalTolerance: 1e-7 }).equal, false)
    assert.throws(() => assertReferenceRenderedFace(extractPublicFace(source, 0), extractPublicFace(mesh(), 0)))
})

test('strict audit retains connectivity identity among indistinguishable nodes with equal incidence degree', () => {
    const reference = mesh()
    reference.attributes.position.array = Array(18).fill(0)
    reference.attributes.normal.array = Array.from({ length: 6 }, () => [0, 0, 1]).flat()
    // Degenerate triangles encode a six-node cycle versus two three-node cycles.
    reference.index.array = [0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5, 0, 0]
    reference.brep_faces[0].last = 5
    const source = structuredClone(reference)
    source.index.array = [0, 1, 1, 1, 2, 2, 2, 0, 0, 3, 4, 4, 4, 5, 5, 5, 3, 3]
    assert.equal(compareReferenceMesh(source, reference).connectivity.status, 'different-connectivity')
})

test('strict audit enforces vector tolerances across spatial cell boundaries', () => {
    const source = mesh()
    source.attributes.position.array[0] = -0.5e-9
    source.attributes.normal.array[0] = 0.5e-6
    const report = compareReferenceMesh(source, mesh())
    assert.equal(report.equal, true)
    assert.equal(report.attributes.position.float32DifferentScalars, 1)
    source.attributes.position.array[1] = 0.9e-9
    assert.equal(compareReferenceMesh(source, mesh()).equal, false)
})

test('strict audit reports signed-zero float32 differences without treating them as distance failures', () => {
    const source = mesh()
    source.attributes.normal.array[0] = -0
    const report = compareReferenceMesh(source, mesh())
    assert.equal(report.equal, true)
    assert.equal(report.attributes.normal.float32DifferentScalars, 1)
    assert.equal(report.attributes.normal.float32SignedZeroDifferences, 1)
    assert.equal(compareReferenceMesh(source, mesh(), { strictRender: true }).equal, true)
})

test('exact attribute audit rejects signed zeros and double residuals hidden by Float32 rounding', () => {
    for (const name of ['position', 'normal']) {
        for (const [index, value] of [
            [0, -0],
            [2, name === 'normal' ? 1 + Number.EPSILON : Number.MIN_VALUE]
        ]) {
            const source = mesh()
            source.attributes[name].array[index] = value
            const report = compareReferenceMesh(source, mesh(), { strictRender: true, exactAttributes: true })
            assert.equal(report.equal, false)
            assert.equal(report.exactAttributesEqual, false)
            assert.equal(report.attributes[name].exactDifferentScalars, 1)
            assert.equal(report.attributes[name].exactSamples.length, 1)
        }
    }
    assert.equal(compareReferenceMesh(mesh(), mesh(), { strictRender: true, exactAttributes: true }).equal, true)
})

test('exact attribute audit finds the raw-value bijection among coincident nodes', () => {
    const reference = mesh()
    reference.attributes.position.array.push(0, 0, 0)
    reference.attributes.normal.array.push(-0, 0, 1)
    reference.index.array = [0, 1, 2, 4, 1, 2]
    reference.brep_faces[0].last = 1
    const source = reorder(reference, [4, 1, 2, 3, 0])
    assert.equal(compareReferenceMesh(source, reference, { strictRender: true, exactAttributes: true }).equal, true)
})

test('render audit rejects Float32 residuals below vector tolerances and records their maximum delta', () => {
    const source = mesh()
    source.attributes.normal.array[0] = 1e-8
    const report = compareReferenceMesh(source, mesh(), { strictRender: true })
    assert.equal(compareReferenceMesh(source, mesh()).equal, true)
    assert.equal(report.equal, false)
    assert.equal(report.renderingEqual, false)
    assert.equal(report.attributes.normal.maximumFloat32Delta, Math.fround(1e-8))
})

test('render audit retains triangle stream order while permitting a bijective node reindexing', () => {
    const reference = mesh()
    reference.index.array = [0, 1, 2, 1, 3, 2]
    reference.brep_faces[0].last = 1
    const source = reorder(reference, [3, 2, 0, 1])
    assert.equal(compareReferenceMesh(source, reference, { strictRender: true }).equal, true)
    source.index.array = [...source.index.array.slice(3), ...source.index.array.slice(0, 3)]
    assert.equal(compareReferenceMesh(source, reference).equal, true)
    const report = compareReferenceMesh(source, reference, { strictRender: true })
    assert.equal(report.equal, false)
    assert.equal(report.triangleOrder.differentTriangles, 2)
})

test('strict audit fails closed for import errors, zero or mismatched meshes and hierarchy changes', () => {
    const reference = result()
    for (const source of [
        { ...result(), success: false },
        { ...result(), meshes: [] },
        { ...result(), meshes: [mesh(), mesh()] },
        { ...result(), root: { name: 'changed', meshes: [0], children: [] } }
    ]) {
        assert.equal(compareReferenceResults(source, reference).equal, false)
    }
    assert.equal(compareReferenceResults({ ...result(), meshes: [] }, { ...reference, meshes: [] }).equal, false)
    assert.equal(compareReferenceResults({ ...result(), root: null }, { ...reference, root: null }).equal, false)
})

test('strict audit compares names, colors and exact face spans', () => {
    for (const mutate of [
        (source) => {
            source.name = 'changed'
        },
        (source) => {
            source.color[0] = 0.5
        },
        (source) => {
            source.brep_faces[0].color = [0, 0, 0]
        },
        (source) => {
            source.brep_faces[0].last = -1
        }
    ]) {
        const source = mesh()
        mutate(source)
        assert.equal(compareReferenceMesh(source, mesh()).equal, false)
    }
    const source = mesh()
    source.name = 'changed'
    const report = compareReferenceMesh(source, mesh())
    assert.deepEqual(report.metadataDifferences, { count: 1, samples: [{ path: 'name', source: 'changed', reference: 'part' }] })
})

test('strict audit rejects malformed arrays and reports exhausted searches as failures', () => {
    const source = mesh()
    source.index.array[0] = 100
    assert.equal(compareReferenceMesh(source, mesh()).equal, false)
    const limited = compareReferenceMesh(mesh(), mesh(), { maximumAttempts: 0 })
    assert.equal(limited.equal, false)
    assert.equal(limited.connectivity.status, 'search-limit')
})

test('gallery selection includes the entire default folder and allows explicit alternate selections', () => {
    const a = { name: 'first', fileName: 'first.step' }
    const b = { name: 'second', fileName: 'second.stp', knownReferenceIssues: [{ importerKey: 'wasm' }] }
    const manifest = {
        defaultModelFolder: 'parts',
        modelFolders: {
            parts: { modelCount: 2, models: [a, b] },
            controls: { modelCount: 1, models: [b] }
        }
    }
    assert.deepEqual(selectGalleryModels(manifest), [{ ...a, folderName: 'parts' }, { ...b, folderName: 'parts' }])
    assert.deepEqual(selectGalleryModels(manifest, { folder: 'controls', model: 'second.stp' }), [{ ...b, folderName: 'controls' }])
    assert.throws(() => selectGalleryModels(manifest, { model: 'absent' }))
    assert.throws(() => selectGalleryModels(manifest, { folder: 'absent' }))
    manifest.modelFolders.parts.modelCount += 1
    assert.throws(() => selectGalleryModels(manifest), /modelCount mismatch/)
})
