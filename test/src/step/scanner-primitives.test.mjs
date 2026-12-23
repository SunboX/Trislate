import assert from 'node:assert/strict'
import test from 'node:test'

import { StepLexical } from '../../../src/step/tokenizer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { StepRecordReader } from '../../../src/step/record-reader.mjs'

/**
 * Wraps data records in a minimal Part 21 exchange.
 * @param {string} records Data-section text.
 * @returns {string} Complete exchange text.
 */
function exchange(records) {
    return `ISO-10303-21;HEADER;ENDSEC;DATA;${records}ENDSEC;END-ISO-10303-21;`
}

/**
 * Checks one numeric spelling against the STEP number grammar independently of the scanner.
 * @param {string} text Text that starts with a number.
 * @returns {{end: number, misc: boolean}|null} Length and miscellaneous marker, or null for an incomplete exponent.
 */
function referenceNumber(text) {
    const mantissa = /^[+-]?[0-9]*(?:\.[0-9]*)?/.exec(text)[0]
    const rest = text.slice(mantissa.length)
    if (!/^[Ee]/.test(rest)) {
        return { end: mantissa.length, misc: false }
    }
    const exponent = /^[Ee][+-]?[0-9]+/.exec(rest)
    return exponent ? { end: mantissa.length + exponent[0].length, misc: mantissa.length < 2 } : null
}

test('characters outside ASCII belong to no lexical class', () => {
    // U+0130 + n and similar characters share their low byte with ASCII letters, digits and spaces.
    for (const character of ['Ł', 'İ', 'Ġ', ' ', ' ', '﻿']) {
        assert.equal(StepLexical.isIdentifierPart(character.charCodeAt(0)), false)
        assert.equal(StepLexical.isWhitespace(character.charCodeAt(0)), false)
        assert.equal(StepLexical.isNumberStart(character, 0), false)
    }
})

test('numeric token boundaries follow the STEP lexical grammar through the end of the input', () => {
    const mantissas = [
        '1',
        '12',
        '-1',
        '+1',
        '1.',
        '.5',
        '-.5',
        '1.25',
        '000',
        '123456789012345',
        '1234567890123456',
        '0.1234567890123456789'
    ]
    const exponents = ['', 'E5', 'e-07', 'E+3', 'E', 'E-', 'E+X', 'EE5']
    for (const mantissa of mantissas) {
        for (const exponent of exponents) {
            for (const tail of ['', ',', ')', ' ', 'X', 'ä']) {
                const text = mantissa + exponent + tail
                const expected = referenceNumber(text)
                const end = StepLexical.scanNumberEnd(text, 0, false)
                assert.equal(end, expected === null ? -1 : expected.misc ? -expected.end : expected.end, JSON.stringify(text))
                if (expected === null) {
                    assert.throws(() => StepLexical.scanNumberEnd(text, 0, true), /Invalid STEP exponent at index/)
                }
            }
        }
    }
})

test('numeric values equal the conversion of their spelling bit for bit', () => {
    const spellings = [
        '0.',
        '-0.',
        '0',
        '-0',
        '0.1',
        '-2.675',
        '1.005E2',
        '9007199254740993.',
        '123456789012345.',
        '0.000000000000001',
        '1.E-320',
        '.5',
        '+7.25'
    ]
    const values = parseStep(exchange(`#1=LIST((${spellings.join(',')}));`)).entities.get(1).args[0]
    const scalars = parseStep(exchange(`#1=LIST(${spellings.join(',')});`)).entities.get(1).args
    for (const [index, spelling] of spellings.entries()) {
        assert.ok(Object.is(values[index], Number(spelling)), `list ${spelling}`)
        assert.ok(Object.is(scalars[index], Number(spelling)), `scalar ${spelling}`)
    }
})

test('enumerations need a closing period after at least one identifier character', () => {
    const cases = { '.T.': 2, '.T.,': 2, '.A_1-b.)': 6, '..': -1, '.': -1, '.T': -1, '.T ': -1, '.T .': -1, '.ä.': -1, '.5.': 2 }
    for (const [text, end] of Object.entries(cases)) {
        assert.equal(StepLexical.findEnumEnd(text, 0), end, text)
    }
})

test('names that share a table slot or differ only in case stay correct', () => {
    // More distinct names than table slots, so chains form; every name recurs in lower case.
    const names = Array.from({ length: 1500 }, (_, index) => `N${index.toString(36).toUpperCase()}_${index % 7}`)
    const records = [...names, ...names.map((name) => name.toLowerCase())].map((name, index) => `#${index + 1}=${name}(.${name}.);`)
    const { entities } = parseStep(exchange(records.join('\n')))
    for (let index = 0; index < records.length; index += 1) {
        const name = names[index % names.length]
        assert.equal(entities.get(index + 1).name, name)
        assert.equal(entities.get(index + 1).args[0], `.${name}.`)
    }
})

test('one record reader can serve several exchanges', () => {
    const reader = new StepRecordReader({ recover: false, omitted: null, derived: null, normalizeName: (name) => name })
    // More names of one length than table slots, each at the same offset of its own exchange:
    // some pairs must share a slot and differ only in the characters.
    const names = Array.from({ length: 1000 }, (_, index) => `NAME${index + 1000}`)
    assert.deepStrictEqual(
        names.map((name) => reader.read(`#1=${name}();`, 0).value.name),
        names
    )
})

test('text outside ASCII keeps strings, offsets and diagnostics intact', () => {
    const names = ['Gehäuse', '部品', 'x\u{1f600}y']
    const { entities } = parseStep(exchange(names.map((name, index) => `#${index + 1}=PRODUCT('${name}',#1,(1.5,2.));`).join('\n')))
    assert.deepStrictEqual(
        [...entities.values()].map((entity) => entity.args),
        names.map((name) => [name, { type: 'entity_ref', id: 1 }, [1.5, 2]])
    )
    const text = exchange('#1=A(ä);')
    assert.throws(
        () => parseStep(text),
        (error) => error instanceof SyntaxError && error.message.includes(String(text.indexOf('ä')))
    )
})

test('a numeric sublist declines mixed values and missing mantissa digits after a valid prefix', () => {
    for (const tail of ['', '+', '-', '.', '+.', '-.', 'E2', '.E2', '-.E+1', '1.E-', '.T.', '#2', '$', '*', '(3.,4.)', 'VALUE(5.)']) {
        const text = `(1.,-.25, ${tail})`
        assert.equal(StepLexical.readAggregate(text, 0, true), null, text)
    }
    const token = StepLexical.readAggregate('(1.,-.25,+.5E+2,-0.,12E-2)', 0, true)
    assert.deepEqual(token.value, [1, -0.25, 50, -0, 0.12])
    const parsed = parseStep(exchange('#1=A((1.,-.25,.T.,#2,$,VALUE(5.)));#2=B();'))
    const values = parsed.entities.get(1).args[0]
    assert.equal(values[2], '.T.')
    assert.deepEqual(values[3], { type: 'entity_ref', id: 2 })
    assert.deepEqual(values[5].args, [5])
})

test('repeated enumerations verify the closing period and preserve decimal and identifier boundaries', () => {
    const source = exchange('#1=TOKEN(.AB.,.AB.,.AB_CD.,.ab.,.12.,.12,.123,.12.,TOKEN,TOKEN_MORE);#2=TOKEN(.AB_CD.,.AB.);')
    const { entities } = parseStep(source)
    assert.deepEqual(entities.get(1).args, ['.AB.', '.AB.', '.AB_CD.', '.AB.', '.12.', 0.12, 0.123, '.12.', 'TOKEN', 'TOKEN_MORE'])
    assert.deepEqual(entities.get(2).args, ['.AB_CD.', '.AB.'])
})
