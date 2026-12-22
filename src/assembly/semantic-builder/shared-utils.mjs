import { Vector3 } from '../../brep/placement/vector3-utils.mjs'
import { SemanticColor, SemanticProduct } from '../document-model.mjs'

/** Builds and composes STEP placement frames and their affine matrices. */
export class PlacementFrames {
    /**
     * Computes compose placement transform for shared utils.
     * @param {object} sourcePlacement Input source placement supplying `rotation`, `origin`.
     * @param {object} targetPlacement Input target placement supplying `rotation`, `origin`.
     * @returns {{ rotation: number[][], translation: number[], matrix: number[][] }} Value.
     */
    static composePlacementTransform(sourcePlacement, targetPlacement) {
        const sourceRotationT = PlacementFrames.transpose3(sourcePlacement.rotation)
        const rotation = PlacementFrames.multiply3x3(targetPlacement.rotation, sourceRotationT)
        const rotatedSourceOrigin = PlacementFrames.multiplyMatrixVector3(rotation, sourcePlacement.origin)
        const translation = Vector3.subtract(targetPlacement.origin, rotatedSourceOrigin)
        return {
            rotation,
            translation,
            matrix: PlacementFrames.matrix4FromFrame(translation, rotation)
        }
    }

    /**
     * Builds a 4x4 affine transform matrix from translation and rotation components.
     *
     * @param {number[]} translation Translation vector.
     * @param {number[][]} rotation 3x3 rotation matrix.
     * @returns {number[][]} 4x4 matrix.
     * @internal
     */
    static matrix4FromFrame(translation, rotation) {
        return [
            [rotation[0][0], rotation[0][1], rotation[0][2], translation[0]],
            [rotation[1][0], rotation[1][1], rotation[1][2], translation[1]],
            [rotation[2][0], rotation[2][1], rotation[2][2], translation[2]],
            [0, 0, 0, 1]
        ]
    }

    /**
     * Reads a 3D point from a STEP point value.
     *
     * @param {*} value STEP point value.
     * @returns {number[]} XYZ coordinates.
     * @internal
     */
    static pointValue(value) {
        if (Array.isArray(value)) {
            return value.slice(0, 3).map((entry) => StepValues.numberValue(entry))
        }

        if (value && Array.isArray(value.linkedArgs?.[1])) {
            return value.linkedArgs[1].slice(0, 3).map((entry) => StepValues.numberValue(entry))
        }

        return [0, 0, 0]
    }

    /**
     * Reads a direction vector from a STEP direction value.
     *
     * @param {*} value STEP direction value.
     * @param {number[]} fallback Value used when no direction is available.
     * @returns {number[]} Direction vector.
     * @internal
     */
    static directionValue(value, fallback) {
        if (Array.isArray(value)) {
            return value.slice(0, 3).map((entry) => StepValues.numberValue(entry))
        }

        if (value && Array.isArray(value.linkedArgs?.[1])) {
            return value.linkedArgs[1].slice(0, 3).map((entry) => StepValues.numberValue(entry))
        }

        return fallback.slice()
    }

    /**
     * Multiplies two 3x3 matrices.
     *
     * @param {number[][]} a Left operand.
     * @param {number[][]} b Right operand.
     * @returns {number[][]} Matrix product.
     * @internal
     */
    static multiply3x3(a, b) {
        return [
            [
                a[0][0] * b[0][0] + a[0][1] * b[1][0] + a[0][2] * b[2][0],
                a[0][0] * b[0][1] + a[0][1] * b[1][1] + a[0][2] * b[2][1],
                a[0][0] * b[0][2] + a[0][1] * b[1][2] + a[0][2] * b[2][2]
            ],
            [
                a[1][0] * b[0][0] + a[1][1] * b[1][0] + a[1][2] * b[2][0],
                a[1][0] * b[0][1] + a[1][1] * b[1][1] + a[1][2] * b[2][1],
                a[1][0] * b[0][2] + a[1][1] * b[1][2] + a[1][2] * b[2][2]
            ],
            [
                a[2][0] * b[0][0] + a[2][1] * b[1][0] + a[2][2] * b[2][0],
                a[2][0] * b[0][1] + a[2][1] * b[1][1] + a[2][2] * b[2][1],
                a[2][0] * b[0][2] + a[2][1] * b[1][2] + a[2][2] * b[2][2]
            ]
        ]
    }

    /**
     * Transposes a 3x3 matrix.
     *
     * @param {number[][]} matrix Matrix to transpose.
     * @returns {number[][]} Transposed matrix.
     * @internal
     */
    static transpose3(matrix) {
        return [
            [matrix[0][0], matrix[1][0], matrix[2][0]],
            [matrix[0][1], matrix[1][1], matrix[2][1]],
            [matrix[0][2], matrix[1][2], matrix[2][2]]
        ]
    }

    /**
     * Multiplies a 3x3 matrix by a 3D vector.
     *
     * @param {number[][]} matrix Matrix operand.
     * @param {number[]} vector Vector operand.
     * @returns {number[]} Product vector.
     * @internal
     */
    static multiplyMatrixVector3(matrix, vector) {
        return [
            matrix[0][0] * vector[0] + matrix[0][1] * vector[1] + matrix[0][2] * vector[2],
            matrix[1][0] * vector[0] + matrix[1][1] * vector[1] + matrix[1][2] * vector[2],
            matrix[2][0] * vector[0] + matrix[2][1] * vector[1] + matrix[2][2] * vector[2]
        ]
    }

    /**
     * Checks whether a vector is exactly zero.
     *
     * @param {number[]} vector Vector to test.
     * @returns {boolean} `true` when all components are zero.
     * @internal
     */
    static isZeroVector3(vector) {
        return vector[0] === 0 && vector[1] === 0 && vector[2] === 0
    }
}

/** Resolves semantic product identity through STEP definition records. */
export class StepProducts {
    /**
     * Resolves the product id behind a product formation entity.
     *
     * @param {object|null} formationEntity Product formation or product entity.
     * @param {Map<number, number>} formationToProductId Formation-to-product map.
     * @returns {number|null} Product id.
     * @internal
     */
    static resolveIdFromFormation(formationEntity, formationToProductId) {
        if (!formationEntity) {
            return null
        }

        if (formationEntity.name === 'PRODUCT') {
            return formationEntity.id
        }

        if (formationToProductId.has(formationEntity.id)) {
            return formationToProductId.get(formationEntity.id)
        }

        const productEntity = formationEntity.linkedArgs?.[2]
        if (productEntity?.name === 'PRODUCT') {
            return productEntity.id
        }

        return null
    }

    /**
     * Resolves the product id behind a product definition.
     *
     * @param {object|null} definitionEntity Product definition entity.
     * @param {Map<number, number>} formationToProductId Formation-to-product map.
     * @returns {number|null} Product id.
     * @internal
     */
    static resolveIdFromDefinition(definitionEntity, formationToProductId) {
        if (!definitionEntity) {
            return null
        }

        const formationEntity = definitionEntity.linkedArgs?.[2]
        if (!formationEntity) {
            return null
        }

        return StepProducts.resolveIdFromFormation(formationEntity, formationToProductId)
    }

    /**
     * Resolves the product id behind a product definition shape.
     *
     * @param {object|null} pdsEntity Product definition shape entity.
     * @param {Map<number, number>} definitionToProductId Definition-to-product map.
     * @param {Map<number, number>} formationToProductId Formation-to-product map.
     * @returns {number|null} Product id.
     * @internal
     */
    static resolveIdFromPds(pdsEntity, definitionToProductId, formationToProductId) {
        if (!pdsEntity) {
            return null
        }

        const definitionEntity = pdsEntity.linkedArgs?.[2]
        if (!definitionEntity) {
            return null
        }

        const cachedProductId = definitionToProductId.get(definitionEntity.id)
        if (cachedProductId !== undefined) {
            return cachedProductId
        }

        return StepProducts.resolveIdFromDefinition(definitionEntity, formationToProductId)
    }

    /**
     * Chooses the best available fallback name for a product.
     *
     * @param {SemanticProduct} product Semantic product.
     * @returns {string} Fallback name.
     * @internal
     */
    static resolveProductFallbackName(product) {
        if (product.name) {
            return product.name
        }

        // Product name transfer reads PRODUCT.Name, then PRODUCT.Id.
        // PRODUCT_DEFINITION identifiers and PDS descriptions are independent data;
        // they cannot supply a missing product label.
        return ''
    }
}

/** Reads linked STEP values and their semantic labels. */
export class StepValues {
    /**
     * Returns a named part from a STEP complex entity.
     *
     * @param {object|null} entity Complex entity.
     * @param {string} name Part name.
     * @returns {object|null} Matching part or `null`.
     * @internal
     */
    static getComplexPart(entity, name) {
        return entity?.parts?.find((part) => part.name === name) ?? null
    }

    /**
     * Resolves entity references recursively inside arrays and scalar values.
     *
     * @param {*} value Value to resolve.
     * @param {Map<number, object>} entities Linked entity map.
     * @returns {*} Resolved value.
     * @internal
     */
    static resolveValue(value, entities) {
        if (Array.isArray(value)) {
            return value.map((item) => StepValues.resolveValue(item, entities))
        }

        if (value && typeof value === 'object' && value.type === 'entity_ref') {
            return entities?.get(value.id) ?? value
        }

        return value
    }

    /**
     * Maps STEP predefined color names to semantic colors.
     *
     * @param {string} name Predefined color name.
     * @returns {SemanticColor|null} Semantic color.
     * @internal
     */
    static colorFromPredefinedName(name) {
        if (!name) {
            return null
        }

        switch (name.toLowerCase()) {
            case 'black':
                return new SemanticColor({ name: 'black', red: 0, green: 0, blue: 0 })
            case 'blue':
                return new SemanticColor({ name: 'blue', red: 0, green: 0, blue: 1 })
            case 'green':
                return new SemanticColor({ name: 'green', red: 0, green: 1, blue: 0 })
            case 'red':
                return new SemanticColor({ name: 'red', red: 1, green: 0, blue: 0 })
            case 'white':
                return new SemanticColor({ name: 'white', red: 1, green: 1, blue: 1 })
            case 'yellow':
                return new SemanticColor({ name: 'yellow', red: 1, green: 1, blue: 0 })
            case 'orange':
                return new SemanticColor({ name: 'Orange', red: 1, green: 0.6, blue: 0 })
            case 'golden_orange':
                return new SemanticColor({ name: 'GOLDEN_ORANGE', red: 1, green: 0.66, blue: 0 })
            default:
                return new SemanticColor({ name, red: 0, green: 0, blue: 0 })
        }
    }

    /**
     * Normalizes a unit label from STEP tokens.
     *
     * @param {string} label Unit label.
     * @returns {string} Normalized unit name.
     * @internal
     */
    static lengthUnitNameFromLabel(label) {
        switch ((label ?? '').toUpperCase()) {
            case 'INCH':
                return 'inch'
            case 'FOOT':
                return 'foot'
            case 'METER':
            case 'METRE':
                return 'meter'
            case 'CENTIMETER':
            case 'CENTIMETRE':
            case 'CENTI':
                return 'centimeter'
            case 'MILLIMETER':
            case 'MILLIMETRE':
            case 'MILLI':
                return 'millimeter'
            default:
                return 'meter'
        }
    }

    /**
     * Converts a STEP token to a normalized lowercase name.
     *
     * @param {*} token STEP token.
     * @returns {string} Normalized token name.
     * @internal
     */
    static tokenToName(token) {
        if (typeof token === 'string') {
            return token.replace(/^\.+|\.+$/g, '').toLowerCase()
        }
        if (typeof token === 'number') {
            return String(token)
        }
        return ''
    }

    /**
     * Returns a trimmed string value or an empty string.
     *
     * @param {*} value Raw STEP value.
     * @returns {string} Normalized string.
     * @internal
     */
    static stringValue(value) {
        return typeof value === 'string' ? value.trim() : ''
    }

    /**
     * Returns a numeric value or zero.
     *
     * @param {*} value Raw STEP value.
     * @returns {number} Normalized number.
     * @internal
     */
    static numberValue(value) {
        return typeof value === 'number' ? value : 0
    }
}
