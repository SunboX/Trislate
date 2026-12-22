/**
 * Creates independently owned binary geometry for a worker transfer list.
 * Public reader results and their borrowed/cached buffers are never detached.
 * Float64 positions/normals preserve every imported number, including signed zero.
 * @param {object} result Ordinary importer result.
 * @returns {{result: object, transfer: ArrayBuffer[]}} Transferable worker payload.
 */
export function prepareImportResultTransfer(result) {
    return ImportResultTransfer.prepare(result)
}

/**
 * Restores the ordinary Array shape at a cached public-reader boundary.
 * @param {object} result Stored binary importer result.
 * @returns {object} Result with independent ordinary geometry arrays.
 */
export function restoreImportResultArrays(result) {
    return ImportResultTransfer.restore(result)
}

/** Owns the binary conversion between public geometry and worker messages. */
class ImportResultTransfer {
    // The intrinsic getter identifies the backing element type even for views created in another realm.
    static #elementType = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get
    static #unsignedIndexTypes = new Set(['Uint8Array', 'Uint8ClampedArray', 'Uint16Array', 'Uint32Array'])

    /**
     * Creates independently owned binary geometry for a worker transfer list.
     * Public reader results and their borrowed/cached buffers are never detached.
     * Float64 positions/normals preserve every imported number, including signed zero.
     * @param {object} result Ordinary importer result.
     * @returns {{result: object, transfer: ArrayBuffer[]}} Transferable worker payload.
     */
    static prepare(result) {
        if (!Array.isArray(result?.meshes)) {
            return { result, transfer: [] }
        }
        const transfer = []
        const meshes = result.meshes.map((mesh) => ImportResultTransfer.#packGeometry(mesh, transfer))
        const packed = { ...result, meshes }
        if (Array.isArray(result.lines)) {
            packed.lines = result.lines.map((line) => ImportResultTransfer.#packGeometry(line, transfer))
        }
        return { result: packed, transfer }
    }

    /**
     * Copies a mesh or line primitive into independently transferable vertex and index buffers.
     * @param {import('./types.mjs').TransferGeometry} geometry Mesh or line carrying the original attributes and optional indices.
     * @param {ArrayBuffer[]} transfer Newly allocated buffers to transfer to the receiving thread.
     * @returns {import('./types.mjs').TransferGeometry} Independent buffers with the original metadata where packing is lossless.
     */
    static #packGeometry(geometry, transfer) {
        const attributes = { ...geometry.attributes }
        for (const name of ['position', 'normal', 'surfaceNormal']) {
            if (!attributes[name]) {
                continue
            }
            const array = ImportResultTransfer.#copyBuffer(attributes[name].array, Float64Array)
            if (!array) {
                continue
            }
            attributes[name] = { ...attributes[name], array }
            transfer.push(array.buffer)
        }
        const indexArray = ImportResultTransfer.#copyBuffer(geometry.index?.array, Uint32Array)
        if (indexArray) {
            transfer.push(indexArray.buffer)
        }
        return { ...geometry, attributes, ...(indexArray ? { index: { ...geometry.index, array: indexArray } } : {}) }
    }

    /**
     * Restores the ordinary Array shape at a cached public-reader boundary.
     * @param {object} result Stored binary importer result.
     * @returns {object} Result with independent ordinary geometry arrays.
     */
    static restore(result) {
        if (!Array.isArray(result?.meshes)) {
            return result
        }
        const restored = { ...result, meshes: result.meshes.map(ImportResultTransfer.#restoreGeometry) }
        if (Array.isArray(result.lines)) {
            restored.lines = result.lines.map(ImportResultTransfer.#restoreGeometry)
        }
        return restored
    }

    /**
     * Restores public arrays for the shared attribute and index shape of meshes and lines.
     * @param {object} geometry Input geometry supplying `index`, `attributes`.
     * @returns {object} Geometry.
     */
    static #restoreGeometry(geometry) {
        return {
            ...geometry,
            attributes: Object.fromEntries(
                Object.entries(geometry.attributes ?? {}).map(([name, attribute]) => [name, ImportResultTransfer.#restoreAttribute(attribute)])
            ),
            ...(geometry.index ? { index: ImportResultTransfer.#restoreAttribute(geometry.index) } : {})
        }
    }

    /**
     * Restores a geometry attribute or index from the binary cache while preserving its metadata.
     * @param {object} attribute Input attribute supplying `array`.
     * @returns {object} Attribute.
     */
    static #restoreAttribute(attribute) {
        return { ...attribute, array: ArrayBuffer.isView(attribute.array) ? Array.from(attribute.array) : attribute.array }
    }

    /**
     * Copies dense numeric geometry sequences. Indices must survive unsigned integer conversion exactly.
     * @param {unknown} value Geometry array or buffer view to copy.
     * @param {Float64ArrayConstructor|Uint32ArrayConstructor} Constructor Transfer buffer representation.
     * @returns {Float64Array|Uint32Array|null} Independent typed buffer, or null when the input cannot be packed.
     */
    static #copyBuffer(value, Constructor) {
        if (!Array.isArray(value)) {
            const type = ArrayBuffer.isView(value) && ImportResultTransfer.#elementType.call(value)
            if (!type || type === 'BigInt64Array' || type === 'BigUint64Array') {
                return null
            }
            // All numeric views fit Float64 storage. Unsigned integer views also fit the index format without a validation pass.
            if (Constructor === Float64Array || ImportResultTransfer.#unsignedIndexTypes.has(type)) {
                return Constructor.from(value)
            }
        }
        if (Constructor === Uint32Array) {
            for (let index = 0; index < value.length; index += 1) {
                const entry = value[index]
                if (!Number.isInteger(entry) || entry < 0 || entry > 0xffffffff || Object.is(entry, -0)) {
                    return null
                }
            }
        } else {
            for (let index = 0; index < value.length; index += 1) {
                if (typeof value[index] !== 'number') {
                    return null
                }
            }
        }
        return Constructor.from(value)
    }
}
