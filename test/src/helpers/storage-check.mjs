import { setFlagsFromString } from 'node:v8'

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
