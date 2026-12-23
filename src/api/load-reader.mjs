/** @import { FormatReader, ModelFormat } from './types.mjs' */

/**
 * Readers that are ready for use. Chrome follows all imports of a module again on every `import()`, even when it has loaded
 * them before. For a solid reader this takes about 3 ms, as long as the import of a small model.
 * @type {Map<ModelFormat, FormatReader>}
 */
const loadedReaders = new Map()

/**
 * Resolves the spelling of a file format.
 *
 * @param {unknown} format Case-insensitive `step`, `stp`, `iges`, `igs`, `brep`, `vrml` or `wrl`.
 * @returns {ModelFormat|null} Format name, or null for an unsupported format.
 */
export function resolveFormat(format) {
    switch (typeof format === 'string' ? format.toLowerCase() : '') {
        case 'stp':
        case 'step':
            return 'step'
        case 'igs':
        case 'iges':
            return 'iges'
        case 'brep':
            return 'brep'
        case 'wrl':
        case 'vrml':
            return 'vrml'
        default:
            return null
    }
}

/**
 * Imports the modules of one reader.
 *
 * @param {ModelFormat} name Resolved format name.
 * @returns {Promise<FormatReader>} Reader of the format. Rejects when a module cannot be loaded.
 */
async function importReader(name) {
    switch (name) {
        case 'step':
            return (await import('./step-importer.mjs')).ReadStepFile
        case 'iges':
            return (await import('../iges/reader.mjs')).ReadIgesFile
        case 'brep':
            return (await import('../brep/exchange/reader.mjs')).ReadBrepFile
        default:
            return (await import('./vrml-importer.mjs')).ReadVrmlFile
    }
}

/**
 * Loads the reader of one format together with the modules that it needs.
 *
 * A VRML file already contains its triangles, so its reader takes three small modules. STEP, IGES and BREP files share the
 * geometry kernel and the mesher with nearly 300 modules. Later calls return the same reader without another import.
 *
 * @param {string} format Case-insensitive `step`, `stp`, `iges`, `igs`, `brep`, `vrml` or `wrl`.
 * @returns {Promise<FormatReader|null>} Reader of the format, or null for an unsupported format. Rejects when a module cannot be
 * loaded. Some browsers, such as Chrome 153, then reject every later import of this module in the same page or worker.
 */
export async function loadReader(format) {
    const name = resolveFormat(format)
    if (name === null) {
        return null
    }
    let read = loadedReaders.get(name)
    if (read === undefined) {
        // A failed import is not kept. Current browsers request the module again on the next call.
        read = await importReader(name)
        loadedReaders.set(name, read)
    }
    return read
}
