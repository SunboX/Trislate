import { StepTokenizer } from '../../../src/step/tokenizer.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

test('tokenizes entity refs, identifiers, strings, punctuation, and numbers', () => {
    const tokens = StepTokenizer.tokenize("DATA;#12=PRODUCT('Cube','',(#1),#2);ENDSEC;")
    assert.deepEqual(
        tokens.slice(0, 10).map((token) => token.type),
        [
            'keyword',
            'punctuation',
            'entity_ref',
            'punctuation',
            'identifier',
            'punctuation',
            'string',
            'punctuation',
            'string',
            'punctuation'
        ]
    )
    assert.equal(tokens[6].value, 'Cube')
    assert.equal(tokens[8].value, '')
})

test('skips comments and tokenizes enums and signed numbers', () => {
    const tokens = StepTokenizer.tokenize('/* comment */#1=VALUE(.T.,-12,3.5);')
    assert.deepEqual(
        tokens.map((token) => token.type),
        [
            'entity_ref',
            'punctuation',
            'identifier',
            'punctuation',
            'enum',
            'punctuation',
            'number',
            'punctuation',
            'number',
            'punctuation',
            'punctuation'
        ]
    )
    assert.equal(tokens[4].value, '.T.')
    assert.equal(tokens[6].value, '-12')
    assert.equal(tokens[8].value, '3.5')
})

test('decodes escaped apostrophes in strings', () => {
    const tokens = StepTokenizer.tokenize("#1='O''Brien';")
    assert.equal(tokens[2].type, 'string')
    assert.equal(tokens[2].value, "O'Brien")
})

test('tokenizes STEP real literals with trailing decimals and exponents', () => {
    const tokens = StepTokenizer.tokenize('1. 7850. 2.E-005 0.E0')
    assert.deepEqual(
        tokens.map((token) => [token.type, token.value]),
        [
            ['number', '1.'],
            ['number', '7850.'],
            ['number', '2.E-005'],
            ['number', '0.E0']
        ]
    )
})

test('stops at the exchange terminator without scanning trailing application data', () => {
    const source = "ISO-10303-21;HEADER;FILE_NAME('END-ISO-10303-21;');ENDSEC;DATA;ENDSEC;END-ISO-10303-21;"
    const expected = StepTokenizer.tokenize(source)
    for (const trailer of ['\n{ arbitrary non-STEP data }', '\n// extra data', '\n/* unterminated', "\n'unterminated", '\n#99=VALUE(1);']) {
        assert.deepEqual(StepTokenizer.tokenize(source + trailer), expected)
    }
    assert.throws(() => StepTokenizer.tokenize('ISO-10303-21;HEADER;{ invalid before terminator }'), SyntaxError)
})

test('retains string contents and source offsets across long spans and escaped quotes', () => {
    const value = 'α\\X2\\0041\\X0\\/* comment */;#42=' + 'text'.repeat(20000)
    const quoted = `'${value}''middle''''end'`
    const source = ` /* before */ ${quoted} /* after */ '' ''''`
    const tokens = StepTokenizer.tokenize(source)
    const start = source.indexOf("'")
    assert.deepEqual(tokens[0], { type: 'string', value: value + "'middle''end", start, end: start + quoted.length })
    assert.deepEqual(
        tokens.slice(1).map((token) => token.value),
        ['', "'"]
    )
    assert.deepEqual(StepTokenizer.tokenize("'value'"), [{ type: 'string', value: 'value', start: 0, end: 7 }])
})

test('skips long comments up to the first closing delimiter and preserves whitespace rules', () => {
    const comment = '/*' + "' #1=VALUE(1); /** ".repeat(10000) + '*/'
    const source = ` \t\r\n\f${comment}#9`
    assert.deepEqual(StepTokenizer.tokenize(source), [{ type: 'entity_ref', value: '#9', start: source.length - 2, end: source.length }])
    assert.equal(StepTokenizer.tokenize('/**/ /***/ 42')[0].value, '42')
    assert.throws(() => StepTokenizer.tokenize('\v'), /Unexpected STEP character/)
})

test('preserves ASCII token boundaries and numeric spelling at end of input', () => {
    for (const value of ['0', '9007199254740993', '-0', '+123', '.5', '-.5', '1.', '1.e-2', '-1E+300', '1e-9999']) {
        assert.deepEqual(StepTokenizer.tokenize(value), [{ type: 'number', value, start: 0, end: value.length }])
    }
    for (const value of ['#0', '#9007199254740993']) {
        assert.deepEqual(StepTokenizer.tokenize(value), [{ type: 'entity_ref', value, start: 0, end: value.length }])
    }
    assert.deepEqual(StepTokenizer.tokenize('_a09-Z'), [{ type: 'identifier', value: '_A09-Z', start: 0, end: 6 }])
    assert.deepEqual(StepTokenizer.tokenize('9A'), [
        { type: 'number', value: '9', start: 0, end: 1 },
        { type: 'identifier', value: 'A', start: 1, end: 2 }
    ])
})

test('lexical record scans preserve the spelling, offsets, and separate tokens of reference sublists', () => {
    const source = 'VALUE((#00007,#18));'
    const raw = StepTokenizer.tokenize(source)
    assert.deepEqual([...StepTokenizer.scanRecords(source, {}, true)].flat(), raw)
    assert.deepEqual(raw.filter((token) => token.type === 'entity_ref'), [
        { type: 'entity_ref', value: '#00007', start: 7, end: 13 },
        { type: 'entity_ref', value: '#18', start: 14, end: 17 }
    ])
})

test('preserves strict lexical errors and recovery offsets for incomplete spans', () => {
    for (const [source, message] of [
        [" 'unterminated", 'Unterminated STEP string'],
        ["'escaped''", 'Unterminated STEP string'],
        [' /* unterminated', 'Unterminated STEP comment'],
        ['1e+', 'Invalid STEP exponent at index 1'],
        ['#', 'Invalid STEP entity reference at index 0']
    ]) {
        assert.throws(() => StepTokenizer.tokenize(source), { name: 'SyntaxError', message })
        const tokens = StepTokenizer.tokenize(source, { recover: true })
        assert.equal(tokens[0].type, 'invalid')
        assert.equal(tokens[0].error, message)
        assert.equal(tokens[0].start, source.startsWith(" '") ? 1 : 0)
        assert.equal(tokens[0].end, message.startsWith('Unterminated') ? source.length : 1)
    }
})
