import assert from 'node:assert/strict'
import test from 'node:test'

import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { StepRecordReader } from '../../../src/step/record-reader.mjs'
import { StepTokenizer } from '../../../src/step/tokenizer.mjs'

/**
 * Wraps data records in a minimal Part 21 exchange.
 * @param {string[]} records Data-section records, one per line.
 * @returns {string} Complete exchange text.
 */
function exchange(records) {
    return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
${records.join('\n')}
ENDSEC;
END-ISO-10303-21;`
}

/**
 * Builds two exchanges with identical offsets. The first pads each record after its `=` with
 * spaces, which the direct record reader accepts. The second puts a comment of the same length
 * there; the reader declines records with comments, so the general token path parses them.
 * @param {string[]} records Data-section records.
 * @param {Set<number>} [unchanged] Record positions kept verbatim, such as text swallowed by a damaged string.
 * @returns {{direct: string, tokens: string}} Exchanges for the direct reader and the token path.
 */
function variants(records, unchanged = new Set()) {
    /**
     * Rewrites the gap after each record label.
     * @param {string} gap Four-character text inserted after `=`.
     * @returns {string} Complete exchange text.
     */
    const build = (gap) =>
        exchange(records.map((record, index) => (unchanged.has(index) ? record : record.replace(/^(#\d+\s*=)/, `$1${gap}`))))
    return { direct: build('    '), tokens: build('/**/') }
}

/**
 * Produces a structural view of the parse result that keeps argument sharing visible.
 * @param {object} document Parsed STEP document.
 * @returns {object} Entities, sections and diagnostics in comparable form.
 */
function view(document) {
    const entities = []
    for (const [id, entity] of document.entities) {
        entities.push({
            id,
            entity,
            rawArgsShared: entity.rawArgs === entity.args,
            partArgsShared: (entity.parts ?? []).map((part) => part.rawArgs === part.args)
        })
    }
    return {
        entities,
        sections: document.sections.map((section) => ({ name: section.name, entries: section.entries })),
        diagnostics: document.diagnostics
    }
}

/**
 * Parses an exchange and reports either its structural view or the syntax error it raises.
 * @param {string} text Complete exchange text.
 * @param {boolean} recover Whether damaged records are skipped with diagnostics.
 * @returns {object} Structural view, or `{ error }` with the thrown message.
 */
function outcome(text, recover) {
    try {
        return view(parseStep(text, { recover }))
    } catch (error) {
        return { error: error.message }
    }
}

/**
 * Creates a strict record reader that keeps entity names as spelled.
 * @returns {StepRecordReader} Reader for direct DATA records.
 */
function createReader() {
    return new StepRecordReader({
        recover: false,
        omitted: Symbol('omitted'),
        derived: Symbol('derived'),
        normalizeName: (name) => name
    })
}

const RECORDS = [
    "#1=CARTESIAN_POINT('',(0.,-0.,1.5E-3));",
    "#2=CARTESIAN_POINT('origin',(1E5,-2.5e-07,+3.));",
    "#3=B_SPLINE_CURVE_WITH_KNOTS('',3,(#1,#2,#1,#2),.UNSPECIFIED.,.F.,.T.,(4,4),(0.,1.),.UNSPECIFIED.);",
    '#4=DIRECTION($,(0.,0.,1.));',
    "#5=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),#6,'distance_accuracy_value','');",
    '#6=( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );',
    "#7=PRODUCT('it''s','',( ),());",
    "#8=MIXED((1,#1,'a'),((2.,3.),(#2)),.T.,*,$);",
    '#9=LONG_LABELS(#12345678901234567890,#000012);',
    '#10 = SPACED ( 1 , ( 2 , 3 ) ) ;',
    '#11=EMPTY();',
    '#12=SIGNS((-1,+2,-0),(-0.,0.),.ENUM_1.);',
    '#13=NESTED((((#1))));',
    '#14=SCALARS(-0.,3,2.,-7,1.5,1073741824.,-0);'
]

test('direct record reading yields the same entities as the token path', () => {
    for (const recover of [false, true]) {
        const texts = variants(RECORDS)
        const direct = parseStep(texts.direct, { recover })
        const tokens = parseStep(texts.tokens, { recover })
        assert.deepStrictEqual(view(direct), view(tokens), `recover=${recover}`)
        assert.equal(direct.entities.size, RECORDS.length)
    }
})

test('direct record reading preserves duplicate, damaged and recovered record handling', () => {
    const records = [
        "#1=NAME('a');",
        "#1=NAME('duplicate');",
        ';',
        "#2=NAME('after lone separator');",
        "#3=BROKEN('unterminated);",
        "#4=NAME('next');",
        "#5=STRING('quote ' inside');",
        "#6=NAME('ok');"
    ]
    // The unterminated string of #3 swallows the next record's text verbatim.
    const texts = variants(records, new Set([5]))
    const direct = parseStep(texts.direct, { recover: true })
    const tokens = parseStep(texts.tokens, { recover: true })
    assert.deepStrictEqual(view(direct), view(tokens))
    assert.ok(direct.diagnostics.length > 0)
})

test('linked documents are unchanged by the direct record reader', () => {
    // Strict linking rejects the dangling long label of #9.
    const texts = variants(RECORDS.filter((record) => !record.startsWith('#9=')))
    const direct = StepEntityLinker.link(parseStep(texts.direct))
    const tokens = StepEntityLinker.link(parseStep(texts.tokens))
    assert.deepStrictEqual(
        [...direct.entities.values()].map((entity) => entity.linkedArgs),
        [...tokens.entities.values()].map((entity) => entity.linkedArgs)
    )
    assert.strictEqual(direct.entities.get(3).linkedArgs[2][0], direct.entities.get(1))
})

test('data records reach the parser as single entity-record tokens', () => {
    const reader = createReader()
    const groups = [...StepTokenizer.scanRecords(exchange([RECORDS[0], RECORDS[2], RECORDS[3]]), {}, true, true, reader)]
    const records = groups.filter((group) => group.length === 1 && group[0].type === 'entity_record')
    assert.deepStrictEqual(
        records.map((group) => group[0].value.id),
        [1, 3, 4]
    )
    // Header records keep the general token path.
    assert.ok(groups.some((group) => group[0].type === 'keyword' && group[0].value === 'HEADER'))
    assert.deepStrictEqual(records[0][0].value.args[1], [0, -0, 1.5e-3])
})

test('records the direct reader declines fall back without changing the result', () => {
    // A comment, a keyword in a value position and an exponent without a decimal point are left
    // to the token path. A signed mantissa is read directly.
    const records = ['#1=A(1. /* inside */ ,2.);', '#2=B(DATA);', '#3=C(1E5);', '#4=D(+3.,1.);']
    const reader = createReader()
    const text = exchange(records)
    for (const index of [0, 1, 2]) {
        assert.equal(reader.read(text, text.indexOf(records[index])), null, records[index])
    }
    assert.deepStrictEqual(reader.read(text, text.indexOf(records[3])).value.args, [[3, 1]].flat())
    const texts = variants(records)
    for (const recover of [false, true]) {
        assert.deepStrictEqual(outcome(texts.direct, recover), outcome(texts.tokens, recover), `recover=${recover}`)
    }
})

test('the direct reader declines damaged literals and excessive nesting but reports its own defects', () => {
    /**
     * Creates a reader whose parser callback can fail.
     * @param {(name: string) => string} normalizeName Entity name callback.
     * @returns {StepRecordReader} Strict reader.
     */
    const create = (normalizeName) => new StepRecordReader({ recover: false, omitted: Symbol('$'), derived: Symbol('*'), normalizeName })
    const reader = create((name) => name)
    const record = "#1=POINT('',(1.,2.));"
    assert.equal(reader.read(record, 0).value.name, 'POINT')
    for (const damaged of ["#1=POINT('open,(1.,2.));", "#1=POINT('',(1.E,2.));", `#1=POINT(${'('.repeat(200000)}`]) {
        assert.equal(reader.read(damaged, 0), null)
        assert.equal(reader.read(record, 0).value.args.length, 2)
    }
    const defective = create((name) => {
        throw new TypeError(`No normalization for ${name}`)
    })
    assert.throws(() => defective.read(record, 0), TypeError)
    assert.throws(() => parseStep(exchange(["#1=POINT('open,(1.,2.));"])), /Unterminated STEP string/)
    assert.throws(() => parseStep(exchange([`#1=POINT(${'('.repeat(200000)}${')'.repeat(200000)});`])), RangeError)
})

test('nested lists and typed values retain each enclosing argument and reset after an incomplete record', () => {
    const records = [
        "#1=A('', #2, WRAP(#1,('',*,#2,INNER(7,(#2,$,#1)),''),6),('a','',#2),$);",
        "#2=B(#1,(1.,2.,3.),(1,#1,#2),EMPTY(),.5.,'a''b');",
        "#3=C('',NEST(#2,('',#1,)),#2);",
        "#4=D('',#1,('','',#2),#4);"
    ]
    const texts = variants(records)
    for (const recover of [false, true]) {
        assert.deepEqual(outcome(texts.direct, recover), outcome(texts.tokens, recover))
    }
    const parsed = parseStep(texts.direct, { recover: true })
    assert.deepEqual([...parsed.entities.keys()], [1, 2, 4])
    assert.equal(parsed.entities.get(1).args[2].args[1][3].args[0], 7)
    assert.equal(parsed.entities.get(4).args[2][2].id, 2)
})
