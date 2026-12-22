import { StepValueKinds, parseStep } from '../../../src/step/parser.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildBoxFixture } from '../../helpers/box.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'

test('parses header, complex context, measures and shared edge links from a solid', () => {
    const bytes = buildBoxFixture({ product: "Painter's block" })
    const doc = parseStep(new TextDecoder().decode(bytes))
    assert.equal(doc.header.fileDescription.name, 'FILE_DESCRIPTION')
    assert.deepEqual(doc.header.fileSchema.args, [['AUTOMOTIVE_DESIGN']])
    const records = [...doc.entities.values()]
    const context = records.find((e) => e.parts?.some((part) => part.name === 'GEOMETRIC_REPRESENTATION_CONTEXT'))
    const tolerance = records.find((e) => e.name === 'UNCERTAINTY_MEASURE_WITH_UNIT')
    assert.equal(context.type, 'complex_entity')
    assert.equal(tolerance.rawArgs[0].name, 'LENGTH_MEASURE')
    assert.deepEqual(tolerance.rawArgs[0].args, [1e-7])
    assert.equal(records.find((e) => e.name === 'PRODUCT').args[1], "Painter's block")
    const linked = StepEntityLinker.link(doc)
    const edges = records.filter((e) => e.name === 'EDGE_CURVE')
    const uses = [...linked.entities.values()].filter((e) => e.name === 'ORIENTED_EDGE')
    assert.equal(edges.length, 12)
    assert.equal(uses.length, 24)
    for (const edge of edges) {
        const occurrences = uses.filter((use) => use.linkedArgs[3] === linked.entities.get(edge.id))
        assert.deepEqual(occurrences.map((use) => use.rawArgs[4]).sort(), ['.F.', '.T.'])
    }
})

test('distinguishes omitted and derived markers', () => {
    const doc = parseStep(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION ('', '2;1');
FILE_NAME ('sample', '', ('author'), ('org'), '', '', '');
FILE_SCHEMA (('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=FOO($,*);
ENDSEC;
END-ISO-10303-21;`)

    const entity = doc.entities.get(1)
    assert.equal(StepValueKinds.isOmitted(entity.rawArgs[0]), true)
    assert.equal(entity.rawArgs[1].stepMarker, 'derived')
    assert.notStrictEqual(entity.rawArgs[0], entity.rawArgs[1])
})

test('preserves record offsets, repeated sections, aggregates and quoted delimiters while buffering records', () => {
    const firstData = "DATA;#1=VALUE('a;ENDSEC;''b',(-0,.5,1.E-2),LENGTH_MEASURE(2));ENDSEC;"
    const secondData = 'DATA;#2=(THING(#1)OTHER($,*));ENDSEC;'
    const prefix = 'ISO-10303-21;HEADER;ENDSEC;'
    const source = prefix + firstData + secondData + 'END-ISO-10303-21;'
    const doc = parseStep(source)
    assert.deepEqual(
        doc.sections.map(({ name, start, end }) => ({ name, start, end })),
        [
            { name: 'HEADER', start: 13, end: prefix.length },
            { name: 'DATA', start: prefix.length, end: prefix.length + firstData.length },
            { name: 'DATA', start: prefix.length + firstData.length, end: prefix.length + firstData.length + secondData.length }
        ]
    )
    assert.equal(doc.entities.get(1).args[0], "a;ENDSEC;'b")
    assert.deepEqual(doc.entities.get(1).args[1], [-0, 0.5, 0.01])
    assert.equal(doc.entities.get(1).args[2].name, 'LENGTH_MEASURE')
    assert.deepEqual(doc.entities.get(2).parts[0].args, [{ type: 'entity_ref', id: 1 }])
    assert.strictEqual(doc.sections[1].entries[0], doc.entities.get(1))
    assert.strictEqual(doc.entities.get(1).rawArgs, doc.entities.get(1).args)
})

test('rewinds a damaged record to recover a following definition without a semicolon', () => {
    const source = 'ISO-10303-21;HEADER;ENDSEC;DATA;#1=VALUE(1) #2=VALUE(2);#3=VALUE(3);ENDSEC;END-ISO-10303-21;'
    const doc = parseStep(source, { recover: true })
    assert.deepEqual([...doc.entities.keys()], [2, 3])
    assert.deepEqual(doc.entities.get(2).args, [2])
    assert.equal(doc.diagnostics.length, 1)
    assert.equal(doc.diagnostics[0].offset, source.indexOf('#1'))
})

test('keeps full-exchange lexical validation and strict error precedence', () => {
    const prefix = 'ISO-10303-21;HEADER;ENDSEC;DATA;'
    assert.throws(() => parseStep(prefix + '#1=VALUE(,);#2=VALUE(@);ENDSEC;END-ISO-10303-21;'), /Unexpected STEP character '@'/)
    assert.throws(() => parseStep(prefix + '#1=VALUE(,);ENDSEC;END-ISO-10303-21;'), /Unexpected STEP value token 'punctuation'/)
    assert.throws(() => parseStep(prefix + '#1=VALUE(1);ENDSEC;END-ISO-10303-21 @'), /Unexpected STEP character '@'/)
    assert.equal(parseStep(prefix + '#1=VALUE(1);ENDSEC;END-ISO-10303-21; @').entities.size, 1)
})

test('numeric sublists preserve nested argument boundaries, mixed lists and exponent diagnostics', () => {
    const prefix = 'ISO-10303-21;HEADER;ENDSEC;DATA;'
    const valid = `#1=VALUE(((-0, +.125, 2.E+2),(3,4)),(1,/* gap */2,$),MEASURE((7,8)),(.F.,5));`
    const broken = '#2=VALUE((6,1E+,2));'
    const source = prefix + valid + broken + '#3=VALUE((9e-1));ENDSEC;END-ISO-10303-21;'
    const parsed = parseStep(source, { recover: true })
    const [nested, mixed, typed, enumeration] = parsed.entities.get(1).rawArgs
    assert.deepEqual(nested, [
        [-0, 0.125, 200],
        [3, 4]
    ])
    assert.deepEqual(mixed.slice(0, 2), [1, 2])
    assert.ok(StepValueKinds.isOmitted(mixed[2]))
    assert.deepEqual(typed.rawArgs, [[7, 8]])
    assert.deepEqual(enumeration, ['.F.', 5])
    assert.equal(parsed.entities.has(2), false)
    assert.deepEqual(parsed.entities.get(3).rawArgs, [[0.9]])
    assert.equal(parsed.diagnostics[0].offset, source.indexOf('#2'))
    const exponent = source.indexOf('1E+') + 1
    assert.throws(() => parseStep(source), { message: `Invalid STEP exponent at index ${exponent}` })
})

test('reference sublists keep long label conversions, nested arguments and independent occurrences', () => {
    const digits = ['0', '00023', '999999999999999', '9007199254740993', '123456789012345678901', '9'.repeat(310)]
    const labels = digits.map((value) => '#' + value)
    const records = digits.map((value) => '#' + value + '=TARGET();').join('')
    const source =
        'ISO-10303-21;HEADER;ENDSEC;DATA;' +
        records +
        '#8=VALUE((' +
        labels.join(',\n ') +
        '),#00023,MEASURE((#23,#23)),(#23,/* gap */#23,$));ENDSEC;END-ISO-10303-21;'
    const parsed = parseStep(source)
    const [aggregate, scalar, typed, mixed] = parsed.entities.get(8).args
    for (const [index, value] of digits.entries()) {
        const id = Number.parseInt(value, 10)
        assert.equal(parsed.entities.get(id).id, id)
        assert.deepEqual(aggregate[index], { type: 'entity_ref', id })
    }
    assert.deepEqual(scalar, aggregate[1])
    assert.deepEqual(typed.args, [[scalar, scalar]])
    assert.notStrictEqual(typed.args[0][0], typed.args[0][1])
    assert.deepEqual(mixed.slice(0, 2), [scalar, scalar])
    assert.ok(StepValueKinds.isOmitted(mixed[2]))
})

test('damaged references in sublists preserve strict offsets and recover the next complete record', () => {
    const prefix = 'ISO-10303-21;HEADER;ENDSEC;DATA;'
    const source = prefix + '#1=VALUE((#2,#));#2=VALUE((#2,));#3=VALUE((#3));ENDSEC;END-ISO-10303-21;'
    assert.throws(() => parseStep(source), { message: 'Invalid STEP entity reference at index ' + source.indexOf('#)') })
    const result = parseStep(source, { recover: true })
    assert.deepEqual([...result.entities.keys()], [3])
    assert.deepEqual(result.entities.get(3).rawArgs, [[{ type: 'entity_ref', id: 3 }]])
    assert.deepEqual(
        result.diagnostics.map((diagnostic) => diagnostic.offset),
        [prefix.length, source.indexOf('#2=')]
    )
})

test('interleaved numeric and reference aggregates preserve dense arrays and independent values', () => {
    const source =
        'ISO-10303-21;HEADER;ENDSEC;DATA;' +
        "#1=CARTESIAN_POINT('',(-0,0.25,2.0));" +
        '#2=VALUE((#1,#1),((1.25,2.),(#1)),(#1,2.5));' +
        "#3=CARTESIAN_POINT('',(1.5,-2.75,0));" +
        'ENDSEC;END-ISO-10303-21;'
    const { entities } = parseStep(source)
    const ref = { type: 'entity_ref', id: 1 }
    const [references, nested, mixed] = entities.get(2).args
    assert.deepEqual(entities.get(1).args[1], [-0, 0.25, 2])
    assert.deepEqual(entities.get(3).args[1], [1.5, -2.75, 0])
    assert.deepEqual(references, [ref, ref])
    assert.deepEqual(nested, [[1.25, 2], [ref]])
    assert.deepEqual(mixed, [ref, 2.5])
    assert.notStrictEqual(references[0], references[1])
    assert.notStrictEqual(references[0], nested[1][0])
})
