/**
 * Checks the event and optional payload prefix in a diagnostic line.
 * Producers identify themselves with a single tag before the first underscore.
 * @param {string} line A complete line emitted by the instrumented reader.
 * @param {string} prefix Event name including its pipe separator and any expected leading fields.
 * @returns {boolean} Whether the line reports the requested event.
 */
export function startsWithEvent(line, prefix) {
    const separator = line.indexOf('_')
    return separator > 0 && separator < line.indexOf('|') && line.startsWith(prefix, separator + 1)
}

/**
 * Reads the geometry type from a diagnostic class label without its implementation namespace.
 * @param {string|null|undefined} label Qualified or plain geometry type, if the trace provides one.
 * @returns {string|undefined} The final type component, or undefined for a missing label.
 */
export function geometryKind(label) {
    return label?.slice(label.lastIndexOf('_') + 1)
}
