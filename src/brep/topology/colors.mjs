import { isTriangulatedItem } from './faces/tessellated-topology.mjs'

/** Indexes and resolves face colors for shared and isolated topology. */
export class FaceColors {
    // Read-only document tables retain independent mutable color values per representation.
    static #isolatedColorCopies = new WeakMap()

    /**
     * Collects face-level colors from styled items.
     *
     * @param {object} stepDocument Linked STEP document.
     * @returns {{faceColorsById: Map<number, {color: object}>}} Indexed face colors.
     */
    static indexColors(stepDocument) {
        const colorsById = new Map()
        const faceColorsById = new Map()
        const prioritiesByFaceId = new Map()

        for (const entity of stepDocument.entities.values()) {
            if (entity?.name === 'COLOUR_RGB') {
                colorsById.set(
                    entity.id,
                    FaceColors.#createColor({
                        id: entity.id,
                        name: FaceColors.#stringValue(entity.linkedArgs?.[0]) || '',
                        red: FaceColors.#numberValue(entity.linkedArgs?.[1]),
                        green: FaceColors.#numberValue(entity.linkedArgs?.[2]),
                        blue: FaceColors.#numberValue(entity.linkedArgs?.[3]),
                        source: entity
                    })
                )
                continue
            }

            if (entity?.name === 'DRAUGHTING_PRE_DEFINED_COLOUR') {
                const color = FaceColors.#colorFromPredefinedName(FaceColors.#stringValue(entity.linkedArgs?.[0]))
                if (color) {
                    color.id = entity.id
                    color.source = entity
                    colorsById.set(entity.id, color)
                }
            }
        }

        for (const entity of stepDocument.entities.values()) {
            const priority = FaceColors.#stylePriorityForEntity(entity)
            if (priority === 0) {
                continue
            }

            const targetEntity = entity.linkedArgs?.[2]
            const color = FaceColors.#resolveColorFromStyleAssignment(entity.linkedArgs?.[1], colorsById)
            if (!targetEntity || !color) {
                continue
            }

            if (!['ADVANCED_FACE', 'FACE_SURFACE', 'ORIENTED_FACE'].includes(targetEntity.name) && !isTriangulatedItem(targetEntity)) {
                continue
            }

            // Overriding styled items outrank ordinary styled items, mirroring the face-style precedence.
            const currentPriority = prioritiesByFaceId.get(targetEntity.id) ?? 0
            if (priority >= currentPriority) {
                faceColorsById.set(targetEntity.id, {
                    color
                })
                prioritiesByFaceId.set(targetEntity.id, priority)
            }
        }

        return {
            faceColorsById
        }
    }

    /**
     * Resolves a directly styled transferred face, independently of enclosing shape styles.
     * Search the shape index, including subshapes,
     * to create a face label. Accept STEP styles with sides BOTH and POSITIVE.
     * Neither requires a representation-level color anchor.
     * @param {number|null|undefined} faceId Source face identity.
     * @param {{faceColorsById: Map<number, {color: object}>}} faceColors Indexed direct styles.
     * @returns {object|null} Direct face color, or null without a style.
     */
    static resolveColor(faceId, faceColors) {
        const color = faceColors.faceColorsById.get(faceId)?.color ?? null
        // The shared index stays immutable while each topology owns its color values.
        const copies = FaceColors.#isolatedColorCopies.get(faceColors)
        if (!color || !copies) {
            return color
        }
        let copy = copies.get(color)
        if (!copy) {
            copies.set(color, (copy = { ...color }))
        }
        return copy
    }

    /**
     * Creates a representation-local view of an immutable document style index.
     * Copy color values only when that representation actually reads them, while
     * preserving its ordinary independent color records and shared source entities.
     * @param {{faceColorsById: Map<number, object>}} indexed Read-only document styles.
     * @returns {{faceColorsById: Map<number, object>}} Privately isolated color lookup.
     */
    static createIsolatedColors(indexed) {
        const view = { faceColorsById: indexed.faceColorsById }
        FaceColors.#isolatedColorCopies.set(view, new Map())
        return view
    }

    /**
     * Returns the precedence of a styling entity when multiple assignments target the same face.
     *
     * @param {object|null} entity STEP styling entity.
     * @returns {number} Higher values override lower values.
     * @private
     */
    static #stylePriorityForEntity(entity) {
        if (entity?.name === 'STYLED_ITEM') {
            return 1
        }
        if (entity?.name === 'OVER_RIDING_STYLED_ITEM') {
            return 2
        }
        return 0
    }

    /**
     * Resolves a color entity from a style assignment tree.
     *
     * @param {*} assignment Style assignment payload.
     * @param {Map<number, object>} colorsById Indexed colors.
     * @returns {object|null} Resolved color.
     * @private
     */
    static #resolveColorFromStyleAssignment(assignment, colorsById) {
        if (!assignment) {
            return null
        }

        return FaceColors.#findColorInValue(assignment, colorsById)
    }

    /**
     * Searches nested style values for a color reference or inline color definition.
     *
     * @param {*} value Value to inspect.
     * @param {Map<number, object>} colorsById Indexed colors.
     * @param {Set<number>} [visited] Cycle guard for entity traversal.
     * @returns {object|null} Resolved color.
     * @private
     */
    static #findColorInValue(value, colorsById, visited = new Set()) {
        if (Array.isArray(value)) {
            for (const item of value) {
                const color = FaceColors.#findColorInValue(item, colorsById, visited)
                if (color) {
                    return color
                }
            }
            return null
        }

        if (!value || typeof value !== 'object') {
            return null
        }

        if (value.id !== undefined && value.id !== null) {
            if (visited.has(value.id)) {
                return null
            }
            visited.add(value.id)
        }

        if (colorsById.has(value.id)) {
            return colorsById.get(value.id)
        }

        if (value.name === 'COLOUR_RGB') {
            return FaceColors.#createColor({
                id: value.id,
                name: FaceColors.#stringValue(value.linkedArgs?.[0]) || '',
                red: FaceColors.#numberValue(value.linkedArgs?.[1]),
                green: FaceColors.#numberValue(value.linkedArgs?.[2]),
                blue: FaceColors.#numberValue(value.linkedArgs?.[3]),
                source: value
            })
        }

        if (value.name === 'DRAUGHTING_PRE_DEFINED_COLOUR') {
            const color = FaceColors.#colorFromPredefinedName(FaceColors.#stringValue(value.linkedArgs?.[0]))
            if (color) {
                color.id = value.id
                color.source = value
                return color
            }
        }

        if (value.name === 'FILL_AREA_STYLE_COLOUR') {
            return FaceColors.#findColorInValue(value.linkedArgs?.[1] ?? value.linkedArgs?.[0], colorsById, visited)
        }

        if (value.name === 'PRESENTATION_STYLE_ASSIGNMENT') {
            return FaceColors.#findColorInValue(value.linkedArgs?.[0], colorsById, visited)
        }

        if (value.name === 'STYLED_ITEM' || value.name === 'OVER_RIDING_STYLED_ITEM') {
            return (
                FaceColors.#findColorInValue(value.linkedArgs?.[1], colorsById, visited) ??
                FaceColors.#findColorInValue(value.linkedArgs?.[2], colorsById, visited) ??
                FaceColors.#findColorInValue(value.linkedArgs?.[3], colorsById, visited)
            )
        }

        if (value.type === 'complex_entity') {
            for (const part of value.parts ?? []) {
                const color = FaceColors.#findColorInValue(part.args ?? [], colorsById, visited)
                if (color) {
                    return color
                }
            }
            return null
        }

        for (const arg of value.linkedArgs ?? []) {
            const color = FaceColors.#findColorInValue(arg, colorsById, visited)
            if (color) {
                return color
            }
        }

        return null
    }

    /**
     * Creates a plain color record used by topology extraction.
     *
     * @param {object} [options]
     * @returns {{id: number|null, name: string, red: number, green: number, blue: number, source: object|null}}
     * @private
     */
    static #createColor(options = {}) {
        return {
            id: options.id ?? null,
            name: options.name ?? '',
            red: options.red ?? 0,
            green: options.green ?? 0,
            blue: options.blue ?? 0,
            source: options.source ?? null
        }
    }

    /**
     * Maps STEP predefined color names to RGB values.
     *
     * @param {string} name Predefined color label.
     * @returns {object|null} Color record.
     * @private
     */
    static #colorFromPredefinedName(name) {
        if (!name) {
            return null
        }

        switch (name.toLowerCase()) {
            case 'black':
                return FaceColors.#createColor({ name: 'black', red: 0, green: 0, blue: 0 })
            case 'blue':
                return FaceColors.#createColor({ name: 'blue', red: 0, green: 0, blue: 1 })
            case 'green':
                return FaceColors.#createColor({ name: 'green', red: 0, green: 1, blue: 0 })
            case 'red':
                return FaceColors.#createColor({ name: 'red', red: 1, green: 0, blue: 0 })
            case 'white':
                return FaceColors.#createColor({ name: 'white', red: 1, green: 1, blue: 1 })
            case 'yellow':
                return FaceColors.#createColor({ name: 'yellow', red: 1, green: 1, blue: 0 })
            case 'orange':
                return FaceColors.#createColor({ name: 'Orange', red: 1, green: 0.6, blue: 0 })
            case 'golden_orange':
                return FaceColors.#createColor({ name: 'GOLDEN_ORANGE', red: 1, green: 0.66, blue: 0 })
            default:
                return FaceColors.#createColor({ name, red: 0, green: 0, blue: 0 })
        }
    }

    /**
     * Returns a string STEP argument or an empty string.
     *
     * @param {*} value Raw argument value.
     * @returns {string} Normalized string.
     * @private
     */
    static #stringValue(value) {
        return typeof value === 'string' ? value : ''
    }

    /**
     * Returns a finite numeric STEP argument or zero.
     *
     * @param {*} value Raw argument value.
     * @returns {number} Normalized numeric value.
     * @private
     */
    static #numberValue(value) {
        return typeof value === 'number' && Number.isFinite(value) ? value : 0
    }
}
