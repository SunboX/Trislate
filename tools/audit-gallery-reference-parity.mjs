import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

import { canSerializePublicData, compareReferenceResults, NORMAL_TOLERANCE, POSITION_TOLERANCE } from './lib/reference-parity.mjs'
import { createImportResultDigest } from './profile-src-import.mjs'
import { REFERENCE_DIR, REFERENCE_MODULE } from './lib/reference-build.mjs'

/** @import { ComparisonOptions, GalleryAuditOptions, GalleryReport } from './lib/types.mjs' */

const galleryManifest = new URL('../test/testfiles/models-manifest.json', import.meta.url)

/**
 * Selects models from the gallery manifest and validates folder counts and STEP file extensions.
 * @param {import('./lib/model-corpus.mjs').CorpusManifest} manifest Gallery folders and model paths.
 * @param {{folder?: string|null, model?: string|null}} [filters={}] Folder and model filters. Defaults to the manifest’s initial folder.
 * @returns {import('./lib/model-corpus.mjs').CorpusModel[]} Selected STEP models in manifest order.
 * @throws {Error} If the manifest is inconsistent or the selection is empty.
 */
export function selectGalleryModels(manifest, { folder = null, model = null } = {}) {
    const name = folder ?? manifest.defaultModelFolder
    const selected = []
    const entry = manifest.modelFolders?.[name]
    if (!entry || !Array.isArray(entry.models)) {
        throw new Error(`Unknown or malformed model folder: ${name}`)
    }
    if (entry.modelCount !== entry.models.length) {
        throw new Error(`Manifest modelCount mismatch: ${name}`)
    }
    for (const candidate of entry.models) {
        if (!/\.(?:step|stp)$/i.test(candidate.fileName)) {
            throw new Error(`Non-STEP gallery entry: ${name}/${candidate.fileName}`)
        }
        if (model && candidate.name !== model && candidate.fileName !== model) {
            continue
        }
        selected.push({ ...candidate, folderName: name })
    }
    if (selected.length === 0) {
        throw new Error('No models match the requested folder/model')
    }
    return selected
}

/**
 * Parses model filters and comparison settings for a gallery audit.
 * @param {string[]} args Command line tokens following the script path.
 * @returns {GalleryAuditOptions} Requested filters, output path and comparison settings.
 * @throws {Error} If an option is unknown or its value is missing or malformed.
 */
export function parseGalleryAuditArguments(args) {
    const options = {
        folder: null,
        model: null,
        output: null,
        parameters: null,
        strictRender: false,
        exactAttributes: false,
        exactResult: false
    }
    for (let index = 0; index < args.length; index += 1) {
        const argument = args[index]
        if (argument === '--strict-render') {
            options.strictRender = true
            continue
        }
        if (argument === '--exact-attributes') {
            options.exactAttributes = true
            continue
        }
        if (argument === '--exact-result') {
            options.exactResult = true
            continue
        }
        const match = /^(--folder|--model|--output|--parameters)(?:=(.*))?$/.exec(argument)
        if (!match) {
            throw new Error(`Unknown argument: ${argument}`)
        }
        const value = match[2] ?? args[++index]
        if (!value || value.startsWith('--')) {
            throw new Error(`Missing value for ${match[1]}`)
        }
        if (match[1] === '--parameters') {
            const parameters = JSON.parse(value)
            if (parameters !== null && (typeof parameters !== 'object' || Array.isArray(parameters))) {
                throw new Error('--parameters must be a JSON object or null')
            }
            options.parameters = parameters
        } else {
            options[match[1].slice(2)] = value
        }
    }
    return options
}

/**
 * Runs both importers on each selected model with identical settings, saving optional checkpoints.
 * @param {GalleryAuditOptions} [options={}] Selection, checkpoint path and comparison settings.
 * @param {URL} [manifestUrl] Local manifest URL for resolving relative model paths. Defaults to the repository gallery.
 * @returns {Promise<GalleryReport>} Per-model results and totals. Import failures are recorded in the report.
 * @throws {Error} If setup fails or the checkpoint cannot be saved.
 */
export async function auditGallery(options = {}, manifestUrl = galleryManifest) {
    const parameters = options.parameters ?? null
    const checks = {
        strictRender: options.strictRender === true,
        exactAttributes: options.exactAttributes === true,
        exactResult: options.exactResult === true
    }
    const manifest = JSON.parse(await fs.readFile(manifestUrl, 'utf8'))
    const models = selectGalleryModels(manifest, options)
    const require = createRequire(import.meta.url)
    const factory = require(REFERENCE_MODULE)
    const reference = await factory({ locateFile: (file) => path.join(REFERENCE_DIR, file) })
    const { ReadStepFile } = await import('../src/api/step-importer.mjs')
    const reports = []
    for (const model of models) {
        const started = performance.now()
        let comparison
        let importTimings
        let sourceDigest
        try {
            const modelPath = model.path ?? `./${model.folderName}/${model.fileName}`
            const bytes = new Uint8Array(await fs.readFile(new URL(modelPath, manifestUrl)))
            const referenceStarted = performance.now()
            const referenceResult = reference.ReadStepFile(bytes, parameters)
            const referenceFinished = performance.now()
            const sourceResult = await ReadStepFile(bytes, parameters)
            const sourceFinished = performance.now()
            importTimings = { wasmMs: referenceFinished - referenceStarted, srcMs: sourceFinished - referenceFinished }
            comparison = compareReferenceResults(sourceResult, referenceResult, checks)
            sourceDigest = !checks.exactResult || canSerializePublicData(sourceResult) ? createImportResultDigest(sourceResult) : null
        } catch (error) {
            comparison = { equal: false, error: error instanceof Error ? error.stack : String(error) }
        }
        const report = {
            model: `${model.folderName}/${model.fileName}`,
            milliseconds: performance.now() - started,
            importTimings,
            sourceDigest,
            ...comparison
        }
        reports.push(report)
        process.stderr.write(`${report.equal ? 'PASS' : 'FAIL'} ${report.model} (${(report.milliseconds / 1000).toFixed(2)}s)\n`)
        // A checkpoint survives interruption during a later slow model.
        if (options.output) {
            await writeCheckpoint(options.output, buildReport(reports, models.length, parameters, checks))
        }
    }
    return buildReport(reports, models.length, parameters, checks)
}

/**
 * Replaces a checkpoint atomically so another reader cannot observe partially written JSON.
 * @param {string} outputPath File to replace with a complete JSON document.
 * @param {GalleryReport} report Current audit results.
 * @returns {Promise<void>} Resolves after the checkpoint is replaced.
 * @throws {Error} If writing or renaming the temporary file fails.
 */
async function writeCheckpoint(outputPath, report) {
    const target = path.resolve(outputPath)
    const temporary = `${target}.${process.pid}.tmp`
    await fs.writeFile(temporary, `${JSON.stringify(report, null, 2)}\n`)
    await fs.rename(temporary, target)
}

/**
 * Summarizes a complete or checkpointed audit without equating counts or area with geometry parity.
 * @param {GalleryReport['models']} models Results processed so far, in manifest order.
 * @param {number} selectedModels Total number of selected models.
 * @param {object|null} parameters Import settings, or null for the defaults.
 * @param {ComparisonOptions} checks Additional checks enabled for this run.
 * @returns {GalleryReport} Progress, totals and per-model diagnostics.
 */
function buildReport(models, selectedModels, parameters, checks) {
    const passed = models.filter((model) => model.equal).length
    return {
        complete: models.length === selectedModels,
        equal: models.length === selectedModels && passed === selectedModels,
        // A machine-independent label: the module itself resolves through tools/lib/reference-build.mjs.
        reference: 'Released WebAssembly build',
        settings: { parameters, positionTolerance: POSITION_TOLERANCE, normalTolerance: NORMAL_TOLERANCE, ...checks },
        selectedModels,
        auditedModels: models.length,
        passedModels: passed,
        failedModels: models.length - passed,
        models
    }
}

/**
 * Runs the CLI and uses a failing exit status for imports, mismatches and incomplete graph searches.
 * @returns {Promise<void>} Resolves after reporting the result and setting the process exit code.
 */
async function main() {
    const options = parseGalleryAuditArguments(process.argv.slice(2))
    const report = await auditGallery(options)
    if (!options.output) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
    } else {
        process.stdout.write(`${report.passedModels}/${report.auditedModels} models pass; report: ${path.resolve(options.output)}\n`)
    }
    if (!report.equal) {
        process.exitCode = 1
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    main().catch((error) => {
        process.stderr.write(`${error instanceof Error ? error.stack : error}\n`)
        process.exitCode = 1
    })
}
