import { ModuleTokens } from './module-tokens.mjs'

/**
 * Marks nested arrow functions for compilation together with the function that contains them.
 *
 * A JavaScript engine compiles functions on their first call. Until then it only checks the syntax
 * of a nested function, and reads the same text again when the function runs for the first time.
 * Nearly all arrow functions here are callbacks that run immediately. Engines treat a function in
 * parentheses as one that is about to run and compile it along with its surroundings, so the
 * parentheses save the second reading. They do not change the value of the expression, and esbuild
 * keeps them when it minifies the module.
 */
export class EagerArrowFunctions {
    static #CONTROL_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'await'])

    /**
     * Puts parentheses around every arrow function inside of another function.
     * Arrow functions that run while the module loads or initialize a class field stay unchanged.
     * @param {string} text Module text printed by esbuild.
     * @returns {string} Equivalent module text.
     * @throws {SyntaxError} If the module cannot be split into tokens.
     */
    static transform(text) {
        const tokens = new ModuleTokens(text)
        const insertions = []
        let functionEnd = -1
        for (let index = 0; index < tokens.length; index++) {
            if (index > functionEnd && tokens.at(index) === '{' && this.#opensFunction(tokens, index)) {
                functionEnd = tokens.pair(index)
            }
            if (index < functionEnd && tokens.at(index) === '=>') {
                insertions.push([tokens.start(this.#findStart(tokens, index)), '('], [tokens.end(this.#findEnd(tokens, index)), ')'])
            }
        }
        insertions.sort((left, right) => left[0] - right[0])
        let result = ''
        let position = 0
        for (const [offset, parenthesis] of insertions) {
            result += text.slice(position, offset) + parenthesis
            position = offset
        }
        return result + text.slice(position)
    }

    /**
     * Distinguishes the body of a function from other braces.
     * @param {ModuleTokens} tokens Tokens of the module.
     * @param {number} index Index of an opening brace.
     * @returns {boolean} Whether the brace opens the body of a function or method.
     */
    static #opensFunction(tokens, index) {
        if (tokens.at(index - 1) === '=>') {
            return true
        }
        return tokens.at(index - 1) === ')' && !this.#CONTROL_KEYWORDS.has(tokens.at(tokens.pair(index - 1) - 1))
    }

    /**
     * Finds the first token of an arrow function.
     * @param {ModuleTokens} tokens Tokens of the module.
     * @param {number} arrow Index of the arrow.
     * @returns {number} Index of the parameter, of the parenthesis before the parameters or of a preceding `async`.
     */
    static #findStart(tokens, arrow) {
        const parameters = tokens.at(arrow - 1) === ')' ? tokens.pair(arrow - 1) : arrow - 1
        return tokens.at(parameters - 1) === 'async' ? parameters - 1 : parameters
    }

    /**
     * Finds the last token of an arrow function.
     * An expression body extends to the comma, semicolon, colon or closing bracket that ends the surrounding expression.
     * A colon belongs to the body as long as a conditional operator in the body is waiting for it.
     * @param {ModuleTokens} tokens Tokens of the module.
     * @param {number} arrow Index of the arrow.
     * @returns {number} Index of the last token of the body.
     */
    static #findEnd(tokens, arrow) {
        if (tokens.at(arrow + 1) === '{') {
            return tokens.pair(arrow + 1)
        }
        let conditions = 0
        let index = arrow + 1
        while (index < tokens.length) {
            const value = tokens.at(index)
            // Closing brackets include template parts, which begin with a brace.
            if (value === ',' || value === ';' || (value === ':' && conditions === 0) || /^[)\]}]/.test(value)) {
                break
            }
            conditions += value === '?' ? 1 : value === ':' ? -1 : 0
            index = tokens.skip(index)
        }
        return index - 1
    }
}
