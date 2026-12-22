import assert from 'node:assert/strict'
import test from 'node:test'

import { parseStep } from '../../../src/step/parser.mjs'
import { StepRecordReader } from '../../../src/step/record-reader.mjs'
import { StepTokenizer } from '../../../src/step/tokenizer.mjs'

/**
 * Wraps DATA records in a minimal exchange.
 * @param {string} records Entity instances in source order.
 * @returns {string} Part 21 exchange with an empty header.
 */
function exchange(records) {
    return `ISO-10303-21;HEADER;ENDSEC;DATA;${records}ENDSEC;END-ISO-10303-21;`
}

test('exponent scaling rounds once on either side of the exact integer and power-of-ten limits', () => {
    const spellings = []
    for (const mantissa of ['-0.', '+0.001', '9007199254740991.', '-9007199254740992.', '9007199254740993.', '0000.0001234567890123456']) {
        for (const exponent of ['-325', '-23', '-22', '-21', '0', '+21', '+22', '+23', '+309']) {
            spellings.push(mantissa + 'E' + exponent)
        }
    }
    const list = spellings.join(',')
    const parsed = parseStep(exchange(`#1=A(${list});#2=B((${list}));`))
    const expected = spellings.map(Number)
    assert.deepEqual(parsed.entities.get(1).args, expected)
    assert.deepEqual(parsed.entities.get(2).args[0], expected)
})

test('short numeric lists retain separate storage and keep signed zero through whitespace', () => {
    const parsed = parseStep(exchange('#1=A((-0.E+22,\t2.) ,(-0.E+22,2.),(1.,\r\n-2.E-22 , 3.\f),(4.),(5.,6.,7.,8.));'))
    const values = parsed.entities.get(1).args
    assert.deepEqual(values, [[-0, 2], [-0, 2], [1, -2e-22, 3], [4], [5, 6, 7, 8]])
    assert.notEqual(values[0], values[1])
})

test('identifier hints verify the entire spelling and leave normalization and long labels intact', () => {
    const label = '1234567890123456789'
    const parsed = parseStep(exchange(`#0001=AXIS(AXIS_MORE(1.),AXIS2);#${label}=AXIS(ID);#2=axis-part(#${label},#0001);#3=AXIS_MORE();`))
    assert.equal(parsed.entities.get(1).args[0].name, 'AXIS_MORE')
    assert.equal(parsed.entities.get(1).args[1], 'AXIS2')
    assert.equal(parsed.entities.get(Number.parseInt(label, 10)).name, 'AXIS')
    assert.equal(parsed.entities.get(2).name, 'AXIS-PART')
    assert.deepEqual(parsed.entities.get(2).args, [
        { type: 'entity_ref', id: Number.parseInt(label, 10) },
        { type: 'entity_ref', id: 1 }
    ])
    assert.equal(parsed.entities.get(3).name, 'AXIS_MORE')
})

test('direct records resume in order around lexical records, duplicate labels, recovery and section boundaries', () => {
    const text = exchange('#1=A();#2=B();#3=/*inside*/C();;#4=D();#1=E();ENDSEC;DATA;#5=(A()B());#6=F();')
    const parsed = parseStep(text, { recover: true })
    assert.deepEqual(
        parsed.sections[1].entries.map((entry) => entry.id),
        [1, 2, 3, 4, 1]
    )
    assert.deepEqual(
        parsed.sections[2].entries.map((entry) => entry.id),
        [5, 6]
    )
    assert.equal(parsed.entities.get(1).name, 'A')
    assert.equal(parsed.diagnostics.length, 2)
    assert.equal(parsed.diagnostics[0].offset, text.indexOf(';;') + 1)
    assert.equal(parsed.diagnostics[1].offset, text.indexOf('#1=E'))
    assert.equal(parsed.sections[1].end, text.indexOf('ENDSEC;DATA;#5') + 'ENDSEC;'.length)
})

test('resuming a scanner with a record consumer preserves callback errors even in recovery mode', () => {
    const reader = new StepRecordReader({ recover: true, omitted: {}, derived: {}, normalizeName: (name) => name })
    const scanner = StepTokenizer.scanRecords(exchange('#1=A();#2=B();'), { recover: true }, true, true, reader)
    for (const name of ['ISO-10303-21', 'HEADER', 'ENDSEC', 'DATA']) {
        assert.equal(scanner.next().value[0].value, name)
    }
    const failure = new SyntaxError('consumer failure')
    assert.throws(
        () =>
            scanner.next(() => {
                throw failure
            }),
        (error) => error === failure
    )
})
