import { StepTokenizer } from './tokenizer.mjs'
import { StepRecordReader } from './record-reader.mjs'

/** @import { StepDocument, StepEntity, StepEntityRecordToken, StepHeaderEntry, StepSection, StepParserToken, StepRecordIterator } from './types.mjs' */

// Preserve an unreadable argument's position so later fields retain their schema indices.
const MISC_PARAMETER = Object.freeze({ stepMarker: 'misc' })

/**
 * Records a second view of a list when the scanner interprets a number as a type name.
 * Recover the damaged field while preserving the original argument list for inspection.
 * @param {{values:Array,lookaheadText:string}} state Accumulated arguments and any text to prepend to the next token.
 * @param {object} token Raw argument's first token.
 * @param {*} value Raw parsed argument.
 * @param {boolean} hasFollowing Whether the scanner sees a comma following this argument.
 * @returns {void}
 */
function appendRecoveredArgument(state, token, value, hasFollowing) {
    const prefix = state.lookaheadText
    state.lookaheadText = ''
    if (token.type === 'misc_number') {
        // In 1E-2 the type token ends at E. The signed integer that follows consumes the remaining text.
        // In 1E2 the whole spelling is one token. A following comma starts the next argument before
        // recovery clears that text, so retain it as a prefix for the next token.
        const wholeType = token.value[2] !== '+' && token.value[2] !== '-'
        if (wholeType && hasFollowing) {
            state.lookaheadText = prefix + token.value
        }
        // Consecutive damaged tokens can share a single placeholder until the next comma.
        if (!prefix || state.lookaheadText) {
            state.values.push(MISC_PARAMETER)
        }
        return
    }

    if (prefix && token.type === 'number') {
        const text = prefix + token.value
        // The same text can supply a real field or an integer field. Keep both readings
        // when the decimal and integer prefixes produce different values.
        const real = Number.parseFloat(text)
        if (!/[.Ee]/.test(token.value)) {
            const integer = Number.parseInt(text, 10)
            if (integer !== real) {
                state.values.integerValues ??= new Map()
                state.values.integerValues.set(state.values.length, integer)
            }
        }
        state.values.push(real)
    } else {
        state.values.push(prefix ? readPrefixedArgument(prefix, token, value) : value)
    }
}

/**
 * Returns the integer interpretation for a recovered parameter list.
 * An ordinary integer list keeps its existing identity and storage.
 * @param {Array|undefined} values Linked STEP arguments.
 * @returns {Array|undefined} Values for an integer schema field.
 */
export function stepIntegerArguments(values) {
    if (!values?.integerValues) {
        return values
    }
    const integers = values.slice()
    for (const [index, integer] of values.integerValues) {
        integers[index] = integer
    }
    return integers
}

/**
 * Recovers the first argument after a damaged token and a comma, preserving the following token's type.
 * @param {string} prefix Scanner's preceding error spelling.
 * @param {object} token Following lexical token.
 * @param {*} value Raw value normally assigned to that argument.
 * @returns {*} Value available to transfer.
 */
function readPrefixedArgument(prefix, token, value) {
    if (token.type === 'string') {
        // Strip the first and last characters of the combined text. The opening quote
        // of the original string now falls inside that text.
        return prefix.slice(1) + "'" + value
    }
    if (token.type === 'enum') {
        return prefix + value
    }
    if (token.type === 'entity_ref') {
        // Skip the first character and read the leading decimal digits as the entity label.
        return { type: 'entity_ref', id: Number.parseInt(prefix.slice(1) + token.value, 10) || 0 }
    }
    if (value?.type === 'typed_value') {
        return { ...value, name: prefix + value.name }
    }
    if (value?.stepMarker === 'derived') {
        return MISC_PARAMETER
    }
    // A nested list starts fresh. An omitted parameter keeps its marker.
    return value
}

/** Identifies omitted and derived STEP parameter values. */
export class StepValueKinds {
    /**
     * Tests whether a parsed value represents the STEP omitted marker (`$`).
     *
     * @param {unknown} value Parsed STEP value.
     * @returns {boolean} `true` when the value is omitted.
     */
    static isOmitted(value) {
        return value?.stepMarker === OMITTED.stepMarker
    }
}

const OMITTED = Object.freeze({ stepMarker: 'omitted' })
const DERIVED = Object.freeze({ stepMarker: 'derived' })
const STEP_SHORT_NAME_ALIASES = new Map([
    ['A2PL3D', 'AXIS2_PLACEMENT_3D'],
    ['ADVFC', 'ADVANCED_FACE'],
    ['APPCNT', 'APPLICATION_CONTEXT'],
    ['APPRDF', 'APPLICATION_PROTOCOL_DEFINITION'],
    ['BSCWK', 'B_SPLINE_CURVE_WITH_KNOTS'],
    ['BSSWK', 'B_SPLINE_SURFACE_WITH_KNOTS'],
    ['CLSSHL', 'CLOSED_SHELL'],
    ['CMPCRV', 'COMPOSITE_CURVE'],
    ['CMCRSG', 'COMPOSITE_CURVE_SEGMENT'],
    ['CRTPNT', 'CARTESIAN_POINT'],
    ['CNBSUN', 'CONVERSION_BASED_UNIT'],
    ['DRCTN', 'DIRECTION'],
    ['DSGCNT', 'DESIGN_CONTEXT'],
    ['EDGCRV', 'EDGE_CURVE'],
    ['EDGLP', 'EDGE_LOOP'],
    ['FBSR', 'FACETED_BREP_SHAPE_REPRESENTATION'],
    ['FCBND', 'FACE_BOUND'],
    ['FCOTBN', 'FACE_OUTER_BOUND'],
    ['FCSRF', 'FACE_SURFACE'],
    ['FCTBR', 'FACETED_BREP'],
    ['GBSSR', 'GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION'],
    ['GC', 'GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT'],
    ['GMTST', 'GEOMETRIC_SET'],
    ['GMRPCN', 'GEOMETRIC_REPRESENTATION_CONTEXT'],
    ['GUAC', 'GLOBAL_UNIT_ASSIGNED_CONTEXT'],
    ['LNGUNT', 'LENGTH_UNIT'],
    ['LMWU', 'LENGTH_MEASURE_WITH_UNIT'],
    ['MCHCNT', 'MECHANICAL_CONTEXT'],
    ['MNSLBR', 'MANIFOLD_SOLID_BREP'],
    ['NMDUNT', 'NAMED_UNIT'],
    ['OPNSHL', 'OPEN_SHELL'],
    ['ORNEDG', 'ORIENTED_EDGE'],
    ['ORNFC', 'ORIENTED_FACE'],
    ['PAMWU', 'PLANE_ANGLE_MEASURE_WITH_UNIT'],
    ['PLANUN', 'PLANE_ANGLE_UNIT'],
    ['PDFWSS', 'PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE'],
    ['PLYLP', 'POLY_LOOP'],
    ['PRCTRL', 'PRODUCT_CATEGORY_RELATIONSHIP'],
    ['PRDCT', 'PRODUCT'],
    ['PRDCTG', 'PRODUCT_CATEGORY'],
    ['PRDDFN', 'PRODUCT_DEFINITION'],
    ['PRDFSH', 'PRODUCT_DEFINITION_SHAPE'],
    ['PRPC', 'PRODUCT_RELATED_PRODUCT_CATEGORY'],
    ['RCTRSR', 'RECTANGULAR_TRIMMED_SURFACE'],
    ['SHDFRP', 'SHAPE_DEFINITION_REPRESENTATION'],
    ['SHPRPR', 'SHAPE_REPRESENTATION'],
    ['SHRPRL', 'SHAPE_REPRESENTATION_RELATIONSHIP'],
    ['SL', 'SURFACE_OF_LINEAR_EXTRUSION'],
    ['VRTPNT', 'VERTEX_POINT'],
    ['RPRCNT', 'REPRESENTATION_CONTEXT'],
    ['SLANUN', 'SOLID_ANGLE_UNIT'],
    ['SUNT', 'SI_UNIT'],
    ['TRMCRV', 'TRIMMED_CURVE'],
    ['UMWU', 'UNCERTAINTY_MEASURE_WITH_UNIT']
])

/**
 * Parses STEP Part 21 text into header, section, and entity records.
 *
 * @param {string|ArrayBuffer|ArrayBufferView} source STEP source text or bytes.
 * @param {{recover?: boolean}} [options={}] Skip malformed records while preserving complete entities.
 * @returns {StepDocument} Parsed exchange with original entity arguments and record order.
 * @throws {SyntaxError} If the exchange envelope is missing or a malformed record cannot be recovered.
 */
export function parseStep(source, options = {}) {
    // Well-formed DATA instances bypass lexical tokens; the reader builds the parser's records.
    const reader = new StepRecordReader({
        recover: options.recover === true,
        omitted: OMITTED,
        derived: DERIVED,
        normalizeName: StepParser.normalizeStepEntityName
    })
    const tokens = StepTokenizer.scanRecords(source, options, true, true, reader)
    const parser = new StepParser(tokens, options)
    let result
    try {
        result = parser.parse()
    } catch (error) {
        // The public parser previously tokenized the entire exchange first.
        // Finish scanning before reporting a syntax error so a later lexical
        // error retains its original precedence in strict mode.
        while (!tokens.next().done) {
            // Validate the remaining lexical stream.
        }
        throw error
    }
    while (!tokens.next().done) {
        // Preserve full-exchange lexical validation.
    }
    return result
}

/**
 * Recursive-descent parser for the subset of STEP Part 21 used by the importer.
 */
class StepParser {
    #recover
    #diagnostics
    #tokenIterator
    #previousRecordEnd = null
    #argumentLists
    /** @type {StepParserToken[]} */
    #tokens
    /** @type {number} */
    #index
    /** @type {StepDocument['header']} */
    #header
    /** @type {StepDocument['entities']} */
    #entities
    /** @type {StepSection[]} */
    #sections
    /** @type {boolean} Whether a DATA record has been started, so mismatch errors can name it. */
    #hasContext = false
    /** @type {number|undefined} Source label of the DATA record most recently started. */
    #contextId
    /** @type {string|null} Normalized entity name of that record, or 'complex' for a complex entity. */
    #contextName = null

    /**
     * Creates a parser instance for a token stream.
     *
     * @param {StepRecordIterator} tokens Incremental STEP record source.
     * @param {{recover?: boolean}} [options={}] Record-level recovery policy.
     */
    constructor(tokens, options = {}) {
        this.#tokenIterator = tokens
        this.#tokens = []
        this.#recover = options.recover === true
        this.#diagnostics = []
        this.#index = 0
        this.#header = {
            fileDescription: null,
            fileName: null,
            fileSchema: null,
            entries: []
        }
        this.#entities = new Map()
        this.#sections = []
    }

    /**
     * Consumes the exchange envelope and reads each header and data section in order.
     *
     * @returns {StepDocument} Section records, entity index, and recovery diagnostics.
     * @throws {SyntaxError} If a required exchange section is missing.
     */
    parse() {
        this.#expectKeyword('ISO-10303-21')
        this.#expectPunctuation(';')

        while (!this.#peekKeyword('HEADER') && !(this.#recover && this.#peekKeyword('DATA'))) {
            if (!this.#peek()) {
                throw new SyntaxError('Missing HEADER section')
            }
            this.#index += 1
        }

        if (this.#peekKeyword('HEADER')) {
            this.#sections.push(this.#parseSection('HEADER'))
        } else {
            this.#recordDamage('Missing HEADER section')
        }
        while (!this.#peekKeyword('DATA')) {
            if (!this.#peek()) {
                throw new SyntaxError('Missing DATA section')
            }
            this.#index += 1
        }
        this.#sections.push(this.#parseSection('DATA'))

        while (this.#peekKeyword('DATA')) {
            this.#sections.push(this.#parseSection('DATA'))
        }
        if (this.#recover && !this.#peekKeyword('END-ISO-10303-21')) {
            this.#recordDamage('Missing STEP exchange terminator')
        } else {
            this.#expectKeyword('END-ISO-10303-21')
            this.#expectPunctuation(';')
        }

        return {
            header: this.#header,
            entities: this.#entities,
            sections: this.#sections,
            ...(this.#argumentLists && { argumentLists: this.#argumentLists }),
            ...(this.#diagnostics.length > 0 ? { diagnostics: this.#diagnostics } : {})
        }
    }

    /**
     * Reads a section through ENDSEC, or through the next section boundary in recovery mode.
     *
     * @param {'HEADER'|'DATA'} sectionName Keyword expected at the current token.
     * @returns {StepSection} Completed records and source offsets for the section.
     */
    #parseSection(sectionName) {
        const startToken = this.#expectKeyword(sectionName)
        this.#expectPunctuation(';')

        const section = {
            name: sectionName,
            start: startToken.start,
            entries: []
        }

        /**
         * Consumes a complete DATA item at a record boundary. A damaged item still
         * arrives as tokens so recovery and lookahead can rewind the current record.
         * @param {StepEntityRecordToken} record Complete instance through its semicolon.
         * @returns {void} Stores the instance and its final offset.
         */
        const appendRecord = (record) => {
            this.#previousRecordEnd = record
            section.entries.push(this.#indexDirectRecord(record))
        }
        while (true) {
            // The scanner owns this complete semicolon-delimited token array. Only
            // its last consumed token is needed for cross-record diagnostics.
            if (this.#index === this.#tokens.length) {
                this.#previousRecordEnd = this.#tokens[this.#index - 1]
                this.#tokens = []
                this.#index = 0
            }
            // Only request direct delivery between records. Ordinary lookahead, in
            // particular while skipping malformed text, must see each record separately.
            if (sectionName === 'DATA' && this.#tokens.length === 0) {
                this.#tokens = this.#tokenIterator.next(appendRecord).value ?? []
            }
            if (this.#peekKeyword('ENDSEC')) {
                break
            }
            if (this.#recover && (!this.#peek() || this.#peekKeyword('DATA') || this.#peekKeyword('END-ISO-10303-21'))) {
                this.#recordDamage(`Missing ENDSEC in ${sectionName}`)
                section.end = this.#previousToken()?.end ?? startToken.end
                return section
            }
            // Recovery may rewind within this record. Retain the preceding
            // token for diagnostics, but release all earlier records.
            if (this.#index > 1) {
                this.#tokens.splice(0, this.#index - 1)
                this.#index = 1
            }
            const entryStart = this.#index
            try {
                const entry = sectionName === 'HEADER' ? this.#parseHeaderEntry() : this.#parseDataEntry()
                section.entries.push(entry)
            } catch (error) {
                if (!this.#recover || !(error instanceof SyntaxError)) {
                    throw error
                }
                this.#recordDamage(error.message, this.#tokens[entryStart])
                this.#skipDamagedRecord(entryStart)
            }
        }

        this.#expectKeyword('ENDSEC')
        this.#expectPunctuation(';')
        section.end = this.#previousToken().end
        return section
    }

    /**
     * Appends a parser diagnostic at the offending token or at the end of the previous record.
     *
     * @param {string} message Description of the malformed input.
     * @param {StepParserToken|null} [token=this.#peek()] Token providing the source offset, if available.
     * @returns {void} Updates the parser's diagnostic list.
     */
    #recordDamage(message, token = this.#peek()) {
        this.#diagnostics.push({ stage: 'parse', message, offset: token?.start ?? this.#previousToken()?.end ?? 0 })
    }

    /**
     * Resynchronizes at a record boundary without reinterpreting string contents.
     * After a malformed entity, the next #id= can restore the record boundary even if the semicolon is missing.
     * Tokenization prevents matches inside strings and comments.
     *
     * @param {number} entryStart Token index of the failed record in the current buffer.
     * @returns {void} Advances to a usable record boundary or end of input.
     */
    #skipDamagedRecord(entryStart) {
        this.#index = entryStart + 1
        while (this.#peek()) {
            if (this.#peekKeyword('ENDSEC') || this.#peekKeyword('DATA') || this.#peekKeyword('END-ISO-10303-21')) {
                return
            }
            if (this.#peek().type === 'entity_ref' && this.#peekNextPunctuation('=')) {
                return
            }
            // A directly read record begins with `#id =` and is a resynchronization point as well.
            // Skipping can reach it when the damaged record was a lone `;`.
            if (this.#peek().type === 'entity_record') {
                return
            }
            if (this.#matchPunctuation(';')) {
                return
            }
            this.#index += 1
        }
    }

    /**
     * Reads a HEADER record and updates the shortcuts for standard header entries.
     *
     * @returns {StepHeaderEntry} The named record and its original arguments.
     */
    #parseHeaderEntry() {
        const nameToken = this.#expectIdentifierOrKeyword()
        const entry = {
            type: 'header_entry',
            name: nameToken.value,
            args: [],
            rawArgs: []
        }
        this.#expectPunctuation('(')
        if (!this.#peekPunctuation(')')) {
            entry.args = this.#parseValueList()
        }
        this.#expectPunctuation(')')
        this.#expectPunctuation(';')

        entry.rawArgs = entry.args
        this.#header.entries.push(entry)
        if (entry.name === 'FILE_DESCRIPTION') {
            this.#header.fileDescription = entry
        } else if (entry.name === 'FILE_NAME') {
            this.#header.fileName = entry
        } else if (entry.name === 'FILE_SCHEMA') {
            this.#header.fileSchema = entry
        }

        return entry
    }

    /**
     * Reads a DATA definition and indexes its record by source label.
     *
     * @returns {StepEntity} Parsed simple or complex entity, including duplicate definitions.
     */
    #parseDataEntry() {
        const record = this.#peek()
        if (record?.type === 'entity_record') {
            // The scanner read the complete instance through its semicolon.
            this.#index += 1
            return this.#indexDirectRecord(record)
        }
        const idToken = this.#expectEntityRef()
        this.#expectPunctuation('=')
        const id = idToken.id
        /** @type {StepEntity} */
        let entry
        // Both branches build the record once, with the same field order, from the parsed lists.
        // `args` and `rawArgs` share one array; `linkedArgs` and simple-entity `parts` stay private empty arrays.
        if (this.#peekPunctuation('(')) {
            this.#expectPunctuation('(')
            this.#hasContext = true
            this.#contextId = id
            this.#contextName = 'complex'
            const parts = this.#parseComplexEntityParts()
            entry = {
                type: 'complex_entity',
                id,
                name: null,
                args: parts,
                rawArgs: parts,
                linkedArgs: [],
                parts
            }
            this.#expectPunctuation(')')
        } else {
            const nameToken = this.#expectIdentifierOrKeyword()
            const name = StepParser.normalizeStepEntityName(nameToken.value)
            this.#hasContext = true
            this.#contextId = id
            this.#contextName = name
            this.#expectPunctuation('(')
            const args = this.#peekPunctuation(')') ? [] : this.#parseValueList()
            entry = {
                type: 'entity',
                id,
                name,
                args,
                rawArgs: args,
                linkedArgs: [],
                parts: []
            }
            this.#expectPunctuation(')')
        }

        this.#expectPunctuation(';')
        return this.#indexEntry(entry, idToken)
    }

    /**
     * Retains the latest record context for diagnostics even when no lexical tokens were built.
     * @param {StepEntityRecordToken} record Complete DATA instance with label offset.
     * @returns {StepEntity} The indexed entity, retaining any duplicate source label.
     */
    #indexDirectRecord(record) {
        this.#hasContext = true
        this.#contextId = record.value.id
        this.#contextName = record.value.type === 'complex_entity' ? 'complex' : record.value.name
        return this.#indexEntry(record.value, record)
    }

    /**
     * Indexes a completed DATA record by its source label.
     * Keep a canonical record and preserve duplicates in the section entries.
     * The linker resolves each reused label relative to the referencing record.
     *
     * @param {StepEntity} entry Completed simple or complex entity.
     * @param {{start: number}} labelToken Label or record token whose start offset locates a duplicate diagnostic.
     * @returns {StepEntity} The same entry, for the section's record list.
     */
    #indexEntry(entry, labelToken) {
        if (this.#entities.has(entry.id)) {
            this.#recordDamage(`Duplicate STEP entity identifier #${entry.id}`, labelToken)
        } else {
            this.#entities.set(entry.id, entry)
        }
        return entry
    }

    /**
     * Reads the component types and arguments inside a complex entity.
     *
     * @returns {{type: 'complex_entity_part', name: string, args: unknown[], rawArgs: unknown[], linkedArgs: unknown[]}[]} Components in source order.
     */
    #parseComplexEntityParts() {
        const parts = []
        while (!this.#peekPunctuation(')')) {
            const nameToken = this.#expectIdentifierOrKeyword()
            this.#expectPunctuation('(')
            const name = StepParser.normalizeStepEntityName(nameToken.value)
            const args = this.#peekPunctuation(')') ? [] : this.#parseValueList()
            this.#expectPunctuation(')')
            // The component is built once; `args` and `rawArgs` share the parsed list.
            parts.push({
                type: 'complex_entity_part',
                name,
                args,
                rawArgs: args,
                linkedArgs: []
            })
        }
        return parts
    }

    /**
     * Reads a comma-separated argument list and retains any recovered interpretation separately.
     *
     * @returns {unknown[]} Original argument values in source order.
     */
    #parseValueList() {
        const values = []
        let recovered
        while (true) {
            const token = this.#peek()
            const value = this.#parseValue(token)
            const hasFollowing = this.#matchPunctuation(',')
            if (recovered || token.type === 'misc_number') {
                if (!recovered) {
                    recovered = { values: values.slice(), lookaheadText: '' }
                    this.#argumentLists ??= new Map()
                    this.#argumentLists.set(values, recovered.values)
                }
                appendRecoveredArgument(recovered, token, value, hasFollowing)
            }
            values.push(value)
            if (!hasFollowing) {
                return values
            }
        }
    }

    /**
     * Reads a scalar, reference, typed value, aggregate, or Part 21 marker.
     *
     * @param {StepParserToken|null} token Next lexical token, if present.
     * @returns {unknown} Parsed value with entity references still represented by their source labels.
     * @throws {SyntaxError} If the token cannot start a STEP value.
     */
    #parseValue(token) {
        if (!token) {
            throw new SyntaxError('Unexpected end of STEP input')
        }
        if (token.type === 'invalid') {
            throw new SyntaxError(token.error)
        }

        if (token.type === 'string' || token.type === 'numeric_aggregate' || token.type === 'reference_aggregate') {
            this.#index += 1
            return token.value
        }

        if (token.type === 'number' || token.type === 'misc_number') {
            this.#index += 1
            return Number(token.value)
        }

        if (token.type === 'enum') {
            this.#index += 1
            return token.value
        }

        if (token.type === 'entity_ref') {
            this.#index += 1
            return {
                type: 'entity_ref',
                id: token.id
            }
        }

        if (token.type === 'identifier') {
            if (this.#peekNextPunctuation('(')) {
                return this.#parseTypedValue()
            }
            this.#index += 1
            return token.value
        }

        if (token.type === 'punctuation' && token.value === '(') {
            return this.#parseAggregate()
        }

        if (token.type === 'punctuation' && token.value === '$') {
            this.#index += 1
            return OMITTED
        }

        if (token.type === 'punctuation' && token.value === '*') {
            this.#index += 1
            return DERIVED
        }

        throw new SyntaxError(`Unexpected STEP value token '${token.type}'`)
    }

    /**
     * Consumes an opening parenthesis, an optional argument list, and a closing parenthesis.
     *
     * @returns {unknown[]} Aggregate values in source order.
     */
    #parseAggregate() {
        this.#expectPunctuation('(')
        const values = this.#peekPunctuation(')') ? [] : this.#parseValueList()
        this.#expectPunctuation(')')
        return values
    }

    /**
     * Consumes a named parameter such as `LENGTH_MEASURE(1.0)`, retaining the type name.
     *
     * @returns {{type: 'typed_value', name: string, args: unknown[], rawArgs: unknown[], linkedArgs: unknown[]}} Typed value before linking.
     */
    #parseTypedValue() {
        const nameToken = this.#expectIdentifierOrKeyword()
        this.#expectPunctuation('(')
        const value = {
            type: 'typed_value',
            name: nameToken.value,
            args: [],
            rawArgs: [],
            linkedArgs: []
        }
        if (!this.#peekPunctuation(')')) {
            value.args = this.#parseValueList()
        }
        this.#expectPunctuation(')')
        value.rawArgs = value.args
        return value
    }

    /**
     * Looks up the current token without advancing the cursor.
     *
     * @returns {StepParserToken|null} Current token, or null at end of input.
     */
    #peek() {
        return this.#tokenAt(this.#index)
    }

    /**
     * Pulls records from the scanner until the requested lookahead is buffered.
     *
     * @param {number} index Zero-based token index in the current buffer.
     * @returns {StepParserToken|null} Requested token, or null after the final record.
     */
    #tokenAt(index) {
        while (index >= this.#tokens.length) {
            const next = this.#tokenIterator.next()
            if (next.done) {
                return null
            }
            this.#tokens = this.#tokens.length ? this.#tokens.concat(next.value) : next.value
        }
        return this.#tokens[index]
    }

    /**
     * Finds the previous token even after the preceding record buffer was released.
     *
     * @returns {StepParserToken|null} Last consumed token, or null before the first token.
     */
    #previousToken() {
        return this.#tokens[this.#index - 1] || this.#previousRecordEnd
    }

    /**
     * Checks the current token for a Part 21 keyword without advancing.
     *
     * @param {string} value Expected keyword in uppercase.
     * @returns {boolean} Whether the current token has the requested keyword.
     */
    #peekKeyword(value) {
        const token = this.#peek()
        return !!token && token.type === 'keyword' && token.value === value
    }

    /**
     * Checks the current token for punctuation without advancing.
     *
     * @param {string} value Expected punctuation character.
     * @returns {boolean} Whether the current punctuation matches.
     */
    #peekPunctuation(value) {
        const token = this.#peek()
        return !!token && token.type === 'punctuation' && token.value === value
    }

    /**
     * Looks ahead one token to disambiguate typed values and entity definitions.
     *
     * @param {string} value Expected punctuation character.
     * @returns {boolean} Whether the token after the current token matches.
     */
    #peekNextPunctuation(value) {
        const token = this.#tokenAt(this.#index + 1)
        return !!token && token.type === 'punctuation' && token.value === value
    }

    /**
     * Advances over optional punctuation when the current token matches it.
     *
     * @param {string} value Punctuation character to consume.
     * @returns {boolean} Whether the cursor advanced.
     */
    #matchPunctuation(value) {
        if (this.#peekPunctuation(value)) {
            this.#index += 1
            return true
        }
        return false
    }

    /**
     * Consumes the required keyword at the current cursor.
     *
     * @param {string} value Expected keyword in uppercase.
     * @returns {import('./types.mjs').StepToken} Consumed keyword and its source offsets.
     * @throws {SyntaxError} If the current token does not match.
     */
    #expectKeyword(value) {
        const token = this.#peek()
        if (!token || token.type !== 'keyword' || token.value !== value) {
            throw new SyntaxError(`Expected STEP keyword ${value}`)
        }
        this.#index += 1
        return token
    }

    /**
     * Consumes a required punctuation token and includes the current entity in mismatch errors.
     *
     * @param {string} value Required punctuation character.
     * @returns {import('./types.mjs').StepToken} Consumed punctuation and its source offsets.
     * @throws {SyntaxError} If the current token does not match.
     */
    #expectPunctuation(value) {
        const token = this.#peek()
        if (!token || token.type !== 'punctuation' || token.value !== value) {
            const found = token ? `${token.type} '${token.value}'` : 'end of input'
            // The record description is composed only for an error; valid records never build it.
            const context = this.#hasContext ? ` in #${this.#contextId} ${this.#contextName}` : ''
            throw new SyntaxError(`Expected STEP punctuation '${value}', found ${found}${context}`)
        }
        this.#index += 1
        return token
    }

    /**
     * Consumes the label token at the start of an entity definition.
     *
     * @returns {import('./types.mjs').StepToken} Source label token including its leading `#`.
     * @throws {SyntaxError} If the current token is missing or has another category.
     */
    #expectEntityRef() {
        const token = this.#peek()
        if (!token || token.type !== 'entity_ref') {
            throw new SyntaxError('Expected STEP entity reference')
        }
        this.#index += 1
        return token
    }

    /**
     * Consumes the name of a record, component, or typed parameter.
     *
     * @returns {import('./types.mjs').StepToken} Consumed identifier or keyword token.
     * @throws {SyntaxError} If the current token cannot name the construct.
     */
    #expectIdentifierOrKeyword() {
        const token = this.#peek()
        if (!token || (token.type !== 'identifier' && token.type !== 'keyword')) {
            throw new SyntaxError('Expected STEP identifier')
        }
        this.#index += 1
        return token
    }

    /**
     * Expands ISO 10303 short-form entity names into the canonical long names used downstream.
     *
     * @param {string} name Parsed STEP entity or complex-part name.
     * @returns {string} Canonical STEP entity name.
     */
    static normalizeStepEntityName(name) {
        return STEP_SHORT_NAME_ALIASES.get(name) ?? name
    }
}
