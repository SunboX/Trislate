import { StepPlacements } from './placements.mjs'
import { PlacementFrames, StepValues } from './shared-utils.mjs'
import { Vector3 } from '../../brep/placement/vector3-utils.mjs'
import { SemanticNode } from '../document-model.mjs'
import { LengthUnitUtils } from '../../mesh/settings/length-unit-utils.mjs'
import { cartesianOperatorPlacement } from '../../brep/placement/transforms.mjs'
import { LongLists } from '../../runtime/data-utils.mjs'

/** Resolves STEP length units, angle units, and representation precision. */
export class StepUnits {
    /**
     * Resolves units and precision after shape transfer and annotates the corresponding angle-bearing geometry.
     * @param {import('../../step/types.mjs').StepDocument} stepDocument Linked STEP exchange containing the transferred shape bindings.
     * @param {import('../document-model.mjs').SemanticDocument} document Destination whose units are replaced.
     * @param {string} [linearUnit] Requested working length unit, defaulting to millimetres.
     * @returns {void} Writes the units and updates angle scales on the linked geometry.
     */
    static transfer(stepDocument, document, linearUnit) {
        // Representation unit selection considers transferred representations. Keep all
        // complex records for unit and uncertainty contexts even if they have no shape binding.
        // Leave forward reference resolution to the original, complete entity map.
        const records = []
        stepDocument.entities.forEach((entity) => {
            if (
                entity.shapeBinding ||
                entity.type === 'complex_entity' ||
                entity.parts?.length ||
                entity.name === 'CONICAL_SURFACE' ||
                entity.name === 'TRIMMED_CURVE'
            ) {
                records.push(entity)
            }
        })
        document.units.length = StepUnits.resolveLength(stepDocument, linearUnit, records)
        document.units.angle = StepUnits.resolvePlaneAngle(stepDocument, records)
        StepUnits.applyPlaneAngleToGeometry(stepDocument, document.units.angle, records)
        const precision = StepUnits.resolveLengthPrecision(stepDocument, document.units.length, records)
        if (precision !== null) {
            document.units.length.precision = precision
        }
    }

    /**
     * Resolves the document-wide plane-angle unit as a scale to radians.
     *
     * @param {import('../../step/types.mjs').StepDocument|null} stepDocument Linked STEP document, or null for default radians.
     * @param {import('../types.mjs').EntityRecords} [unitRecords=stepDocument.entities] Bindings and complex records in exchange order.
     * @returns {{name: string, scale: number}} Normalized plane-angle unit.
     */
    static resolvePlaneAngle(stepDocument, unitRecords = stepDocument?.entities) {
        const transferredUnits = new Map()
        unitRecords?.forEach?.((representation) => {
            if (!representation.shapeBinding) {
                return
            }
            const context = representation.linkedArgs?.[2]
            const unitContext = StepValues.getComplexPart(context, 'GLOBAL_UNIT_ASSIGNED_CONTEXT')
            const units = unitContext ? StepValues.resolveValue(unitContext.args?.[0], stepDocument.entities) : null
            if (!Array.isArray(units)) {
                return
            }
            for (const entity of units) {
                const unit = StepUnits.#normalizePlaneAngleEntity(entity, stepDocument.entities)
                if (unit) {
                    transferredUnits.set(`${unit.name}:${unit.scale}`, unit)
                }
            }
        })
        if (transferredUnits.size === 1) {
            return transferredUnits.values().next().value
        }
        const discoveredUnits = new Map()
        unitRecords?.forEach?.((entity) => {
            if (entity?.type !== 'complex_entity') {
                return
            }

            const unitContext = StepValues.getComplexPart(entity, 'GLOBAL_UNIT_ASSIGNED_CONTEXT')
            const units = unitContext ? StepValues.resolveValue(unitContext.args?.[0], stepDocument.entities) : null
            if (!Array.isArray(units)) {
                return
            }

            for (const unitEntity of units) {
                const unit = StepUnits.#normalizePlaneAngleEntity(unitEntity, stepDocument.entities)
                if (unit) {
                    discoveredUnits.set(`${unit.name}:${unit.scale}`, unit)
                }
            }
        })

        return discoveredUnits.size === 1 ? discoveredUnits.values().next().value : { name: 'radian', scale: 1 }
    }

    /**
     * Annotates angle-bearing geometry with its active conversion to radians.
     *
     * Surface descriptions are intentionally independent of the semantic document. Keeping the unit
     * scale on the linked geometry entity lets every topology and meshing path interpret the same STEP
     * value without global state.
     *
     * @param {import('../../step/types.mjs').StepDocument|null} stepDocument Linked STEP document, or null for no geometry.
     * @param {{scale?: number}} planeAngleUnit Resolved document plane-angle unit.
     * @param {import('../types.mjs').EntityRecords} [unitRecords=stepDocument.entities] Angle-bearing and complex records in file order.
     * @returns {void} Writes the scale on cones and trimmed curves when it is positive and finite.
     */
    static applyPlaneAngleToGeometry(stepDocument, planeAngleUnit, unitRecords = stepDocument?.entities) {
        const scale = Number(planeAngleUnit?.scale)
        if (!Number.isFinite(scale) || scale <= 0) {
            return
        }

        unitRecords?.forEach?.((entity) => {
            if (entity?.name === 'CONICAL_SURFACE' || entity?.name === 'TRIMMED_CURVE') {
                entity.planeAngleUnitScale = scale
            }
            const parts = entity?.parts
            if (parts?.length) {
                for (const part of parts) {
                    if (part?.name === 'CONICAL_SURFACE') {
                        part.planeAngleUnitScale = scale
                    }
                }
            }
        })
    }

    /**
     * Returns the angle scale for one representation. An assigned unit context starts in degrees.
     * An unassigned context starts in radians. The last explicit plane-angle unit takes precedence.
     * @param {object} representation Transferred STEP representation.
     * @param {Map<number, object>} entities Linked entities of this exchange.
     * @returns {number} Radians per declared angle.
     */
    static resolveRepresentationPlaneAngleScale(representation, entities) {
        const context = representation?.linkedArgs?.[2]
        const unitContext = StepValues.getComplexPart(context, 'GLOBAL_UNIT_ASSIGNED_CONTEXT')
        if (!unitContext || !StepValues.getComplexPart(context, 'GEOMETRIC_REPRESENTATION_CONTEXT')) {
            return 1
        }
        const units = StepValues.resolveValue(unitContext.args?.[0], entities)
        let scale = Math.PI / 180
        if (Array.isArray(units)) {
            for (const entity of units) {
                const unit = StepUnits.#normalizePlaneAngleEntity(entity, entities)
                if (unit) {
                    scale = unit.scale
                }
            }
        }
        return scale
    }

    /**
     * Selects the transferred representations' length unit, falling back to declared contexts when they disagree.
     * @param {import('../../step/types.mjs').StepDocument} stepDocument Linked STEP document with transferred shape bindings.
     * @param {string} [targetUnitName='millimeter'] Requested assembly document unit.
     * @param {import('../types.mjs').EntityRecords} [unitRecords=stepDocument.entities] Bindings and complex records in exchange order.
     * @returns {{name: string, scale: number, unitConversionFactor?: number, metreScale?: number}} Length unit and millimetres per unit.
     */
    static resolveLength(stepDocument, targetUnitName = 'millimeter', unitRecords = stepDocument.entities) {
        const transferredUnits = new Map()
        let transfersShapes = false
        unitRecords.forEach((entity) => {
            if (!entity.shapeBinding) {
                return
            }
            transfersShapes = true
            // Only transferred representations participate in unit selection. Ignore unreferenced contexts.
            const unit = StepUnits.resolveRepresentationLength(entity, stepDocument.entities)
            if (unit) {
                transferredUnits.set(StepUnits.#lengthKey(unit), unit)
            }
        })
        if (transferredUnits.size === 1) {
            return transferredUnits.values().next().value
        }
        if (transfersShapes && transferredUnits.size === 0) {
            // Without a length declaration, coordinates already use the requested document unit.
            const scale = LengthUnitUtils.scaleInMillimeters(targetUnitName)
            return { name: targetUnitName, scale, unitConversionFactor: scale }
        }
        const discoveredUnits = new Map()

        unitRecords.forEach((entity) => {
            if (entity.type !== 'complex_entity') {
                return
            }

            const unitContext = StepValues.getComplexPart(entity, 'GLOBAL_UNIT_ASSIGNED_CONTEXT')
            if (!unitContext) {
                return
            }

            const units = StepValues.resolveValue(unitContext.args?.[0], stepDocument.entities)
            if (!Array.isArray(units)) {
                return
            }

            for (const unitEntity of units) {
                const lengthUnit = StepUnits.normalizeLengthEntity(unitEntity, stepDocument.entities)
                if (lengthUnit) {
                    discoveredUnits.set(StepUnits.#lengthKey(lengthUnit), lengthUnit)
                }
            }
        })

        if (discoveredUnits.size === 1) {
            return discoveredUnits.values().next().value
        }

        if (discoveredUnits.size > 1) {
            // Preserve the public default when the file mixes incompatible representation units.
            return {
                name: 'millimeter',
                scale: 1,
                unitConversionFactor: 1
            }
        }

        return {
            name: 'millimeter',
            scale: 1,
            unitConversionFactor: 1
        }
    }

    /**
     * Resolves the document-wide STEP model uncertainty in the selected document length unit.
     *
     * GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT supplies the tolerance used to project pcurves during topology repair.
     * Use a shared model tolerance only when all representation contexts agree.
     *
     * @param {import('../../step/types.mjs').StepDocument|null} stepDocument Linked STEP document, or null when absent.
     * @param {{name: string, scale: number}|null} documentLengthUnit Target document unit.
     * @param {import('../types.mjs').EntityRecords} [unitRecords=stepDocument.entities] Complex records in original exchange order.
     * @returns {number|null} Positive model precision in document units, or `null` when absent.
     */
    static resolveLengthPrecision(stepDocument, documentLengthUnit, unitRecords = stepDocument?.entities) {
        const precisions = []
        const entities = stepDocument?.entities
        if (!entities) {
            return null
        }

        unitRecords.forEach((entity) => {
            if (entity.type !== 'complex_entity') {
                return
            }

            const uncertaintyContext = StepValues.getComplexPart(entity, 'GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT')
            if (!uncertaintyContext) {
                return
            }

            const uncertainties = StepValues.resolveValue(uncertaintyContext.linkedArgs?.[0] ?? uncertaintyContext.args?.[0], entities)
            if (!Array.isArray(uncertainties)) {
                return
            }

            for (const uncertainty of uncertainties) {
                const precision = StepUnits.#resolveUncertaintyMeasureLength(uncertainty, entities, documentLengthUnit)
                if (Number.isFinite(precision) && precision > 0) {
                    precisions.push(precision)
                }
            }
        })

        if (precisions.length === 0) {
            return null
        }

        return precisions.reduce((finest, precision) => Math.min(finest, precision))
    }

    /**
     * Resolves the uncertainty in a representation's active unit context.
     * Other representations' uncertainties do not participate in this transfer precision.
     * @param {object} representation Linked representation entity.
     * @param {Map<number, object>} entities Linked STEP entities.
     * @param {object} documentLengthUnit Source coordinate unit.
     * @returns {number|null} Declared precision in source coordinates, or null for the default.
     */
    static resolveRepresentationLengthPrecision(representation, entities, documentLengthUnit) {
        const context = StepValues.resolveValue(representation?.linkedArgs?.[2] ?? representation?.args?.[2], entities)
        const uncertaintyContext = StepValues.getComplexPart(context, 'GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT')
        const uncertainties = StepValues.resolveValue(uncertaintyContext?.linkedArgs?.[0] ?? uncertaintyContext?.args?.[0], entities)
        const precisions = (Array.isArray(uncertainties) ? uncertainties : [])
            .map((uncertainty) => StepUnits.#resolveUncertaintyMeasureLength(uncertainty, entities, documentLengthUnit))
            .filter((precision) => Number.isFinite(precision) && precision > 0)
        return precisions.length ? LongLists.minimum(precisions) : null
    }

    /**
     * Builds a stable map key for one normalized length unit.
     *
     * @param {{name: string, scale: number}} lengthUnit Normalized length unit.
     * @returns {string} Stable lookup key.
     * @private
     */
    static #lengthKey(lengthUnit) {
        return `${lengthUnit.name}:${lengthUnit.scale}`
    }

    /**
     * Computes a multiplicative conversion factor between two length units.
     *
     * @param {{scale: number}|null} sourceLengthUnit Source unit.
     * @param {{scale: number}|null} targetLengthUnit Target unit.
     * @returns {number} Conversion factor.
     * @internal
     */
    static convertLengthFactor(sourceLengthUnit, targetLengthUnit) {
        const sourceScale = sourceLengthUnit?.scale ?? 1
        const targetScale = targetLengthUnit?.scale ?? 1
        if (targetScale === 0) {
            return 1
        }
        return sourceScale / targetScale
    }

    /**
     * Normalizes a STEP unit entity into the importer's `{ name, scale }` representation.
     *
     * @param {*} entity STEP unit entity or entity reference.
     * @param {Map<number, object>} entities Linked entity map.
     * @returns {{name: string, scale: number}|null} Normalized length unit.
     * @internal
     */
    static normalizeLengthEntity(entity, entities) {
        if (!entity || typeof entity !== 'object') {
            return null
        }

        if (entity.type === 'entity_ref') {
            return StepUnits.normalizeLengthEntity(entities?.get(entity.id), entities)
        }

        if (entity.type === 'complex_entity') {
            const hasLengthUnit = StepValues.getComplexPart(entity, 'LENGTH_UNIT') !== null
            const conversion = StepValues.getComplexPart(entity, 'CONVERSION_BASED_UNIT')
            if (hasLengthUnit && conversion) {
                const label = StepValues.tokenToName(StepValues.resolveValue(conversion.args?.[0], entities))
                const measure = StepValues.resolveValue(conversion.args?.[1], entities)
                const scale = StepUnits.resolveMeasureScale(measure, entities)
                return {
                    name: StepValues.lengthUnitNameFromLabel(label),
                    scale,
                    unitConversionFactor: StepUnits.#resolveOrderedMeasureScale(measure, entities, scale)
                }
            }

            const siUnit = StepValues.getComplexPart(entity, 'SI_UNIT')
            if (hasLengthUnit && siUnit) {
                return StepUnits.#resolveSiLength(StepValues.resolveValue(siUnit.args?.[0], entities), StepValues.resolveValue(siUnit.args?.[1], entities))
            }

            for (const part of entity.parts ?? []) {
                const nested = StepUnits.#normalizeLengthValues(part.args ?? [], entities)
                if (nested) {
                    return nested
                }
            }
            return null
        }

        if (entity.name === 'CONVERSION_BASED_UNIT') {
            const label = StepValues.tokenToName(StepValues.resolveValue(entity.linkedArgs?.[0] ?? entity.args?.[0], entities))
            const measure = StepValues.resolveValue(entity.linkedArgs?.[1] ?? entity.args?.[1], entities)
            const scale = StepUnits.resolveMeasureScale(measure, entities)
            return {
                name: StepValues.lengthUnitNameFromLabel(label),
                scale,
                unitConversionFactor: StepUnits.#resolveOrderedMeasureScale(measure, entities, scale)
            }
        }

        if (entity.name === 'SI_UNIT') {
            return StepUnits.#resolveSiLength(
                StepValues.resolveValue(entity.linkedArgs?.[0] ?? entity.args?.[0], entities),
                StepValues.resolveValue(entity.linkedArgs?.[1] ?? entity.args?.[1], entities)
            )
        }

        for (const arg of entity.linkedArgs ?? []) {
            const nested = StepUnits.normalizeLengthEntity(StepValues.resolveValue(arg, entities), entities)
            if (nested) {
                return nested
            }
        }

        return null
    }

    /**
     * Searches a list of values for the first resolvable length unit entity.
     *
     * @param {Array<*>} values Values to inspect.
     * @param {Map<number, object>} entities Linked entity map.
     * @returns {{name: string, scale: number}|null} Normalized length unit.
     * @private
     */
    static #normalizeLengthValues(values, entities) {
        for (const value of values) {
            const nested = StepUnits.normalizeLengthEntity(StepValues.resolveValue(value, entities), entities)
            if (nested) {
                return nested
            }
        }
        return null
    }

    /**
     * Resolves the length unit attached to a representation context.
     *
     * @param {object|null} representation STEP representation entity.
     * @param {Map<number, object>} entities Linked entity map.
     * @returns {{name: string, scale: number}|null} Representation length unit.
     * @internal
     */
    static resolveRepresentationLength(representation, entities) {
        if (!representation || typeof representation !== 'object') {
            return null
        }

        const context = StepValues.resolveValue(representation.linkedArgs?.[2] ?? representation.args?.[2], entities)
        return StepUnits.#resolveContextLength(context, entities)
    }

    /**
     * Resolves the length unit from a representation context entity.
     *
     * @param {*} context Representation context or entity reference.
     * @param {Map<number, object>} entities Linked entity map.
     * @returns {{name: string, scale: number}|null} Representation length unit.
     * @private
     */
    static #resolveContextLength(context, entities) {
        if (!context || typeof context !== 'object') {
            return null
        }

        if (context.type === 'entity_ref') {
            return StepUnits.#resolveContextLength(entities?.get(context.id), entities)
        }

        if (context.type === 'complex_entity') {
            const unitContext = StepValues.getComplexPart(context, 'GLOBAL_UNIT_ASSIGNED_CONTEXT')
            if (unitContext) {
                const units = StepValues.resolveValue(unitContext.args?.[0], entities)
                if (Array.isArray(units)) {
                    // Each length declaration replaces the previous factor. The last one takes precedence.
                    for (let index = units.length - 1; index >= 0; index -= 1) {
                        const lengthUnit = StepUnits.normalizeLengthEntity(units[index], entities)
                        if (lengthUnit) {
                            return lengthUnit
                        }
                    }
                }
            }
        }

        return StepUnits.#normalizeLengthValues(context.linkedArgs ?? context.args ?? [], entities)
    }

    /**
     * Converts an SI unit token pair into a normalized length unit.
     *
     * @param {*} prefixToken SI prefix token.
     * @param {*} unitToken Base unit token.
     * @returns {{name: string, scale: number}|null} Normalized length unit.
     * @private
     */
    static #resolveSiLength(prefixToken, unitToken) {
        const prefix = StepValues.tokenToName(prefixToken)
        const unit = StepValues.tokenToName(unitToken)
        if (unit !== 'metre' && unit !== 'meter') {
            return null
        }

        switch (prefix) {
            case 'milli':
                return {
                    name: 'millimeter',
                    scale: 1,
                    unitConversionFactor: 0.001 * 1000,
                    metreScale: 0.001
                }
            case 'centi':
                return {
                    name: 'centimeter',
                    scale: 10,
                    unitConversionFactor: 0.01 * 1000,
                    metreScale: 0.01
                }
            case '':
                return {
                    name: 'meter',
                    scale: 1000,
                    unitConversionFactor: 1000,
                    metreScale: 1
                }
            default:
                const prefixScale = StepUnits.#resolveSiPrefixScale(prefix)
                return {
                    name: 'meter',
                    scale: prefixScale * 1000,
                    unitConversionFactor: prefixScale * 1000,
                    metreScale: prefixScale
                }
        }
    }

    /**
     * Resolves the numeric scale encoded by a STEP measure-with-unit structure.
     *
     * @param {*} entity Measure entity, typed value, or scalar.
     * @param {Map<number, object>} entities Linked entity map.
     * @returns {number} Measure scale.
     * @internal
     */
    static resolveMeasureScale(entity, entities) {
        if (typeof entity === 'number') {
            return entity
        }

        if (!entity || typeof entity !== 'object') {
            return 1
        }

        if (entity.type === 'typed_value') {
            return StepUnits.resolveMeasureScale(StepValues.resolveValue(entity.linkedArgs?.[0] ?? entity.args?.[0], entities), entities)
        }

        if (entity.name === 'LENGTH_MEASURE_WITH_UNIT') {
            const measureValue = StepUnits.resolveMeasureScale(StepValues.resolveValue(entity.linkedArgs?.[0] ?? entity.args?.[0], entities), entities)
            const baseUnit = StepUnits.normalizeLengthEntity(StepValues.resolveValue(entity.linkedArgs?.[1] ?? entity.args?.[1], entities), entities)
            return measureValue * (baseUnit?.scale ?? 1)
        }

        if (typeof entity.linkedArgs?.[0] === 'number') {
            return entity.linkedArgs[0]
        }

        if (typeof entity.args?.[0] === 'number') {
            return entity.args[0]
        }

        if (entity.type === 'complex_entity') {
            for (const part of entity.parts ?? []) {
                const scale = StepUnits.#resolveMeasureScaleFromValues(part.linkedArgs ?? part.args ?? [], entities)
                if (typeof scale === 'number') {
                    return scale
                }
            }
        }

        const linkedScale = StepUnits.#resolveMeasureScaleFromValues(entity.linkedArgs ?? [], entities)
        if (typeof linkedScale === 'number') {
            return linkedScale
        }

        return 1
    }

    /**
     * Resolves the first numeric measure scale found in a value list.
     *
     * @param {Array<*>} values Values to inspect.
     * @param {Map<number, object>} entities Linked entity map.
     * @returns {number} Measure scale.
     * @private
     */
    static #resolveMeasureScaleFromValues(values, entities) {
        for (const value of values) {
            if (typeof value === 'number') {
                return value
            }
            if (value && typeof value === 'object') {
                const scale = StepUnits.resolveMeasureScale(value, entities)
                if (typeof scale === 'number') {
                    return scale
                }
            }
        }
        return 1
    }

    /**
     * Normalizes one STEP plane-angle unit entity.
     *
     * @param {*} entity Unit entity or reference.
     * @param {Map<number, object>} entities Linked entity map.
     * @returns {{name: string, scale: number}|null} Unit scale to radians, or `null`.
     * @private
     */
    static #normalizePlaneAngleEntity(entity, entities) {
        const resolved = StepValues.resolveValue(entity, entities)
        if (!resolved || typeof resolved !== 'object') {
            return null
        }

        if (resolved.type === 'complex_entity') {
            const hasPlaneAngleUnit = StepValues.getComplexPart(resolved, 'PLANE_ANGLE_UNIT') !== null
            const conversion = StepValues.getComplexPart(resolved, 'CONVERSION_BASED_UNIT')
            if (hasPlaneAngleUnit && conversion) {
                const name = StepValues.tokenToName(StepValues.resolveValue(conversion.args?.[0], entities)) || 'radian'
                const measure = StepValues.resolveValue(conversion.args?.[1], entities)
                const base = StepValues.resolveValue(measure?.linkedArgs?.[1], entities)
                const baseSi = StepValues.getComplexPart(base, 'SI_UNIT') ?? (base?.name === 'SI_UNIT' ? base : null)
                const scale = StepUnits.#resolveSiPrefixScale(StepValues.tokenToName(baseSi?.args?.[0])) * StepUnits.resolveMeasureScale(measure, entities)
                return Number.isFinite(scale) && scale > 0 ? { name: name.toLowerCase(), scale } : null
            }

            const siUnit = StepValues.getComplexPart(resolved, 'SI_UNIT')
            if (hasPlaneAngleUnit && siUnit) {
                const name = StepValues.tokenToName(StepValues.resolveValue(siUnit.args?.[1], entities)) || 'radian'
                return { name: name.toLowerCase(), scale: StepUnits.#resolveSiPrefixScale(StepValues.tokenToName(siUnit.args?.[0])) }
            }
        }

        return null
    }

    /**
     * Converts one STEP `UNCERTAINTY_MEASURE_WITH_UNIT` value into document coordinates.
     *
     * @param {*} uncertainty STEP uncertainty entity or reference.
     * @param {Map<number, object>} entities Linked entity map.
     * @param {{name: string, scale: number}|null} documentLengthUnit Target document unit.
     * @returns {number|null} Positive precision in document units, or `null` when not resolvable.
     * @private
     */
    static #resolveUncertaintyMeasureLength(uncertainty, entities, documentLengthUnit) {
        const entity = StepValues.resolveValue(uncertainty, entities)
        if (!entity || typeof entity !== 'object' || entity.name !== 'UNCERTAINTY_MEASURE_WITH_UNIT') {
            return null
        }

        const measureValue = StepUnits.#resolveLengthMeasureValue(StepValues.resolveValue(entity.linkedArgs?.[0] ?? entity.args?.[0], entities), entities)
        const sourceUnit = StepUnits.normalizeLengthEntity(StepValues.resolveValue(entity.linkedArgs?.[1] ?? entity.args?.[1], entities), entities)
        if (!Number.isFinite(measureValue) || measureValue <= 0 || !sourceUnit) {
            return null
        }

        return measureValue * StepUnits.convertLengthFactor(sourceUnit, documentLengthUnit)
    }

    /**
     * Applies the floating-point unit factor retained by the STEP transfer.
     *
     * Apply the SI prefix before converting metres to millimetres. Equivalent inch declarations
     * such as `2.54 CENTI_METRE` and `25.4 MILLI_METRE` can differ by one ULP after conversion.
     *
     * @param {*} entity Measure-with-unit entity, typed value, or scalar.
     * @param {Map<number, object>} entities Linked entity map.
     * @param {number} fallbackScale Nominal millimetre scale.
     * @returns {number} Transferred-coordinate scale.
     * @private
     */
    static #resolveOrderedMeasureScale(entity, entities, fallbackScale) {
        if (!entity || typeof entity !== 'object') {
            return fallbackScale
        }

        if (entity.type === 'typed_value') {
            return StepUnits.#resolveOrderedMeasureScale(StepValues.resolveValue(entity.linkedArgs?.[0] ?? entity.args?.[0], entities), entities, fallbackScale)
        }

        if (entity.name === 'LENGTH_MEASURE_WITH_UNIT') {
            const measureValue = StepUnits.resolveMeasureScale(StepValues.resolveValue(entity.linkedArgs?.[0] ?? entity.args?.[0], entities), entities)
            const baseUnit = StepUnits.normalizeLengthEntity(StepValues.resolveValue(entity.linkedArgs?.[1] ?? entity.args?.[1], entities), entities)
            const metreScale = Number(baseUnit?.metreScale)
            if (Number.isFinite(measureValue) && Number.isFinite(metreScale)) {
                return (metreScale * measureValue) * 1000
            }
        }

        return fallbackScale
    }

    /**
     * Resolves the numeric scalar inside a STEP length measure value.
     *
     * @param {*} value STEP scalar or typed length measure.
     * @param {Map<number, object>} entities Linked entity map.
     * @returns {number} Numeric length measure, or `NaN` when absent.
     * @private
     */
    static #resolveLengthMeasureValue(value, entities) {
        if (typeof value === 'number') {
            return value
        }

        const resolved = StepValues.resolveValue(value, entities)
        if (typeof resolved === 'number') {
            return resolved
        }

        if (!resolved || typeof resolved !== 'object') {
            return Number.NaN
        }

        if (resolved.type === 'typed_value') {
            return StepUnits.#resolveLengthMeasureValue(StepValues.resolveValue(resolved.linkedArgs?.[0] ?? resolved.args?.[0], entities), entities)
        }

        return StepUnits.resolveMeasureScale(resolved, entities)
    }

    /**
     * Resolves one SI prefix to its metre multiplier.
     *
     * @param {string} prefix Normalized STEP SI prefix token.
     * @returns {number} Prefix multiplier.
     * @private
     */
    static #resolveSiPrefixScale(prefix) {
        switch (prefix) {
            case 'exa':
                return 1e18
            case 'peta':
                return 1e15
            case 'tera':
                return 1e12
            case 'giga':
                return 1e9
            case 'mega':
                return 1e6
            case 'kilo':
                return 1e3
            case 'hecto':
                return 1e2
            case 'deca':
                return 1e1
            case 'deci':
                return 1e-1
            case 'centi':
                return 1e-2
            case 'milli':
                return 1e-3
            case 'micro':
                return 1e-6
            case 'nano':
                return 1e-9
            case 'pico':
                return 1e-12
            case 'femto':
                return 1e-15
            case 'atto':
                return 1e-18
            default:
                return 1
        }
    }
}

/** Indexes the semantic hierarchy and normalizes occurrence placements to document units. */
export class SemanticPlacement {
    /**
     * Populates the node lookup table on the semantic document.
     *
     * @param {Map<number, SemanticNode>} nodes Target node map.
     * @param {SemanticNode[]} roots Root nodes.
     * @internal
     * @returns {void}
     */
    static indexNodes(nodes, roots) {
        const visited = new Set()
        for (const root of roots ?? []) {
            SemanticPlacement.#indexNode(nodes, root, visited)
        }
    }

    /**
     * Recursively adds a node and its reachable references to the node index.
     *
     * @param {Map<number, SemanticNode>} nodes Target node map.
     * @param {SemanticNode|null} node Node to index.
     * @param {Set<object>} visited Cycle guard.
     * @private
     * @returns {void}
     */
    static #indexNode(nodes, node, visited) {
        if (!node || typeof node !== 'object' || visited.has(node)) {
            return
        }

        visited.add(node)
        if (node.id !== undefined && node.id !== null) {
            nodes.set(node.id, node)
        }

        if (node.reference) {
            SemanticPlacement.#indexNode(nodes, node.reference, visited)
        }

        for (const child of node.children ?? []) {
            SemanticPlacement.#indexNode(nodes, child, visited)
        }
    }

    /**
     * Normalizes every placement transform into the document length unit.
     *
     * @param {object} document Semantic document.
     * @internal
     * @returns {void}
     */
    static normalizeDocumentPlacements(document) {
        const visited = new Set()
        for (const root of document.roots ?? []) {
            SemanticPlacement.#normalizeNodePlacement(root, document.units.length, visited)
        }
    }

    /**
     * Recursively normalizes node placements and referenced child nodes.
     *
     * @param {SemanticNode|null} node Semantic node.
     * @param {{name: string, scale: number}} documentLengthUnit Target document unit.
     * @param {Set<object>} visited Cycle guard.
     * @private
     * @returns {void}
     */
    static #normalizeNodePlacement(node, documentLengthUnit, visited) {
        if (!node || typeof node !== 'object' || visited.has(node)) {
            return
        }

        visited.add(node)
        if (node.placement?.transform) {
            node.placement.transform = SemanticPlacement.#normalizeTransform(node.placement.transform, documentLengthUnit)
        }

        if (node.reference) {
            SemanticPlacement.#normalizeNodePlacement(node.reference, documentLengthUnit, visited)
        }

        for (const child of node.children ?? []) {
            SemanticPlacement.#normalizeNodePlacement(child, documentLengthUnit, visited)
        }
    }

    /**
     * Recomputes a transform after converting its source and target placements into the same unit system.
     *
     * @param {object} transform Placement transform.
     * @param {{name: string, scale: number}} documentLengthUnit Target document unit.
     * @returns {object} Normalized transform.
     * @private
     */
    static #normalizeTransform(transform, documentLengthUnit) {
        if (transform.cartesianOperator) {
            const factor = StepUnits.convertLengthFactor(transform.targetLengthUnit, documentLengthUnit)
            const operator = { ...transform.cartesianOperator, origin: Vector3.scale(transform.cartesianOperator.origin, factor) }
            return { ...transform, cartesianOperator: operator, matrix: cartesianOperatorPlacement(operator, 1).matrix }
        }
        const sourcePlacement = SemanticPlacement.#scaleAxisPlacement(transform.sourcePlacement, transform.sourceLengthUnit, documentLengthUnit)
        const targetPlacement = SemanticPlacement.#scaleAxisPlacement(
            transform.targetPlacement,
            transform.targetLengthUnit ?? transform.sourceLengthUnit,
            documentLengthUnit
        )
        const delta =
            transform.compositionDirection === 'target_to_source'
                ? PlacementFrames.composePlacementTransform(targetPlacement, sourcePlacement)
                : PlacementFrames.composePlacementTransform(sourcePlacement, targetPlacement)

        return {
            ...transform,
            sourcePlacement,
            targetPlacement,
            translation: delta.translation,
            rotation: delta.rotation,
            matrix: delta.matrix
        }
    }

    /**
     * Scales a placement origin into a target unit system while preserving orientation.
     *
     * @param {object|null} placement Placement frame.
     * @param {{scale: number}|null} sourceLengthUnit Source unit.
     * @param {{scale: number}|null} targetLengthUnit Target unit.
     * @returns {object|null} Scaled placement.
     * @private
     */
    static #scaleAxisPlacement(placement, sourceLengthUnit, targetLengthUnit) {
        if (!placement) {
            return placement
        }

        const factor = StepUnits.convertLengthFactor(sourceLengthUnit, targetLengthUnit)
        const origin = Vector3.scale(placement.origin ?? [0, 0, 0], factor)
        const rotation = (placement.rotation ?? StepPlacements.identityPlacementTransform().rotation).map((row) => row.slice())

        return {
            ...placement,
            origin,
            xAxis: (placement.xAxis ?? [1, 0, 0]).slice(),
            yAxis: (placement.yAxis ?? [0, 1, 0]).slice(),
            zAxis: (placement.zAxis ?? [0, 0, 1]).slice(),
            rotation,
            matrix: PlacementFrames.matrix4FromFrame(origin, rotation)
        }
    }
}
