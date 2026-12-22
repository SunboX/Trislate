import path from 'node:path'
import { ModuleTokens } from './module-tokens.mjs'

/**
 * Moves the static class methods of a source tree into module functions.
 *
 * The source groups its operations in classes. A call such as `Vector3.dot(a, b)` loads the class
 * and looks up the method before it reaches the function. Optimized code skips that work, but a page
 * imports most models before the engine has optimized the code involved. This transformation turns
 * the method into the function `Vector3$dot` of the same module and rewrites every reference to it,
 * so the bundler links the call directly.
 *
 * A class takes part only if the module text proves that nobody can notice the difference: its name
 * appears in its declaration, in plain import and export lists, before a member name, and after
 * `new` or `instanceof`. Classes with a superclass or a subclass, classes whose static members use
 * `this`, `super` or `new.target`, classes whose static initializers call their own methods, and
 * classes exported by a public module keep their methods. So does any method that needs a private
 * name of its class, because private names are not accessible outside of the class body.
 */
export class StaticMethodHoisting {
    static #IDENTIFIER = /^#?[A-Za-z_$]/
    static #BOUND_NAMES = new Set(['this', 'super'])

    /** @type {Map<string, ModuleTokens>} */
    #modules
    /** @type {Map<string, import('./types.mjs').StaticMethodOwner>} */
    #owners = new Map()
    /** @type {Set<string>} */
    #excluded = new Set()

    /**
     * @param {Map<string, string>} sources Text of every module by absolute path. esbuild has to print it first, so that
     * each class field ends with a semicolon. Class names must refer to the same class in the whole tree.
     * @param {Iterable<string>} [publicModules=[]] Paths of the modules whose exported classes belong to the public API.
     * @throws {SyntaxError} If a module cannot be split into tokens.
     * @throws {Error} If code reaches static members through the constructor property of an object.
     */
    constructor(sources, publicModules = []) {
        this.#modules = new Map([...sources].map(([file, text]) => [file, new ModuleTokens(text)]))
        for (const [file, tokens] of this.#modules) {
            this.#collectOwners(file, tokens)
        }
        const exposed = new Set(publicModules)
        for (const [file, tokens] of this.#modules) {
            this.#checkReferences(file, tokens, exposed.has(file))
        }
        for (const name of this.#excluded) {
            this.#owners.delete(name)
        }
        for (const [name, owner] of this.#owners) {
            this.#keepPrivateUsers(name, owner)
        }
    }

    /**
     * Rewrites one module.
     * @param {string} file Path of a module passed to the constructor.
     * @returns {string} Module text with direct calls. Moved methods follow as exported functions behind the module body,
     * together with the imports of the functions that other modules now provide.
     */
    transform(file) {
        const tokens = this.#modules.get(file)
        const { edits, imports } = this.#rewriteReferences(file, tokens)
        const methods = [...this.#owners.values()]
            .filter((owner) => owner.file === file)
            .flatMap((owner) => [...owner.methods.values()])
            .sort((left, right) => left.start - right.start)
        let next = 0
        /**
         * Copies a range with its replacements. Ranges have to follow each other in ascending order.
         * @param {number} from Offset of the first character.
         * @param {number} to Offset behind the last character.
         * @returns {string} Rewritten range.
         */
        const copy = (from, to) => {
            let text = ''
            let position = from
            for (; next < edits.length && edits[next].from < to; next++) {
                text += tokens.text.slice(position, edits[next].from) + edits[next].text
                position = edits[next].to
            }
            return text + tokens.text.slice(position, to)
        }
        let body = ''
        let functions = ''
        let position = 0
        for (const method of methods) {
            body += copy(position, tokens.start(method.start))
            position = tokens.end(method.end)
            functions += `\nexport ${method.keyword} ${method.functionName}${copy(tokens.start(method.parameters), position)}`
        }
        body += copy(position, tokens.text.length)
        const statements = [...imports].map(([source, names]) => {
            const relative = path.relative(path.dirname(file), source).split(path.sep).join('/')
            return `\nimport { ${[...names].join(', ')} } from ${JSON.stringify(relative.startsWith('.') ? relative : `./${relative}`)};`
        })
        return `${body}${functions}${statements.join('')}\n`
    }

    /**
     * Registers the classes declared at the top level of a module together with their static methods.
     * @param {string} file Path of the module.
     * @param {ModuleTokens} tokens Tokens of the module.
     * @returns {void}
     */
    #collectOwners(file, tokens) {
        for (let index = 0; index < tokens.length; index = tokens.skip(index)) {
            const before = tokens.at(index - 1)
            if (tokens.at(index) !== 'class' || !['', ';', '}', 'export'].includes(before)) {
                continue
            }
            const name = tokens.at(index + 1)
            if (this.#owners.has(name) || tokens.at(index + 2) !== '{') {
                this.#excluded.add(name)
            }
            let open = index + 2
            while (tokens.at(open) !== '{') {
                open = tokens.skip(open)
            }
            this.#owners.set(name, { file, name: index + 1, methods: this.#readStaticMembers(name, tokens, open) })
        }
    }

    /**
     * Reads the static methods of a class and excludes the class if a static member depends on the class object.
     * @param {string} name Class name.
     * @param {ModuleTokens} tokens Tokens of the module.
     * @param {number} open Index of the brace that opens the class body.
     * @returns {Map<string, import('./types.mjs').StaticMethod>} Static methods by member name.
     */
    #readStaticMembers(name, tokens, open) {
        const close = tokens.pair(open)
        const methods = new Map()
        const initializers = []
        for (let index = open + 1; index < close; index = tokens.skip(index)) {
            // An instance member may use the name `static` itself.
            if (tokens.at(index) !== 'static' || ['(', '=', ';'].includes(tokens.at(index + 1))) {
                continue
            }
            const modifiers = []
            let key = index + 1
            while (['async', '*', 'get', 'set'].includes(tokens.at(key)) && !['(', '=', ';'].includes(tokens.at(key + 1))) {
                modifiers.push(tokens.at(key))
                key++
            }
            let end = key
            if (tokens.at(key + 1) === '(') {
                end = tokens.pair(tokens.pair(key + 1) + 1)
                if (StaticMethodHoisting.#IDENTIFIER.test(tokens.at(key)) && !modifiers.includes('get') && !modifiers.includes('set')) {
                    const keyword = `${modifiers.includes('async') ? 'async ' : ''}function${modifiers.includes('*') ? '*' : ''}`
                    const functionName = `${name}$${tokens.at(key).replace('#', '$')}`
                    methods.set(tokens.at(key), { start: index, parameters: key + 1, end, keyword, functionName })
                }
            } else {
                // A block ends with its brace, a field with a semicolon. A computed member has neither and extends the range.
                while (tokens.at(key) !== '{' && end < close && tokens.at(end) !== ';') {
                    end = tokens.skip(end)
                }
                end = Math.max(end, tokens.pair(end))
                initializers.push([index, end])
            }
            if (this.#usesClassObject(tokens, index, end)) {
                this.#excluded.add(name)
            }
        }
        // Initializers run before the binding outside of the class exists, which a moved method may refer to.
        for (const [from, to] of initializers) {
            for (let index = from; index < to; index++) {
                if (tokens.at(index) === name && methods.has(tokens.at(index + 2))) {
                    this.#excluded.add(name)
                }
            }
        }
        return methods
    }

    /**
     * Looks for expressions whose value depends on how a static member was called.
     * @param {ModuleTokens} tokens Tokens of the module.
     * @param {number} from Index of the first token of the member.
     * @param {number} to Index of its last token.
     * @returns {boolean} Whether the member contains `this`, `super` or `new.target`.
     */
    #usesClassObject(tokens, from, to) {
        for (let index = from; index <= to; index++) {
            if (StaticMethodHoisting.#BOUND_NAMES.has(tokens.at(index)) || (tokens.at(index) === 'new' && tokens.at(index + 1) === '.')) {
                return true
            }
        }
        return false
    }

    /**
     * Excludes every class that a module uses in another way than those listed in the class description.
     * @param {string} file Path of the module.
     * @param {ModuleTokens} tokens Tokens of the module.
     * @param {boolean} isPublic Whether the exports of the module belong to the public API.
     * @returns {void}
     * @throws {Error} If code reaches static members through the constructor property of an object.
     */
    #checkReferences(file, tokens, isPublic) {
        let listEnd = -1
        for (let index = 0; index < tokens.length; index++) {
            const value = tokens.at(index)
            const before = tokens.at(index - 1)
            const after = tokens.at(index + 1)
            if (after === '{' && (value === 'import' || (value === 'export' && !isPublic))) {
                listEnd = tokens.pair(index + 1)
            }
            if (value === 'constructor' && before === '.' && ['.', '?.', '['].includes(after)) {
                throw new Error(`Static access through a constructor property in ${file}`)
            }
            const owner = this.#owners.get(value)
            if (!owner || (owner.file === file && owner.name === index)) {
                continue
            }
            const isListed = index < listEnd && before !== 'as' && after !== 'as'
            const isMember = after === '.' && !['.', '?.', 'new'].includes(before)
            const isTested = after !== '.' && ['new', 'instanceof'].includes(before)
            if (!isListed && !isMember && !isTested) {
                this.#excluded.add(value)
            }
        }
    }

    /**
     * Keeps the methods that need private names inside their class.
     * A private name is acceptable if it refers to another method that moves as well. Removing one method can therefore
     * bind its callers to the class, so the search repeats until nothing changes.
     * @param {string} name Class name.
     * @param {import('./types.mjs').StaticMethodOwner} owner Class record. Its bound methods are removed.
     * @returns {void}
     */
    #keepPrivateUsers(name, owner) {
        const tokens = this.#modules.get(owner.file)
        const privateNames = new Map()
        for (const [key, method] of owner.methods) {
            const names = new Set()
            for (let index = method.parameters; index < method.end; index++) {
                if (tokens.at(index).startsWith('#')) {
                    const isOwnMethod = tokens.at(index - 1) === '.' && tokens.at(index - 2) === name
                    names.add(isOwnMethod ? tokens.at(index) : '')
                }
            }
            privateNames.set(key, names)
        }
        let size
        do {
            size = owner.methods.size
            for (const [key, names] of privateNames) {
                if (![...names].every((privateName) => owner.methods.has(privateName))) {
                    owner.methods.delete(key)
                }
            }
        } while (owner.methods.size !== size)
    }

    /**
     * Replaces the references of a module to moved methods.
     * @param {string} file Path of the module.
     * @param {ModuleTokens} tokens Tokens of the module.
     * @returns {{edits: import('./types.mjs').TextEdit[], imports: Map<string, Set<string>>}} Replacements in ascending
     * order and the function names required from other modules by path.
     */
    #rewriteReferences(file, tokens) {
        const edits = []
        const imports = new Map()
        for (let index = 0; index < tokens.length; index++) {
            const owner = tokens.at(index + 1) === '.' ? this.#owners.get(tokens.at(index)) : undefined
            const functionName = owner?.methods.get(tokens.at(index + 2))?.functionName
            if (!functionName) {
                continue
            }
            edits.push({ from: tokens.start(index), to: tokens.end(index + 2), text: functionName })
            if (owner.file !== file) {
                if (!imports.has(owner.file)) {
                    imports.set(owner.file, new Set())
                }
                imports.get(owner.file).add(functionName)
            }
        }
        return { edits, imports }
    }
}
