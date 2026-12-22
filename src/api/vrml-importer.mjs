import { VrmlParser } from '../vrml/parser.mjs'
import { VrmlTokens } from '../vrml/tokens.mjs'

/**
 * Parses WRL or VRML geometry into the public mesh format.
 *
 * @param {string|ArrayBuffer|ArrayBufferView} source WRL/VRML source text or bytes.
 * @param {{fileName?: string, linearUnit?: string}|null} [params=null] Fallback display name and output unit, which defaults to millimetres.
 * @returns {import('./types.mjs').ImportResult} Indexed mesh and hierarchy, or `success: false` with a diagnostic message.
 */
export function ReadVrmlFile(source, params = null) {
    try {
        const bytes = readSourceBytes(source)
        const text = bytes ? new TextDecoder().decode(bytes) : source
        if (!/^\uFEFF?#VRML V(?:1\.0 ascii|2\.0 utf8)(?:[ \t]*\r?\n|[ \t]*$)/.test(text)) {
            throw new SyntaxError('Expected a VRML 1.0 ascii or VRML 2.0 utf8 header')
        }
        const unit = params?.linearUnit ?? 'millimeter'
        // VRML coordinates are in metres.
        const scale = { millimeter: 1000, centimeter: 100, meter: 1, inch: 1000 / 25.4, foot: 1000 / 304.8 }[unit]
        if (typeof scale !== 'number') {
            throw new TypeError(`Unsupported VRML output unit: ${unit}`)
        }
        const result = new VrmlParser(new VrmlTokens(text, bytes), {
            definitions: new Map(),
            fileName: params?.fileName ?? 'VRML model',
            meshes: [],
            scale
        }).parse()
        if (result.meshes.some((mesh) => mesh.attributes.position.array.some((value) => !Number.isFinite(value)))) {
            throw new SyntaxError('Non-finite transformed VRML coordinates')
        }
        return result
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : String(error)
        }
    }
}

/**
 * Provides a view of the bytes of a source.
 *
 * @param {string|ArrayBuffer|ArrayBufferView} source WRL/VRML source text or bytes.
 * @returns {Uint8Array|null} View of the source bytes, or null for a text.
 * @throws {TypeError} If the source is neither text nor bytes.
 */
function readSourceBytes(source) {
    if (typeof source === 'string') {
        return null
    }
    if (source instanceof ArrayBuffer) {
        return new Uint8Array(source)
    }
    if (ArrayBuffer.isView(source)) {
        return new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
    }

    throw new TypeError('ReadVrmlFile expects WRL/VRML text or bytes')
}
