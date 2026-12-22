/**
 * Decodes the selected byte range of a text exchange file without reading adjacent data.
 * @param {string|ArrayBuffer|ArrayBufferView} buffer File contents or a view into a larger buffer.
 * @returns {string} Decoded records without an initial byte order mark.
 * @throws {TypeError} If the supplied value is neither text nor binary data.
 */
export function decodeExchangeText(buffer) {
    if (typeof buffer === 'string') {
        return buffer.replace(/^\uFEFF/, '')
    }
    if (buffer instanceof ArrayBuffer || ArrayBuffer.isView(buffer)) {
        return new TextDecoder().decode(buffer)
    }
    throw new TypeError('Expected an exchange file as text or bytes')
}
