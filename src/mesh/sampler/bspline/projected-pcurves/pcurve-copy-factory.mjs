import { WorkingUv } from '../../geometry/working-uv.mjs'

/** Private option shared by the wire-transfer projector and its immediate owner-curve consumer. */
export const generatedWirePcurveCopies = Symbol('generated wire pcurve copies')

/** Captures independent projected-curve copies while preserving retained metadata. */
export class PcurveCopyFactory {
    /**
     * Snapshots generated pcurve data once for independently owned cache results.
     * Wire repair can modify the returned coefficient arrays. Prepare the copy layout
     * when storing the curve so each cache hit can return independent arrays without
     * inspecting every numeric property again.
     * Hidden projection probes, sparse arrays and read-only properties retain their
     * descriptors. No caller-owned object is retained as the mutable cache snapshot.
     * @param {unknown} value Generated curve or one of its properties.
     * @param {{bytes: number}|null} [storage=null] Optional copy-plan storage estimate.
     * @returns {function(): unknown} Factory producing an independent exact copy.
     */
    static create(value, storage = null) {
        // Include closure/plan overhead as well as numerical payload. This estimate
        // controls scratch retention only; it cannot affect the generated geometry.
        if (storage) {
            storage.bytes += 64 + (typeof value === 'string' ? value.length * 2 : 0)
        }
        if (!value || typeof value !== 'object') {
            return PcurveCopyFactory.#createConstantCopyFactory(value)
        }
        const array = Array.isArray(value)
        const retain = array ? WorkingUv.createRetainer(value) : null
        if (retain && storage) {
            storage.bytes += 256 + value.length * 24
        }
        const prototype = Object.getPrototypeOf(value)
        const keys = Reflect.ownKeys(value)
        const descriptors = keys.map((key) => Object.getOwnPropertyDescriptor(value, key))
        const extensible = Object.isExtensible(value)
        const frozen = array && !extensible && Object.isFrozen(value)
        if (
            array &&
            prototype === Array.prototype &&
            (extensible || frozen) &&
            PcurveCopyFactory.#isOrdinaryDenseArray(value, keys, descriptors, frozen)
        ) {
            const items = value.slice()
            if (storage) {
                storage.bytes += 32 + items.length * 8
            }
            if (items.every((item) => !item || typeof item !== 'object')) {
                const copy = PcurveCopyFactory.#createDenseArrayCopyFactory(items, null, frozen)
                return retain ? PcurveCopyFactory.#createWorkingUvCopyFactory(copy, retain) : copy
            }
            const poles = PcurveCopyFactory.#captureCoordinateRows(items, storage, frozen)
            if (poles) {
                return retain ? PcurveCopyFactory.#createWorkingUvCopyFactory(poles, retain) : poles
            }
            if (storage) {
                storage.bytes += 32 + items.length * 8
            }
            const children = items.map((item, index) => {
                if (!item || typeof item !== 'object') {
                    return null
                }
                items[index] = undefined
                return PcurveCopyFactory.create(item, storage)
            })
            const copy = PcurveCopyFactory.#createDenseArrayCopyFactory(items, children, frozen)
            return retain ? PcurveCopyFactory.#createWorkingUvCopyFactory(copy, retain) : copy
        }
        const properties = keys.flatMap((key, index) => {
            if (array && key === 'length') {
                return []
            }
            if (storage) {
                storage.bytes += 64 + (typeof key === 'string' ? key.length * 2 : 0)
            }
            const descriptor = descriptors[index]
            if (!descriptor.value || typeof descriptor.value !== 'object') {
                if (storage && typeof descriptor.value === 'string') {
                    storage.bytes += descriptor.value.length * 2
                }
                return [{ key, descriptor, copy: null }]
            }
            const copy = PcurveCopyFactory.create(descriptor.value, storage)
            const { enumerable, configurable, writable } = descriptor
            return [{ key, descriptor: { enumerable, configurable, writable }, copy }]
        })
        const length = array ? Object.getOwnPropertyDescriptor(value, 'length') : null
        if (!array && extensible && prototype === Object.prototype) {
            return PcurveCopyFactory.#createRecordCopyFactory(properties)
        }
        // Returned closures must not capture this compiler's context: its temporary
        // descriptors and callbacks contain references to the caller's original data.
        const copy = PcurveCopyFactory.#createPropertyCopyFactory(array, length, prototype, properties, extensible)
        return retain ? PcurveCopyFactory.#createWorkingUvCopyFactory(copy, retain) : copy
    }

    /**
     * Copies dense two- and three-dimensional pole arrays from a private flat coordinate snapshot.
     * Each returned pcurve owns its coefficients. A row carrying extra
     * descriptors or working-UV provenance stays on the general descriptor-preserving path.
     * @param {unknown[]} rows Source array entries in their original order.
     * @param {{bytes: number}|null} storage Optional cache-budget accounting.
     * @param {boolean} frozen Whether the outer array must remain frozen on each copy.
     * @returns {(() => number[][])|null} Factory for independent numeric rows, or null for other data.
     */
    static #captureCoordinateRows(rows, storage, frozen) {
        const width = Array.isArray(rows[0]) ? rows[0].length : 0
        if (width !== 2 && width !== 3) {
            return null
        }
        const coordinates = new Float64Array(rows.length * width)
        let offset = 0
        for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
            const row = rows[rowIndex]
            if (
                !Array.isArray(row) ||
                row.length !== width ||
                Object.getPrototypeOf(row) !== Array.prototype ||
                !Object.isExtensible(row) ||
                Reflect.ownKeys(row).length !== width + 1 ||
                !Object.getOwnPropertyDescriptor(row, 'length').writable ||
                WorkingUv.createRetainer(row)
            ) {
                return null
            }
            for (let axis = 0; axis < width; axis += 1) {
                const ordinate = Object.getOwnPropertyDescriptor(row, axis)
                if (!ordinate?.enumerable || !ordinate.configurable || !ordinate.writable || !Number.isFinite(ordinate.value)) {
                    return null
                }
                coordinates[offset++] = ordinate.value
            }
        }
        if (storage) {
            storage.bytes += 96 + coordinates.byteLength
        }
        return () => {
            const result = new Array(coordinates.length / width)
            for (let index = 0, offset = 0; index < result.length; index += 1, offset += width) {
                const x = coordinates[offset]
                const y = coordinates[offset + 1]
                result[index] = width === 2 ? [x, y] : [x, y, coordinates[offset + 2]]
            }
            return frozen ? Object.freeze(result) : result
        }
    }

    /**
     * Captures a scalar without retaining the descriptor compiler's surrounding context.
     * @param {unknown} value Input value to evaluate or validate.
     * @returns {() => unknown} Constant copy factory.
     */
    static #createConstantCopyFactory(value) {
        return () => value
    }

    /**
     * Captures only private numeric snapshots and nested copy plans, never source arrays.
     * @param {unknown[]} items Private scalar snapshots with placeholders for nested objects.
     * @param {Array<(() => unknown)|null>|null} [children=null] Independent copies for nested values at the matching indexes.
     * @param {boolean} [frozen=false] Restore the original array's frozen element and length descriptors.
     * @returns {() => unknown[]} Factory materializing a new array with the source's mutability.
     */
    static #createDenseArrayCopyFactory(items, children = null, frozen = false) {
        // Children are materialized in index order into a new dense array, as Array#map would.
        const copy = children
            ? () => {
                  const result = []
                  for (let index = 0; index < children.length; index += 1) {
                      const child = children[index]
                      result.push(child ? child() : items[index])
                  }
                  return result
              }
            : () => items.slice()
        // Pcurve construction retains frozen endpoint pairs. Freeze the fresh array once
        // instead of defining its two ordinates and length individually on every hit.
        return frozen ? () => Object.freeze(copy()) : copy
    }

    /**
     * Allocates ordinary curve records with their scalar fields in the original property order.
     * Each child gets a new copy. Hidden projection metadata keeps its original position,
     * enumerability and mutability after the copy fills its data slots.
     * @param {{key: string|symbol, descriptor: PropertyDescriptor, copy: (() => unknown)|null}[]} properties Independent property plans.
     * @returns {() => object} Factory producing independent copies of the descriptor.
     */
    static #createRecordCopyFactory(properties) {
        // The template receives one own enumerable data property per source key, in key order,
        // like Object.fromEntries. Assignment creates the same property on an ordinary object
        // except for "__proto__", which would reach Object.prototype's accessor instead.
        const template = {}
        const children = []
        const special = []
        for (let index = 0; index < properties.length; index += 1) {
            const property = properties[index]
            const { key, descriptor } = property
            if (key === '__proto__') {
                Object.defineProperty(template, key, { value: descriptor.value, writable: true, enumerable: true, configurable: true })
            } else {
                template[key] = descriptor.value
            }
            if (!descriptor.enumerable || !descriptor.writable || !descriptor.configurable) {
                special.push(property)
            } else if (property.copy) {
                children.push(property)
            }
        }
        return () => {
            const result = { ...template }
            for (let index = 0; index < children.length; index += 1) {
                const child = children[index]
                result[child.key] = child.copy()
            }
            for (let index = 0; index < special.length; index += 1) {
                const { key, descriptor, copy } = special[index]
                Object.defineProperty(result, key, copy ? { ...descriptor, value: copy() } : descriptor)
            }
            return result
        }
    }

    /**
     * Copies private property plans in a scope that has no reference to the source descriptor.
     * @param {boolean} array Whether to allocate a sparse or specially defined array.
     * @param {PropertyDescriptor|null|undefined} length Original array length descriptor.
     * @param {object|null} prototype Object prototype for non-array results.
     * @param {{key: string|symbol, descriptor: PropertyDescriptor, copy: (() => unknown)|null}[]} properties Independent property plans.
     * @param {boolean} extensible Whether the source permits new properties.
     * @returns {() => object} Factory restoring the original property descriptors.
     */
    static #createPropertyCopyFactory(array, length, prototype, properties, extensible) {
        return () => {
            const result = array ? new Array(length.value) : Object.create(prototype)
            for (let index = 0; index < properties.length; index += 1) {
                const { key, descriptor, copy } = properties[index]
                Object.defineProperty(result, key, copy ? { ...descriptor, value: copy() } : descriptor)
            }
            if (array) {
                Object.defineProperty(result, 'length', length)
            }
            if (!extensible) {
                Object.preventExtensions(result)
            }
            return result
        }
    }

    /**
     * Proves that slicing an array preserves its full ordinary, dense property layout.
     * @param {unknown[]} value Source array to reproduce.
     * @param {(string|symbol)[]} keys All own keys in property order.
     * @param {PropertyDescriptor[]} descriptors Descriptors corresponding to those keys.
     * @param {boolean} frozen Whether freezing a copy must reproduce the source descriptors.
     * @returns {boolean} Whether a dense copy preserves every index, property flag and the length.
     */
    static #isOrdinaryDenseArray(value, keys, descriptors, frozen) {
        if (keys.length !== value.length + 1) {
            return false
        }
        const writable = !frozen
        for (let index = 0; index < value.length; index += 1) {
            const descriptor = descriptors[index]
            if (
                keys[index] !== String(index) ||
                !descriptor.enumerable ||
                descriptor.configurable !== writable ||
                descriptor.writable !== writable ||
                !('value' in descriptor)
            ) {
                return false
            }
        }
        return keys[value.length] === 'length' && descriptors[value.length].writable === writable
    }

    /**
     * Materializes a private UV array before attaching its immutable working-coordinate snapshot.
     * @param {() => unknown} copy Copy used by the operation.
     * @param {(arg0: number[]) => number[]} retain Retain used by the operation.
     * @returns {() => unknown} Working UV copy factory.
     */
    static #createWorkingUvCopyFactory(copy, retain) {
        return () => retain(copy())
    }
}
