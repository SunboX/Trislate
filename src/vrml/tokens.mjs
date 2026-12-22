/**
 * Token stream of one VRML document.
 *
 * Quoted texts, comments, braces, brackets, commas and whitespace separate tokens. Everything else is a
 * word, and a word with the syntax of a number carries its value. The tokens live in parallel typed
 * arrays, so node bodies and number lists are ranges of token indices that never have to be copied.
 */
export class VrmlTokens {
    // Token kinds. A fresh kind array holds nothing but numbers, by far the most frequent tokens.
    static #NUMBER = 0
    static #WORD = 1
    static #OPEN_BRACE = 2
    static #CLOSE_BRACE = 3
    static #OPEN_BRACKET = 4
    static #CLOSE_BRACKET = 5
    static #DELIMITER_TEXTS = ['', '', '{', '}', '[', ']']
    // One entry per ASCII character, set for those that end a word or number.
    static #DELIMITERS = VrmlTokens.#markCharacters(' \t\n\v\f\r,{}[]"#')
    // Closing token of an opening delimiter without a partner. It lies behind every range.
    static #UNCLOSED = 0x7fffffff
    // All powers of ten with an exact binary64 representation.
    static #POWERS = Float64Array.from({ length: 23 }, (_, exponent) => Number(`1e${exponent}`))

    /** @type {string} Source text. */
    #text
    /** @type {Uint8Array|Uint16Array} Code units of the text, followed by a number sign. */
    #units
    /** @type {string[]} Words and quoted texts in source order. */
    #words = []
    /** @type {Uint8Array} Kind of each token. */
    #kinds
    /** @type {Int32Array} Source offset of a number, word index of a word or closing token of an opening delimiter. */
    #links
    /** @type {Float64Array} Value of each number. */
    #values
    /** @type {number} Number of tokens. */
    #count = 0
    /** @type {boolean} Whether every delimiter closes the latest open one. */
    #isNested = true

    /**
     * Splits VRML text into tokens.
     *
     * @param {string} text VRML source text.
     * @param {Uint8Array|null} [bytes=null] Bytes the text was decoded from, or null to derive them.
     */
    constructor(text, bytes = null) {
        const capacity = (text.length >> 2) + 16
        this.#text = text
        this.#units = VrmlTokens.#createUnits(text, bytes)
        this.#kinds = new Uint8Array(capacity)
        this.#links = new Int32Array(capacity)
        this.#values = new Float64Array(capacity)
        this.#scan()
    }

    /**
     * Supplies the end of the range that contains all tokens.
     *
     * @returns {number} Number of tokens.
     */
    get length() {
        return this.#count
    }

    /**
     * Reads the text of a token.
     *
     * @param {number} index Token index.
     * @returns {string} Source text, including the quotes of a quoted token.
     */
    text(index) {
        const kind = this.#kinds[index]
        const link = this.#links[index]
        if (kind === VrmlTokens.#NUMBER) {
            return this.#text.slice(link, this.#findWordEnd(link))
        }
        return kind === VrmlTokens.#WORD ? this.#words[link] : VrmlTokens.#DELIMITER_TEXTS[kind]
    }

    /**
     * Reports whether a token has the syntax of a number.
     *
     * @param {number} index Token index.
     * @returns {boolean} Whether the token carries a value.
     */
    isNumeric(index) {
        return this.#kinds[index] === VrmlTokens.#NUMBER
    }

    /**
     * Resolves the partner of an opening brace or bracket. Braces and brackets are matched independently.
     *
     * @param {number} index Token index of the opening delimiter.
     * @returns {number} Index of its closing delimiter, or an index behind all tokens when it has none.
     */
    findClosing(index) {
        return this.#links[index]
    }

    /**
     * Finds the first occurrence of a word at any depth.
     *
     * @param {string} word Word to find.
     * @param {number} start First token of the range.
     * @param {number} end End of the range.
     * @returns {number} Token index, or -1 when the range does not contain the word.
     */
    findWord(word, start, end) {
        for (let index = start; index < end; index += 1) {
            if (this.#kinds[index] === VrmlTokens.#WORD && this.#words[this.#links[index]] === word) {
                return index
            }
        }
        return -1
    }

    /**
     * Finds the first occurrence of several fields outside of nested nodes and lists.
     *
     * @param {string[]} fields Field names.
     * @param {number} start First token of the node body.
     * @param {number} end End of the node body.
     * @returns {number[]} Token index of each field, or -1 for a field the node does not set.
     */
    findFields(fields, start, end) {
        const found = fields.map(() => -1)
        let depth = 0
        for (let index = start; index < end; index += 1) {
            const kind = this.#kinds[index]
            if (kind === VrmlTokens.#WORD) {
                const field = depth === 0 ? fields.indexOf(this.#words[this.#links[index]]) : -1
                if (field >= 0 && found[field] < 0) {
                    found[field] = index
                }
            } else if (kind === VrmlTokens.#OPEN_BRACE || kind === VrmlTokens.#OPEN_BRACKET) {
                if (this.#isNested) {
                    index = this.#links[index]
                } else {
                    // Overlapping braces and brackets have no common structure, only their number counts.
                    depth += 1
                }
            } else if (kind !== VrmlTokens.#NUMBER) {
                depth -= 1
            }
        }
        return found
    }

    /**
     * Skips a run of numbers.
     *
     * @param {number} start First token of the run.
     * @param {number} end End of the range.
     * @returns {number} Index of the first token that is not a number, or the end of the range.
     */
    skipNumbers(start, end) {
        const kinds = this.#kinds
        let index = start
        while (index < end && kinds[index] === VrmlTokens.#NUMBER) {
            index += 1
        }
        return index
    }

    /**
     * Finds the closing bracket of a number list, in which other opening brackets have no meaning.
     *
     * @param {number} start First token of the list.
     * @param {number} end End of the range.
     * @returns {number} Index of the first closing bracket, or the end of the range.
     */
    findListEnd(start, end) {
        let index = this.skipNumbers(start, end)
        while (index < end && this.#kinds[index] !== VrmlTokens.#CLOSE_BRACKET) {
            index = this.skipNumbers(index + 1, end)
        }
        return index
    }

    /**
     * Reads all numbers of a range and ignores its other tokens.
     *
     * @param {number} start First token of the range.
     * @param {number} end End of the range.
     * @returns {Float64Array} Values in source order. The array may share its memory with this stream.
     */
    readNumbers(start, end) {
        const values = this.#values.subarray(start, end)
        return this.skipNumbers(start, end) === end ? values : values.filter((_, offset) => this.isNumeric(start + offset))
    }

    /**
     * Reads a fixed count of numbers and ignores brackets around them.
     *
     * @param {number} start First token of the vector.
     * @param {number} end End of the range.
     * @param {number} count Number of values to read.
     * @returns {number[]|null} Values, or null when the numbers end before the vector is complete.
     */
    readVector(start, end, count) {
        const vector = []
        for (let index = start; index < end && vector.length < count; index += 1) {
            const kind = this.#kinds[index]
            if (kind === VrmlTokens.#NUMBER) {
                vector.push(this.#values[index])
            } else if (kind !== VrmlTokens.#OPEN_BRACKET && kind !== VrmlTokens.#CLOSE_BRACKET) {
                break
            }
        }
        return vector.length === count ? vector : null
    }

    /**
     * Marks characters in a lookup table.
     *
     * @param {string} characters ASCII characters to mark.
     * @returns {Uint8Array} Table with one entry per ASCII character, 1 for each marked one.
     */
    static #markCharacters(characters) {
        const table = new Uint8Array(128)
        for (let index = 0; index < characters.length; index += 1) {
            table[characters.charCodeAt(index)] = 1
        }
        return table
    }

    /**
     * Provides the code units of a text in a typed array.
     *
     * @param {string} text Source text.
     * @param {Uint8Array|null} bytes Bytes the text was decoded from, or null to derive them.
     * @returns {Uint8Array|Uint16Array} Code units, followed by a number sign that ends every token.
     */
    static #createUnits(text, bytes) {
        const { length } = text
        const encoded = bytes ?? new TextEncoder().encode(text)
        let units = new Uint8Array(length + 1)
        // Characters of several bytes make the text shorter than its encoding. If the lengths agree, all
        // offsets agree as well, and a byte beyond ASCII stands for one replacement character.
        if (encoded.length === length) {
            units.set(encoded)
        } else {
            units = new Uint16Array(length + 1)
            for (let index = 0; index < length; index += 1) {
                units[index] = text.charCodeAt(index)
            }
        }
        units[length] = 35
        return units
    }

    /**
     * Collects all tokens of the text.
     *
     * @returns {void}
     */
    #scan() {
        const units = this.#units
        const end = units.length - 1
        /** @type {number[]} Open braces, innermost last. */
        const braces = []
        /** @type {number[]} Open brackets, innermost last. */
        const brackets = []
        let position = 0
        while (position < end) {
            const unit = units[position]
            if (unit === 32 || unit === 44 || (unit < 14 && unit > 8)) {
                position += 1
            } else if (unit < 58 && unit > 42) {
                position = this.#scanNumber(position)
            } else if (unit === 125) {
                this.#close(VrmlTokens.#CLOSE_BRACE, braces, brackets)
                position += 1
            } else if (unit === 93) {
                this.#close(VrmlTokens.#CLOSE_BRACKET, brackets, braces)
                position += 1
            } else if (unit === 123) {
                braces.push(this.#count)
                this.#append(VrmlTokens.#OPEN_BRACE, VrmlTokens.#UNCLOSED)
                position += 1
            } else if (unit === 91) {
                brackets.push(this.#count)
                this.#append(VrmlTokens.#OPEN_BRACKET, VrmlTokens.#UNCLOSED)
                position += 1
            } else if (unit === 35) {
                position = this.#findCommentEnd(position)
            } else if (unit === 34) {
                position = this.#appendWord(position, this.#findQuoteEnd(position))
            } else if (this.#isDelimiter(position)) {
                position += 1
            } else {
                position = this.#appendWord(position, this.#findWordEnd(position))
            }
        }
        if (braces.length > 0 || brackets.length > 0) {
            this.#isNested = false
        }
    }

    /**
     * Appends the token at a character that can start a number.
     *
     * @param {number} start Offset of a digit, sign, point or slash.
     * @returns {number} Offset behind the token.
     */
    #scanNumber(start) {
        const units = this.#units
        let position = start
        let unit = units[position]
        if (unit === 45 || unit === 43) {
            position += 1
            unit = units[position]
        }
        let mantissa = 0
        let digits = 0
        let exponent = 0
        while (unit < 58 && unit > 47) {
            mantissa = mantissa * 10 + (unit - 48)
            digits += 1
            position += 1
            unit = units[position]
        }
        if (unit === 46) {
            position += 1
            unit = units[position]
            while (unit < 58 && unit > 47) {
                mantissa = mantissa * 10 + (unit - 48)
                digits += 1
                exponent -= 1
                position += 1
                unit = units[position]
            }
        }
        if (digits > 0 && (unit === 101 || unit === 69)) {
            const sign = units[position + 1]
            position += sign === 45 || sign === 43 ? 2 : 1
            unit = units[position]
            let power = 0
            digits = 0
            while (unit < 58 && unit > 47) {
                power = power * 10 + (unit - 48)
                digits += 1
                position += 1
                unit = units[position]
            }
            exponent += sign === 45 ? -power : power
        }
        if (digits === 0 || !this.#isDelimiter(position)) {
            return this.#appendWord(start, this.#findWordEnd(position))
        }
        let value
        if (mantissa < 2 ** 53 && exponent > -23 && exponent < 23) {
            // The quotient or product of two exact numbers is rounded once, just like the literal itself.
            value = exponent < 0 ? mantissa / VrmlTokens.#POWERS[-exponent] : mantissa * VrmlTokens.#POWERS[exponent]
            value = units[start] === 45 ? -value : value
        } else {
            value = Number(this.#text.slice(start, position))
        }
        this.#append(VrmlTokens.#NUMBER, start)
        this.#values[this.#count - 1] = value
        return position
    }

    /**
     * Tests whether a character ends a word or number.
     *
     * @param {number} position Offset of the character.
     * @returns {boolean} Whether the character is whitespace, a comma, a quote, a brace, a bracket or a number sign.
     */
    #isDelimiter(position) {
        const unit = this.#units[position]
        return unit < 128 ? VrmlTokens.#DELIMITERS[unit] === 1 : /\s/.test(this.#text[position])
    }

    /**
     * Finds the end of a word.
     *
     * @param {number} start Offset inside or directly behind the word.
     * @returns {number} Offset of the next delimiter.
     */
    #findWordEnd(start) {
        let position = start
        while (!this.#isDelimiter(position)) {
            position += 1
        }
        return position
    }

    /**
     * Finds the end of a quoted text. A quote behind a backslash does not end it.
     *
     * @param {number} start Offset of the opening quote.
     * @returns {number} Offset behind the closing quote, or the end of the source when it is missing.
     */
    #findQuoteEnd(start) {
        const units = this.#units
        const end = units.length - 1
        let position = start + 1
        while (position < end && (units[position] !== 34 || units[position - 1] === 92)) {
            position += 1
        }
        return Math.min(position + 1, end)
    }

    /**
     * Finds the end of a comment.
     *
     * @param {number} start Offset of the number sign.
     * @returns {number} Offset of the next line break, or the end of the source.
     */
    #findCommentEnd(start) {
        const units = this.#units
        const end = units.length - 1
        let position = start
        while (position < end && units[position] !== 10 && units[position] !== 13) {
            position += 1
        }
        return position
    }

    /**
     * Appends a word or quoted text.
     *
     * @param {number} start Offset of its first character.
     * @param {number} end Offset behind its last character.
     * @returns {number} The given end.
     */
    #appendWord(start, end) {
        this.#append(VrmlTokens.#WORD, this.#words.length)
        this.#words.push(this.#text.slice(start, end))
        return end
    }

    /**
     * Appends a closing delimiter and connects it with its partner.
     *
     * @param {number} kind Kind of the closing delimiter.
     * @param {number[]} partners Open delimiters of the same type, innermost last. The partner is removed.
     * @param {number[]} others Open delimiters of the other type, innermost last.
     * @returns {void}
     */
    #close(kind, partners, others) {
        const partner = partners.pop() ?? -1
        if (partner < 0 || partner < (others[others.length - 1] ?? -1)) {
            this.#isNested = false
        }
        if (partner >= 0) {
            this.#links[partner] = this.#count
        }
        this.#append(kind, 0)
    }

    /**
     * Appends a token.
     *
     * @param {number} kind Token kind.
     * @param {number} link Source offset, word index or closing token.
     * @returns {void}
     */
    #append(kind, link) {
        const index = this.#count
        if (index === this.#kinds.length) {
            this.#grow()
        }
        this.#kinds[index] = kind
        this.#links[index] = link
        this.#count = index + 1
    }

    /**
     * Doubles the capacity of the token arrays.
     *
     * @returns {void}
     */
    #grow() {
        const capacity = this.#kinds.length * 2
        const kinds = new Uint8Array(capacity)
        const links = new Int32Array(capacity)
        const values = new Float64Array(capacity)
        kinds.set(this.#kinds)
        links.set(this.#links)
        values.set(this.#values)
        this.#kinds = kinds
        this.#links = links
        this.#values = values
    }
}
