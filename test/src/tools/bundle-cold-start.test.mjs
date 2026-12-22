import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { transform } from 'esbuild'
import * as builtinBindings from '../../../tools/bundle/builtin-bindings.mjs'
import { EagerArrowFunctions } from '../../../tools/bundle/eager-arrow-functions.mjs'
import { IndexedIteration } from '../../../tools/bundle/indexed-iteration.mjs'
import { $elements, $list } from '../../../tools/bundle/iteration-runtime.mjs'
import { ModuleTokens } from '../../../tools/bundle/module-tokens.mjs'
import { StaticMethodHoisting } from '../../../tools/bundle/static-method-hoisting.mjs'

const ROOT = path.resolve('/project/src')

/**
 * Prints modules in the form that the bundler plugin passes to the transformations.
 * @param {Record<string, string>} modules Module text by path relative to the source directory.
 * @returns {Promise<Map<string, string>>} Printed text by absolute path.
 */
async function printModules(modules) {
    const entries = Object.entries(modules).map(async ([name, text]) => {
        const { code } = await transform(text, { format: 'esm', loader: 'js', target: 'es2022' })
        return [path.join(ROOT, name), code]
    })
    return new Map(await Promise.all(entries))
}

/**
 * Hoists the static methods of one module and evaluates the result.
 * @param {string} text Module text without imports.
 * @returns {Promise<{code: string, exports: Record<string, unknown>}>} Rewritten text and its module namespace.
 */
async function hoist(text) {
    const code = new StaticMethodHoisting(await printModules({ 'module.mjs': text })).transform(path.join(ROOT, 'module.mjs'))
    return { code, exports: await import(`data:text/javascript,${encodeURIComponent(code)}`) }
}

/**
 * Runs a function body as written and with indexed iteration.
 * @param {string} body Body of an async function that returns its observations.
 * @returns {Promise<{code: string, original: unknown, rewritten: unknown}>} Rewritten text and both results. A thrown
 * error counts as a result and is given by its type.
 */
async function iterate(body) {
    const { code } = await transform(`const run = async () => { ${body} };`, { loader: 'js', target: 'es2022' })
    const rewritten = IndexedIteration.transform(code)
    const results = [code, rewritten].map((text) =>
        new Function('$list', '$elements', `${text} return run()`)($list, $elements).catch((error) => error.name)
    )
    return { code: rewritten, original: await results[0], rewritten: await results[1] }
}

test('module tokens keep templates, regular expressions and divisions apart', () => {
    const text = 'const a = b / 2 / c; const r = /[/}`]\\/x/g; const t = `x${{ y: `}${z}` }.y / 3}w${q}`; a?.5:.5; a?.b; i++ / 2'
    const tokens = new ModuleTokens(text)
    const values = Array.from({ length: tokens.length }, (_, index) => tokens.at(index))
    assert.ok(values.includes('/[/}`]\\/x/g'))
    assert.equal(values.filter((value) => value === '/').length, 4)
    assert.ok(values.includes('`x${') && values.includes('}w${') && values.includes('`}${'))
    assert.ok(values.includes('?.') && values.includes('.5'))
    values.forEach((value, index) => assert.equal(text.slice(tokens.start(index), tokens.end(index)), value))
    const template = values.indexOf('`x${')
    assert.equal(tokens.at(tokens.skip(template)), ';')
    assert.equal(tokens.at(tokens.pair(template)), '}w${')
    assert.equal(tokens.at(-1), '')
    for (const invalid of ['(]', '{', ')', 'a \\ b', '`${a`']) {
        assert.throws(() => new ModuleTokens(invalid), SyntaxError)
    }
})

test('static methods become module functions with the same behavior', async () => {
    const { code, exports } = await hoist(`
        class Counter {
            static #start = 5
            #value = 0
            static add(left, right = Counter.#twice(left)) { return left + right }
            static #twice(value) { return Counter.#scale(value, 2) }
            static #scale(value, factor) { return value * factor }
            static async later(value) { return Counter.add(value) }
            static *count(limit) { for (let index = 0; index < limit; index++) { yield Counter.add(index, 1) } }
            static initial() { return Counter.#start }
            static get kind() { return 'counter' }
            next() { return (this.#value = Counter.add(this.#value, 1)) }
        }
        export const results = {
            add: Counter.add(3), callback: [1, 2].map(Counter.add), later: await Counter.later(4), count: [...Counter.count(3)],
            initial: Counter.initial(), kind: Counter.kind, next: new Counter().next(), instance: new Counter() instanceof Counter,
            text: \`\${Counter.add(1, 1)}-\${Counter.add(2, 2)}\`
        }`)
    assert.deepEqual(exports.results, {
        add: 9,
        callback: [1, 3],
        later: 12,
        count: [1, 2, 3],
        initial: 5,
        kind: 'counter',
        next: 1,
        instance: true,
        text: '2-4'
    })
    // The method that reads a private field stays in the class. Every other reference is direct.
    assert.deepEqual(new Set(code.match(/Counter\.[#\w]+/g)), new Set(['Counter.#start', 'Counter.initial', 'Counter.kind']))
    for (const name of ['Counter$add', 'Counter$$twice', 'Counter$$scale', 'Counter$later', 'Counter$count']) {
        assert.match(code, new RegExp(`function\\*? ${name.replaceAll('$', '\\$')}\\(`))
    }
    assert.doesNotMatch(code, /static (?:async )?\*?#?(?:add|twice|scale|later|count)\b/)
})

test('classes stay unchanged when a caller could notice the missing method', async () => {
    for (const [reason, text, expected] of [
        ['this', 'class A { static f() { return this.g() } static g() { return 1 } } export const value = A.f()', 1],
        ['this in a field', 'class A { static x = this.g(); static g() { return 2 } } export const value = A.x', 2],
        ['early call', 'class A { static x = A.g(); static g() { return new A() instanceof A } } export const value = A.x', true],
        ['static block', 'class A { static x; static { A.x = A.g() } static g() { return 3 } } export const value = A.x', 3],
        ['subclass', 'class A { static g() { return 4 } } class B extends A {} export const value = B.g()', 4],
        ['value', 'class A { static g() { return 5 } } const table = { A }; export const value = table.A.g()', 5],
        ['computed access', "class A { static g() { return 6 } } export const value = A['g']()", 6],
        ['new.target', 'class A { static g() { return new.target === undefined } } export const value = A.g()', true]
    ]) {
        const { code, exports } = await hoist(text)
        assert.deepEqual(exports.value, expected, reason)
        assert.doesNotMatch(code, /\$/, reason)
    }
})

test('a local variable with the name of a class keeps its own meaning', async () => {
    const { exports } = await hoist(`
        class A { static g() { return 0 } }
        const parameter = (A) => A.g()
        const local = () => { const A = { g: () => 8 }; return A.g() }
        export const values = [parameter({ g: () => 7 }), local(), A.g()]`)
    assert.deepEqual(exports.values, [7, 8, 0])
})

test('hoisting links methods across modules and keeps public and renamed classes', async () => {
    const sources = await printModules({
        'math/vector.mjs':
            'export class Vector { static dot(a, b) { return a * b } static #unused() {} }\nexport class Shape { static area() {} }',
        'math/index.mjs': "export { Vector } from './vector.mjs'",
        'api/public.mjs': 'export class Reader { static read() {} }',
        'index.mjs': "export { Reader } from './api/public.mjs'",
        'use.mjs': `import { Vector } from './math/index.mjs'
            import { Shape as Area } from './math/vector.mjs'
            import { Reader } from './api/public.mjs'
            export const run = () => [Vector.dot(1, 2), Area.area(), Reader.read()]`
    })
    const entry = path.join(ROOT, 'index.mjs')
    const hoisting = new StaticMethodHoisting(sources, [entry])
    const use = hoisting.transform(path.join(ROOT, 'use.mjs'))
    assert.match(use, /\[Vector\$dot\(1, 2\), Area\.area\(\), Reader\.read\(\)\]/)
    assert.match(use, /import \{ Vector\$dot \} from "\.\/math\/vector\.mjs";/)
    assert.match(hoisting.transform(path.join(ROOT, 'math/vector.mjs')), /export function Vector\$dot\(a, b\)/)
    assert.match(hoisting.transform(path.join(ROOT, 'math/vector.mjs')), /static area\(\)/)
    assert.match(hoisting.transform(path.join(ROOT, 'api/public.mjs')), /static read\(\)/)
    const reflective = await printModules({ 'a.mjs': 'export const f = (value) => value.constructor.create()' })
    assert.throws(() => new StaticMethodHoisting(reflective), /constructor property/)
})

test('parentheses enclose exactly the nested arrow functions', async () => {
    const text = `const top = (x) => x;
function f(list, y) {
  const g = async (x) => {
    return x;
  };
  const h = y ? (x) => x ? 1 : 2 : ({ a, b = (q) => q }) => (r) => a(b(r));
  return [list.map((x) => \`\${x}-\${x + 1}\`), top, g, h, y => /[)},]/.test(y)];
}
class A {
  field = (x) => x;
  m() {
    return (x) => ({ x });
  }
}
if (globalThis.missing) {
  top((x) => x);
}
export { f, A };
`
    const expected = text
        .replace('async (x) => {\n    return x;\n  }', '(async (x) => {\n    return x;\n  })')
        .replace(
            '? (x) => x ? 1 : 2 : ({ a, b = (q) => q }) => (r) => a(b(r))',
            '? ((x) => x ? 1 : 2) : (({ a, b = ((q) => q) }) => ((r) => a(b(r))))'
        )
        .replace('(x) => `${x}-${x + 1}`', '((x) => `${x}-${x + 1}`)')
        .replace('y => /[)},]/.test(y)', '(y => /[)},]/.test(y))')
        .replace('return (x) => ({ x })', 'return ((x) => ({ x }))')
    assert.equal(EagerArrowFunctions.transform(text), expected)
    // The bundler prints the parentheses only if they are still there after minification.
    const { code } = await transform('export const f = (list) => list.map(((x) => x + 1))', { format: 'esm', minify: true })
    assert.match(code, /map\(\(\w=>\w\+1\)\)/)
})

test('loops visit the same elements by index', async () => {
    const generator = 'function* count(end) { for (let value = 0; value < end; value++) { yield value } } const seen = [];'
    for (const [reason, body] of [
        ['growing array', 'const list = [1, 2]; for (const item of list) { if (list.length < 5) { list.push(item * 3) } seen.push(item) }'],
        ['shrinking array', 'const list = [1, 2, 3, 4]; for (const item of list) { seen.push(item); list.pop() }'],
        ['array with holes', 'for (const item of [1, , 3]) { seen.push(item) }'],
        [
            'changed Map',
            'const map = new Map([[1, 2], [3, 4]]); for (const [a, b] of map) { seen.push(a, b); map.delete(3); map.set(5, 6) }'
        ],
        [
            'changed Set',
            'const set = new Set([1, 2, 3]); for (const item of set) { seen.push(item); set.delete(item + 1); if (item < 3) { set.add(9) } }'
        ],
        [
            'Map views',
            "const map = new Map([['a', 1]]); for (const key of map.keys()) { for (const [, value] of map.entries()) { seen.push(key, value) } }"
        ],
        ['typed array', 'for (const item of new Float32Array([0.5, -0])) { seen.push(item) }'],
        ['empty typed array', 'for (const item of new Uint8Array(0)) { seen.push(item) } seen.push(1)'],
        ['string', "for (const character of 'a😀b') { seen.push(character) }"],
        ['generator', 'for (let item of count(4)) { item *= 2; if (item === 2) { continue } seen.push(item) }'],
        ['early exit from a generator', 'for (const item of count(6)) { if (item === 2) { break } seen.push(item) }'],
        [
            'nested loops',
            'const list = [1, 2, 3]; for (const a of list) { for (const b of list) { if (a === b) { break } seen.push([a, b]) } }'
        ],
        [
            'labels',
            'outer: for (const a of [1, 2, 3]) { for (const b of count(3)) { if (a === b) { continue outer } if (a === 3) { break outer } seen.push([a, b]) } }'
        ],
        [
            'callbacks',
            'const calls = []; for (const item of [1, 2, 3]) { calls.push(() => item) } seen.push(...calls.map((call) => call()))'
        ],
        [
            'recursion',
            'const walk = (tree) => { for (const child of tree) { seen.push(child.length); walk(child) } }; walk([[[], [[]]], []])'
        ],
        ['await', 'for (const item of [1, 2]) { seen.push(await item) } for await (const item of count(2)) { seen.push(item) }'],
        ['patterns', 'for (const [[a, b], { c }] of [[[1, 2], { c: 3 }], [new Set([4, 5]), { c: 6 }]]) { seen.push(a, b, c) }'],
        ['defaults', 'for (const [a, b = 7, ...rest] of [[1], [2, 3, 4]]) { seen.push(a, b, rest) }'],
        ['number', 'for (const item of 5) { seen.push(item) }'],
        ['null', 'for (const item of null) { seen.push(item) }']
    ]) {
        const { code, original, rewritten } = await iterate(`${generator} ${body}; return seen`)
        assert.deepStrictEqual(rewritten, original, reason)
        assert.doesNotMatch(code.replace(/for await \(.*/, ''), / of /, reason)
        assert.match(code, /\$list\(/, reason)
    }
})

test('array patterns read their elements by index', async () => {
    for (const [reason, rewrites, body] of [
        ['array', true, 'const [a, b] = [1, 2]; return [a, b]'],
        ['short array', true, 'let [a, b, c] = [1, , ]; c = a; return [a, b, c]'],
        ['skipped element', true, 'const [, second] = [1, 2]; return second'],
        ['following variables', true, 'const [low, high] = [1, 4], step = high - low, [x] = [low, (0, 9)]; return [low, high, step, x]'],
        ['nested patterns', true, 'const [[a, [b]], { c, d: [e] }] = [[1, [2]], { c: 3, d: [4] }]; return [a, b, c, e]'],
        ['Set', true, 'const [a, b] = new Set([1, 2, 3]); return [a, b]'],
        ['string', true, "const [a, b] = '😀b'; return [a, b]"],
        ['object', true, 'const [a] = {}; return a'],
        ['undefined', true, 'const [a] = undefined; return a'],
        ['default value', false, 'const [a, b = 3] = [1]; return [a, b]'],
        ['rest element', false, 'const [a, ...b] = [1, 2, 3]; return [a, b]'],
        ['empty pattern', false, 'const [] = [1]; return 1'],
        ['assignment', false, 'let a = 1, b = 2; [a, b] = [b, a]; return [a, b]'],
        ['parameter', false, 'return [[1, 2]].map(([a, b]) => a + b)']
    ]) {
        const { code, original, rewritten } = await iterate(body)
        assert.deepStrictEqual(rewritten, original, reason)
        assert.equal(/\$elements\(/.test(code), rewrites, reason)
    }
})

test('the iteration runtime reads no more elements than the source', () => {
    const calls = []
    const iterable = {
        [Symbol.iterator]: () => ({
            next: () => ({ value: calls.push('next'), done: calls.length > 4 }),
            return: () => ({ value: calls.push('return') })
        })
    }
    assert.deepEqual([...$elements(iterable, 2)], [1, 2])
    assert.deepEqual(calls.splice(0), ['next', 'next', 'return'])
    const list = $list(iterable)
    const seen = []
    for (let position = 0; position < list.length; position++) {
        seen.push(list[position])
        // An element that the loop has left behind can be collected.
        assert.equal(list[position - 1], undefined)
    }
    assert.deepEqual(seen, [1, 2, 3, 4])
    for (const array of [[1], new Float64Array(2), new Uint8Array(0)]) {
        assert.equal($list(array), array)
    }
    const array = [1, 2, 3]
    assert.equal($elements(array, 1), array)
})

test('builtin bindings hold the functions they replace', () => {
    for (const [name, value] of Object.entries(builtinBindings)) {
        const [owner, member] = name.split('$')
        assert.equal(value, globalThis[owner][member], name)
    }
})

test('the source tree uses only classes, names and iterators that the bundler can rewrite', async () => {
    const directory = fileURLToPath(new URL('../../../src/', import.meta.url))
    const names = (await readdir(directory, { recursive: true })).filter((name) => name.endsWith('.mjs'))
    const texts = await Promise.all(names.map((name) => readFile(path.join(directory, name), 'utf8')))
    const classes = texts.flatMap((text) => [...text.matchAll(/^(?:export )?class (\w+)/gm)].map((match) => match[1]))
    assert.deepEqual(
        classes.filter((name, index) => classes.indexOf(name) !== index),
        []
    )
    for (const [index, text] of texts.entries()) {
        const tokens = new ModuleTokens(text)
        for (let token = 0; token < tokens.length; token++) {
            assert.ok(!/^#?\w*\$/.test(tokens.at(token)), `${names[index]} uses ${tokens.at(token)}, a name reserved for the bundler`)
            // A rewritten loop that ends early does not close its iterator, so no iterator may rely on that.
            const parameters = tokens.at(token) === '*' ? tokens.skip(token + 1) : token + 1
            const body = tokens.at(parameters) === '(' ? tokens.skip(parameters) : -1
            if (tokens.at(body) === '{' && tokens.at(token) === '*') {
                const range = Array.from({ length: tokens.pair(body) - body }, (_, offset) => tokens.at(body + offset))
                assert.ok(!range.includes('finally'), `${names[index]} has a generator with a finally block`)
            }
            assert.ok(tokens.at(body) !== '{' || tokens.at(token) !== 'return', `${names[index]} has an iterator with a return method`)
        }
    }
})
