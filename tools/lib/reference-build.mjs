import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

/**
 * Finds a JavaScript loader and WebAssembly binary with the same base name. A build may also
 * contain worker scripts. Returning the conventional path for an absent build lets callers
 * check availability before loading optional diagnostics.
 *
 * @param {string} directory Absolute build directory to inspect.
 * @returns {string} Absolute loader path, defaulting to `importer.js` when no pair is installed.
 * @throws {Error} If multiple builds share the directory and the intended loader is ambiguous.
 */
export function resolveReferenceModule(directory) {
    const names = new Set(existsSync(directory) ? readdirSync(directory) : [])
    const loaders = [...names].filter((name) => name.endsWith('.js') && names.has(`${name.slice(0, -3)}.wasm`))
    if (loaders.length > 1) {
        throw new Error(`Expected one JavaScript and WebAssembly file pair in ${directory}, found ${loaders.length}`)
    }
    return path.join(directory, loaders[0] ?? 'importer.js')
}

/** Root of the installed WebAssembly reference builds used by tests and benchmarks. */
export const REFERENCE_ROOT = path.resolve(process.env.CAD_REFERENCE_ROOT || path.join(repoRoot, 'reference-builds'))

/** Directory of the released importer and its companion binary. */
export const REFERENCE_DIR = path.join(REFERENCE_ROOT, 'dist')

/** JavaScript module exporting the released WebAssembly factory. */
export const REFERENCE_MODULE = resolveReferenceModule(REFERENCE_DIR)

/** Directory containing the instrumented build used to capture meshing traces. */
export const REFERENCE_DIAGNOSTIC_DIR = path.resolve(process.env.CAD_REFERENCE_DIAGNOSTICS_DIR ?? path.join(REFERENCE_ROOT, 'build/wasm/Release'))

/** Explicit loader paths take priority over build directory discovery. */
export const REFERENCE_DIAGNOSTIC_MODULE = process.env.CAD_REFERENCE_MODULE
    ? path.resolve(process.env.CAD_REFERENCE_MODULE)
    : resolveReferenceModule(REFERENCE_DIAGNOSTIC_DIR)
