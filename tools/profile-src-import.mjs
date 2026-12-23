import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

import { ReadStepFile } from '../src/api/step-importer.mjs'

/**
 * Creates a stable digest over the complete JSON-serialized importer result.
 *
 * @param {object} result Import result returned by `ReadStepFile`.
 * @returns {string} Lowercase SHA-256 digest.
 */
export function createImportResultDigest(result) {
    return createHash('sha256').update(JSON.stringify(result)).digest('hex')
}

/**
 * Profiles one `src` STEP import and returns a stable JSON-friendly summary.
 *
 * @param {string} filePath STEP file path.
 * @param {{progress?: boolean}} [options={}] Profiling options.
 * @returns {Promise<object>} Import timing and geometry summary.
 */
export async function profileSrcImport(filePath, options = {}) {
    const bytes = await readFile(filePath)
    let progressEventCount = 0
    const startedAt = Date.now()
    const result = await ReadStepFile(
        bytes,
        null,
        options.progress
            ? {
                  onProgress: () => {
                      progressEventCount += 1
                  }
              }
            : null
    )
    return summarizeImportResult(result, {
        digest: createImportResultDigest(result),
        elapsed: Date.now() - startedAt,
        progressEventCount
    })
}

/**
 * Summarizes a public import result without walking root-node mesh indexes.
 *
 * @param {object} result Import result returned by `ReadStepFile`.
 * @param {{digest?: string, elapsed?: number, progressEventCount?: number}} [options={}] Extra timing and parity metadata.
 * @returns {{
 *     success: boolean,
 *     digest: string,
 *     elapsed: number,
 *     meshCount: number,
 *     triangleCount: number,
 *     vertexCount: number,
 *     progressEventCount: number
 * }} Stable profiling summary.
 */
export function summarizeImportResult(result, options = {}) {
    let triangleCount = 0
    let vertexCount = 0
    const meshes = Array.isArray(result?.meshes) ? result.meshes : []

    for (const mesh of meshes) {
        triangleCount += Math.floor((mesh?.index?.array?.length ?? 0) / 3)
        vertexCount += Math.floor((mesh?.attributes?.position?.array?.length ?? 0) / 3)
    }

    return {
        success: result?.success === true,
        digest: String(options.digest ?? ''),
        elapsed: Math.max(0, Math.floor(Number(options.elapsed) || 0)),
        meshCount: meshes.length,
        triangleCount,
        vertexCount,
        progressEventCount: Math.max(0, Math.floor(Number(options.progressEventCount) || 0))
    }
}

/**
 * Parses the tiny CLI argument surface for the profiling tool.
 *
 * @param {string[]} args Raw command-line arguments after the script path.
 * @returns {{filePath: string|null, progress: boolean}} Parsed arguments.
 * @private
 */
function parseArgs(args) {
    return {
        filePath: args.find((arg) => !arg.startsWith('--')) ?? null,
        progress: args.includes('--progress')
    }
}

/**
 * Runs the profiling CLI when this module is launched directly.
 *
 * @returns {Promise<void>} Resolves after JSON has been written.
 * @private
 */
async function main() {
    const { filePath, progress } = parseArgs(process.argv.slice(2))
    if (!filePath) {
        console.error('Usage: node tools/profile-src-import.mjs <step-file> [--progress]')
        process.exitCode = 1
        return
    }

    const summary = await profileSrcImport(filePath, { progress })
    console.log(JSON.stringify(summary))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    await main()
}
