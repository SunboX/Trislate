import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { ReadStepFile as readBundle } from '../../../dist/src/index.mjs'
import { buildBoxAssembly } from '../../helpers/box-assembly.mjs'

/**
 * Adds independent malformed and unresolved records to a complete product graph.
 * @param {string} source Generated Part 21 document in record order.
 * @returns {Uint8Array} UTF-8 bytes with mixed delimiters, a broken annotation and an incomplete final record.
 */
function damageMetadata(source) {
    // The semicolon and apparent entity assignment in the string must not resynchronize the scanner.
    const extra = ["#90000=SHAPE_ASPECT('height; #1=',@,#90001,.T.);", "#90001=PROPERTY_DEFINITION('width','',#90002);"]
    const text = source
        .replace('DATA;', ['DATA;', ...extra].join('\n'))
        .replace(/ENDSEC;\nEND-ISO-10303-21;\s*$/, "#90003=DESCRIPTIVE_REPRESENTATION_ITEM('unfinished")
    return new TextEncoder().encode('\uFEFF' + text.replaceAll('\n', '\r\n'))
}

for (const unit of ['millimeter', 'inch']) {
    for (const forward of [false, true]) {
        test(`recovery isolates broken records in a nested ${unit} assembly with ${forward ? 'forward' : 'backward'} references`, async () => {
            const name = "Frame 'Δ'; #8="
            const bytes = buildBoxAssembly({
                name,
                unit,
                forward,
                nested: true,
                groups: [
                    {
                        name: 'Bar',
                        count: 1,
                        positions: [
                            [1, 2, -1],
                            [-5, 6, 2]
                        ]
                    },
                    { name: 'Plate', count: 1, positions: [[9, -4, 0]] }
                ]
            })
            const source = new TextDecoder().decode(bytes)
            const control = await ReadStepFile(bytes, null, { recover: false })
            assert.equal(control.success, true)
            assert.equal(control.root.children[0].name, name)
            assert.deepEqual(
                control.meshes.map((mesh) => mesh.brep_faces.length),
                [6, 6, 6]
            )

            const face = source.match(/#(\d+)=ADVANCED_FACE[^;]+;/)
            assert.ok(face)
            for (const omitFace of [false, true]) {
                const input = damageMetadata(omitFace ? source.replace(face[0], '') : source)
                const result = await ReadStepFile(input)
                assert.equal(result.success, true)
                assert.deepEqual(await readBundle(input), result)
                assert.deepEqual(result.root, control.root)
                assert.ok(result.diagnostics.some((entry) => entry.stage === 'parse' && Number.isInteger(entry.offset)))
                const missing = result.diagnostics.filter((entry) => entry.stage === 'link').map((entry) => entry.entityId)
                assert.deepEqual(new Set(missing), new Set(omitFace ? [90002, Number(face[1])] : [90002]))
                if (omitFace) {
                    // Both occurrences of the shared definition lose the same face. The independent part remains complete.
                    assert.deepEqual(
                        result.meshes.map((mesh) => mesh.brep_faces.length),
                        [5, 5, 6]
                    )
                    assert.deepEqual(
                        result.meshes.map((mesh) => mesh.index.array.length / 3),
                        [10, 10, 12]
                    )
                    assert.deepEqual(result.meshes[2], control.meshes[2])
                } else {
                    assert.deepEqual(result.meshes, control.meshes)
                }
                assert.equal((await ReadStepFile(input, null, { recover: false })).success, false)
            }
        })
    }
}
