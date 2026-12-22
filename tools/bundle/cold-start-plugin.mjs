import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as builtinBindings from './builtin-bindings.mjs'
import { EagerArrowFunctions } from './eager-arrow-functions.mjs'
import { IndexedIteration } from './indexed-iteration.mjs'
import { StaticMethodHoisting } from './static-method-hoisting.mjs'

/** Constants that the bundler writes as numbers. Each decimal text gives back the identical value. */
const CONSTANTS = {
    'Math.LN2': Math.LN2,
    'Math.PI': Math.PI,
    'Math.SQRT1_2': Math.SQRT1_2,
    'Math.SQRT2': Math.SQRT2,
    'Number.EPSILON': Number.EPSILON,
    'Number.MAX_SAFE_INTEGER': Number.MAX_SAFE_INTEGER,
    'Number.MAX_VALUE': Number.MAX_VALUE,
    'Number.MIN_VALUE': Number.MIN_VALUE
}

/**
 * Lists the replacements for built-in functions and constants.
 * @returns {Record<string, string>} Source expression to its replacement, in the form of the `define` option of esbuild.
 */
function createDefinitions() {
    const definitions = {}
    for (const name of Object.keys(builtinBindings)) {
        definitions[name.replace('$', '.')] = name
    }
    for (const [name, value] of Object.entries(CONSTANTS)) {
        definitions[name] = String(value)
    }
    return definitions
}

/**
 * Reads all modules below a directory and rewrites them for a cold start.
 * esbuild prints each module first. The transformations rely on that uniform text.
 * @param {typeof import('esbuild')} esbuild Bundler instance that runs the build.
 * @param {string} directory Absolute path of the source directory.
 * @param {string[]} entryPoints Absolute paths of the modules whose exports are public.
 * @returns {Promise<Map<string, string>>} Rewritten text by absolute module path.
 */
async function transformModules(esbuild, directory, entryPoints) {
    const names = (await readdir(directory, { recursive: true })).filter((name) => name.endsWith('.mjs')).sort()
    const sources = await Promise.all(
        names.map(async (name) => {
            const file = path.join(directory, name)
            const { code } = await esbuild.transform(await readFile(file, 'utf8'), { format: 'esm', loader: 'js', target: 'es2022' })
            return [file, code]
        })
    )
    const hoisting = new StaticMethodHoisting(new Map(sources), entryPoints)
    const modules = new Map(
        sources.map(([file]) => [file, EagerArrowFunctions.transform(IndexedIteration.transform(hoisting.transform(file)))])
    )
    // Unoptimized code reads a variable of another file more slowly than one of its own. Once every
    // entry point reaches the first one, esbuild moves all of its modules into the shared chunk.
    for (const entryPoint of entryPoints.slice(1)) {
        modules.set(entryPoint, `${modules.get(entryPoint)}\nimport ${JSON.stringify(entryPoints[0])}\n`)
    }
    return modules
}

/**
 * Creates the esbuild plugin that reduces the work of the first imports in a page or worker.
 *
 * Every worker starts without compiled code, and most models finish before the engine optimizes the
 * functions involved. The plugin links calls of static methods directly, reads the elements of arrays
 * by index in loops and array patterns, lets the engine compile callbacks together with their
 * surroundings, and binds built-in functions to module variables. It also makes every entry point
 * import the first one, which collects all other modules in one shared chunk. The bundled importer
 * computes the same results as the source modules.
 * @returns {import('esbuild').Plugin} Plugin for builds whose entry points are given as an array of module paths.
 */
export function createColdStartPlugin() {
    return {
        name: 'cold-start',
        setup(build) {
            const options = build.initialOptions
            const root = path.resolve(options.absWorkingDir ?? '.')
            const directory = path.join(root, 'src')
            options.define = { ...options.define, ...createDefinitions() }
            options.inject = [
                ...(options.inject ?? []),
                ...['./builtin-bindings.mjs', './iteration-runtime.mjs'].map((name) => fileURLToPath(new URL(name, import.meta.url)))
            ]
            const entryPoints = options.entryPoints.map((entry) => path.resolve(root, entry))
            const modules = transformModules(build.esbuild, directory, entryPoints)
            // esbuild reports the failure of the first module request instead of an unhandled rejection.
            modules.catch(() => {})
            build.onLoad({ filter: /\.mjs$/ }, async ({ path: file }) => {
                const contents = (await modules).get(file)
                return contents === undefined ? undefined : { contents, loader: 'js' }
            })
        }
    }
}
