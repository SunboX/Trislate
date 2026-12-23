/** @import { StepEntityReference, StepToken, StepEntityRecordToken } from './types.mjs' */
/** @import { StepRecordReader } from './record-reader.mjs' */

/** Reserved Part 21 words recognized before ordinary identifiers. */
export const STEP_KEYWORDS = new Set(['DATA', 'ENDSEC', 'HEADER', 'ISO-10303-21', 'END-ISO-10303-21'])

/**
 * Character classes and token scanners for STEP Part 21.
 * The token scanner and the direct entity record reader share them, so both
 * accept exactly the same lexical forms and decode them to the same values.
 */
export class StepLexical {
    // 10^n = 2^n * 5^n is exact in binary64 through n = 22 (5^22 fits in 53 bits).
    static #decimalScale = [1]
    static {
        for (let index = 1; index <= 22; index++) {
            StepLexical.#decimalScale.push(StepLexical.#decimalScale[index - 1] * 10)
        }
    }
    // Reusable packed binary64 storage for the numbers of one sublist or one parameter.
    // A sublist is copied out at its exact length, so no growth capacity is retained
    // per coordinate triple. The double literal fixes the packed double elements kind.
    static #numbers = [0.5]
    // Count of values collected in #numbers by the current synchronous scan.
    static #count = 0
    // Token type and exclusive end of the sublist accepted by the latest readAggregateValues() call.
    /** @type {'numeric_aggregate'|'reference_aggregate'} */
    static #aggregateType = 'numeric_aggregate'
    static #aggregateEnd = 0

    /**
     * Tests for STEP whitespace: space, tab, line feed, form feed or carriage return.
     * @param {number} code UTF-16 code at the current offset, or NaN past the end.
     * @returns {boolean} Whether the character separates tokens.
     */
    static isWhitespace(code) {
        return code === 32 || code === 10 || code === 13 || code === 9 || code === 12
    }

    /**
     * Tests for an ASCII digit.
     * @param {number} code UTF-16 code at the current offset, or NaN past the end.
     * @returns {boolean} Whether the character is 0 through 9.
     */
    static isDigit(code) {
        return code >= 48 && code <= 57
    }

    /**
     * Tests whether a character can start a STEP identifier.
     * @param {number} code UTF-16 code at the current offset, or NaN past the end.
     * @returns {boolean} Whether the character is an ASCII letter or underscore.
     */
    static isIdentifierStart(code) {
        return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95
    }

    /**
     * Tests whether a character can continue a STEP identifier or enumeration.
     * @param {number} code UTF-16 code at the current offset, or NaN past the end.
     * @returns {boolean} Whether the character is a letter, digit, underscore or hyphen.
     */
    static isIdentifierPart(code) {
        return StepLexical.isIdentifierStart(code) || StepLexical.isDigit(code) || code === 45
    }

    /**
     * Tests whether a character is significant STEP punctuation.
     * @param {string} ch Character at the current offset.
     * @returns {boolean} Whether the character forms an one-character punctuation token.
     */
    static isPunctuation(ch) {
        return ch === ';' || ch === ',' || ch === '(' || ch === ')' || ch === '=' || ch === ':' || ch === '*' || ch === '$'
    }

    /**
     * Finds the closing period of an enumeration such as `.T.`: one or more
     * identifier characters must precede it.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} start Offset of the opening period.
     * @returns {number} Offset of the closing period, or -1 when the period opens no enumeration token.
     */
    static findEnumEnd(text, start) {
        let index = start + 1
        while (StepLexical.isIdentifierPart(text.charCodeAt(index))) {
            index += 1
        }
        return text.charCodeAt(index) === 46 && index > start + 1 ? index : -1
    }

    /**
     * Reports whether a numeric token can start at the current offset.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} index Offset of the candidate first character.
     * @returns {boolean} Whether a digit, a decimal point before a digit, or a signed form follows.
     */
    static isNumberStart(text, index) {
        const code = text.charCodeAt(index)
        if (StepLexical.isDigit(code)) {
            return true
        }
        if (code === 46) {
            return StepLexical.isDigit(text.charCodeAt(index + 1))
        }
        if (code !== 43 && code !== 45) {
            return false
        }
        const next = text.charCodeAt(index + 1)
        return StepLexical.isDigit(next) || (next === 46 && StepLexical.isDigit(text.charCodeAt(index + 2)))
    }

    /**
     * Scans an entity label's digits and optionally records its numeric value.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} start Offset immediately following the leading `#`.
     * @param {{id?: number}|null} target Parser token or argument to receive the label, or null for lexical scanning alone.
     * @returns {number} Exclusive end of the digits, equal to start if there were none.
     */
    static scanLabel(text, start, target) {
        let index = start
        let id = 0
        let digit = text.charCodeAt(index) - 48
        while (digit >= 0 && digit <= 9) {
            id = id * 10 + digit
            index += 1
            digit = text.charCodeAt(index) - 48
        }
        if (target) {
            target.id = StepLexical.#labelValue(text, start, index, id)
        }
        return index
    }

    /**
     * Selects the accumulated label value or the full-string conversion.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} start Offset of the first digit.
     * @param {number} end Exclusive end of the digits.
     * @param {number} id Digits accumulated from left to right in binary64.
     * @returns {number} Numeric label identity.
     */
    static #labelValue(text, start, end, id) {
        // Every integer of at most 15 decimal digits is exactly representable in binary64.
        // For longer spellings preserve parseInt's rounding of the complete label.
        return end - start <= 15 ? id : Number.parseInt(text.slice(start, end), 10)
    }

    /**
     * Reads a STEP single-quoted string literal. A doubled apostrophe is one
     * apostrophe; in recovery mode a stray apostrophe that is not followed by
     * a delimiter stays part of the text.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} start Offset of the opening apostrophe.
     * @param {boolean} [recover=false] Whether to check for a delimiter after a potential closing quote.
     * @returns {{type: 'string', value: string, start: number, end: number}} Decoded literal and its source offsets.
     * @throws {SyntaxError} When the exchange ends before the string terminator.
     */
    static readString(text, start, recover = false) {
        let segmentStart = start + 1
        let value = ''
        while (segmentStart < text.length) {
            const index = text.indexOf("'", segmentStart)
            if (index < 0) {
                break
            }
            value += text.slice(segmentStart, index)
            if (text[index + 1] !== "'" && (!recover || StepLexical.isStringTerminator(text, index + 1))) {
                return {
                    type: 'string',
                    value,
                    start,
                    end: index + 1
                }
            }
            value += "'"
            segmentStart = index + (text[index + 1] === "'" ? 2 : 1)
        }

        throw new SyntaxError('Unterminated STEP string')
    }

    /**
     * Checks for a delimiter after the quote so a stray apostrophe can remain inside damaged text.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} index Offset immediately following a candidate closing apostrophe.
     * @returns {boolean} Whether only spacing separates the apostrophe from the end, `)` or `,`.
     */
    static isStringTerminator(text, index) {
        // The same spacing set as the scanner's /[ "\n\r\t]/ test, compared without a regular expression call.
        let code = text.charCodeAt(index)
        while (index < text.length && (code === 32 || code === 34 || code === 10 || code === 13 || code === 9)) {
            index += 1
            code = text.charCodeAt(index)
        }
        return index === text.length || text[index] === ')' || text[index] === ','
    }

    /**
     * Scans a number and distinguishes standard numbers from spellings that need parser recovery.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} start Offset of the first character of the numeric spelling.
     * @param {boolean} strict Whether an incomplete exponent is a lexical error.
     * @param {boolean} [collect=false] Whether to append the value of an accepted real to the shared number storage.
     * @returns {number} Exclusive end offset, negated for a recovery token, or -1 for an incomplete exponent in recovery mode.
     * @throws {SyntaxError} For an incomplete exponent in strict mode.
     */
    static scanNumberEnd(text, start, strict, collect = false) {
        return StepLexical.#scanNumber(text, start, strict, collect, false)
    }

    /**
     * Scans a scalar or the next candidate number in an aggregate. For a scalar
     * the caller already checked the token start. For a sublist, check for a
     * mantissa digit in the same pass that accumulates the significand.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} start First character of the candidate number.
     * @param {boolean} strict Whether to throw for an incomplete exponent.
     * @param {boolean} collect Whether to append accepted numbers to the shared numeric storage.
     * @param {boolean} aggregate Whether the caller is probing a potentially mixed sublist.
     * @returns {number} Exclusive end offset, its negative for miscellaneous spelling, or -1 for a failed probe.
     * @throws {SyntaxError} For an incomplete exponent in strict mode.
     */
    static #scanNumber(text, start, strict, collect, aggregate) {
        let index = start
        let code = text.charCodeAt(index)
        const negative = code === 45
        if (negative || code === 43) {
            index += 1
            code = text.charCodeAt(index)
        }
        const digitStart = index
        let significand = 0
        while (code >= 48 && code <= 57) {
            significand = significand * 10 + (code - 48)
            index += 1
            code = text.charCodeAt(index)
        }
        let decimalPlaces = 0
        if (code === 46) {
            index += 1
            const fractionStart = index
            code = text.charCodeAt(index)
            while (code >= 48 && code <= 57) {
                significand = significand * 10 + (code - 48)
                index += 1
                code = text.charCodeAt(index)
            }
            decimalPlaces = index - fractionStart
            // A decimal point alone or preceded only by a sign cannot start a numeric sublist.
            if (aggregate && index === digitStart + 1) {
                return -1
            }
        } else if (aggregate && index === digitStart) {
            return -1
        }

        if (code === 69 || code === 101) {
            // The scanner counts a sign or decimal point toward the two characters required before E.
            // A lone digit followed by E can begin a type name. Mark it for argument recovery.
            const floatingPointValue = index - start >= 2
            let exponentIndex = index + 1
            const negativeExponent = text.charCodeAt(exponentIndex) === 45
            if (text.charCodeAt(exponentIndex) === 43 || negativeExponent) {
                exponentIndex += 1
            }
            if (!StepLexical.isDigit(text.charCodeAt(exponentIndex))) {
                if (strict) {
                    throw new SyntaxError(`Invalid STEP exponent at index ${index}`)
                }
                return -1
            }
            index = exponentIndex
            let exponent = 0
            code = text.charCodeAt(index)
            while (code >= 48 && code <= 57) {
                exponent = exponent * 10 + (code - 48)
                index += 1
                code = text.charCodeAt(index)
            }
            if (!floatingPointValue) {
                return -index
            }
            decimalPlaces += negativeExponent ? exponent : -exponent
        }

        if (collect) {
            // Accumulate up to 53 significant binary digits exactly. Scaling by an exact power of ten
            // then rounds once. Use Number for spellings outside this range.
            if (significand <= Number.MAX_SAFE_INTEGER && Math.abs(decimalPlaces) < StepLexical.#decimalScale.length) {
                const scale = StepLexical.#decimalScale[Math.abs(decimalPlaces)]
                const magnitude = decimalPlaces < 0 ? significand * scale : significand / scale
                StepLexical.#numbers[StepLexical.#count++] = negative ? -magnitude : magnitude
            } else {
                StepLexical.#numbers[StepLexical.#count++] = Number(text.slice(start, index))
            }
        }
        return index
    }

    /**
     * Scans one standalone numeric parameter and keeps its value for `number`.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} start Offset of the first character of the numeric spelling.
     * @returns {number} Exclusive end offset, negated for a recovery token with no stored numeric value.
     * @throws {SyntaxError} For an incomplete exponent.
     */
    static scanNumber(text, start) {
        StepLexical.#count = 0
        return StepLexical.scanNumberEnd(text, start, true, true)
    }

    /**
     * Value of the number accepted by the latest `scanNumber()` call.
     * @returns {number} Number(spelling) of that parameter.
     */
    static get number() {
        return StepLexical.#numbers[0]
    }

    /**
     * Reads a homogeneous sublist of numbers or entity references as a single token.
     * Mixed lists, comments and damaged literals go through the ordinary scanner and its recovery diagnostics.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} start Opening parenthesis in an argument position.
     * @param {boolean} decodeReferences Whether reference sublists may also be grouped.
     * @returns {StepToken|null} Parsed numeric or reference sublist with original offsets, or null for ordinary tokenization.
     */
    static readAggregate(text, start, decodeReferences) {
        const values = StepLexical.readAggregateValues(text, start, decodeReferences)
        if (values === null) {
            return null
        }
        return {
            type: StepLexical.#aggregateType,
            value: values,
            start,
            end: StepLexical.#aggregateEnd
        }
    }

    /**
     * Exclusive end offset of the sublist accepted by the latest `readAggregateValues()` call.
     * @returns {number} Offset just past its closing parenthesis.
     */
    static get aggregateEnd() {
        return StepLexical.#aggregateEnd
    }

    /**
     * Reads the values of a homogeneous argument sublist as `readAggregate()` does, without
     * creating its token. `aggregateEnd` then reports the offset past the closing parenthesis.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} start Opening parenthesis in an argument position.
     * @param {boolean} decodeReferences Whether reference sublists may also be grouped.
     * @returns {number[]|StepEntityReference[]|null} Values of the sublist, or null for ordinary tokenization.
     */
    static readAggregateValues(text, start, decodeReferences) {
        let index = StepLexical.skipWhitespace(text, start + 1)
        if (decodeReferences && text.charCodeAt(index) === 35) {
            return StepLexical.#readReferenceAggregate(text, index)
        }
        if (!StepLexical.isNumberStart(text, index)) {
            return null
        }
        // Keep numeric and reference list storage separate. Coordinates, knots and
        // weights can then stay in contiguous numeric storage through linking and meshing.
        // After the first token, each scan also checks for a valid start so a mixed
        // list falls back without reading the first digits of each number twice.
        StepLexical.#count = 0
        while (true) {
            const end = StepLexical.#scanNumber(text, index, false, true, true)
            if (end < 0) {
                return null
            }
            index = end
            // Every STEP whitespace character fits below or at ASCII space. Most
            // coordinates are followed immediately by the separator or closing parenthesis.
            let code = text.charCodeAt(index)
            if (code <= 32) {
                index = StepLexical.skipWhitespace(text, index)
                code = text.charCodeAt(index)
            }
            if (code === 41) {
                StepLexical.#aggregateType = 'numeric_aggregate'
                StepLexical.#aggregateEnd = index + 1
                // Allocate a packed row for common 3D and 2D coordinate tuples.
                // All sublists retain exactly the same numbers, including signed zeros.
                const numbers = StepLexical.#numbers
                if (StepLexical.#count === 3) {
                    return [numbers[0], numbers[1], numbers[2]]
                }
                if (StepLexical.#count === 2) {
                    return [numbers[0], numbers[1]]
                }
                return numbers.slice(0, StepLexical.#count)
            }
            if (code !== 44) {
                return null
            }
            index++
            if (text.charCodeAt(index) <= 32) {
                index = StepLexical.skipWhitespace(text, index)
            }
        }
    }

    /**
     * Skips STEP whitespace. Comments are left in place.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} index Offset at which to start.
     * @returns {number} Offset of the first non-whitespace character.
     */
    static skipWhitespace(text, index) {
        while (StepLexical.isWhitespace(text.charCodeAt(index))) {
            index += 1
        }
        return index
    }

    /**
     * Reads a complete reference-only list, retaining one unlinked reference per occurrence.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} index Offset of the first reference's leading `#`.
     * @returns {StepEntityReference[]|null} Parsed references, or null to resume ordinary tokenization at the opener.
     */
    static #readReferenceAggregate(text, index) {
        /** @type {StepEntityReference[]} */
        const values = []
        do {
            const firstDigit = index + 1
            /** @type {StepEntityReference} */
            const reference = { type: 'entity_ref', id: 0 }
            index = StepLexical.scanLabel(text, firstDigit, reference)
            if (index === firstDigit) {
                return null
            }
            values.push(reference)
            index = StepLexical.skipWhitespace(text, index)
            const code = text.charCodeAt(index)
            if (code === 41) {
                StepLexical.#aggregateType = 'reference_aggregate'
                StepLexical.#aggregateEnd = index + 1
                return values
            }
            if (code !== 44) {
                return null
            }
            index = StepLexical.skipWhitespace(text, index + 1)
        } while (text.charCodeAt(index) === 35)
        return null
    }
}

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
