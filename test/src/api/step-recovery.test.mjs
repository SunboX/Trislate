import { StepEntityLinker } from '../../../src/step/linker.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'

/** Creates a non-square, translated surface for record-recovery tests. */
function surfaceSource() {
    return new TextDecoder().decode(
        createPlanarWireFixture(
            [
                [3, -5, 0],
                [10, -5, 0],
                [10, -2, 0],
                [3, -2, 0]
            ],
            [[0, 1, 2, 3]]
        ).bytes
    )
}

/** Retains the complete observable geometry contract while permitting recovery diagnostics. */
async function assertRecovered(source) {
    const clean = await ReadStepFile(surfaceSource())
    const result = await ReadStepFile(source)
    assert.equal(result.success, true)
    assert.deepEqual(result.meshes, clean.meshes)
    assert.deepEqual(result.root, clean.root)
    assert.ok(result.diagnostics.length > 0)
    return result
}

test('keeps valid geometry when an unrelated record contains invalid lexical or argument syntax', async () => {
    for (const record of [
        '#10000=UNSUPPORTED_RECORD(@);',
        '#10000=UNSUPPORTED_RECORD(,);',
        '#10000=UNSUPPORTED_RECORD(#-12);',
        "#10000=UNSUPPORTED_RECORD('literal ; #10001=FAKE(1);',@);"
    ]) {
        const source = surfaceSource().replace('DATA;', `DATA;\n${record}`)
        await assertRecovered(source)
        assert.equal((await ReadStepFile(source, null, { recover: false })).success, false)
        assert.throws(() => parseStep(source), SyntaxError)
    }
})

test('preserves complete records before truncated trailing data and a missing section terminator', async () => {
    for (const trailer of ['', "#10000=UNSUPPORTED_RECORD('unterminated", '/* unterminated comment']) {
        await assertRecovered(surfaceSource().replace(/ENDSEC;\nEND-ISO-10303-21;$/, trailer))
    }
})

test('turns an unresolved optional reference into null without discarding independent geometry', async () => {
    const source = surfaceSource().replace('DATA;', 'DATA;\n#10000=UNSUPPORTED_RECORD(#987654);')
    const result = await assertRecovered(source)
    assert.ok(result.diagnostics.some((diagnostic) => diagnostic.stage === 'link' && diagnostic.entityId === 987654))
    assert.throws(() => StepEntityLinker.link(parseStep(source)), /Unknown STEP entity reference/)
})

test('links long reference chains and cycles through an entity table without recursion', () => {
    const records = Array.from({ length: 20000 }, (_, index) => `#${index + 1}=UNSUPPORTED_RECORD(#${index + 2});`)
    records.push('#20001=UNSUPPORTED_RECORD(#1);')
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;${records.join('\n')}ENDSEC;END-ISO-10303-21;`
    const document = StepEntityLinker.link(parseStep(source))
    assert.equal(document.entities.size, 20001)
    assert.strictEqual(document.entities.get(20001).linkedArgs[0], document.entities.get(1))
    assert.strictEqual(document.entities.get(1).linkedArgs[0], document.entities.get(2))
})

test('accepts reference case-insensitive keywords and leading-decimal real values without changing labels', async () => {
    const source = surfaceSource().replace(/\b(DATA|HEADER|ENDSEC|CARTESIAN_POINT|DIRECTION)\b/g, (keyword) => keyword.toLowerCase())
    const clean = await ReadStepFile(surfaceSource())
    assert.deepEqual(await ReadStepFile(source), clean)
    const parsed = parseStep("ISO-10303-21;HEADER;ENDSEC;DATA;#1=POINT( .25, -.5, +.75, .t.,'MiXeD');ENDSEC;END-ISO-10303-21;")
    assert.deepEqual(parsed.entities.get(1).args, [0.25, -0.5, 0.75, '.T.', 'MiXeD'])
})

test('does not replace a missing face support with fabricated geometry', async () => {
    const source = surfaceSource()
    const record = source.match(/#\d+=ADVANCED_FACE\('',(\(#[\d, #]+\)),#\d+,\.T\.\);/)
    assert.ok(record)
    const added = `#10000=ADVANCED_FACE('',${record[1]},#987654,.T.);`
    const damaged = source
        .replace(/(OPEN_SHELL\('',\()(#[\d, #]+)(\)\))/, '$1$2,#10000$3')
        .replace('ENDSEC;\nEND-ISO', `${added}\nENDSEC;\nEND-ISO`)
    const result = await ReadStepFile(damaged)
    const clean = await ReadStepFile(source)
    assert.equal(result.success, true)
    assert.deepEqual(result.meshes, clean.meshes)
    assert.ok(result.diagnostics.some((diagnostic) => diagnostic.stage === 'link'))
})

test('retains the readable outer wire when a separate face bound is missing', async () => {
    const source = surfaceSource().replace(/(ADVANCED_FACE\('',\(#[0-9]+)(\))/, '$1,#987654$2')
    const result = await assertRecovered(source)
    assert.ok(result.diagnostics.some((diagnostic) => diagnostic.stage === 'topology'))
})

test('rejects a face with a missing geometric vertex instead of making an origin vertex', async () => {
    const source = surfaceSource().replace(/(VERTEX_POINT\('',)#[0-9]+/, '$1#987654')
    const result = await ReadStepFile(source)
    assert.equal(result.success, true)
    assert.equal(result.meshes.length, 0)
    assert.ok(result.diagnostics.some((diagnostic) => diagnostic.stage === 'link'))
})
