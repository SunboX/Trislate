import { STEP_KEYWORDS, StepLexical } from './lexical.mjs'

/** @import { StepEntityRecordToken, StepToken } from './types.mjs' */
/** @import { StepRecordReader } from './record-reader.mjs' */

/** Scans STEP Part 21 tokens and incrementally yields exchange records. */
export class StepTokenizer {
    /**
     * Tokenizes STEP Part 21 source text.
     *
     * @param {string|ArrayBuffer|ArrayBufferView} source STEP source text or bytes.
     * @param {{recover?: boolean}} [options={}] Retain invalid tokens for record-level recovery.
     * @returns {StepToken[]} Ordered token stream.
     */
    static tokenize(source, options = {}) {
        const tokens = []
        for (const record of StepTokenizer.scanRecords(source, options)) {
            for (const token of record) {
                tokens.push(token)
            }
        }
        return tokens
    }

    /**
     * Scans one semicolon-delimited record at a time for bounded parser buffering.
     *
     * Inside a DATA section a `recordReader` may read a complete, well-formed entity
     * instance directly. It then yields one `entity_record` token instead of the
     * record's lexical tokens. A record the reader declines is tokenized as before,
     * so damaged input keeps the ordinary tokens, diagnostics and recovery.
     *
     * At a DATA record boundary the parser can resume with next(appendRecord).
     * Until the next yield, each directly read record goes to that callback
     * synchronously in file order. Plain next() still yields every record.
     *
     * @param {string|ArrayBuffer|ArrayBufferView} source STEP source text or bytes.
     * @param {{recover?: boolean}} [options={}] Retain invalid tokens for recovery.
     * @param {boolean} [groupNumericAggregates=false] Emit validated numeric sublists directly to the STEP parser.
     * @param {boolean} [decodeReferences=false] Decode entity labels and also group reference sublists when aggregate grouping is enabled.
     * @param {StepRecordReader|null} [recordReader=null] Direct reader for DATA records, used by the STEP parser.
     * @yields {StepToken[]|StepEntityRecordToken[]} Next record in source order, with grouped aggregates when requested,
     * or a single directly read DATA instance.
     * @throws {SyntaxError} For invalid input in strict mode.
     */
    static *scanRecords(source, options = {}, groupNumericAggregates = false, decodeReferences = false, recordReader = null) {
        const text = StepTokenizer.#normalizeSource(source)
        let index = 0
        let previousToken = null
        let tokens = []
        // True after a lone `DATA;` record until the next record that starts with a keyword.
        // The parser then reads DATA entities at every record boundary.
        let inData = false
        /** @type {((record: StepEntityRecordToken) => void)|undefined} */
        let appendRecord
        let deliveringRecord = false

        while (index < text.length) {
            const previousIndex = index
            try {
                index = StepTokenizer.#skipTrivia(text, index)
                if (index >= text.length) {
                    break
                }

                const start = index
                const ch = text[index]

                if (inData && ch === '#' && tokens.length === 0) {
                    const record = recordReader.read(text, index)
                    if (record) {
                        // The record token ends with the semicolon; like the `;` token it is neither
                        // an argument opener nor a keyword for the scanner's lookbehind decisions.
                        previousToken = record
                        index = record.end
                        if (typeof appendRecord === 'function') {
                            deliveringRecord = true
                            appendRecord(record)
                            deliveringRecord = false
                        } else {
                            appendRecord = yield [record]
                        }
                        continue
                    }
                }

                // A nested argument list occupies one slot in its parent.
                // A homogeneous sublist can populate that value without temporary token records.
                if (
                    groupNumericAggregates &&
                    ch === '(' &&
                    previousToken?.type === 'punctuation' &&
                    (previousToken.value === '(' || previousToken.value === ',')
                ) {
                    const aggregate = StepLexical.readAggregate(text, index, decodeReferences)
                    if (aggregate) {
                        previousToken = aggregate
                        tokens.push(aggregate)
                        index = aggregate.end
                        continue
                    }
                }

                if (ch === "'") {
                    const token = StepLexical.readString(text, index, options.recover === true)
                    previousToken = token
                    tokens.push(token)
                    index = token.end
                    continue
                }

                if (ch === '#') {
                    const token = StepTokenizer.#readEntityRef(text, index, decodeReferences)
                    previousToken = token
                    tokens.push(token)
                    index = token.end
                    continue
                }

                const enumEnd = ch === '.' ? StepLexical.findEnumEnd(text, index) : -1
                if (enumEnd >= 0) {
                    const token = StepTokenizer.#readEnum(text, index, enumEnd)
                    previousToken = token
                    tokens.push(token)
                    index = token.end
                    continue
                }

                if (StepLexical.isNumberStart(text, index)) {
                    const token = StepTokenizer.#readNumber(text, index, groupNumericAggregates)
                    previousToken = token
                    tokens.push(token)
                    index = token.end
                    continue
                }

                if (StepLexical.isIdentifierStart(text.charCodeAt(index))) {
                    const token = StepTokenizer.#readIdentifierOrKeyword(text, index)
                    previousToken = token
                    tokens.push(token)
                    index = token.end
                    continue
                }

                if (StepLexical.isPunctuation(ch)) {
                    const endOfExchange = ch === ';' && previousToken?.type === 'keyword' && previousToken?.value === 'END-ISO-10303-21'
                    previousToken = {
                        type: 'punctuation',
                        value: ch,
                        start,
                        end: start + 1
                    }
                    tokens.push(previousToken)
                    index += 1
                    if (ch === ';') {
                        // Section structure is keyword-led. Only an exact `DATA;` record opens the
                        // parser's entity loop; ENDSEC, HEADER or a damaged keyword record leaves it.
                        if (recordReader && tokens[0].type === 'keyword') {
                            inData = tokens.length === 2 && tokens[0].value === 'DATA'
                        }
                        appendRecord = yield tokens
                        tokens = []
                    }
                    // The exchange terminator excludes any trailing application data from the STEP stream.
                    if (endOfExchange) {
                        break
                    }
                    continue
                }

                throw new SyntaxError(`Unexpected STEP character '${ch}' at index ${index}`)
            } catch (error) {
                // A consumer error is distinct from a recoverable lexical error.
                if (deliveringRecord || !options.recover || !(error instanceof SyntaxError)) {
                    throw error
                }
                // Record the location of invalid text so the parser can discard a damaged argument or record.
                const unterminated = error.message.startsWith('Unterminated STEP')
                const start = Math.max(previousIndex, index)
                const end = unterminated ? text.length : start + 1
                previousToken = { type: 'invalid', value: text.slice(start, end), start, end, error: error.message }
                tokens.push(previousToken)
                index = end
            }
        }
        if (tokens.length > 0) {
            yield tokens
        }
    }

    /**
     * Normalizes accepted tokenizer inputs into text.
     * @param {string|ArrayBuffer|ArrayBufferView<ArrayBufferLike>} source STEP text, bytes or another value converted with String().
     * @returns {string} Decoded Part 21 exchange.
     */
    static #normalizeSource(source) {
        if (typeof source === 'string') {
            return source
        }

        if (source instanceof Uint8Array) {
            return new TextDecoder().decode(source)
        }

        if (source instanceof ArrayBuffer) {
            return new TextDecoder().decode(new Uint8Array(source))
        }

        return String(source)
    }

    /**
     * Skips whitespace and block comments.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} index Offset at which to look for whitespace or a comment.
     * @returns {number} Offset of the first character beyond the skipped trivia.
     * @throws {SyntaxError} If the exchange ends before a block comment closes.
     */
    static #skipTrivia(text, index) {
        while (true) {
            const code = text.charCodeAt(index)
            if (StepLexical.isWhitespace(code)) {
                index += 1
                continue
            }

            if (code === 47 && text.charCodeAt(index + 1) === 42) {
                // Search the delimiter in the engine's string scanner rather than
                // inspecting each comment character here.
                index = text.indexOf('*/', index + 2)
                if (index < 0) {
                    throw new SyntaxError('Unterminated STEP comment')
                }
                index += 2
                continue
            }

            break
        }

        return index
    }

    /**
     * Reads an entity label, keeping its source spelling for lexical diagnostics and recovery.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} start Offset of the leading `#`.
     * @param {boolean} decodeReferences Whether the parser also needs the numeric label.
     * @returns {StepToken} Source label token with its original offsets.
     * @throws {SyntaxError} When `#` is not followed by an ASCII digit.
     */
    static #readEntityRef(text, start, decodeReferences) {
        /** @type {StepToken} */
        const token = { type: 'entity_ref', value: '', start, end: start + 1 }
        token.end = StepLexical.scanLabel(text, start + 1, decodeReferences ? token : null)
        if (token.end === start + 1) {
            throw new SyntaxError(`Invalid STEP entity reference at index ${start}`)
        }
        token.value = text.slice(start, token.end)
        return token
    }

    /**
     * Reads a STEP enumeration token such as `.T.`.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} start Offset of the opening period.
     * @param {number} end Offset of the closing period found by `StepLexical.findEnumEnd()`.
     * @returns {{type: 'enum', value: string, start: number, end: number}} Uppercase spelling including both periods.
     */
    static #readEnum(text, start, end) {
        return {
            type: 'enum',
            value: text.slice(start, end + 1).toUpperCase(),
            start,
            end: end + 1
        }
    }

    /**
     * Reads an integer or floating-point STEP number.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} start Offset of the first character of the numeric spelling.
     * @param {boolean} classifyParameters Whether to flag ambiguous number spellings for argument recovery.
     * @returns {{type: 'number'|'misc_number', value: string, start: number, end: number}} Token with the original numeric spelling and source offsets.
     * @throws {SyntaxError} For an incomplete exponent.
     */
    static #readNumber(text, start, classifyParameters) {
        const limit = StepLexical.scanNumberEnd(text, start, true)
        const end = Math.abs(limit)
        // Preserve numeric text for the parser. Its recovery view can
        // interpret an exponent token differently from JavaScript's Number().
        const type = classifyParameters && limit < 0 ? 'misc_number' : 'number'
        return { type, value: text.slice(start, end), start, end }
    }

    /**
     * Reads either a free identifier or a reserved STEP keyword.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} start Offset of the first identifier character.
     * @returns {{type: 'keyword'|'identifier', value: string, start: number, end: number}} Uppercase spelling and its source offsets.
     */
    static #readIdentifierOrKeyword(text, start) {
        let index = start + 1
        while (StepLexical.isIdentifierPart(text.charCodeAt(index))) {
            index += 1
        }

        // The scanner is case-insensitive; quoted text is handled separately.
        const value = text.slice(start, index).toUpperCase()
        return {
            type: STEP_KEYWORDS.has(value) ? 'keyword' : 'identifier',
            value,
            start,
            end: index
        }
    }
}
