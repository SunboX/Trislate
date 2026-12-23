import { cp, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const COPY_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/**
 * Checks the name of a source copy, which is a directory below `build/browser-bench/` and part of page URLs.
 * The names `src` and `wasm` select the engines that need no copy.
 *
 * @param {string} name Candidate name.
 * @returns {boolean} Whether the name is safe and free for a copy.
 */
export function isSourceCopyName(name) {
    return typeof name === 'string' && COPY_NAME.test(name) && name !== 'src' && name !== 'wasm'
}

/**
 * Copies the modules of one working tree for the browser benchmark.
 *
 * The files stay as they are, so the browser loads the same modules as from the tree itself. The copy
 * lands in the git-ignored `build/browser-bench/<name>/src/` directory and replaces an earlier copy of
 * that name. This allows measuring an older revision and the current modules in the same browser session.
 *
 * @param {{name: string, sourceRoot?: string, buildRoot?: string}} options Name of the copy, directory that contains
 * `src/` and directory for all copies (defaults: repository root and `build/browser-bench/` below it).
 * @returns {Promise<string>} Absolute path of the copied `src` directory.
 * @throws {Error} When the name is invalid or the tree has no `src` directory.
 */
export async function copyBenchSource(options) {
    if (!isSourceCopyName(options?.name)) {
        throw new Error(`Invalid name "${options?.name}". Use letters, digits, ".", "_" or "-" (not "src" or "wasm").`)
    }
    const source = path.join(path.resolve(options.sourceRoot ?? repoRoot), 'src')
    const target = path.join(path.resolve(options.buildRoot ?? path.join(repoRoot, 'build', 'browser-bench')), options.name)
    await rm(target, { recursive: true, force: true })
    await cp(source, path.join(target, 'src'), { recursive: true, errorOnExist: true })
    return path.join(target, 'src')
}

/**
 * Parses `<name> [--source <dir>]` command-line arguments.
 *
 * @param {string[]} args Arguments after the script path.
 * @returns {{name: string, sourceRoot?: string}} Copy options.
 */
function parseArguments(args) {
    const options = { name: '' }
    for (let index = 0; index < args.length; index += 1) {
        if (args[index] === '--source') {
            options.sourceRoot = args[index + 1]
            index += 1
        } else {
            options.name = args[index]
        }
    }
    return options
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const target = await copyBenchSource(parseArguments(process.argv.slice(2)))
    console.log(`Copied ${path.relative(repoRoot, target)}`)
}
