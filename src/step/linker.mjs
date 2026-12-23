import { StepValueKinds } from './parser.mjs'
import { expandOrientedFaceOccurrences } from '../brep/topology/faces/polygon-interference.mjs'
import { NumberRows } from '../runtime/data-utils.mjs'

/** @import { ResolveEntity, StepDiagnostic, StepDocument, StepEntity } from './types.mjs' */

/** Supplies the existing linked argument object as the receiver for a private field. */
class ArgumentStorage {
    /**
     * Adopts the original linked list, retaining its Array prototype and identity.
     * @param {object} args Storage whose ownership is being registered.
     */
    constructor(args) {
        return args
    }
}

/** Marks the storage itself without adding an own property visible to reflection or serialization. */
class LinkedArguments extends ArgumentStorage {
    #linked

    /**
     * Checks the private field on the actual receiver. Copies, including structured clones, start unmarked.
     * @param {object} args Candidate linked argument storage.
     * @returns {boolean} Whether the linker retained this exact object.
     */
    static owns(args) {
        return #linked in args
    }
}

// Existing direct callers can also use non-object weak keys supported by their runtime.
const otherWeakKeys = new WeakSet()

/**
 * Records the ownership of a resolved argument list, retaining its original identity.
 * Each record can carry its own private marker after STEP record numbering.
 * This avoids a global weak-table insertion per record in a large exchange.
 * @template T
 * @param {T} args Linked argument storage or another valid weak key.
 * @returns {T} The same storage, marked as linker-owned.
 * @throws {TypeError} If the supplied value cannot be a weak key.
 */
export function retainLinkedStepArguments(args) {
    if (args === null || typeof args !== 'object') {
        otherWeakKeys.add(args)
        return args
    }
    if (!LinkedArguments.owns(args)) {
        new LinkedArguments(args)
    }
    return args
}

/**
 * Identifies linker-owned arguments, including those shared with shallow topology and transfer wrappers.
 * @param {unknown} args Candidate argument storage.
 * @returns {boolean} Whether the linker registered the supplied identity.
 */
export function hasLinkedStepArguments(args) {
    if (args === null || typeof args !== 'object') {
        return otherWeakKeys.has(args)
    }
    return LinkedArguments.owns(args)
}

/** Resolves STEP entity references and retains argument provenance. */
export class StepEntityLinker {
    /**
     * Replaces raw STEP entity references with linked entity objects.
     *
     * @param {StepDocument} document Parsed exchange whose records remain caller-owned.
     * @param {{recover?: boolean}} [options={}] Preserve independent entities when references are missing.
     * @returns {StepDocument} Exchange with copied records, resolved arguments, and unique linked identities.
     * @throws {SyntaxError} If a reference is unresolved and recovery is disabled.
     */
    static link(document, options = {}) {
        const linkedEntities = new Map()
        const diagnostics = [...(document.diagnostics ?? [])]
        const collisions = new Map()
        let lastSourceLabel = null
        let nextIdentity

        /**
         * Adds a copy of a parsed record to the linked index before any references are resolved.
         *
         * @param {StepEntity} entity Record with its original source label.
         * @returns {StepEntity} Copied record, using a synthetic ID above the largest source label for a duplicate.
         */
        function allocateRecord(entity) {
            let id = entity.id
            const linked = { ...entity }
            if (linkedEntities.has(id)) {
                if (lastSourceLabel === null) {
                    lastSourceLabel = 0
                    for (const sourceId of document.entities.keys()) {
                        lastSourceLabel = Math.max(lastSourceLabel, sourceId)
                    }
                    nextIdentity = lastSourceLabel
                }
                if (!collisions.has(id)) {
                    collisions.set(id, [])
                }
                linked.sourceId = id
                id = ++nextIdentity
                linked.id = id
            }
            linkedEntities.set(id, linked)
            return linked
        }

        const sections = document.sections.map((section) => ({
            ...section,
            entries: section.name === 'DATA' ? section.entries.map(allocateRecord) : section.entries.slice()
        }))
        if (!linkedEntities.size) {
            for (const record of document.entities.values()) {
                allocateRecord(record)
            }
        }

        // STEP record numbering resolves unique labels directly. Only
        // colliding labels need a record-position index for the backward/forward search.
        if (collisions.size) {
            let ordinal = 0
            for (const linked of linkedEntities.values()) {
                const sourceId = linked.id > lastSourceLabel ? linked.sourceId : linked.id
                collisions.get(sourceId)?.push({ ordinal, linked })
                ordinal++
            }
        }
        let ordinal = 0
        /**
         * Resolves a source label relative to the referencing record when definitions collide.
         *
         * @param {number} id Label from a STEP reference token.
         * @returns {StepEntity|undefined} Definition visible at the current record ordinal, if any.
         */
        function resolveCollision(id) {
            const definitions = collisions.get(id)
            if (definitions) {
                return StepEntityLinker.#resolveReference(definitions, ordinal)
            }
            return id <= lastSourceLabel ? linkedEntities.get(id) : undefined
        }
        const resolve = collisions.size ? resolveCollision : (id) => linkedEntities.get(id)
        for (const entity of linkedEntities.values()) {
            const argumentsView = StepEntityLinker.#linkArguments(
                entity.rawArgs,
                resolve,
                options,
                diagnostics,
                document.argumentLists,
                false
            )
            entity.linkedArgs = retainLinkedStepArguments(argumentsView)
            ordinal++
        }

        const linkedDocument = {
            ...document,
            entities: linkedEntities,
            sections,
            ...(diagnostics.length > 0 ? { diagnostics } : {})
        }
        expandOrientedFaceOccurrences(linkedDocument)
        return linkedDocument
    }

    /**
     * Resolves a document created privately by the public STEP reader. Direct `linkStepEntities`
     * callers retain ownership of their unmodified parsed records.
     * @param {StepDocument} document Freshly parsed exchange owned by this import.
     * @param {{recover?: boolean}} options Whether to preserve independent entities after unresolved references.
     * @param {boolean} [parserOwned=false] True only for fresh parser output never exposed to a caller.
     * @returns {StepDocument} Linked exchange. With unique labels, this is the supplied document updated in place.
     * @throws {SyntaxError} If a reference is unresolved and recovery is disabled.
     */
    static linkForRead(document, options, parserOwned = false) {
        let count = 0
        for (let index = 0; index < document.sections.length; index++) {
            const section = document.sections[index]
            if (section.name === 'DATA') {
                count += section.entries.length
            }
        }
        // Entity numbering handles duplicate source labels by record order. The
        // independent linker already retains the identities of those occurrences.
        if (count === 0 || count !== document.entities.size) {
            return StepEntityLinker.link(document, options)
        }
        const diagnostics = document.diagnostics ?? []
        // Recovery can replace individual rows or retain alternative integer spellings.
        // All such lists, and all caller-owned lists, take the ordinary recursive path.
        const privateRecords = parserOwned && !document.argumentLists
        const entities = document.entities
        /** @type {ResolveEntity} */
        const resolve = privateRecords ? StepEntityLinker.#resolver(entities) : (id) => document.entities.get(id)
        let expandFaces = !parserOwned
        // Linking replaces argument lists only, never map entries. Map#forEach keeps record order
        // without allocating an iterator result per entity.
        entities.forEach((entity) => {
            const linked = privateRecords
                ? StepEntityLinker.#linkRecord(entity.rawArgs, resolve, options, diagnostics)
                : StepEntityLinker.#linkArguments(entity.rawArgs, resolve, options, diagnostics, document.argumentLists, false)
            entity.linkedArgs = retainLinkedStepArguments(linked)
            if (!expandFaces && entity.name === 'ORIENTED_FACE') {
                expandFaces = true
            }
        })
        if (diagnostics.length) {
            document.diagnostics = diagnostics
        }
        // All forward references must resolve before expansion. Skip the second scan for
        // exchanges with no such occurrences, retaining full traversal for caller-owned records.
        if (expandFaces) {
            expandOrientedFaceOccurrences(document)
        }
        return document
    }

    /**
     * Builds a direct lookup for unique STEP record labels.
     * @param {Map<number, StepEntity>} entities Parser-owned records indexed by numeric STEP label.
     * @returns {ResolveEntity} Lookup scoped to this linking pass.
     */
    static #resolver(entities) {
        // Round the record count up to a power of two for masked indexing. Storage stays
        // below two slots per record even for widely spaced source labels. Compare the full
        // label on every hit and use the original map on collisions or missing references.
        const size = 2 ** Math.ceil(Math.log2(entities.size))
        const mask = size - 1
        /** @type {(StepEntity|undefined)[]} */
        const direct = new Array(size).fill(undefined)
        entities.forEach((entity, id) => {
            direct[id & mask] = entity
        })
        return (id) => {
            const entity = direct[id & mask]
            return entity?.id === id ? entity : entities.get(id)
        }
    }

    /**
     * Links a fresh DATA record before it is exposed to downstream consumers.
     * @param {unknown[]} values Parser-owned argument list with no recovered alternatives.
     * @param {ResolveEntity} resolve Lookup of unique labels across all DATA sections.
     * @param {{recover?: boolean}} options Whether unresolved references become null.
     * @param {StepDiagnostic[]} diagnostics Receives missing-reference reports in parameter order.
     * @returns {unknown[]} Independent argument list, with referenced records shared by identity.
     * @throws {SyntaxError} If a reference is unresolved and recovery is disabled.
     */
    static #linkRecord(values, resolve, options, diagnostics) {
        // The entity's own arguments mix scalars, references and sublists. Avoid
        // classifying the whole record as a coordinate row before inspecting its parameters.
        const linked = values.slice()
        for (let index = 0; index < linked.length; index++) {
            const value = linked[index]
            if (!value || typeof value !== 'object') {
                continue
            }
            if (Array.isArray(value) && NumberRows.isRow(value)) {
                linked[index] = value.slice()
                continue
            }
            if (value.type === 'entity_ref') {
                const target = resolve(value.id)
                if (target) {
                    linked[index] = target
                    continue
                }
            }
            // Keep the shared path for missing labels, markers, typed values and nested lists.
            linked[index] = StepEntityLinker.#linkValue(value, resolve, options, diagnostics, undefined, true)
        }
        return linked
    }

    /**
     * Resolves a duplicate label outside SCOPE. Prefer the nearest preceding definition, then the first following one.
     * Each record retains its own identity when a label is reused.
     * @param {{ordinal: number, linked: StepEntity}[]|undefined} definitions Ordered definitions of one label.
     * @param {number} ordinal Referencing record position.
     * @returns {StepEntity|undefined} Nearest preceding or first following definition.
     */
    static #resolveReference(definitions, ordinal) {
        if (!definitions?.length) {
            return undefined
        }
        if (definitions.length === 1) {
            return definitions[0].linked
        }
        let lower = 0
        let upper = definitions.length
        // Lower-bound search finds the first definition at or after the reference.
        // On equality, skip the current record if the forward search is needed.
        while (lower < upper) {
            const middle = (lower + upper) >>> 1
            if (definitions[middle].ordinal < ordinal) {
                lower = middle + 1
            } else {
                upper = middle
            }
        }
        if (lower > 0) {
            return definitions[lower - 1].linked
        }
        return definitions[lower + (definitions[lower]?.ordinal === ordinal ? 1 : 0)]?.linked
    }

    /**
     * Copies the argument list, resolving markers, nested lists, typed values and references.
     * Numbers and strings pass through unchanged. Each linked list owns a separate array.
     *
     * @param {unknown[]} values Original parsed argument list.
     * @param {ResolveEntity} resolve Resolves a source label in the referencing record's scope.
     * @param {{recover?: boolean}} options Whether unresolved references become null.
     * @param {StepDiagnostic[]} diagnostics Receives recoverable reference failures.
     * @param {Map<unknown[], unknown[]>|undefined} argumentLists Recovery alternatives keyed by argument-array identity.
     * @param {boolean} copyRows Whether these are unexposed parser arrays without recovery alternatives.
     * @returns {unknown[]} Separate array with resolved references and retained numeric metadata.
     */
    static #linkArguments(values, resolve, options, diagnostics, argumentLists, copyRows) {
        const recovered = argumentLists?.get(values)
        const linked = (recovered ?? values).slice()
        if (recovered?.integerValues) {
            linked.integerValues = new Map(recovered.integerValues)
        }
        if (NumberRows.isRow(linked)) {
            // Coordinates and knots contain nothing to resolve.
            return linked
        }
        let index = 0
        if (copyRows && Array.isArray(linked[0])) {
            index = StepEntityLinker.#copyNumberRows(linked)
        }
        for (; index < linked.length; index++) {
            const value = linked[index]
            if (value && typeof value === 'object') {
                linked[index] = StepEntityLinker.#linkValue(value, resolve, options, diagnostics, argumentLists, copyRows)
            }
        }
        return linked
    }

    /**
     * Copies a consecutive run of numeric sublists without recursing into every coordinate or index row.
     * STEP coordinate list parsing reads XYZ triples directly. At the linking stage all
     * widths and values must survive, including signed zeros and the extra fields of longer rows.
     * @param {unknown[]} rows Shallow copy of a parser aggregate. Replaces only the leading numeric rows with independent copies.
     * @returns {number} First index that still needs ordinary reference, marker or nested aggregate handling.
     */
    static #copyNumberRows(rows) {
        let index = 0
        while (index < rows.length) {
            const row = rows[index]
            if (!Array.isArray(row)) {
                break
            }
            if (row.length === 3 && typeof row[0] === 'number' && typeof row[1] === 'number' && typeof row[2] === 'number') {
                rows[index] = [row[0], row[1], row[2]]
            } else if (NumberRows.isRow(row)) {
                rows[index] = row.slice()
            } else {
                break
            }
            index++
        }
        return index
    }

    /**
     * Resolves one non-scalar argument and preserves the wrapper of a typed value.
     *
     * @param {object} value Marker, entity reference, aggregate, or typed value.
     * @param {ResolveEntity} resolve Resolves a source label in the referencing record's scope.
     * @param {{recover?: boolean}} options Whether unresolved references become null.
     * @param {StepDiagnostic[]} diagnostics Receives recoverable reference failures.
     * @param {Map<unknown[], unknown[]>|undefined} argumentLists Recovery alternatives for nested argument lists.
     * @param {boolean} copyRows Whether nested numeric lists belong to the unexposed parser output.
     * @returns {object|null} Linked value, or null for an omitted value or recovered missing reference.
     * @throws {SyntaxError} If a reference is unresolved and recovery is disabled.
     */
    static #linkValue(value, resolve, options, diagnostics, argumentLists, copyRows) {
        if (StepValueKinds.isOmitted(value)) {
            return null
        }

        if (Array.isArray(value)) {
            return StepEntityLinker.#linkArguments(value, resolve, options, diagnostics, argumentLists, copyRows)
        }

        if (value.type === 'entity_ref') {
            const target = resolve(value.id)
            if (!target) {
                if (options.recover) {
                    // Report the missing entity and keep the field null so other records remain usable.
                    diagnostics.push({ stage: 'link', message: `Unresolved STEP entity reference #${value.id}`, entityId: value.id })
                    return null
                }
                throw new SyntaxError(`Unknown STEP entity reference #${value.id}`)
            }
            return target
        }

        if (Array.isArray(value.args)) {
            return {
                ...value,
                linkedArgs: retainLinkedStepArguments(
                    StepEntityLinker.#linkArguments(
                        value.rawArgs || value.args,
                        resolve,
                        options,
                        diagnostics,
                        argumentLists,
                        copyRows
                    )
                )
            }
        }

        return value
    }
}
