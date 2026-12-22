import { StepEntityLinker } from '../../../src/step/linker.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseStep } from '../../../src/step/parser.mjs'

test('the private reader adopts unique physical records and retains independent raw argument arrays', () => {
    const input = "ISO-10303-21;HEADER;ENDSEC;DATA;#8=A((#3,#8),-0.);ENDSEC;DATA;#3=B('a;b',#8);ENDSEC;END-ISO-10303-21;"
    const parsed = parseStep(input)
    const first = parsed.entities.get(8)
    const result = StepEntityLinker.linkForRead(parsed, { recover: false })
    const next = result.entities.get(3)
    assert.equal(result.sections[1].entries[0], first)
    assert.equal(first.linkedArgs[0][0], next)
    assert.equal(first.linkedArgs[0][1], first)
    assert.equal(next.linkedArgs[1], first)
    assert.equal(next.linkedArgs[0], 'a;b')
    assert.ok(Object.is(first.linkedArgs[1], -0))
    assert.notEqual(first.rawArgs[0], first.linkedArgs[0])
    assert.deepEqual(first.rawArgs[0][0], { type: 'entity_ref', id: 3 })
    const separate = parseStep(input)
    assert.notEqual(StepEntityLinker.link(separate).entities.get(8), separate.entities.get(8))
    assert.deepEqual(separate.entities.get(8).linkedArgs, [])
})

test('private linking retains duplicate record identities and reports the same undefined labels', () => {
    const input = "ISO-10303-21;HEADER;ENDSEC;DATA;#1=A('before');#9=USE(#1,#77);#1=A('after');#8=USE(#1);ENDSEC;END-ISO-10303-21;"
    assert.throws(() => StepEntityLinker.linkForRead(parseStep(input), {}), /Unknown STEP entity reference #77/)
    const expected = StepEntityLinker.link(parseStep(input), { recover: true })
    const actual = StepEntityLinker.linkForRead(parseStep(input), { recover: true })
    assert.deepEqual(actual, expected)
    assert.equal(actual.entities.get(9).linkedArgs[0].linkedArgs[0], 'before')
    assert.equal(actual.entities.get(8).linkedArgs[0].linkedArgs[0], 'after')
    assert.equal(actual.entities.get(9).linkedArgs[1], null)
})

test('importer-owned numeric rows keep separate storage and resume linking mixed or nested arguments in order', () => {
    const text = `ISO-10303-21;HEADER;ENDSEC;DATA;
        #1=VALUES(((1.,-0.,3.),(4,5),(),(6,7,8,9),(#2,$,#77),((1,2,3),(4,5,6))),PAIR((1,2,3),(4,5,6)));
        #2=VALUE('target');ENDSEC;END-ISO-10303-21;`
    const parsed = parseStep(text)
    const original = structuredClone(parsed.entities.get(1).rawArgs)
    const linked = StepEntityLinker.linkForRead(parsed, { recover: true }, true)
    const expected = StepEntityLinker.link(parseStep(text), { recover: true })
    assert.deepEqual(linked, expected)
    const entity = linked.entities.get(1)
    const [rows, pair] = entity.linkedArgs
    assert.ok(Object.is(rows[0][1], -0))
    assert.equal(rows[4][0], linked.entities.get(2))
    assert.deepEqual(rows[4].slice(1), [null, null])
    for (let index = 0; index < rows.length; index++) {
        assert.notEqual(rows[index], entity.rawArgs[0][index])
    }
    rows[0][1] = 10
    rows[5][0][2] = 11
    pair.linkedArgs[0][0] = 12
    assert.deepEqual(entity.rawArgs, original)
    assert.throws(() => StepEntityLinker.linkForRead(parseStep(text), {}, true), /Unknown STEP entity reference #77/)
})

test('parser recovery takes precedence over bulk numeric copying', () => {
    const text = 'ISO-10303-21;HEADER;ENDSEC;DATA;#1=A(((1,2,3),(1,1e-14,4.1),(1E0,4,8)));ENDSEC;END-ISO-10303-21;'
    const parsed = parseStep(text)
    assert.ok(parsed.argumentLists?.size)
    const actual = StepEntityLinker.linkForRead(parsed, {}, true)
    const expected = StepEntityLinker.link(parseStep(text))
    assert.deepEqual(actual.entities.get(1).linkedArgs, expected.entities.get(1).linkedArgs)
})

test('a numeric row copy preserves exceptional numbers and missing slots without mutating its input', () => {
    const parsed = parseStep('ISO-10303-21;HEADER;ENDSEC;DATA;#1=A(((1,2,3),(4,5,6)));ENDSEC;END-ISO-10303-21;')
    const [rows] = parsed.entities.get(1).rawArgs
    rows[0] = Object.freeze([-0, NaN, Infinity])
    delete rows[1][1]
    Object.freeze(rows[1])
    Object.freeze(rows)
    const [copied] = StepEntityLinker.linkForRead(parsed, {}, true).entities.get(1).linkedArgs
    assert.deepEqual(copied, rows)
    assert.notEqual(copied[0], rows[0])
    assert.notEqual(copied[1], rows[1])
    assert.equal(1 in copied[1], false)
})

test('separately supplied numeric rows preserve access order, sparse slots and non-finite numbers', () => {
    for (const link of [StepEntityLinker.link, StepEntityLinker.linkForRead]) {
        const parsed = parseStep('ISO-10303-21;HEADER;ENDSEC;DATA;#1=A(((1,2,3),(4,5,6)));ENDSEC;END-ISO-10303-21;')
        const [first, second] = parsed.entities.get(1).rawArgs[0]
        let reads = 0
        Object.defineProperty(first, 0, {
            /**
             * Counts coordinate reads from a caller-owned list.
             * @returns {number} A different coordinate on every read.
             */
            get() {
                return ++reads
            }
        })
        first[1] = -0
        first[2] = NaN
        delete second[1]
        second[2] = Infinity
        const [rows] = link(parsed, {}).entities.get(1).linkedArgs
        assert.equal(reads, 1)
        assert.deepEqual(rows[0], [1, -0, NaN])
        assert.equal(1 in rows[1], false)
        assert.equal(rows[1][2], Infinity)
        assert.notEqual(rows[1], second)
    }
})

test('the token boundary retains the last consumed offset after the final physical record', () => {
    const input = 'ISO-10303-21;HEADER;ENDSEC;DATA;#4=A(3);  '
    const parsed = parseStep(input, { recover: true })
    assert.equal(parsed.sections.at(-1).end, input.indexOf(';  ') + 1)
    assert.equal(parsed.diagnostics[0].offset, input.indexOf(';  ') + 1)
    assert.equal(parsed.diagnostics[0].message, 'Missing ENDSEC in DATA')
    assert.throws(() => parseStep(input), SyntaxError)
})

test('linked argument ownership stays with the original storage across copies and repeated registration', async () => {
    const { hasLinkedStepArguments, retainLinkedStepArguments } = await import('../../../src/step/linked-entity-ownership.mjs')
    const frozen = Object.freeze([1, 2])
    const keys = Reflect.ownKeys(frozen)
    assert.equal(retainLinkedStepArguments(frozen), frozen)
    assert.equal(retainLinkedStepArguments(frozen), frozen)
    assert.deepEqual(Reflect.ownKeys(frozen), keys)
    assert.equal(Object.getPrototypeOf(frozen), Array.prototype)
    assert.equal(hasLinkedStepArguments(frozen), true)
    assert.equal(hasLinkedStepArguments(frozen.slice()), false)
    assert.equal(hasLinkedStepArguments(structuredClone(frozen)), false)
    assert.equal(hasLinkedStepArguments(new Proxy(frozen, {})), false)
    assert.equal(hasLinkedStepArguments(undefined), false)
})

test('private STEP lookup distinguishes colliding label bits, missing labels and forward references across DATA sections', () => {
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;
        #1=USE(#17,#257,#4294967297,#1,PAIR(#33,#17),#4294967329,(#2,#257),#3);
        #17=VALUE('first');ENDSEC;DATA;
        #257=VALUE('second');#4294967297=VALUE('third');ENDSEC;END-ISO-10303-21;`
    const parsed = parseStep(source)
    const raw = structuredClone(parsed.entities.get(1).rawArgs)
    const actual = StepEntityLinker.linkForRead(parsed, { recover: true }, true)
    assert.deepEqual(actual, StepEntityLinker.link(parseStep(source), { recover: true }))
    const use = actual.entities.get(1)
    const args = use.linkedArgs
    assert.deepEqual(use.rawArgs, raw)
    assert.equal(args[0], actual.entities.get(17))
    assert.equal(args[1], actual.entities.get(257))
    assert.equal(args[2], actual.entities.get(4294967297))
    assert.equal(args[3], use)
    assert.equal(args[4].linkedArgs[1], args[0])
    assert.equal(args[6][1], args[1])
    assert.deepEqual(actual.diagnostics.map((diagnostic) => diagnostic.entityId), [33, 4294967329, 2, 3])
    assert.throws(() => StepEntityLinker.linkForRead(parseStep(source), {}, true), /Unknown STEP entity reference #33/)
})

test('private linking expands forward oriented face chains after linking all DATA sections', () => {
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;
        #8=ORNFC('',*,#4,.F.);ENDSEC;DATA;
        #4=ORIENTED_FACE('',*,#12,.F.);#12=ADVFC('',(),#16,.T.);#16=PLANE('',#20);#20=A2PL3D('',#24,$,$);
        #24=CRTPNT('',(0.,0.,0.));ENDSEC;END-ISO-10303-21;`
    const actual = StepEntityLinker.linkForRead(parseStep(source), {}, true)
    const face = actual.entities.get(12)
    assert.equal(actual.entities.get(8).expandedOrientedFace.element, face)
    assert.equal(actual.entities.get(8).expandedOrientedFace.reversed, false)
    assert.equal(actual.entities.get(4).expandedOrientedFace.element, face)
    assert.equal(actual.entities.get(4).expandedOrientedFace.reversed, true)
    assert.deepEqual(actual, StepEntityLinker.link(parseStep(source)))
})
