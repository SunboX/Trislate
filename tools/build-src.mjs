import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createColdStartPlugin } from './bundle/cold-start-plugin.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Carries the coefficient notices into each independently distributed module.
 * Minification strips the source comments. Read the notices from their source
 * so the bundle keeps the exact permission wording and author credits.
 * @returns {Promise<string>} Block comment for the importer and its worker.
 * @throws {Error} If the coefficient module no longer has the expected notices.
 */
export async function createLicenseBanner() {
    const numeric = path.join(root, 'src/brep/surfaces/analytic/numeric')
    const permissions = new Set()
    for (const name of ['circular-coefficients.mjs', 'exponential-data.mjs']) {
        const source = await readFile(path.join(numeric, name), 'utf8')
        const blocks = source.replace(/\r\n/g, '\n').match(/^\/\/ Copyright [^\n]+(?:\n\/\/[^\n]*)+/gm) ?? []
        const notices = blocks.filter((block) => block.includes('Permission to use'))
        if (!notices.length) {
            throw new Error(`Missing permission notice in ${name}`)
        }
        for (const notice of notices) {
            permissions.add(notice.replace(/^\/\/ ?/gm, ''))
        }
    }
    const mit = await readFile(path.join(root, 'LICENSES/MIT.txt'), 'utf8')
    const text = `Trislate, plain JavaScript importer for STEP, VRML, IGES solids and ASCII BREP assemblies
Copyright (C) 2026 André Fiedler / SunboX
SPDX-License-Identifier: GPL-3.0-or-later AND MIT
See LICENSES/GPL-3.0-or-later.txt for the project license.

Circular and exponential approximation coefficients
${[...permissions].join('\n\n')}

Logarithm, power and exponential approximations
${mit.trim()}`
    return `/*!\n${text.replace(/^/gm, ' * ').replace(/ +$/gm, '')}\n */`
}

/**
 * Describes the bundle of the public ESM importer and its optional mesh worker with one shared chunk.
 * Keeping both entry files together preserves the worker's relative URL. Full minification halves
 * the module text that every page and worker parses before and during its first import. Exported and
 * property names stay unchanged; shortened local names appear only in stack traces. The cold-start
 * plugin rewrites the modules so that the first imports spend less time in unoptimized code. It
 * collects them in the chunk, so only the message handler remains in the file of the worker.
 * @param {string} [sourceRoot=root] Absolute path of the working tree that contains `src/`. Defaults to this repository.
 * @returns {import('esbuild').BuildOptions} New options that write to `dist/src/` below the source root.
 */
export function createBundleOptions(sourceRoot = root) {
    return {
        absWorkingDir: sourceRoot,
        entryPoints: ['src/index.mjs', 'src/mesh/jobs/mesh-worker.mjs'],
        outdir: 'dist/src',
        entryNames: '[name]',
        chunkNames: '[name]',
        bundle: true,
        splitting: true,
        minify: true,
        platform: 'browser',
        format: 'esm',
        target: ['es2022'],
        outExtension: { '.js': '.mjs' },
        logLevel: 'silent',
        plugins: [createColdStartPlugin()]
    }
}

/**
 * Builds the distributed bundle. Every file starts with the license notices from {@link createLicenseBanner}.
 * @param {{write?: boolean}} [options={}] Pass `write: false` to inspect reproducible output.
 * @returns {Promise<object>} esbuild result, including output files when not writing.
 */
export async function buildSrc(options = {}) {
    return await build({
        ...createBundleOptions(),
        banner: { js: await createLicenseBanner() },
        write: options.write !== false
    })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await buildSrc()
}
