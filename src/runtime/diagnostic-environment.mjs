/**
 * Checks live Node diagnostic flags without querying descriptors for unrelated environment variables.
 * Node enumerates process.env through an interceptor. Only matching, enumerable names can
 * enable a trace. The browser importer also runs in workers without a process global.
 * @param {string} tracePrefix Prefix of trace names relevant to this operation. DEBUG_ names always apply.
 * @param {Record<string, string>|undefined} [environment=globalThis.process?.env] Current diagnostic settings.
 * @returns {boolean} True when an enumerable own diagnostic flag has a nonempty value.
 */
export function hasDiagnosticFlag(tracePrefix, environment = globalThis.process?.env) {
    if (environment) {
        for (const key of Object.getOwnPropertyNames(environment)) {
            if (
                (key.startsWith('DEBUG_') || key.startsWith(tracePrefix)) &&
                Object.prototype.propertyIsEnumerable.call(environment, key) &&
                environment[key]
            ) {
                return true
            }
        }
    }
    return false
}
