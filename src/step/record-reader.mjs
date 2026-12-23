import { STEP_KEYWORDS, StepLexical } from './tokenizer.mjs'

/** @import { StepEntity, StepEntityRecordToken, StepEntityReference, StepRecordReaderOptions } from './types.mjs' */

/**
 * Reads one well-formed DATA entity instance straight from the exchange text.
 *
 * A simple record contains one typed argument list. A complex record groups multiple typed lists under
 * one entity label. This reader skips token allocation when the record contains only whitespace
 * between fields, ordinary values and homogeneous numeric or reference sublists.
 * Comments, keywords, miscellaneous number spellings and every malformed record are
 * declined, and the token path then reports them with its usual diagnostics.
 */
export class StepRecordReader {
    // Returned by value readers for a record that must take the token path.
    static #DECLINE = Symbol('decline')
    // A power of two above the number of distinct names an AP203, AP214 or AP242 exchange normally uses.
    static #SPELLING_SLOTS = 512

    // STEP lexical grammar distinguishes TYPE identifiers and period-delimited
    // enumerations. Keep the two prefix tables separate so their hits never alias.
    /** @type {(string|null)[]} */
    #nameCache = new Array(StepRecordReader.#SPELLING_SLOTS).fill(null)
    /** @type {(string|null)[]} */
    #enumCache = new Array(StepRecordReader.#SPELLING_SLOTS).fill(null)
    // Share uppercase spellings across case variants and prefix collisions.
    /** @type {Map<string, string>} */
    #spellings = new Map()

    // Decode the leading definition label in the same pass that finds its end.
    #label = { id: 0 }
    #recover
    #omitted
    #derived
    #normalizeName
    // Exclusive end of the most recently read value or name; owned by one synchronous read().
    #index = 0
    // Values of the lists being read, innermost list last. Each completed list is copied
    // out at its exact length and its slots are reused by the next list at that depth.
    /** @type {unknown[]} */
    #values = []

    /**
     * Creates a reader for one parse.
     * @param {StepRecordReaderOptions} options Lexical mode and the parser's value markers.
     */
    constructor(options) {
        this.#recover = options.recover
        this.#omitted = options.omitted
        this.#derived = options.derived
        this.#normalizeName = options.normalizeName
    }

    /**
     * Reads the entity instance whose label starts at `start`.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} start Offset of the leading `#` at a record boundary.
     * @returns {StepEntityRecordToken|null} The complete record through its semicolon, or null for the token path.
     */
    read(text, start) {
        try {
            const entry = this.#readEntity(text, start)
            return entry === null ? null : { type: 'entity_record', value: entry, start, end: this.#index }
        } catch (error) {
            // Unterminated strings and incomplete exponents raise SyntaxError. Excessive nesting can exhaust the stack.
            // Retry these cases through the token parser so strict mode reports the source offset and recovery mode
            // can skip the damaged record. Propagate unrelated errors.
            if (!(error instanceof SyntaxError) && !(error instanceof RangeError)) {
                throw error
            }
            return null
        }
    }

    /**
     * Reads the label, the instance form and the terminating semicolon.
     * Field order and shared arrays follow StepParser#parseDataEntry.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} start Offset of the leading `#`.
     * @returns {StepEntity|null} Built entity with `#index` past its semicolon, or null when declined.
     */
    #readEntity(text, start) {
        const labelEnd = StepLexical.scanLabel(text, start + 1, this.#label)
        if (labelEnd === start + 1) {
            return null
        }
        const id = this.#label.id
        let index = StepLexical.skipWhitespace(text, labelEnd)
        if (text.charCodeAt(index) !== 61) {
            return null
        }
        index = StepLexical.skipWhitespace(text, index + 1)
        let entry
        if (text.charCodeAt(index) === 40) {
            const parts = this.#readComplexParts(text, index + 1)
            if (parts === null) {
                return null
            }
            entry = { type: 'complex_entity', id, name: null, args: parts, rawArgs: parts, linkedArgs: [], parts }
        } else {
            const name = this.#readName(text, index)
            if (name === null) {
                return null
            }
            const args = this.#readArguments(text, this.#index)
            if (args === null) {
                return null
            }
            entry = { type: 'entity', id, name: this.#normalizeName(name), args, rawArgs: args, linkedArgs: [], parts: [] }
        }
        index = StepLexical.skipWhitespace(text, this.#index)
        if (text.charCodeAt(index) !== 59) {
            return null
        }
        this.#index = index + 1
        return entry
    }

    /**
     * Reads the components of a complex instance up to its closing parenthesis.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} index Offset just past the opening parenthesis.
     * @returns {object[]|null} Components in source order with `#index` past the closing parenthesis, or null when declined.
     */
    #readComplexParts(text, index) {
        const parts = []
        index = StepLexical.skipWhitespace(text, index)
        while (text.charCodeAt(index) !== 41) {
            const name = this.#readName(text, index)
            if (name === null) {
                return null
            }
            const args = this.#readArguments(text, this.#index)
            if (args === null) {
                return null
            }
            parts.push({ type: 'complex_entity_part', name: this.#normalizeName(name), args, rawArgs: args, linkedArgs: [] })
            index = StepLexical.skipWhitespace(text, this.#index)
        }
        this.#index = index + 1
        return parts
    }

    /**
     * Reads an entity or component name. Reserved words are declined so that every
     * keyword token of the exchange still reaches the parser's section handling.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} index Offset of the expected first identifier character.
     * @returns {string|null} Uppercase spelling with `#index` at its end, or null when declined.
     */
    #readName(text, index) {
        if (!StepLexical.isIdentifierStart(text.charCodeAt(index))) {
            return null
        }
        const name = this.#readSpelling(text, index)
        return STEP_KEYWORDS.has(name) ? null : name
    }

    /**
     * Reads a parenthesized argument list following a name, allowing whitespace before the opener.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} index Offset just past the name.
     * @returns {unknown[]|null} Arguments with `#index` past the closing parenthesis, or null when declined.
     */
    #readArguments(text, index) {
        index = StepLexical.skipWhitespace(text, index)
        if (text.charCodeAt(index) !== 40) {
            return null
        }
        return this.#readList(text, index + 1)
    }

    /**
     * Reads comma-separated values through the closing parenthesis. Each reference, scalar or nested list
     * occupies one slot. Keep the parent slots live until the child list has copied its own range.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} index Offset just past the opening parenthesis.
     * @param {number} [base=0] First free scratch slot after any enclosing list's arguments.
     * @returns {unknown[]|null} Values in source order with `#index` past the closing parenthesis, or null when declined.
     */
    #readList(text, index, base = 0) {
        const slots = this.#values
        let depth = base
        // Every STEP whitespace character fits below or at ASCII space. Only
        // ask the full scanner to skip whitespace when a separator is possible.
        let code = text.charCodeAt(index)
        if (code <= 32) {
            index = StepLexical.skipWhitespace(text, index)
            code = text.charCodeAt(index)
        }
        if (code === 41) {
            this.#index = index + 1
            return []
        }
        while (true) {
            let value
            if (code === 35) {
                /** @type {StepEntityReference} */
                const reference = { type: 'entity_ref', id: 0 }
                const end = StepLexical.scanLabel(text, index + 1, reference)
                if (end === index + 1) {
                    break
                }
                value = reference
                index = end
            } else if (code === 42) {
                value = this.#derived
                index++
            } else if (code === 36) {
                value = this.#omitted
                index++
            } else if (code === 39 && text.charCodeAt(index + 1) === 39 && text.charCodeAt(index + 2) === 44) {
                // A comma immediately following '' terminates the empty literal
                // in both strict and recovery mode. Leave it for the list separator.
                value = ''
                index += 2
            } else if (code === 40) {
                // Mixed lists must resume ordinary argument scanning at the opener.
                value = StepLexical.readAggregateValues(text, index, true)
                if (value) {
                    index = StepLexical.aggregateEnd
                } else {
                    value = this.#readList(text, index + 1, depth)
                    if (value === null) {
                        break
                    }
                    index = this.#index
                }
            } else {
                value = this.#readValue(text, index, depth)
                if (value === StepRecordReader.#DECLINE) {
                    break
                }
                index = this.#index
            }
            slots[depth++] = value
            code = text.charCodeAt(index)
            if (code <= 32) {
                index = StepLexical.skipWhitespace(text, index)
                code = text.charCodeAt(index)
            }
            if (code === 41) {
                this.#index = index + 1
                return slots.slice(base, depth)
            }
            if (code !== 44) {
                break
            }
            index++
            code = text.charCodeAt(index)
            if (code <= 32) {
                index = StepLexical.skipWhitespace(text, index)
                code = text.charCodeAt(index)
            }
        }
        return null
    }

    /**
     * Reads a string, number, enumeration, identifier or typed value in scanner order,
     * so an ambiguous spelling such as `.5.` keeps its enumeration meaning.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} index Offset of the first character of the value.
     * @param {number} depth First free scratch slot if a typed value opens another argument list.
     * @returns {unknown} Parsed value with `#index` at its end, or the decline marker.
     */
    #readValue(text, index, depth) {
        const code = text.charCodeAt(index)
        if (code === 39) {
            return this.#readString(text, index)
        }
        if (code === 46) {
            // The closing period is part of the cached spelling. A decimal
            // fraction or a longer enumeration cannot match a shorter token.
            const prefix = text.charCodeAt(index + 1) * 31 + text.charCodeAt(index + 2)
            const slot = prefix & (StepRecordReader.#SPELLING_SLOTS - 1)
            const cached = this.#enumCache[slot]
            if (cached !== null && text.startsWith(cached, index)) {
                this.#index = index + cached.length
                return cached
            }
            const end = StepLexical.findEnumEnd(text, index)
            if (end >= 0) {
                const value = this.#intern(text, index, end + 1)
                this.#enumCache[slot] = value
                return value
            }
        }
        if (StepLexical.isNumberStart(text, index)) {
            return this.#readNumber(text, index)
        }
        if (StepLexical.isIdentifierStart(code)) {
            return this.#readIdentifierValue(text, index, depth)
        }
        return StepRecordReader.#DECLINE
    }

    /**
     * Reads a string literal with the token scanner's decoding.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} index Offset of the opening apostrophe.
     * @returns {string} Decoded text with `#index` past the closing apostrophe.
     * @throws {SyntaxError} For an unterminated string; read() then declines the record.
     */
    #readString(text, index) {
        // The empty name '' starts most instances. StepLexical.readString() returns the same
        // value and end when the second apostrophe terminates the literal.
        if (
            text[index + 1] === "'" &&
            text[index + 2] !== "'" &&
            (!this.#recover || StepLexical.isStringTerminator(text, index + 2))
        ) {
            this.#index = index + 2
            return ''
        }
        const token = StepLexical.readString(text, index, this.#recover)
        this.#index = token.end
        return token.value
    }

    /**
     * Reads a standalone real or integer parameter.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} index Offset of the first character of the numeric spelling.
     * @returns {number|symbol} Number(spelling) with `#index` at its end, or the decline marker for a miscellaneous spelling.
     * @throws {SyntaxError} For an incomplete exponent; read() then declines the record.
     */
    #readNumber(text, index) {
        // An incomplete exponent raises a syntax error. A negative end delegates recovery to the token parser.
        const end = StepLexical.scanNumber(text, index)
        if (end < 0) {
            return StepRecordReader.#DECLINE
        }
        this.#index = end
        const value = StepLexical.number
        // Number() returns a small integer as a Smi. The value read from double storage would
        // otherwise be boxed as a heap number. Equal values either way, but degrees, counts and
        // integral reals then keep the integer type feedback they had downstream of the token path.
        // The range is the 31-bit Smi range of pointer-compressed V8; -0 stays a heap number.
        if (value >= -1073741824 && value <= 1073741823 && (value | 0) === value && (value !== 0 || 1 / value > 0)) {
            return value | 0
        }
        return value
    }

    /**
     * Reads a bare identifier or a typed parameter such as `LENGTH_MEASURE(1.)`.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} index Offset of the first identifier character.
     * @param {number} depth First free scratch slot for the arguments of a typed value.
     * @returns {unknown} Uppercase identifier or typed value with `#index` at its end, or the decline marker.
     */
    #readIdentifierValue(text, index, depth) {
        const name = this.#readSpelling(text, index)
        if (STEP_KEYWORDS.has(name)) {
            return StepRecordReader.#DECLINE
        }
        const next = StepLexical.skipWhitespace(text, this.#index)
        if (text.charCodeAt(next) !== 40) {
            // The token scanner skips comments before the parser's one-token lookahead.
            return text.charCodeAt(next) === 47 ? StepRecordReader.#DECLINE : name
        }
        const args = this.#readList(text, next + 1, depth)
        if (args === null) {
            return StepRecordReader.#DECLINE
        }
        return { type: 'typed_value', name, args, rawArgs: args, linkedArgs: [] }
    }

    /**
     * Reads identifier characters and returns their interned uppercase spelling.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} start Offset of the first identifier character.
     * @returns {string} Uppercase spelling with `#index` at its end.
     */
    #readSpelling(text, start) {
        // This is only a hint. Check the full text and token boundary so prefix
        // collisions and longer identifiers always fall through to ordinary scanning.
        const prefix = ((text.charCodeAt(start) * 31 + text.charCodeAt(start + 1)) * 31 + text.charCodeAt(start + 2)) | 0
        const slot = prefix & (StepRecordReader.#SPELLING_SLOTS - 1)
        const cached = this.#nameCache[slot]
        if (cached !== null && text.startsWith(cached, start)) {
            const end = start + cached.length
            const code = text.charCodeAt(end)
            // In TYPE( the opening parenthesis marks the end of the identifier. A longer name needs further scanning.
            if (code === 40 || !StepLexical.isIdentifierPart(code)) {
                this.#index = end
                return cached
            }
        }
        let index = start + 1
        while (StepLexical.isIdentifierPart(text.charCodeAt(index))) {
            index += 1
        }
        const name = this.#intern(text, start, index)
        this.#nameCache[slot] = name
        return name
    }

    /**
     * Returns `text.slice(start, end).toUpperCase()` for an ASCII identifier or enumeration,
     * reusing an earlier string with the same uppercase characters.
     * @param {string} text Decoded Part 21 exchange.
     * @param {number} start Inclusive offset of the spelling.
     * @param {number} end Exclusive offset of the spelling.
     * @returns {string} Uppercase spelling, with `#index` set to `end`.
     */
    #intern(text, start, end) {
        this.#index = end
        // The identifier and enumeration scanners accept ASCII only. Use the
        // tokenizer's own case conversion and the engine's string hashing.
        const upper = text.slice(start, end).toUpperCase()
        const previous = this.#spellings.get(upper)
        if (previous !== undefined) {
            return previous
        }
        this.#spellings.set(upper, upper)
        return upper
    }
}
