import { ModuleTokens } from './module-tokens.mjs'

/**
 * Lets loops over arrays and array patterns read their elements by index.
 *
 * A `for…of` loop and a declaration such as `const [first, last] = range` ask their right-hand side
 * for an iterator and receive every element in a new result object. Until the engine has optimized
 * the function, each of these steps is a call. Reading an array by index visits the same elements in
 * the same order, because the iterator of an array also compares its position with the current
 * length before every step. The functions of `iteration-runtime.mjs` pass arrays through and cover
 * all other iterables, so the rewritten module does not have to know the type of a value.
 */
export class IndexedIteration {
    static #DECLARATIONS = new Set(['const', 'let'])
    static #NAME = /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u

    /** @type {ModuleTokens} */
    #tokens
    /** @type {import('./types.mjs').TextEdit[]} */
    #edits = []
    /** Number of generated variables so far. Unique names keep nested loops of one function apart. */
    #variables = 0

    /** @param {ModuleTokens} tokens Tokens of the module. */
    constructor(tokens) {
        this.#tokens = tokens
    }

    /**
     * Rewrites the loops and array patterns of one module.
     * A pattern with default values or a rest element, an assignment without declaration and a
     * parameter pattern stay unchanged.
     * @param {string} text Module text printed by esbuild.
     * @returns {string} Equivalent module text that refers to the functions of `iteration-runtime.mjs`.
     * @throws {SyntaxError} If the module cannot be split into tokens.
     */
    static transform(text) {
        const iteration = new IndexedIteration(new ModuleTokens(text))
        iteration.#collect()
        iteration.#edits.sort((left, right) => left.from - right.from)
        let result = ''
        let position = 0
        for (const edit of iteration.#edits) {
            result += text.slice(position, edit.from) + edit.text
            position = edit.to
        }
        return result + text.slice(position)
    }

    /**
     * Collects the edits for all loops and declarations in token order.
     * @returns {void}
     */
    #collect() {
        const tokens = this.#tokens
        for (let index = 0; index < tokens.length; index++) {
            if (!IndexedIteration.#DECLARATIONS.has(tokens.at(index))) {
                continue
            }
            const behindPattern = tokens.skip(index + 1)
            if (tokens.at(behindPattern) === 'of' && tokens.at(index - 1) === '(' && tokens.at(index - 2) === 'for') {
                this.#rewriteLoop(index, behindPattern)
            } else if (tokens.at(index + 1) === '[' && tokens.at(behindPattern) === '=') {
                this.#rewriteDeclaration(index + 1, behindPattern)
            }
        }
    }

    /**
     * Rewrites `for (const item of list) {` into a loop over a position.
     * The variables of the loop head belong to the function. Block variables would make the engine copy
     * them for every step as soon as the body contains a callback.
     * @param {number} declaration Index of `const` or `let` in the loop head.
     * @param {number} separator Index of `of`.
     * @returns {void}
     */
    #rewriteLoop(declaration, separator) {
        const tokens = this.#tokens
        const close = tokens.pair(declaration - 1)
        if (tokens.at(close + 1) !== '{') {
            return
        }
        const list = this.#createVariable('list')
        const position = this.#createVariable('position')
        const element = `${list}[${position}]`
        const pattern = this.#expandPattern(declaration + 1)
        const declarators = pattern
            ? IndexedIteration.#declare(pattern, element)
            : [`${tokens.text.slice(tokens.start(declaration + 1), tokens.end(separator - 1))} = ${element}`]
        this.#replace(tokens.start(declaration), tokens.end(separator), `var ${list} = $list(`)
        this.#replace(tokens.start(close), tokens.start(close), `), ${position} = 0; ${position} < ${list}.length; ${position}++`)
        this.#replace(tokens.end(close + 1), tokens.end(close + 1), ` ${tokens.at(declaration)} ${declarators.join(', ')};`)
    }

    /**
     * Rewrites `[first, last] = range` into one declaration per element.
     * @param {number} pattern Index of the bracket that opens the pattern.
     * @param {number} equals Index of the equals sign behind the pattern.
     * @returns {void}
     */
    #rewriteDeclaration(pattern, equals) {
        const tokens = this.#tokens
        const expansion = this.#expandPattern(pattern)
        if (!expansion) {
            return
        }
        let end = equals + 1
        while (end < tokens.length && tokens.at(end) !== ',' && tokens.at(end) !== ';') {
            end = tokens.skip(end)
        }
        this.#replace(tokens.start(pattern), tokens.end(equals), `${expansion.variable} = $elements(`)
        this.#replace(tokens.end(end - 1), tokens.end(end - 1), `, ${expansion.count}), ${expansion.declarators.join(', ')}`)
    }

    /**
     * Splits an array pattern into declarators that read their value by index.
     * @param {number} pattern Index of the token that opens the pattern.
     * @returns {import('./types.mjs').ArrayPattern|null} Expanded pattern. Null if the token opens no array pattern, or
     * one with default values, a rest element or no element at all.
     */
    #expandPattern(pattern) {
        const tokens = this.#tokens
        const close = tokens.pair(pattern)
        if (tokens.at(pattern) !== '[') {
            return null
        }
        const variable = this.#createVariable('elements')
        const declarators = []
        let count = 0
        for (let index = pattern + 1; index < close; index++) {
            if (tokens.at(index) !== ',') {
                const element = `${variable}[${count}]`
                const behindElement = tokens.skip(index)
                const nested = this.#expandPattern(index)
                if ((tokens.at(behindElement) !== ',' && behindElement !== close) || !(nested || this.#isPlainTarget(index))) {
                    return null
                }
                if (nested) {
                    declarators.push(...IndexedIteration.#declare(nested, element))
                } else {
                    declarators.push(`${tokens.text.slice(tokens.start(index), tokens.end(behindElement - 1))} = ${element}`)
                }
                index = behindElement
            }
            count += 1
        }
        return declarators.length ? { variable, count, declarators } : null
    }

    /**
     * Writes the declarators of an expanded pattern for a value that is available as an expression.
     * @param {import('./types.mjs').ArrayPattern} pattern Expanded pattern.
     * @param {string} value Expression for the array that the pattern takes apart.
     * @returns {string[]} Declarators in evaluation order, beginning with the array itself.
     */
    static #declare(pattern, value) {
        return [`${pattern.variable} = $elements(${value}, ${pattern.count})`, ...pattern.declarators]
    }

    /**
     * Checks for an element that a declarator can name directly.
     * @param {number} index Index of the first token of the element.
     * @returns {boolean} Whether the element is a variable name or an object pattern.
     */
    #isPlainTarget(index) {
        return this.#tokens.at(index) === '{' || IndexedIteration.#NAME.test(this.#tokens.at(index))
    }

    /**
     * @param {string} role Purpose of the variable.
     * @returns {string} Variable name that occurs nowhere else in the module.
     */
    #createVariable(role) {
        this.#variables += 1
        return `$${role}${this.#variables}`
    }

    /**
     * Records the replacement of a text range.
     * @param {number} from Offset of the first replaced character.
     * @param {number} to Offset behind the last replaced character.
     * @param {string} text Replacement.
     * @returns {void}
     */
    #replace(from, to, text) {
        this.#edits.push({ from, to, text })
    }
}
