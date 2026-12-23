import assert from 'node:assert/strict'
import test from 'node:test'

import { ReadVrmlFile } from '../../../src/api/vrml-importer.mjs'
import { VrmlTokens } from '../../../src/vrml/tokens.mjs'

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/
const TOKEN = /#[^\r\n]*|"(?:[^"]|(?<=\\)")*(?:"|$)|[{}[\]]|[^\s,{}[\]"#]+/g

/**
 * Lists the texts of a token stream.
 * @param {VrmlTokens} tokens Token stream.
 * @returns {string[]} Token texts in source order.
 */
function listTexts(tokens) {
    return Array.from({ length: tokens.length }, (_, index) => tokens.text(index))
}

/**
 * Creates a reproducible sequence of numbers.
 * @param {number} seed Positive integer that selects the sequence.
 * @returns {function(number): number} Function that returns the next integer below its argument.
 */
function createRandom(seed) {
    let state = seed
    return (limit) => {
        state = (state * 48271) % 0x7fffffff
        return state % limit
    }
}

/**
 * Compares a token stream with a tokenizer made of regular expressions.
 * @param {string} text Source text.
 * @param {Uint8Array|null} [bytes=null] Bytes of the text, or null to pass only the text.
 * @returns {void}
 */
function assertTokens(text, bytes = null) {
    const expected = (text.match(TOKEN) ?? []).filter((token) => token[0] !== '#')
    const tokens = new VrmlTokens(text, bytes)
    assert.deepEqual(listTexts(tokens), expected, JSON.stringify(text))
    for (const [index, token] of expected.entries()) {
        assert.equal(tokens.isNumeric(index), NUMBER.test(token), token)
        if (tokens.isNumeric(index)) {
            assert.ok(Object.is(tokens.readNumbers(index, index + 1)[0], Number(token)), token)
        }
    }
}

test('VRML numbers have the value of the JavaScript literal', () => {
    const literals = (
        '0 -0 +1 .5 -.5 5. -5.e2 1e3 1E-3 1e+3 0.1 -0.3 00012.50 0.30000000000000004 9007199254740991 9007199254740992 9007199254740993 ' +
        '123456789012345678 0.12345678901234567891 1e22 1e23 1e-22 1e-23 8.5e22 0.000001e28 4.9e-324 2.2250738585072014e-308 ' +
        '1.7976931348623157e308 1e999 -1e999 1e-999 0e999 3.5e00002'
    ).split(' ')
    const random = createRandom(7)
    for (let count = 0; count < 4000; count += 1) {
        const digits = String(random(2 ** 31 - 1))
            .repeat(1 + random(2))
            .slice(0, 1 + random(18))
        const point = random(digits.length + 1)
        const exponent = random(3) === 0 ? `e${random(61) - 30}` : ''
        literals.push(`${['', '-', '+'][random(3)]}${digits.slice(0, point)}.${digits.slice(point)}${exponent}`)
    }
    const values = new VrmlTokens(literals.join(' ')).readNumbers(0, literals.length)
    assert.equal(values.length, literals.length)
    for (const [index, literal] of literals.entries()) {
        assert.ok(Object.is(values[index], Number(literal)), `${literal} is read as ${values[index]}`)
    }
})

test('VRML words, quoted texts and comments end at the documented characters', () => {
    for (const text of [
        '',
        ' ,\t\r\n',
        '1.2.3 1e 1e+ --1 + - . -. /2 0x10 1a 1-2 1e5.5 Infinity NaN \u0661',
        'a"b"c "say \\"hi\\", {now}" "# no comment" "" "open [1 2',
        '"ends with a backslash \\',
        'a#comment { "\r\nb # last',
        '1,2,,3[4]5{6}7"8"9#10',
        'one\u00a0two\u2003 3\ufeff4\u30005 \u4e00\u4e8c 6',
        '\u0000\u001f \u007f 😀 \ud800'
    ]) {
        assertTokens(text)
    }
    const parts = [
        '{',
        '}',
        '[',
        ']',
        ' ',
        '\n',
        ',',
        '#',
        '"',
        '\\',
        '.',
        '-',
        '+',
        'e',
        'E',
        '0',
        '7',
        '12',
        'DEF',
        'é',
        '\u2028',
        '\u00a0',
        '😀'
    ]
    const random = createRandom(11)
    const encoder = new TextEncoder()
    for (let count = 0; count < 3000; count += 1) {
        const text = Array.from({ length: random(40) }, () => parts[random(parts.length)]).join('')
        assertTokens(text)
        assertTokens(text, encoder.encode(text))
    }
})

test('VRML bytes with a byte order mark or invalid sequences keep the offsets of their text', () => {
    for (const bytes of [
        [0xef, 0xbb, 0xbf, 0x44, 0x45, 0x46, 0x20, 0x31],
        [0x61, 0xff, 0x62, 0x20, 0x35, 0x2e, 0x35],
        [0x61, 0xe2, 0x82, 0x20, 0x37, 0x20, 0xf0, 0x9f, 0x98, 0x80, 0x38]
    ]) {
        const source = Uint8Array.from(bytes)
        assertTokens(new TextDecoder().decode(source), source)
    }
})

test('VRML delimiters lead to their partners', () => {
    const nested = new VrmlTokens('a { b [ 1 2 { c } ] d } e')
    assert.equal(nested.findClosing(1), 11)
    assert.equal(nested.findClosing(3), 9)
    assert.equal(nested.findClosing(6), 8)
    // Braces and brackets are matched independently, as if the other kind did not exist.
    const overlapping = new VrmlTokens('{ [ } ] } {')
    assert.deepEqual([overlapping.findClosing(0), overlapping.findClosing(1)], [2, 3])
    assert.ok(overlapping.findClosing(5) >= overlapping.length)
    // More tokens than the text length suggests make the arrays grow.
    const depth = 5000
    const deep = new VrmlTokens('['.repeat(depth) + ']'.repeat(depth))
    assert.equal(deep.length, 2 * depth)
    for (const index of [0, 1, depth - 1]) {
        assert.equal(deep.findClosing(index), 2 * depth - 1 - index)
    }
})

test('VRML fields are found outside of nested nodes, and words at any depth', () => {
    const tokens = new VrmlTokens('children { scale 9 9 9 } scale 1 2 3 center [ 4 5 6 ] scale 7 7 7 "center"')
    const fields = tokens.findFields(['scale', 'center', 'rotation'], 0, tokens.length)
    assert.deepEqual(fields, [7, 11, -1])
    assert.deepEqual(tokens.findFields(['scale'], 0, 5), [-1])
    assert.equal(tokens.findWord('scale', 0, tokens.length), 2)
    assert.equal(tokens.findWord('scale', 3, tokens.length), 7)
    assert.equal(tokens.findWord('rotation', 0, tokens.length), -1)
    assert.deepEqual(tokens.readVector(fields[0] + 1, tokens.length, 3), [1, 2, 3])
    assert.deepEqual(tokens.readVector(fields[1] + 1, tokens.length, 3), [4, 5, 6])
    assert.equal(tokens.readVector(fields[1] + 1, tokens.length, 4), null)
    // In an overlapping structure only the number of open delimiters counts.
    const overlapping = new VrmlTokens('a { [ } b ] b')
    assert.deepEqual(overlapping.findFields(['a', 'b'], 0, overlapping.length), [0, 6])
})

test('VRML number lists end at the first closing bracket and skip other tokens', () => {
    const tokens = new VrmlTokens('[ 1 2 word 3 [ 4 ] 5 ]')
    assert.equal(tokens.skipNumbers(1, tokens.length), 3)
    assert.equal(tokens.findListEnd(1, tokens.length), 7)
    assert.equal(tokens.findListEnd(1, 6), 6)
    assert.deepEqual([...tokens.readNumbers(1, 7)], [1, 2, 3, 4])
    assert.deepEqual([...tokens.readNumbers(1, 3)], [1, 2])
    assert.deepEqual([...tokens.readNumbers(3, 3)], [])
})

test('VRML reader names the reason of a syntax error', () => {
    const header = '#VRML V2.0 utf8\n'
    const face = 'geometry IndexedFaceSet { coord Coordinate { point [0 0 0, 1 0 0, 0 1 0] } coordIndex'
    for (const [source, message] of [
        ['USE PANEL', 'Unknown VRML USE reference: PANEL'],
        ['Shape { appearance Appearance {', 'Unclosed VRML node body'],
        [`Shape { ${face} [0 1 2 } }`, "Expected ']', found ''"],
        [`Shape { ${face} [0 1 3 -1] } }`, 'Invalid VRML coordinates or coordIndex'],
        [`Shape { ${face} [0 1 1e10 -1] } }`, 'Invalid VRML coordinates or coordIndex'],
        [
            `Transform { scale 1e200 1 1 children Transform { scale 1e200 1 1 children Shape { ${face} [0 1 2] } } } }`,
            'Non-finite transformed VRML coordinates'
        ]
    ]) {
        assert.deepEqual(ReadVrmlFile(header + source), { success: false, error: message }, source)
    }
})

test('VRML reader accepts unusual names and number forms', () => {
    const source = `\ufeff#VRML V2.0 utf8
DEF 1.5 Shape {
    geometry IndexedFaceSet {
        coord DEF -7 Coordinate { point [0 0 0, 1e+3 0. 0, +.5 -2.5E-1 0, 7 7] }
        coordIndex [-0 1 2 -1 2, 1, 0]
    }
}
Transform { translation 0 0 1 children [ USE 1.5 ] }`
    const result = ReadVrmlFile(source, { linearUnit: 'meter' })
    assert.equal(result.success, true)
    const [first, second] = result.meshes
    assert.deepEqual(first.attributes.position.array, [0, 0, 0, 1000, 0, 0, 0.5, -0.25, 0])
    assert.deepEqual(second.attributes.position.array, [0, 0, 1, 1000, 0, 1, 0.5, -0.25, 1])
    assert.ok(Object.is(first.index.array[0], 0))
    assert.deepEqual(first.index.array, [0, 1, 2, 2, 1, 0])
    assert.deepEqual(second.index.array, first.index.array)
    // Every instance owns its arrays, although all of them read the same tokens.
    assert.notEqual(second.index.array, first.index.array)
    assert.notEqual(second.color, first.color)
})
