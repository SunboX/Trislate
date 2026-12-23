import { resolveFormat } from './load-reader.mjs'
import { ReadVrmlFile } from './vrml-importer.mjs'
import { ReadStepFile } from './step-importer.mjs'
import { ReadIgesFile } from '../iges/reader.mjs'
import { ReadBrepFile } from '../brep/exchange/reader.mjs'

/** @import { ImportResult } from './types.mjs' */

/**
 * Dispatches to a format-specific reader using the public `ReadFile` contract.
 *
 * All readers are loaded with this module. `loadReader()` provides a single one.
 *
 * @param {string} format Case-insensitive `step`, `stp`, `iges`, `igs`, `brep`, `vrml`, or `wrl`.
 * @param {string|ArrayBuffer|ArrayBufferView} buffer Source text or bytes. A view contributes only its own byte range.
 * @param {object|null} [params=null] Format-specific import parameters, including the requested output unit.
 * @param {import('./types.mjs').StepReadOptions|null} [options=null] STEP runtime and optional surface normals for solid readers.
 * @returns {Promise<ImportResult>} Geometry and hierarchy, or `success: false` for an unsupported format or failed import.
 */
export async function ReadFile(format, buffer, params = null, options = null) {
    switch (resolveFormat(format)) {
        case 'step':
            return await ReadStepFile(buffer, params, options)
        case 'iges':
            return await ReadIgesFile(buffer, params, options)
        case 'brep':
            return await ReadBrepFile(buffer, params, options)
        case 'vrml':
            return ReadVrmlFile(buffer, params)
        default:
            return { success: false }
    }
}
