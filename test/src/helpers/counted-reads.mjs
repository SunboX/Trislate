/**
 * Wraps a list so that a test can count how often the importer reads it. Unlike a time, the count is the same on every machine.
 * @param {number[]} list List that the importer extends.
 * @param {{reads: number}} counter Count that grows with every read of an entry, the length or a method.
 * @returns {number[]} The same list behind the counter.
 */
export function countReads(list, counter) {
    return new Proxy(list, {
        /**
         * Counts a read and forwards it to the list.
         * @param {number[]} target List behind the counter.
         * @param {string|symbol} key Name of the property.
         * @returns {unknown} Value of the property.
         */
        get(target, key) {
            counter.reads += 1
            return Reflect.get(target, key)
        }
    })
}
