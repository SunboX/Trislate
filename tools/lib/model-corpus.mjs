import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * @typedef {object} CorpusModel
 * @property {string} folderName Public folder key, such as `step-scenes` or `vrml-scenes`.
 * @property {string} name File name without its extension.
 * @property {string} fileName File name inside the folder.
 * @property {string} path URL-encoded path relative to `test/testfiles/`, starting with `./`.
 * @property {string} type Upper-case format label (`STEP`, `STP`, `WRL` or `VRML`).
 * @property {number} sizeBytes File size in bytes.
 */

/**
 * @typedef {object} CorpusFolder
 * @property {string} name Public folder key.
 * @property {number} modelCount Number of entries in `models`.
 * @property {CorpusModel[]} models Models sorted by file name.
 */

/**
 * @typedef {object} CorpusManifest
 * @property {string} defaultModelFolder Folder shown when a consumer names none.
 * @property {number} modelCount Number of models in the default folder.
 * @property {CorpusModel[]} models Models of the default folder.
 * @property {Record<string, CorpusFolder>} modelFolders Every non-empty folder by key.
 */

/**
 * Collects the generated galleries for parity checks, reference audits and benchmarks.
 * Folder names and model order are part of the digest identity.
 */
export class ModelCorpus {
    /** Absolute `test/testfiles/` directory of this repository. */
    static #testfilesDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../test/testfiles')

    static #defaultModelFolder = 'step-scenes'

    static #folders = [ModelCorpus.#defaultModelFolder, 'vrml-scenes']

    static #stepExtensions = new Set(['.step', '.stp'])
    static #typeByExtension = new Map([
        ['.step', 'STEP'],
        ['.stp', 'STP'],
        ['.wrl', 'WRL'],
        ['.vrml', 'VRML']
    ])
    // Entities that give a STEP file faces or surfaces the importers can mesh; short names cover the
    // Part 21 abbreviations some writers emit.
    static #renderableStepEntityPattern =
        /\b(ADVANCED_FACE|FACE_SURFACE|FACETED_BREP|MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS|CLOSED_SHELL|OPEN_SHELL|SHELL_BASED_SURFACE_MODEL|GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION|FCSRF|FCTBR|GBSSR|CLSSHL)\b/

    /**
     * Absolute directory that every corpus `path` is relative to.
     *
     * @returns {string} The repository's `test/testfiles/` directory.
     */
    static get testfilesDirectory() {
        return ModelCorpus.#testfilesDirectory
    }

    /**
     * Scans the generated scene directories and returns a deterministic manifest.
     *
     * @returns {Promise<CorpusManifest>} Folders in gallery order, models sorted by file name.
     */
    static async collect() {
        /** @type {Record<string, CorpusFolder>} */
        const modelFolders = {}
        for (const folderName of ModelCorpus.#folders) {
            const models = await ModelCorpus.#collectModels(folderName)
            modelFolders[folderName] = { name: folderName, modelCount: models.length, models }
        }
        const models = modelFolders[ModelCorpus.#defaultModelFolder].models
        return { defaultModelFolder: ModelCorpus.#defaultModelFolder, modelCount: models.length, models, modelFolders }
    }

    /**
     * Resolves a corpus `path` to an absolute file path.
     *
     * @param {string} modelPath URL-encoded path relative to `test/testfiles/`, as stored in a manifest.
     * @returns {string} Absolute file path.
     */
    static resolve(modelPath) {
        return path.join(ModelCorpus.#testfilesDirectory, ...modelPath.split('/').map(decodeURIComponent))
    }

    /**
     * Scans one gallery for renderable models without descending into subfolders.
     *
     * @param {string} folderName Gallery directory relative to the test data root.
     * @returns {Promise<CorpusModel[]>} Supported models sorted by file name.
     */
    static async #collectModels(folderName) {
        const directory = path.join(ModelCorpus.#testfilesDirectory, folderName)
        const models = []
        for (const entry of await readdir(directory, { withFileTypes: true })) {
            if (!entry.isFile()) {
                continue
            }
            const extension = path.extname(entry.name).toLowerCase()
            const type = ModelCorpus.#typeByExtension.get(extension)
            if (!type) {
                continue
            }
            const filePath = path.join(directory, entry.name)
            if (!(await ModelCorpus.#isRenderable(filePath, extension))) {
                continue
            }
            const relativePath = path.relative(ModelCorpus.#testfilesDirectory, filePath)
            models.push({
                folderName,
                name: path.basename(entry.name, extension),
                fileName: entry.name,
                path: `./${relativePath.split(path.sep).map(encodeURIComponent).join('/')}`,
                type,
                sizeBytes: (await stat(filePath)).size
            })
        }
        return models.sort((left, right) => ModelCorpus.#compareNames(left.fileName, right.fileName))
    }

    /**
     * Reports whether a model can produce geometry. VRML files always qualify; STEP files need a
     * B-rep, faceted or surface-model entity.
     *
     * @param {string} filePath Absolute model path.
     * @param {string} extension Lower-case file extension including the dot.
     * @returns {Promise<boolean>} `true` when an importer can attempt to render the model.
     */
    static async #isRenderable(filePath, extension) {
        if (!ModelCorpus.#stepExtensions.has(extension)) {
            return true
        }
        return ModelCorpus.#renderableStepEntityPattern.test(await readFile(filePath, 'utf8'))
    }

    /**
     * Orders folder and file names case-insensitively with numeric runs compared by value.
     *
     * @param {string} left First name.
     * @param {string} right Second name.
     * @returns {number} Negative, zero or positive as for `Array.prototype.sort`.
     */
    static #compareNames(left, right) {
        return left.localeCompare(right, 'en', { numeric: true, sensitivity: 'base' })
    }
}
