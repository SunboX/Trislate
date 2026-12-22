/**
 * Splits one ECMAScript module into tokens and matches its brackets.
 *
 * The build transformations read module text that esbuild has parsed and printed. The text is
 * therefore valid and terminates every statement with a semicolon. Tokens identify names, member
 * accesses and bracket ranges in such text without a syntax tree. Comments and white space produce
 * no token. A template literal contributes one token per text part, so that names inside its
 * substitutions stay visible. The parts of one template are linked like brackets.
 */
export class ModuleTokens {
    static #SPACE = /(?:\s|\/\/[^\n]*|\/\*[^]*?\*\/)+/y
    static #NAME = /#?[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*/uy
    static #NUMBER = /0[xX][\da-fA-F_]+n?|0[oO][0-7_]+n?|0[bB][01_]+n?|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?[\d_]+)?n?/y
    static #STRING = /"(?:[^"\\\n]|\\[^])*"|'(?:[^'\\\n]|\\[^])*'/y
    static #REGULAR_EXPRESSION = /\/(?:[^/\\[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/y
    /** Template text from a backtick or a closing brace up to the next substitution or the end of the template. */
    static #TEMPLATE_TEXT = /[`}](?:[^`\\$]|\\[^]|\$(?!\{))*(?:`|\$\{)/y
    /** Longest operators first, so that a shorter operator never matches the beginning of a longer one. */
    static #PUNCTUATOR =
        />>>=|\.\.\.|===|!==|\*\*=|<<=|>>=|>>>|&&=|\|\|=|\?\?=|=>|==|!=|<=|>=|&&|\|\||\?\?|\?\.(?!\d)|\+\+|--|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|<<|>>|\*\*|[{}()[\];,<>+\-*/%&|^!~?:=.]/y
    /** Last tokens of an operand: names, numbers, strings, finished templates, regular expressions and postfix operators. */
    static #OPERAND_END = /^[\p{ID_Start}$_#\d"']|^\.\d|`$|^\/[^=]|^(?:\+\+|--)$/u
    /** Keywords in front of an operand. Every other name ends one. */
    static #OPERAND_KEYWORDS = new Set('await case delete do else in instanceof new of return throw typeof void yield'.split(' '))
    static #CLOSERS = new Set([')', ']', '}'])
    static #PARTNERS = new Map([
        ['(', ')'],
        ['[', ']'],
        ['{', '}']
    ])

    /** @type {string} */
    #text
    /** @type {string[]} */
    #values = []
    /** @type {number[]} */
    #starts = []
    /** @type {number[]} */
    #pairs = []

    /**
     * @param {string} text Module text printed by esbuild.
     * @throws {SyntaxError} If a character starts no token or the brackets do not match.
     */
    constructor(text) {
        this.#text = text
        this.#scan()
    }

    /** @returns {string} The complete module text. */
    get text() {
        return this.#text
    }

    /** @returns {number} Number of tokens. */
    get length() {
        return this.#values.length
    }

    /**
     * Reads a token. Indexes outside the module give an empty string, so callers can look at neighbors freely.
     * @param {number} index Token index.
     * @returns {string} Token text, or an empty string outside the module.
     */
    at(index) {
        return this.#values[index] ?? ''
    }

    /**
     * @param {number} index Token index inside the module.
     * @returns {number} Offset of the first character.
     */
    start(index) {
        return this.#starts[index]
    }

    /**
     * @param {number} index Token index inside the module.
     * @returns {number} Offset behind the last character.
     */
    end(index) {
        return this.#starts[index] + this.#values[index].length
    }

    /**
     * Finds the other end of a bracket. An opening template part leads to the part behind its substitution.
     * @param {number} index Token index.
     * @returns {number} Index of the matching token, or -1 for tokens without a partner.
     */
    pair(index) {
        return this.#pairs[index] ?? -1
    }

    /**
     * Steps over a token together with everything it encloses. A template counts as a whole.
     * @param {number} index Token index. For a template, the index of its first part.
     * @returns {number} Index behind the last enclosed token, or the next index for a token that encloses nothing.
     */
    skip(index) {
        let last = Math.max(this.pair(index), index)
        while (this.at(last).endsWith('${')) {
            last = this.pair(last)
        }
        return last + 1
    }

    /**
     * Reads the module once from start to end.
     * @returns {void}
     * @throws {SyntaxError} If a character starts no token or the brackets do not match.
     */
    #scan() {
        const open = []
        let position = this.#match(ModuleTokens.#SPACE, 0).length
        while (position < this.#text.length) {
            const value = this.#read(position, this.at(open.at(-1)).endsWith('${'))
            if (!value) {
                throw new SyntaxError(`Unexpected character at offset ${position}`)
            }
            const index = this.length
            this.#values.push(value)
            this.#starts.push(position)
            this.#pairs.push(-1)
            // A part such as `}text${` closes one substitution and opens the next one.
            if (ModuleTokens.#CLOSERS.has(value[0])) {
                const opener = open.pop()
                if (!this.#closes(opener, value)) {
                    throw new SyntaxError(`Unmatched ${value[0]} at offset ${position}`)
                }
                this.#pairs[opener] = index
                this.#pairs[index] = opener
            }
            if (ModuleTokens.#PARTNERS.has(value) || value.endsWith('${')) {
                open.push(index)
            }
            position += value.length
            position += this.#match(ModuleTokens.#SPACE, position).length
        }
        if (open.length) {
            throw new SyntaxError(`Unclosed ${this.at(open.at(-1))} at offset ${this.start(open.at(-1))}`)
        }
    }

    /**
     * Reads the token at an offset.
     * @param {number} position Offset of a character that is neither white space nor part of a comment.
     * @param {boolean} inTemplate Whether the innermost open bracket is a template substitution.
     * @returns {string} Token text, or an empty string if no token starts here.
     */
    #read(position, inTemplate) {
        const first = this.#text[position]
        if (first === '`' || (first === '}' && inTemplate)) {
            return this.#match(ModuleTokens.#TEMPLATE_TEXT, position)
        }
        if (first === '/' && this.#expectsOperand()) {
            return this.#match(ModuleTokens.#REGULAR_EXPRESSION, position)
        }
        return (
            this.#match(ModuleTokens.#NAME, position) ||
            this.#match(ModuleTokens.#NUMBER, position) ||
            this.#match(ModuleTokens.#STRING, position) ||
            this.#match(ModuleTokens.#PUNCTUATOR, position)
        )
    }

    /**
     * Matches an expression at an offset.
     * @param {RegExp} pattern Sticky expression.
     * @param {number} position Offset in the module text.
     * @returns {string} Matched text, or an empty string.
     */
    #match(pattern, position) {
        pattern.lastIndex = position
        return pattern.exec(this.#text)?.[0] ?? ''
    }

    /**
     * Decides whether a slash behind the last token starts a regular expression.
     * A closing bracket always ends an operand here. The source puts every controlled statement into
     * braces and starts no statement with a regular expression, so the ambiguous cases do not occur.
     * @returns {boolean} Whether the next token has to be an operand.
     */
    #expectsOperand() {
        const last = this.at(this.length - 1)
        const beforeLast = this.at(this.length - 2)
        if (ModuleTokens.#OPERAND_KEYWORDS.has(last)) {
            return beforeLast !== '.' && beforeLast !== '?.'
        }
        return !ModuleTokens.#CLOSERS.has(last) && !ModuleTokens.#OPERAND_END.test(last)
    }

    /**
     * Checks that a closing token belongs to the innermost open one.
     * @param {number|undefined} opener Index of the innermost open token, undefined if none is open.
     * @param {string} value Closing token or template part that begins with a brace.
     * @returns {boolean} Whether both form a pair.
     */
    #closes(opener, value) {
        const partner = ModuleTokens.#PARTNERS.get(this.at(opener))
        return partner ? partner === value : this.at(opener).endsWith('${') && value.length > 1
    }
}
