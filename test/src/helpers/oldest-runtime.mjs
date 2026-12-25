/**
 * Takes away the functions that came after Node.js 20, Chrome 110, Firefox 115 and Safari 16.4.
 *
 * The importer has to run in these versions. The test runner loads this module first in every test process, so a test fails when the
 * importer calls a function that they do not have. A newer syntax is not noticed here.
 */

/** @type {[object|undefined, string[]][]} Owners of the later functions with their names. */
const LATER_FUNCTIONS = [
    [globalThis.Iterator?.prototype, ['drop', 'every', 'filter', 'find', 'flatMap', 'forEach', 'map', 'reduce', 'some', 'take', 'toArray']],
    [Set.prototype, ['difference', 'intersection', 'isDisjointFrom', 'isSubsetOf', 'isSupersetOf', 'symmetricDifference', 'union']],
    [Map.prototype, ['getOrInsert', 'getOrInsertComputed']],
    [WeakMap.prototype, ['getOrInsert', 'getOrInsertComputed']],
    [ArrayBuffer.prototype, ['detached', 'transfer', 'transferToFixedLength']],
    [DataView.prototype, ['getFloat16', 'setFloat16']],
    [Uint8Array.prototype, ['setFromBase64', 'setFromHex', 'toBase64', 'toHex']],
    [Uint8Array, ['fromBase64', 'fromHex']],
    [Array, ['fromAsync']],
    [Error, ['isError']],
    [JSON, ['isRawJSON', 'rawJSON']],
    [Map, ['groupBy']],
    [Math, ['f16round', 'sumPrecise']],
    [Object, ['groupBy']],
    [Promise, ['try', 'withResolvers']],
    [RegExp, ['escape']],
    [globalThis, ['AsyncDisposableStack', 'DisposableStack', 'Float16Array', 'Iterator', 'SuppressedError', 'Temporal']]
]

for (const [owner, names] of LATER_FUNCTIONS) {
    for (const name of owner ? names : []) {
        delete owner[name]
    }
}
