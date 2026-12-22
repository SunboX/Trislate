import { AffineTransform } from '../brep/placement/transforms.mjs'
import { Vector3 } from '../brep/placement/vector3-utils.mjs'
import { MeshGroupWriter } from '../mesh/serialization/group.mjs'
import { LengthUnitUtils } from '../mesh/settings/length-unit-utils.mjs'

/** @import { IgesDocument, IgesEntity } from './types.mjs' */

/**
 * Reads one required real value without coercing Hollerith text or omitted fields to a number.
 * @param {IgesEntity} entity Directory entry with its parameter data.
 * @param {number} index Parameter offset, with the entity type at zero.
 * @returns {number} Finite parameter value.
 * @throws {SyntaxError} If the parameter is absent or not numeric.
 */
export function numberAt(entity, index) {
    const value = entity.params[index]
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new SyntaxError('Expected numeric IGES parameter')
    }
    return value
}

/**
 * Reads a list size or a zero-based upper bound. The record must contain enough data
 * for each item before the caller can allocate any arrays proportional to its size.
 * @param {IgesEntity} entity Source entity.
 * @param {number} index Position of the count.
 * @param {number} [stride=1] Minimum number of fields per item.
 * @returns {number} Nonnegative integer bounded by the parameter record.
 */
export function countAt(entity, index, stride = 1) {
    const count = numberAt(entity, index)
    if (!Number.isInteger(count) || count < 0 || count * stride > entity.params.length - index - 1) {
        throw new SyntaxError('Invalid IGES list length')
    }
    return count
}

/**
 * Reads the orientation flags on edge, face and shell uses.
 * @param {IgesEntity} entity Source entity.
 * @param {number} index Offset of the flag.
 * @returns {boolean} True for the forward sense.
 */
export function flagAt(entity, index) {
    const value = numberAt(entity, index)
    if (value !== 0 && value !== 1) {
        throw new SyntaxError('Invalid IGES flag')
    }
    return value === 1
}

/**
 * Reads three consecutive coordinates or direction cosines.
 * @param {IgesEntity} entity Source entity.
 * @param {number} index Offset of the X component.
 * @param {number[]} [defaults] Optional component defaults for primitive placements.
 * @returns {number[]} XYZ triplet in the entity's local frame.
 */
export function xyzAt(entity, index, defaults) {
    return [0, 1, 2].map((axis) => (defaults && entity.params[index + axis] == null ? defaults[axis] : numberAt(entity, index + axis)))
}

/** Resolves directory pointers, placements and display attributes for a single solid. */
export class SolidDirectory {
    #entities
    #scale
    #placement
    #transforms = new Map([[0, AffineTransform.identity()]])

    /**
     * @param {IgesDocument} document Parsed global fields and directory entries.
     * @param {IgesEntity} root Solid or primitive that owns this occurrence.
     * @param {string} unit Requested length unit for output positions.
     */
    constructor(document, root, unit) {
        this.#entities = document.entities
        this.#scale = document.scale / LengthUnitUtils.scaleInMillimeters(unit)
        this.#placement = this.#matrix(root.transform)
    }

    /**
     * @param {number|string|null} pointer Odd directory entry number from a parameter.
     * @param {number} [type] Required entity type for a constrained pointer.
     * @returns {IgesEntity} Referenced entry, including parameter values.
     * @throws {SyntaxError} If the pointer is dangling or has an incompatible type.
     */
    entry(pointer, type) {
        const entity = typeof pointer === 'number' ? this.#entities.get(pointer) : null
        if (!entity || (type !== undefined && entity.type !== type)) {
            throw new SyntaxError('Invalid IGES directory pointer')
        }
        return entity
    }

    /**
     * Resolves a chain of type 124 transformations, composing the parent on the left.
     * @param {number} id Pointer from a directory entry, or zero for identity.
     * @returns {number[][]} Row-major affine matrix in file units.
     */
    #matrix(id) {
        const chain = []
        const visited = new Set()
        while (!this.#transforms.has(id)) {
            if (visited.has(id)) {
                throw new SyntaxError('Cyclic IGES placement')
            }
            visited.add(id)
            const item = this.entry(id, 124)
            chain.push(item)
            id = item.transform
        }
        let matrix = this.#transforms.get(id)
        while (chain.length) {
            const item = chain.pop()
            const rows = [1, 5, 9].map((i) => [...xyzAt(item, i), numberAt(item, i + 3)])
            const determinant = Vector3.dot(rows[0], Vector3.cross(rows[1], rows[2]))
            if (!Number.isFinite(determinant) || determinant === 0) {
                throw new SyntaxError('Singular IGES placement')
            }
            matrix = AffineTransform.multiplyMatrix4(matrix, [...rows, [0, 0, 0, 1]])
            this.#transforms.set(item.id, matrix)
        }
        return matrix
    }

    /**
     * Applies the item's placement before the solid's own placement. Primitive
     * corners in the solid frame do not have a second transformation.
     * @param {number[]} xyz Position in the local coordinate system.
     * @param {IgesEntity} [item] Optional child defining the coordinate.
     * @returns {number[]} World position in the requested output unit.
     */
    point(xyz, item) {
        const local = item?.transform ? AffineTransform.evaluatedPosition(xyz, this.#matrix(item.transform)) : xyz
        return Vector3.scale(AffineTransform.evaluatedPosition(local, this.#placement), this.#scale)
    }

    /**
     * @param {IgesEntity} item Type 123 direction.
     * @returns {number[]} Unit vector without translation or length scaling.
     */
    direction(item) {
        const vector = AffineTransform.direction(xyzAt(item, 1), this.#matrix(item.transform))
        return AffineTransform.direction(vector, this.#placement)
    }

    /**
     * Reads name properties after the optional associativity pointers.
     * @param {IgesEntity} entity Solid with an optional property list.
     * @param {number} offset First field following the type-specific parameters.
     * @returns {string} Name property, directory label, or generic solid name.
     */
    name(entity, offset) {
        if (offset < entity.params.length) {
            offset += 1 + countAt(entity, offset)
            if (offset < entity.params.length) {
                const count = countAt(entity, offset)
                for (let i = 1; i <= count; i++) {
                    const property = this.entry(entity.params[offset + i])
                    if (property.type === 406 && property.form === 15 && typeof property.params[2] === 'string') {
                        return property.params[2].trim()
                    }
                }
            }
        }
        if (entity.label && entity.subscript != null) {
            return entity.label + '(' + entity.subscript + ')'
        }
        return entity.label || 'SOLID'
    }

    /**
     * Positive directory colors index the standard palette. A negative value
     * points to a type 314 definition with sRGB intensities in percentages.
     * @param {IgesEntity} entity Styled solid or face.
     * @returns {number[]|undefined} Public linear RGB or undefined for no assigned style.
     */
    color(entity) {
        const index = entity.color
        if (!index) {
            return undefined
        }
        if (index > 0) {
            const mask = [0, 0, 1, 2, 4, 3, 5, 6, 7][index]
            if (mask === undefined) {
                throw new SyntaxError('Unknown IGES palette color')
            }
            return [mask & 1, (mask >> 1) & 1, (mask >> 2) & 1]
        }
        const channels = xyzAt(this.entry(-index, 314), 1)
        const [red, green, blue] = channels.map((value) => Math.min(100, Math.max(0, value)) * 0.01)
        return MeshGroupWriter.toLinearColor({ red, green, blue })
    }
}
