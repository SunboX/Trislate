import { build } from 'esbuild'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBundleOptions } from '../build-src.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const BUNDLE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/**
 * Checks a bundle name used as a directory below `build/browser-bench/` and in page URLs.
 * The names `dist` and `wasm` select the committed engines and cannot be rebuilt here.
 *
 * @param {string} name Candidate bundle name.
 * @returns {boolean} Whether the name is a safe, rebuildable bundle name.
 */
export function isBenchBundleName(name) {
    return typeof name === 'string' && BUNDLE_NAME.test(name) && name !== 'dist' && name !== 'wasm'
}

/**
 * Bundles one `src` tree for the browser benchmark with the production esbuild settings.
 *
 * The output lands in the git-ignored `build/browser-bench/<name>/` directory, so any working
 * tree (for example a pristine checkout of an older revision) can be measured against the
 * current one. `plain` keeps names, whitespace and the per-module `// src/...` markers that the
 * Chrome profile page uses to attribute samples to source files.
 *
 * @param {{name: string, sourceRoot?: string, plain?: boolean}} options Bundle name, directory that contains `src/`
 * (default: repository root) and whether to skip minification (default false).
 * @returns {Promise<string>} Absolute output directory containing `index.mjs`, `chunk.mjs` and `mesh-worker.mjs`.
 * @throws {Error} When the name is invalid or esbuild fails.
 */
export async function buildBenchBundle(options) {
    if (!isBenchBundleName(options?.name)) {
        throw new Error(`Invalid bundle name "${options?.name}". Use letters, digits, ".", "_" or "-" (not "dist" or "wasm").`)
    }
    const outdir = path.join(repoRoot, 'build', 'browser-bench', options.name)
    await build({
        ...createBundleOptions(path.resolve(options.sourceRoot ?? repoRoot)),
        outdir,
        minify: options.plain !== true
    })
    return outdir
}

/**
 * Parses `<name> [--source <dir>] [--plain]` command-line arguments.
 *
 * @param {string[]} args Arguments after the script path.
 * @returns {{name: string, sourceRoot?: string, plain: boolean}} Bundle options.
 */
function parseArguments(args) {
    const options = { name: '', plain: false }
    for (let index = 0; index < args.length; index += 1) {
        if (args[index] === '--plain') {
            options.plain = true
        } else if (args[index] === '--source') {
            options.sourceRoot = args[index + 1]
            index += 1
        } else {
            options.name = args[index]
        }
    }
    return options
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const outdir = await buildBenchBundle(parseArguments(process.argv.slice(2)))
    console.log(`Built ${path.relative(repoRoot, outdir)}`)
}
