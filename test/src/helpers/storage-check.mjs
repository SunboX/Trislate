import { setTimeout } from 'node:timers/promises'
import { setFlagsFromString } from 'node:v8'

/** Milliseconds after which an object that is still there counts as retained. */
const RELEASE_LIMIT = 10000

/**
 * Collects garbage until nothing holds the given objects any more. The process has to run with `--expose-gc`.
 *
 * V8 compiles busy functions on another thread, which holds the objects that these functions have used. On a busy computer, it can take
 * much longer than a few collections until this thread has finished.
 * @param {WeakRef<object>[]} references References to the objects.
 * @returns {Promise<boolean[]>} Whether each object is gone.
 */
export async function awaitRelease(references) {
    const end = performance.now() + RELEASE_LIMIT
    let released
    do {
        // Looking at an object keeps it until the current job ends.
        await setTimeout(5)
        globalThis.gc()
        released = references.map((reference) => reference.deref() === undefined)
    } while (released.includes(false) && performance.now() < end)
    return released
}

/**
 * Compiles a storage probe and disables V8 intrinsic syntax before returning to the test.
 * @param {'properties'|'double'|'holey'} kind Property or element representation to inspect.
 * @returns {(value: object) => boolean} A predicate for the selected storage representation.
 * @throws {SyntaxError} If this runtime does not provide the requested V8 intrinsic.
 */
export function createStorageCheck(kind) {
    setFlagsFromString('--allow-natives-syntax')
    try {
        switch (kind) {
            case 'properties':
                return new Function('value', 'return %HasFastProperties(value)')
            case 'double':
                return new Function('value', 'return %HasDoubleElements(value)')
            case 'holey':
                return new Function('value', 'return %HasHoleyElements(value)')
            default:
                throw new TypeError('Unknown storage representation')
        }
    } finally {
        setFlagsFromString('--no-allow-natives-syntax')
    }
}
