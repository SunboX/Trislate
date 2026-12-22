import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'

/** Resolves per-edge deflection and tolerance settings. */
export class EdgeSamplingSettings {
    /** Distance fields of a split budget that the edge gate copies unchanged from the face settings. */
    static #splitBudgetPassThroughKeys = Object.freeze([
        'workingDeflectionSource',
        'workingLinearDeflection',
        'workingMinimumCurveLength',
        'workingMinimumCurveLengthSource'
    ])

    /**
     * Resolves the meshing settings used for topological edge classification.
     *
     * Face samplers normally keep the document-scoped budget for parity with existing JS meshing rules.
     * Edge tessellation, however, uses the placed free-shape deflection when assembly provides one.
     *
     * @param {{linearDeflection: number, minimumCurveLength?: number, averageBoundingBoxSize?: number, maxBoundingBoxSize?: number, occurrenceLinearDeflection?: number, occurrenceMinimumCurveLength?: number, occurrenceAverageBoundingBoxSize?: number, occurrenceMaxBoundingBoxSize?: number, occurrenceBoundingBoxGap?: number, occurrenceBoundingBoxCenter?: number[], shapeLinearDeflection?: number, shapeMinimumCurveLength?: number, shapeAverageBoundingBoxSize?: number, shapeMaxBoundingBoxSize?: number, shapeBoundingBoxGap?: number, computedShapeBoundingBoxCenter?: number[]}} settings Meshing settings.
     * @param {boolean} [budgetOnly=false] Whether only linear deflection and minimum curve length are needed.
     * @returns {{linearDeflection: number, minimumCurveLength?: number}} Effective edge budget, with all other settings retained unless only the budget was requested.
     */
    static resolveEdgeGateMeshingSettings(settings, budgetOnly = false) {
        const occurrenceLinearDeflection = Number(settings?.occurrenceLinearDeflection)
        if (Number.isFinite(occurrenceLinearDeflection)) {
            const linearDeflection = Math.max(occurrenceLinearDeflection, 1e-9)
            const minimumCurveLength = EdgeSamplingSettings.#scopeMinimumLength(settings.occurrenceMinimumCurveLength, occurrenceLinearDeflection)
            if (budgetOnly) {
                return { linearDeflection, minimumCurveLength }
            }
            const occurrenceAverageBoundingBoxSize = Number(settings?.occurrenceAverageBoundingBoxSize)
            const occurrenceBoundingBoxGap = Number(settings?.occurrenceBoundingBoxGap)
            return {
                ...settings,
                usesEdgeGateMeshingSettings: true,
                linearDeflection,
                minimumCurveLength,
                averageBoundingBoxSize: Number.isFinite(occurrenceAverageBoundingBoxSize)
                    ? occurrenceAverageBoundingBoxSize
                    : settings.averageBoundingBoxSize,
                maxBoundingBoxSize: Number.isFinite(Number(settings?.occurrenceMaxBoundingBoxSize))
                    ? settings.occurrenceMaxBoundingBoxSize
                    : settings.maxBoundingBoxSize,
                boundingBoxGap: Number.isFinite(occurrenceBoundingBoxGap) ? occurrenceBoundingBoxGap : settings.boundingBoxGap,
                shapeBoundingBoxCenter: Array.isArray(settings?.occurrenceBoundingBoxCenter)
                    ? settings.occurrenceBoundingBoxCenter
                    : settings.shapeBoundingBoxCenter
            }
        }

        const shapeLinearDeflection = Number(settings?.shapeLinearDeflection)
        if (!Number.isFinite(shapeLinearDeflection)) {
            return settings
        }

        return EdgeSamplingSettings.resolveTransferredShapeMeshingSettings(settings, budgetOnly)
    }

    /**
     * Resolves the edge-gate fields read by a curve-on-surface split, without copying the complete settings record.
     *
     * A split reads `linearDeflection` with `workingDeflectionSource` and `workingLinearDeflection`,
     * and `tangential deflection.workingSplitSettings` reads `minimumCurveLength` with the retained working minimum
     * and its source. `resolveEdgeGateMeshingSettings` either returns the settings record itself, which the
     * budget-only query then returns too, or a spread copy whose linear deflection and minimum curve length are the
     * budget-only values and whose other fields are the record's own enumerable values. None of the four working
     * fields is overridden there, so reading their own enumerable values directly yields the copy's values for a
     * plain data record, with an inherited or non-enumerable field absent as it is from a spread.
     * @param {object} settings Face meshing settings with optional occurrence or transferred-shape budgets.
     * @returns {{linearDeflection: number, minimumCurveLength?: number, workingDeflectionSource?: number, workingLinearDeflection?: number, workingMinimumCurveLength?: number, workingMinimumCurveLengthSource?: number}}
     *     The settings record itself, or a new record holding the edge budget and the retained working distances.
     */
    static resolveEdgeGateSplitBudget(settings) {
        const budget = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings, true)
        if (budget === settings) {
            return settings
        }
        const result = { linearDeflection: budget.linearDeflection, minimumCurveLength: budget.minimumCurveLength }
        for (const key of EdgeSamplingSettings.#splitBudgetPassThroughKeys) {
            result[key] = Object.prototype.propertyIsEnumerable.call(settings, key) ? settings[key] : undefined
        }
        return result
    }

    /**
     * Checks whether an occurrence's edge gate preserves every setting used to build a face's circle polygon.
     * The gate marker records an already selected budget. Its read must agree on both paths.
     * @param {object} settings Face-level meshing parameters and topology context.
     * @param {object|null} edgeGate Derived edge settings, or null outside a private wire walk.
     * @returns {boolean} Whether both contexts can use the same seam preparation.
     */
    static matchesEdgeGate(settings, edgeGate) {
        return edgeGate !== null && (
            edgeGate === settings ||
            (EdgeSamplingSettings.usesEdgeGateMeshingSettings(settings) &&
                Object.keys(edgeGate).every((key) => key === 'usesEdgeGateMeshingSettings' || Object.is(settings[key], edgeGate[key])))
        )
    }

    /**
     * Reports whether a settings object is already scoped to the topological edge budget.
     *
     * Some face paths copy occurrence-scoped values directly into `linearDeflection` before edge
     * sampling. Treat those as edge-gate settings even when the settings object was not created
     * by `resolveEdgeGateMeshingSettings()`.
     *
     * @param {{linearDeflection?: number, occurrenceLinearDeflection?: number, shapeLinearDeflection?: number, topologyLinearDeflection?: number, usesEdgeGateMeshingSettings?: boolean}|null|undefined} settings Meshing settings.
     * @returns {boolean} Whether the settings already represent the edge-gate budget.
     */
    static usesEdgeGateMeshingSettings(settings) {
        if (settings?.usesEdgeGateMeshingSettings === true) {
            return true
        }

        const linearDeflection = Number(settings?.linearDeflection)
        if (!Number.isFinite(linearDeflection)) {
            return false
        }

        return [settings?.occurrenceLinearDeflection, settings?.shapeLinearDeflection, settings?.topologyLinearDeflection].some(
            (candidate) => EdgeSamplingSettings.#matchesDeflectionBudget(linearDeflection, candidate)
        )
    }

    /**
     * Reports whether a settings object is already scoped to the precise curve tessellation budget.
     *
     * curve tessellator halves the edge deflection before calling
     * tangential deflection sampling. Some ruled-strip paths precompute that precise value before edge
     * sampling; those settings should not receive broad face/open-band floors.
     *
     * @param {{linearDeflection?: number, occurrenceLinearDeflection?: number, shapeLinearDeflection?: number, topologyLinearDeflection?: number, usesPreciseCurveMeshingSettings?: boolean}|null|undefined} settings Meshing settings.
     * @returns {boolean} Whether the settings already represent the precise curve budget.
     */
    static usesPreciseCurveMeshingSettings(settings) {
        if (settings?.usesPreciseCurveMeshingSettings === true) {
            return true
        }

        const linearDeflection = Number(settings?.linearDeflection)
        if (!Number.isFinite(linearDeflection)) {
            return false
        }

        return [settings?.occurrenceLinearDeflection, settings?.shapeLinearDeflection, settings?.topologyLinearDeflection].some(
            (candidate) => EdgeSamplingSettings.#matchesDeflectionBudget(linearDeflection, Number(candidate) * 0.5)
        )
    }

    /**
     * Resolves edge-gate settings for bounding-box-ratio tessellation walks.
     *
     * `averageBoundingBoxSize` is the final dimension after the 3D bounding box expands both limits by its stored
     * gap. Meshing multiplies that final dimension by the configured ratio, so edge-gate
     * consumers must preserve the resolved settings instead of removing any part of the gap again.
     *
     * @param {{linearDeflection: number, minimumCurveLength?: number, averageBoundingBoxSize?: number, boundingBoxGap?: number, linearDeflectionType?: string, linearDeflectionRatio?: number}} settings Meshing settings.
     * @returns {object} Edge settings.
     */
    static resolveEdgeGateBoundingBoxRatioMeshingSettings(settings) {
        return EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
    }

    /**
     * Resolves the meshing settings for the transferred document shape.
     *
     * @param {{linearDeflection: number, minimumCurveLength?: number, averageBoundingBoxSize?: number, maxBoundingBoxSize?: number, boundingBoxGap?: number, shapeBoundingBoxCenter?: number[], shapeLinearDeflection?: number, shapeMinimumCurveLength?: number, shapeAverageBoundingBoxSize?: number, shapeMaxBoundingBoxSize?: number, shapeBoundingBoxGap?: number, computedShapeBoundingBoxCenter?: number[]}} settings Meshing settings.
     * @param {boolean} [budgetOnly=false] Whether only linear deflection and minimum curve length are needed.
     * @returns {{linearDeflection: number, minimumCurveLength?: number}} Effective edge budget, with all other settings retained unless only the budget was requested.
     */
    static resolveTransferredShapeMeshingSettings(settings, budgetOnly = false) {
        const shapeLinearDeflection = Number(settings?.shapeLinearDeflection)
        if (!Number.isFinite(shapeLinearDeflection)) {
            return settings
        }

        const linearDeflection = Math.max(shapeLinearDeflection, 1e-9)
        const minimumCurveLength = EdgeSamplingSettings.#scopeMinimumLength(settings.shapeMinimumCurveLength, shapeLinearDeflection)
        if (budgetOnly) {
            return { linearDeflection, minimumCurveLength }
        }
        const shapeAverageBoundingBoxSize = Number(settings?.shapeAverageBoundingBoxSize)
        const shapeBoundingBoxGap = Number(settings?.shapeBoundingBoxGap)
        return {
            ...settings,
            usesEdgeGateMeshingSettings: true,
            linearDeflection,
            minimumCurveLength,
            averageBoundingBoxSize: Number.isFinite(shapeAverageBoundingBoxSize)
                ? shapeAverageBoundingBoxSize
                : settings.averageBoundingBoxSize,
            maxBoundingBoxSize: Number.isFinite(Number(settings?.shapeMaxBoundingBoxSize))
                ? settings.shapeMaxBoundingBoxSize
                : settings.maxBoundingBoxSize,
            boundingBoxGap: Number.isFinite(shapeBoundingBoxGap) ? shapeBoundingBoxGap : settings.boundingBoxGap,
            shapeBoundingBoxCenter: Array.isArray(settings?.computedShapeBoundingBoxCenter)
                ? settings.computedShapeBoundingBoxCenter
                : settings.shapeBoundingBoxCenter
        }
    }

    /**
     * Expresses an authoritative transferred shape budget in the source geometry's units.
     *
     * A natural extrusion's trim distances remain in working units, so its box need
     * not be a scaled copy of the source-coordinate box. Source-distance predicates
     * must use the actual working budget, just like the transferred curve tessellator.
     * Explicit caller overrides remain authoritative when their source markers differ.
     * @param {object} settings Meshing settings in working and source units.
     * @returns {object} Consistent source-distance and retained working-unit budgets.
     */
    static resolveWorkingBudgetInSourceUnits(settings) {
        const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
        const retainLinear =
            Number.isFinite(settings.workingLinearDeflection) && settings.workingDeflectionSource === settings.linearDeflection
        const retainMinimum =
            Number.isFinite(settings.workingMinimumCurveLength) &&
            settings.workingMinimumCurveLengthSource === settings.minimumCurveLength
        const linearDeflection = retainLinear ? settings.workingLinearDeflection / scale : settings.linearDeflection
        const minimumCurveLength = retainMinimum ? settings.workingMinimumCurveLength / scale : settings.minimumCurveLength
        return {
            ...settings,
            linearDeflection,
            minimumCurveLength,
            workingDeflectionSource: retainLinear ? linearDeflection : settings.workingDeflectionSource,
            workingMinimumCurveLengthSource: retainMinimum ? minimumCurveLength : settings.workingMinimumCurveLengthSource
        }
    }

    /**
     * Resolves the positive source-unit minimum retained for the selected shape or occurrence.
     * @param {number|undefined} value Selected scope's minimum curve length when specified.
     * @param {number} deflection Selected scope's finite linear deflection, before applying its floor.
     * @returns {number} Minimum curve length used for edge discretization.
     */
    static #scopeMinimumLength(value, deflection) {
        const length = Number(value)
        return Math.max(Number.isFinite(length) ? length : deflection * 0.1, 1e-9)
    }

    /**
     * Reports whether two deflection budgets are numerically equivalent.
     *
     * @param {number} linearDeflection Effective linear deflection.
     * @param {number|undefined} candidate Candidate source deflection.
     * @returns {boolean} Whether both values match.
     * @private
     */
    static #matchesDeflectionBudget(linearDeflection, candidate) {
        const candidateDeflection = Number(candidate)
        if (!Number.isFinite(candidateDeflection)) {
            return false
        }

        return Math.abs(linearDeflection - candidateDeflection) <= Math.max(1e-12, Math.abs(candidateDeflection) * 1e-12)
    }
}
