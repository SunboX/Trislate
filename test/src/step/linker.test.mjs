import { StepEntityLinker } from '../../../src/step/linker.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseStep } from '../../../src/step/parser.mjs'

test('resolves entity references into linked objects', () => {
    const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION ('', '2;1');
FILE_NAME ('sample', '', ('author'), ('org'), '', '', '');
FILE_SCHEMA (('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=FOO(#2,'literal',(),$);
#2=BAR();
ENDSEC;
END-ISO-10303-21;`

    const linked = StepEntityLinker.link(parseStep(source))
    const entity = linked.entities.get(1)

    assert.equal(entity.name, 'FOO')
    assert.strictEqual(entity.linkedArgs[0], linked.entities.get(2))
    assert.strictEqual(linked.sections[1].entries[0], linked.entities.get(1))
    assert.equal(entity.linkedArgs[0].name, 'BAR')
    assert.equal(entity.linkedArgs[1], 'literal')
    assert.deepEqual(entity.linkedArgs[2], [])
    assert.equal(entity.linkedArgs[3], null)
})

test('duplicate labels resolve backward before forward and retain separate record identities', () => {
    const parsed = parseStep(`ISO-10303-21;HEADER;ENDSEC;DATA;
#10=USE(#1);#1=VALUE('first');#11=USE((#1));#1=VALUE('second');#12=USE(#1);
ENDSEC;DATA;#13=USE(#1);#1=VALUE('third');#14=USE(#1);ENDSEC;END-ISO-10303-21;`)
    const linked = StepEntityLinker.link(parsed)
    assert.equal(linked.entities.get(10).linkedArgs[0].linkedArgs[0], 'first')
    assert.equal(linked.entities.get(11).linkedArgs[0][0].linkedArgs[0], 'first')
    assert.equal(linked.entities.get(12).linkedArgs[0].linkedArgs[0], 'second')
    assert.equal(linked.entities.get(13).linkedArgs[0].linkedArgs[0], 'second')
    assert.equal(linked.entities.get(14).linkedArgs[0].linkedArgs[0], 'third')
    assert.notStrictEqual(linked.entities.get(12).linkedArgs[0], linked.entities.get(14).linkedArgs[0])
    assert.equal(new Set(linked.entities.values()).size, 8)
    assert.equal(parsed.entities.get(1).args[0], 'first')
    assert.equal(parsed.diagnostics.length, 2)
})

test('direct label lookup preserves cyclic references across physical DATA sections', () => {
    const parsed = parseStep(`ISO-10303-21;HEADER;ENDSEC;DATA;#9=A(#2,#9);ENDSEC;
DATA;#2=B(#9);ENDSEC;END-ISO-10303-21;`)
    const linked = StepEntityLinker.link(parsed)
    const a = linked.sections[1].entries[0]
    const b = linked.sections[2].entries[0]
    assert.strictEqual(a.linkedArgs[0], b)
    assert.strictEqual(a.linkedArgs[1], a)
    assert.strictEqual(b.linkedArgs[0], a)
    assert.deepEqual(parsed.entities.get(9).linkedArgs, [])
})

test('a synthetic duplicate identity cannot satisfy an undefined source label', () => {
    const parsed = parseStep(`ISO-10303-21;HEADER;ENDSEC;DATA;
#1=VALUE(#1);#1=VALUE(#1);#2=USE(#3);ENDSEC;END-ISO-10303-21;`)
    assert.throws(() => StepEntityLinker.link(parsed), /Unknown STEP entity reference #3/)
    const linked = StepEntityLinker.link(parsed, { recover: true })
    const [first, second, use] = linked.sections[1].entries
    assert.strictEqual(first.linkedArgs[0], second)
    assert.strictEqual(second.linkedArgs[0], first)
    assert.equal(second.id, 3)
    assert.deepEqual(use.linkedArgs, [null])
})

test('linked numeric aggregates and typed lists own their arrays independently of the source records', () => {
    const parsed = parseStep('ISO-10303-21;HEADER;ENDSEC;DATA;#1=A(((1,2),(3,-0)),B((5,6)));ENDSEC;END-ISO-10303-21;')
    const source = parsed.entities.get(1).rawArgs
    const [numeric, typed] = StepEntityLinker.link(parsed).entities.get(1).linkedArgs
    assert.deepEqual(numeric, source[0])
    assert.deepEqual(typed.linkedArgs, source[1].rawArgs)
    numeric[1][1] = 4
    typed.linkedArgs[0][0] = 9
    assert.deepEqual(source[0], [[1, 2], [3, -0]])
    assert.deepEqual(source[1].rawArgs, [[5, 6]])
})
