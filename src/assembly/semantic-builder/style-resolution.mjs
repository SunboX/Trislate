import { StepValues } from './shared-utils.mjs'
import { SemanticColor, SemanticStyle } from '../document-model.mjs'

/** Resolves nested STEP style assignments to colors and representation item styles. */
export class StepStyleResolution {
    /**
     * Resolves style for representation scope.
     * @param {object} representation Input representation supplying `id`, `linkedArgs`.
     * @param {Map<number, SemanticStyle>} stylesByTargetId Styles by target ID used by the operation.
     * @param {Map<number, unknown[]>} representationLinksBySourceId Representation links by source ID used by the operation.
     * @param {Set<unknown>} [visited] Visited used by the operation.
     * @returns {unknown} Value produced by the current style for representation scope.
     */
    static resolveForRepresentationScope(representation, stylesByTargetId, representationLinksBySourceId, visited = new Set()) {
        if (!representation || typeof representation !== 'object') {
            return null
        }

        if (visited.has(representation.id)) {
            return null
        }
        if (representation.id !== undefined && representation.id !== null) {
            visited.add(representation.id)
        }

        const directStyle = stylesByTargetId.get(representation.id)
        if (directStyle) {
            return directStyle
        }

        for (const item of representation.linkedArgs?.[1] ?? []) {
            const itemStyle = StepStyleResolution.#resolveDirectRepresentationItemStyle(item, stylesByTargetId)
            if (itemStyle) {
                return itemStyle
            }
        }

        const relatedRepresentations = representationLinksBySourceId.get(representation.id) ?? []
        for (const relatedRepresentation of relatedRepresentations) {
            const style = StepStyleResolution.resolveForRepresentationScope(relatedRepresentation, stylesByTargetId, representationLinksBySourceId, visited)
            if (style) {
                return style
            }
        }

        return null
    }

    /**
     * Resolves a style applied directly to one top-level representation item.
     *
     * @param {*} item Representation item to inspect.
     * @param {Map<number, SemanticStyle>} stylesByTargetId Styles indexed by target id.
     * @returns {SemanticStyle|null} Directly assigned style.
     * @private
     */
    static #resolveDirectRepresentationItemStyle(item, stylesByTargetId) {
        if (!item || typeof item !== 'object') {
            return null
        }

        return stylesByTargetId.get(item.id) ?? null
    }

    /**
     * Resolves a color record from a style assignment structure.
     *
     * @param {*} assignment Style assignment payload.
     * @param {Map<number, SemanticColor>} colorsById Indexed colors.
     * @returns {SemanticColor|null} Resolved color.
     * @internal
     */
    static resolveColorFromStyleAssignment(assignment, colorsById) {
        if (!assignment) {
            return null
        }

        const color = StepStyleResolution.#findColorInValue(assignment, colorsById)
        if (!color) {
            return null
        }

        return color
    }

    /**
     * Recursively searches nested style values for a color definition.
     *
     * @param {*} value Value to inspect.
     * @param {Map<number, SemanticColor>} colorsById Indexed colors.
     * @param {Set<number>} [visited] Cycle guard.
     * @returns {SemanticColor|null} Resolved color.
     * @private
     */
    static #findColorInValue(value, colorsById, visited = new Set()) {
        if (Array.isArray(value)) {
            for (const item of value) {
                const color = StepStyleResolution.#findColorInValue(item, colorsById, visited)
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
            return new SemanticColor({
                id: value.id,
                name: StepValues.stringValue(value.linkedArgs?.[0]) || '',
                red: StepValues.numberValue(value.linkedArgs?.[1]),
                green: StepValues.numberValue(value.linkedArgs?.[2]),
                blue: StepValues.numberValue(value.linkedArgs?.[3]),
                source: value
            })
        }

        if (value.name === 'DRAUGHTING_PRE_DEFINED_COLOUR') {
            const color = StepValues.colorFromPredefinedName(StepValues.stringValue(value.linkedArgs?.[0]))
            if (color) {
                color.id = value.id
                color.source = value
                return color
            }
        }

        if (value.name === 'FILL_AREA_STYLE_COLOUR') {
            return StepStyleResolution.#findColorInValue(value.linkedArgs?.[1] ?? value.linkedArgs?.[0], colorsById, visited)
        }

        if (value.name === 'PRESENTATION_STYLE_ASSIGNMENT') {
            return StepStyleResolution.#findColorInValue(value.linkedArgs?.[0], colorsById, visited)
        }

        if (value.name === 'STYLED_ITEM') {
            return StepStyleResolution.#findColorInValue(value.linkedArgs?.[1], colorsById, visited) ?? StepStyleResolution.#findColorInValue(value.linkedArgs?.[2], colorsById, visited)
        }

        if (value.type === 'complex_entity') {
            for (const part of value.parts ?? []) {
                const color = StepStyleResolution.#findColorInValue(part.args ?? [], colorsById, visited)
                if (color) {
                    return color
                }
            }
            return null
        }

        for (const arg of value.linkedArgs ?? []) {
            const color = StepStyleResolution.#findColorInValue(arg, colorsById, visited)
            if (color) {
                return color
            }
        }

        return null
    }
}
