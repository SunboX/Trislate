import { WorkingUv } from '../../geometry/working-point.mjs'

/** Builds and evaluates straight pcurves in the parameter frame. */
export class StraightPcurve {
    /**
     * Builds the straight pcurve representation selected by line fitting.
     *
     * Use a 2D line when the parameter span matches the UV chord length within
     * parameter tolerance. Other accepted chords use a degree-one B-spline over
     * the original parameter range. Extrusions can have different U and V scales.
     * The raw endpoint projections remain available for the next edge's projection cache;
     * evaluating a normalized line at its endpoint need not reproduce those exact probes.
     *
     * @param {number[]} firstUv First projected endpoint in source UV units.
     * @param {number[]} lastUv Last projected endpoint in source UV units.
     * @param {number} firstParameter First curve parameter.
     * @param {number} lastParameter Last curve parameter.
     * @param {number[]} [uvScale=[1, 1]] Working units per source UV unit.
     * @returns {object} Line or straight B-spline pcurve descriptor.
     */
    static buildOrderedPcurve(firstUv, lastUv, firstParameter, lastParameter, uvScale = [1, 1]) {
        const first = WorkingUv.read(firstUv, uvScale) ?? firstUv.map((value, axis) => value * uvScale[axis])
        const last = WorkingUv.read(lastUv, uvScale) ?? lastUv.map((value, axis) => value * uvScale[axis])
        if (!StraightPcurve.#isDensePair(first) || !StraightPcurve.#isDensePair(last) || !Array.isArray(uvScale)) {
            return StraightPcurve.#buildGeneralPcurve(firstUv, lastUv, first, last, firstParameter, lastParameter, uvScale)
        }
        // A dense two-entry working pair makes every map and spread of the general builder an
        // indexed read, and an array scale has the Array#some and #slice the builder calls. Each coordinate below is the same binary64 expression in the same operand
        // order; only the temporary arrays and the conditional spread object are gone.
        const deltaU = last[0] - first[0]
        const deltaV = last[1] - first[1]
        const length = Math.sqrt(deltaU * deltaU + deltaV * deltaV)
        if (length > 0 && Math.abs(length - (lastParameter - firstParameter)) <= 1e-9) {
            const directionU = deltaU / length
            const directionV = deltaV / length
            // Normalize the divided chord again to obtain the stored unit direction.
            const magnitude = Math.sqrt(directionU * directionU + directionV * directionV)
            const line = {
                type: 'line',
                origin: [(first[0] - firstParameter * directionU) / uvScale[0], (first[1] - firstParameter * directionV) / uvScale[1], 0],
                direction: [directionU / magnitude / uvScale[0], directionV / magnitude / uvScale[1], 0],
                domain: [firstParameter, lastParameter],
                projectionEndpointUvs: [WorkingUv.clone(firstUv), WorkingUv.clone(lastUv)]
            }
            if (StraightPcurve.#hasNonUnitScale(uvScale)) {
                line.workingUnitPcurve = {
                    type: 'line',
                    origin: [first[0] - firstParameter * directionU, first[1] - firstParameter * directionV, 0],
                    direction: [directionU / magnitude, directionV / magnitude, 0],
                    domain: [firstParameter, lastParameter]
                }
                line.parameterScaleFactor = uvScale.slice()
            }
            return line
        }
        const spline = {
            type: 'bspline_curve',
            degree: 1,
            controlPoints: [
                [firstUv[0], firstUv[1], 0],
                [lastUv[0], lastUv[1], 0]
            ],
            knotVector: [firstParameter, firstParameter, lastParameter, lastParameter],
            weights: null,
            domain: [firstParameter, lastParameter],
            projectionEndpointUvs: [WorkingUv.clone(firstUv), WorkingUv.clone(lastUv)]
        }
        if (StraightPcurve.#hasNonUnitScale(uvScale)) {
            spline.workingUnitPcurve = {
                type: 'bspline_curve',
                degree: 1,
                controlPoints: [
                    [first[0], first[1], 0],
                    [last[0], last[1], 0]
                ],
                knotVector: [firstParameter, firstParameter, lastParameter, lastParameter],
                weights: null,
                domain: [firstParameter, lastParameter]
            }
            spline.parameterScaleFactor = uvScale.slice()
        }
        return spline
    }

    /**
     * Reports whether a working UV is an array whose map and spread read exactly indexes 0 and 1.
     * @param {unknown} value Working UV produced by `WorkingUv.read()` or the scaled copy.
     * @returns {boolean} Whether `value` is an array of length two without holes.
     */
    static #isDensePair(value) {
        return Array.isArray(value) && value.length === 2 && 0 in value && 1 in value
    }

    /**
     * Applies `uvScale.some((value) => value !== 1)` without a callback: holes are skipped.
     * @param {number[]} uvScale Working units per source UV unit on each axis.
     * @returns {boolean} Whether any present entry differs from 1.
     */
    static #hasNonUnitScale(uvScale) {
        const length = uvScale.length
        for (let index = 0; index < length; index += 1) {
            if (index in uvScale && uvScale[index] !== 1) {
                return true
            }
        }
        return false
    }

    /**
     * Reference builder for working UVs that are not dense pairs; it keeps the original
     * element-wise maps and spreads so longer or sparse inputs produce the same descriptor.
     * @param {number[]} firstUv First projected endpoint in source UV units.
     * @param {number[]} lastUv Last projected endpoint in source UV units.
     * @param {number[]} first First endpoint in UV units.
     * @param {number[]} last Last endpoint in UV units.
     * @param {number} firstParameter First curve parameter.
     * @param {number} lastParameter Last curve parameter.
     * @param {number[]} uvScale Working units per source UV unit on each axis.
     * @returns {object} Line or straight B-spline pcurve descriptor.
     */
    static #buildGeneralPcurve(firstUv, lastUv, first, last, firstParameter, lastParameter, uvScale) {
        const delta = [last[0] - first[0], last[1] - first[1]]
        const length = Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1])
        if (length > 0 && Math.abs(length - (lastParameter - firstParameter)) <= 1e-9) {
            const direction = delta.map((value) => value / length)
            const origin = first.map((value, axis) => (value - firstParameter * direction[axis]) / uvScale[axis])
            // Normalize the divided chord again to obtain the stored unit direction.
            const magnitude = Math.sqrt(direction[0] * direction[0] + direction[1] * direction[1])
            const workingPcurve = {
                type: 'line',
                origin: [...first.map((value, axis) => value - firstParameter * direction[axis]), 0],
                direction: [...direction.map((value) => value / magnitude), 0],
                domain: [firstParameter, lastParameter]
            }
            return {
                type: 'line',
                origin: [...origin, 0],
                direction: [...direction.map((value, axis) => value / magnitude / uvScale[axis]), 0],
                domain: [firstParameter, lastParameter],
                projectionEndpointUvs: [WorkingUv.clone(firstUv), WorkingUv.clone(lastUv)],
                ...(uvScale.some((value) => value !== 1) ? { workingUnitPcurve: workingPcurve, parameterScaleFactor: uvScale.slice() } : {})
            }
        }
        return {
            type: 'bspline_curve',
            degree: 1,
            controlPoints: [firstUv, lastUv].map((uv) => [uv[0], uv[1], 0]),
            knotVector: [firstParameter, firstParameter, lastParameter, lastParameter],
            weights: null,
            domain: [firstParameter, lastParameter],
            projectionEndpointUvs: [WorkingUv.clone(firstUv), WorkingUv.clone(lastUv)],
            ...(uvScale.some((value) => value !== 1)
                ? {
                      workingUnitPcurve: {
                          type: 'bspline_curve',
                          degree: 1,
                          controlPoints: [first, last].map((uv) => [...uv, 0]),
                          knotVector: [firstParameter, firstParameter, lastParameter, lastParameter],
                          weights: null,
                          domain: [firstParameter, lastParameter]
                      },
                      parameterScaleFactor: uvScale.slice()
                  }
                : {})
        }
    }

    /**
     * Evaluates a stored line without polynomial interpolation or endpoint clamping.
     * @param {object} pcurve Line descriptor.
     * @param {number} parameter Source curve parameter.
     * @param {boolean} [retainWorkingUv=true] Retain transferred units for downstream mesh or projection ownership.
     * @returns {number[]} Face-local UV coordinates.
     */
    static evaluateSurfaceCurve(pcurve, parameter, retainWorkingUv = true) {
        if (pcurve.workingUnitPcurve && pcurve.parameterScaleFactor) {
            // The solver evaluates the stored pcurve in transferred units before exposing source UVs.
            // Dividing its coefficients first changes endpoint ownership and Delaunay ties.
            const working = pcurve.workingUnitPcurve
            const u = working.origin[0] + parameter * working.direction[0]
            const v = working.origin[1] + parameter * working.direction[1]
            const scale = pcurve.parameterScaleFactor
            if (retainWorkingUv === false) {
                return [u / scale[0], v / scale[1]]
            }
            return WorkingUv.create(u / scale[0], v / scale[1], u, v, scale[0], scale[1])
        }
        return [pcurve.origin[0] + parameter * pcurve.direction[0], pcurve.origin[1] + parameter * pcurve.direction[1]]
    }

    /**
     * Reads one coordinate for a bounds query without retaining a disposable UV point.
     * Wire bounds require only one coordinate of the evaluated pcurve.
     * Keep working-coefficient evaluation and the final division in the same order.
     * @param {object} pcurve Retained straight pcurve.
     * @param {number} parameter Curve parameter.
     * @param {0|1} axis Requested UV coordinate.
     * @returns {number} Document coordinate, identical to the full point evaluator.
     */
    static evaluatePcurveCoordinate(pcurve, parameter, axis) {
        if (pcurve.workingUnitPcurve && pcurve.parameterScaleFactor) {
            const working = pcurve.workingUnitPcurve
            return (working.origin[axis] + parameter * working.direction[axis]) / pcurve.parameterScaleFactor[axis]
        }
        return pcurve.origin[axis] + parameter * pcurve.direction[axis]
    }
}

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
