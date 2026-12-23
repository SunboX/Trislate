import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadFile } from '../../../src/api/read-file.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { materializeFaceOccurrences } from '../helpers/explicit-face-occurrences.mjs'
import { createStyledFace } from '../helpers/styled-face-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = createRequire(import.meta.url)(REFERENCE_MODULE)()
const outer = [[0, 0, 0], [6, 0, 0], [6, 4, 0], [0, 4, 0]]
const hole = [[1, 1, 0], [1, 3, 0], [3, 3, 0], [3, 1, 0]]

/** Builds a planar face with a rectangular opening, optionally shared with a separate shell. */
function createOrientedSheet({ faceSameSense = true, faceted = false, orientations = [], keepOriginal = false, invalid = null } = {}) {
    const { bytes, faceId } = createPlanarWireFixture([...outer, ...hole], [[0, 1, 2, 3], [4, 5, 6, 7]], {
        faceted,
        faceSameSense,
        boundSameSense: faceSameSense
    })
    const source = new TextDecoder().decode(bytes)
    let next = Math.max(...[...source.matchAll(/^#(\d+)=/gm)].map((match) => Number(match[1]))) + 1
    const extra = []
    let occurrence = faceId
    for (const sense of orientations) {
        const id = next++
        extra.push(`#${id}=ORIENTED_FACE('',*,#${occurrence},.${sense ? 'T' : 'F'}.);`)
        occurrence = id
    }
    let exchange = source.replace(`OPEN_SHELL('',(#${faceId}))`, `OPEN_SHELL('',(#${occurrence}))`)
    if (keepOriginal) {
        const shell = next++
        extra.push(`#${shell}=OPEN_SHELL('',(#${faceId}));`)
        exchange = exchange.replace(/SHELL_BASED_SURFACE_MODEL\('',\((#\d+)\)\)/, `SHELL_BASED_SURFACE_MODEL('',($1,#${shell}))`)
    }
    if (invalid) {
        const id = next++
        const target = invalid === 'cycle' ? id : next
        extra.push(`#${id}=ORIENTED_FACE('',*,#${target},.F.);`)
        exchange = exchange.replace(`OPEN_SHELL('',(#${occurrence}))`, `OPEN_SHELL('',(#${id},#${occurrence}))`)
    }
    return new TextEncoder().encode(exchange.replace('ENDSEC;\nEND-ISO', `${extra.join('\n')}\nENDSEC;\nEND-ISO`))
}

/** Checks the signed area from the actual triangle winding and every exported vertex normal. */
function assertSheetGeometry(mesh, normalZ, millimetersPerOutputUnit) {
    assert.equal(mesh.brep_faces.length, 1)
    const positions = mesh.attributes.position.array
    const normals = mesh.attributes.normal.array
    let area = 0
    for (let index = 0; index < mesh.index.array.length; index += 3) {
        const [a, b, c] = mesh.index.array.slice(index, index + 3).map((id) => positions.slice(3 * id, 3 * id + 3))
        area += ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2
    }
    assert.ok(Math.abs(area * millimetersPerOutputUnit ** 2 - normalZ * (6 * 4 - 2 * 2)) < 1e-9)
    for (let index = 2; index < normals.length; index += 3) assert.equal(normals[index], normalZ)
}

for (const faceted of [false, true]) {
    for (const faceSameSense of [false, true]) {
        for (const orientations of [[true], [false], [false, false]]) {
            test(`oriented face preserves its opening and composes its normal (polyloop=${faceted}, face=${faceSameSense}, uses=${orientations})`, async () => {
                const bytes = createOrientedSheet({ faceted, faceSameSense, orientations })
                const explicitlyOriented = materializeFaceOccurrences(bytes)
                const normal = orientations.reduce((sign, forward) => forward ? sign : -sign, faceSameSense ? 1 : -1)
                const actual = await ReadStepFile(bytes, null)
                assert.equal(actual.meshes.length, 1)
                assertSheetGeometry(actual.meshes[0], normal, 1)
                assert.deepEqual(actual, (await reference).ReadStepFile(explicitlyOriented, null))
            })
        }
    }
}

test('a reversed use leaves a shared face in its original orientation in another shell and across mesh workers', async () => {
    const bytes = createOrientedSheet({ orientations: [false], keepOriginal: true })
    const params = { linearUnit: 'inch' }
    let transferredJobs = 0
    const runtime = {
        parallelMesh: {
            /** Round-trips payloads through the same structured-clone boundary as a browser worker. */
            async runMeshJobs(jobs, run) {
                transferredJobs += jobs.length
                return Promise.all(jobs.map(async (job) => structuredClone(await run(structuredClone(job)))))
            }
        }
    }
    const actual = await ReadFile('step', bytes, params, runtime)
    assert.ok(transferredJobs > 0)
    assert.equal(actual.meshes.length, 2)
    assertSheetGeometry(actual.meshes[0], -1, 25.4)
    assertSheetGeometry(actual.meshes[1], 1, 25.4)
    assert.deepEqual(actual, (await reference).ReadStepFile(materializeFaceOccurrences(bytes), params))
})

test('compact STEP topology names transfer the same oriented face, edge senses and hole', async () => {
    const sheet = createOrientedSheet({ orientations: [false] })
    const names = {
        ADVANCED_FACE: 'ADVFC',
        ORIENTED_FACE: 'ORNFC',
        FACE_BOUND: 'FCBND',
        FACE_OUTER_BOUND: 'FCOTBN',
        OPEN_SHELL: 'OPNSHL',
        EDGE_CURVE: 'EDGCRV',
        EDGE_LOOP: 'EDGLP',
        ORIENTED_EDGE: 'ORNEDG',
        VERTEX_POINT: 'VRTPNT'
    }
    const compact = new TextDecoder().decode(sheet).replace(/\b[A-Z_]+(?=\()/g, (name) => names[name] ?? name)
    const actual = await ReadStepFile(compact)
    assert.equal(actual.meshes.length, 1)
    assertSheetGeometry(actual.meshes[0], -1, 1)
    assert.deepEqual(actual, (await reference).ReadStepFile(materializeFaceOccurrences(sheet), null))
})

for (const invalid of ['cycle', 'missing']) {
    test(`an oriented face with a ${invalid} reference leaves valid shell faces readable`, async () => {
        const actual = await ReadStepFile(createOrientedSheet({ invalid }), null)
        assert.equal(actual.success, true)
        assert.equal(actual.meshes.length, 1)
        assertSheetGeometry(actual.meshes[0], 1, 1)
    })
}

test('a styled oriented face uses the occurrence color and inherits the underlying face color when unstyled', async () => {
    const source = new TextDecoder().decode(createStyledFace('BOTH', false))
    const faceId = Number(/OPEN_SHELL\('',\(#(\d+)\)\)/.exec(source)[1])
    const occurrenceId = Math.max(...[...source.matchAll(/^#(\d+)=/gm)].map((match) => Number(match[1]))) + 1
    const wrapped = source.replace(`OPEN_SHELL('',(#${faceId}))`, `OPEN_SHELL('',(#${occurrenceId}))`)
        .replace('ENDSEC;\nEND-ISO', `#${occurrenceId}=ORIENTED_FACE('',*,#${faceId},.F.);\nENDSEC;\nEND-ISO`)
    const expectedColor = (await ReadStepFile(new TextEncoder().encode(source), null)).meshes[0].brep_faces[0].color
    assert.ok(expectedColor)
    for (const exchange of [wrapped, wrapped.replace(/(STYLED_ITEM\('',\(#\d+\),)#\d+(\))/, `$1#${occurrenceId}$2`)]) {
        const result = await ReadStepFile(new TextEncoder().encode(exchange), null)
        assert.deepEqual(result.meshes[0].brep_faces[0].color, expectedColor)
    }
})
