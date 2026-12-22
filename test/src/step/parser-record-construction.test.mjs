import assert from 'node:assert/strict'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'

/**
 * Wraps DATA records in a minimal Part 21 exchange.
 * @param {string} data Records of the DATA section.
 * @returns {string} Complete exchange text.
 */
function exchange(data) {
    return `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;\n`
}

/**
 * Returns the syntax error message of a strict parse.
 * @param {string} data Records of the DATA section.
 * @returns {string} Message of the thrown SyntaxError.
 */
function strictError(data) {
    try {
        parseStep(exchange(data))
    } catch (error) {
        assert.ok(error instanceof SyntaxError)
        return error.message
    }
    throw new Error('Expected a syntax error')
}

test('simple records keep field order, shared argument lists and private empty lists', () => {
    const document = parseStep(
        exchange("#1=CARTESIAN_POINT('p',(1.,2.5,-3.E1));\n#2=VERTEX_POINT('',#1);\n#3=EMPTY_RECORD();\n#4=OTHER_EMPTY();")
    )
    const [point, vertex, empty, otherEmpty] = document.sections[1].entries
    for (const entry of [point, vertex, empty, otherEmpty]) {
        assert.deepEqual(Object.keys(entry), ['type', 'id', 'name', 'args', 'rawArgs', 'linkedArgs', 'parts'])
        assert.equal(entry.type, 'entity')
        assert.equal(entry.rawArgs, entry.args, 'raw arguments are the parsed list itself')
        assert.deepEqual(entry.linkedArgs, [])
        assert.deepEqual(entry.parts, [])
        assert.notEqual(entry.linkedArgs, entry.args)
        assert.notEqual(entry.parts, entry.args)
        assert.notEqual(entry.parts, entry.linkedArgs)
        assert.equal(document.entities.get(entry.id), entry)
    }
    assert.deepEqual([point.id, point.name, point.args], [1, 'CARTESIAN_POINT', ['p', [1, 2.5, -30]]])
    assert.deepEqual([vertex.id, vertex.name, vertex.args], [2, 'VERTEX_POINT', ['', { type: 'entity_ref', id: 1 }]])
    assert.deepEqual([empty.id, empty.name, empty.args], [3, 'EMPTY_RECORD', []])
    // Records never share their mutable lists, including empty ones.
    assert.notEqual(empty.args, otherEmpty.args)
    assert.notEqual(empty.linkedArgs, otherEmpty.linkedArgs)
    assert.notEqual(empty.parts, otherEmpty.parts)
    assert.notEqual(point.linkedArgs, vertex.linkedArgs)
    empty.linkedArgs.push('linked')
    empty.parts.push('part')
    assert.deepEqual([empty.args, otherEmpty.linkedArgs, otherEmpty.parts], [[], [], []])
})

test('complex records share one component list and each component shares its argument list', () => {
    const document = parseStep(exchange('#7=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));\n#8=();\n#9=(A()B());'))
    const [unit, hollow, pair] = document.sections[1].entries
    assert.deepEqual(Object.keys(unit), ['type', 'id', 'name', 'args', 'rawArgs', 'linkedArgs', 'parts'])
    assert.deepEqual([unit.type, unit.id, unit.name], ['complex_entity', 7, null])
    assert.equal(unit.args, unit.parts)
    assert.equal(unit.rawArgs, unit.parts)
    assert.deepEqual(unit.linkedArgs, [])
    assert.notEqual(unit.linkedArgs, unit.parts)
    assert.deepEqual(
        unit.parts.map((part) => part.name),
        ['LENGTH_UNIT', 'NAMED_UNIT', 'SI_UNIT']
    )
    for (const part of unit.parts) {
        assert.deepEqual(Object.keys(part), ['type', 'name', 'args', 'rawArgs', 'linkedArgs'])
        assert.equal(part.type, 'complex_entity_part')
        assert.equal(part.rawArgs, part.args)
        assert.deepEqual(part.linkedArgs, [])
        assert.notEqual(part.linkedArgs, part.args)
    }
    assert.deepEqual(unit.parts[0].args, [])
    assert.equal(unit.parts[1].args.length, 1)
    assert.deepEqual(unit.parts[2].args, ['.MILLI.', '.METRE.'])
    assert.deepEqual([hollow.type, hollow.parts, hollow.linkedArgs], ['complex_entity', [], []])
    assert.equal(hollow.args, hollow.parts)
    assert.equal(hollow.rawArgs, hollow.parts)
    assert.notEqual(pair.parts[0].args, pair.parts[1].args)
    assert.notEqual(pair.parts[0].linkedArgs, pair.parts[1].linkedArgs)
    assert.equal(document.entities.get(7), unit)
})

test('punctuation errors name the record being read, composed from its label and name', () => {
    assert.equal(strictError('#12=CARTESIAN_POINT;'), "Expected STEP punctuation '(', found punctuation ';' in #12 CARTESIAN_POINT")
    assert.equal(
        strictError("#5=DIRECTION('',(0.,0.,1.));\n#31=LINE('',#5 #6);"),
        "Expected STEP punctuation ')', found entity_ref '#6' in #31 LINE"
    )
    assert.equal(strictError('#40=(NAMED_UNIT(*)SI_UNIT;'), "Expected STEP punctuation '(', found punctuation ';' in #40 complex")
    // The description follows the record most recently started, also after a complex record.
    assert.equal(
        strictError('#40=(NAMED_UNIT(*));\n#41=PLANE(1.) #42=X();'),
        "Expected STEP punctuation ';', found entity_ref '#42' in #41 PLANE"
    )
    // A mismatch before the name of the next record still reports the preceding record.
    assert.equal(strictError('#1=A();\n#2 B();'), "Expected STEP punctuation '=', found identifier 'B' in #1 A")
    // Before any DATA record has started there is no record to name.
    assert.throws(() => parseStep('ISO-10303-21 HEADER;'), {
        name: 'SyntaxError',
        message: "Expected STEP punctuation ';', found keyword 'HEADER'"
    })
})

test('recovery reports the same record descriptions and keeps complete records', () => {
    const document = parseStep(exchange('#1=A(1.);\n#2=B(2. 3.);\n#3=(C(1.)D;\n#4=E(4.);'), { recover: true })
    assert.deepEqual(
        document.sections[1].entries.map((entry) => entry.id),
        [1, 4]
    )
    assert.deepEqual(
        document.diagnostics.map((diagnostic) => diagnostic.message),
        ["Expected STEP punctuation ')', found number '3.' in #2 B", "Expected STEP punctuation '(', found punctuation ';' in #3 complex"]
    )
    const last = document.entities.get(4)
    assert.equal(last.rawArgs, last.args)
    assert.deepEqual(last.args, [4])
})

test('numeric sublists round each decimal once and preserve the negative zero sign', () => {
    const literals = [
        '-0', '-0.', '-.0000', '+.5', '.000000000000001', '123456789012345.', '-00000000.125000',
        '0.10000000000001', '999999999999.999', '9999999999999999', '1.0000000000000001',
        '9007199254740993', '-9.007199254740993E+15', '2.E-324', '-2.E-324', '1.E+309'
    ]
    const document = parseStep(exchange(`#1=VALUES((${literals.join(',')}));`))
    const [values] = document.entities.get(1).args
    assert.deepEqual(values, literals.map(Number))
})
