import { BoundaryConstraintEdges } from '../bspline/polygons/boundary-constraint-edges.mjs'

/**
 * Stores one live numeric edge record while exposing compatibility incident descriptors lazily.
 */
class MutableTriangleEdgeRecord {
    #slotEntries

    /**
     * Creates one live edge record.
     *
     * @param {number} edgeId Stable numeric edge identity.
     * @param {string} key Canonical compatibility edge key.
     * @param {number} firstIndex Canonical lower endpoint index.
     * @param {number} secondIndex Canonical upper endpoint index.
     * @param {number} rank Earliest incident triangle-slot rank.
     * @param {number} version Monotonic incident-membership version.
     * @param {{triangleIndex: number, edgeIndex: number}[]} slotEntries Shared cache of descriptors indexed by triangle-slot rank.
     */
    constructor(edgeId, key, firstIndex, secondIndex, rank, version, slotEntries) {
        this.edgeId = edgeId
        this.key = key
        this.firstIndex = firstIndex
        this.secondIndex = secondIndex
        this.incidentRanks = []
        this.rank = rank
        this.version = version
        this.#slotEntries = slotEntries
    }

    /**
     * Returns stable compatibility descriptors in ascending incident-slot order.
     *
     * @returns {{triangleIndex: number, edgeIndex: number}[]} Ordered incident descriptors.
     */
    get entries() {
        // A flip can assign a slot to a different edge. Caching by rank preserves the descriptor's identity across that change.
        return this.incidentRanks.map((rank) => {
            this.#slotEntries[rank] ??= { triangleIndex: Math.floor(rank / 3), edgeIndex: rank % 3 }
            return this.#slotEntries[rank]
        })
    }
}

/**
 * Maintains deterministic edge-to-triangle adjacency for a mutable triangle array.
 */
export class MutableTriangleEdgeIndex {
    #triangles
    #edgeIdsByFirstIndex
    /** @type {Map<string, number>|undefined} Initialized on the first lookup by canonical key. */
    #edgeIdsByKey
    #edgeKeysById
    #recordsById
    #slotEdgeIds
    #slotEntries
    #versionCounter
    #reusableAffectedEdgeIds
    #reusableEventEdgeIds
    #reusableEventRanks
    #reusableEventDeltas
    #reusableLiveRecords
    #reusableRetiredEdgeIds
    #reusableChangeSet
    #reusableOldPairEdgeIds
    #reusableNewPairEdgeIds

    /**
     * Creates an index that owns mutations to the supplied triangle array.
     *
     * @param {number[][]} triangles Triangle index triplets.
     */
    constructor(triangles) {
        this.#triangles = triangles
        this.#edgeIdsByFirstIndex = new Map()
        this.#edgeKeysById = []
        this.#recordsById = []
        this.#slotEdgeIds = new Array(triangles.length * 3)
        // Legalization reads numeric ranks directly. Only callers of record.entries need slot descriptors.
        this.#slotEntries = []
        this.#versionCounter = 0
        this.#reusableAffectedEdgeIds = []
        this.#reusableEventEdgeIds = []
        this.#reusableEventRanks = []
        this.#reusableEventDeltas = []
        this.#reusableLiveRecords = []
        this.#reusableRetiredEdgeIds = []
        this.#reusableOldPairEdgeIds = new Array(6)
        this.#reusableNewPairEdgeIds = new Array(6)
        this.#reusableChangeSet = {
            affectedEdgeIds: this.#reusableAffectedEdgeIds,
            liveRecords: this.#reusableLiveRecords,
            retiredEdgeIds: this.#reusableRetiredEdgeIds
        }

        for (let triangleIndex = 0; triangleIndex < this.#triangles.length; triangleIndex += 1) {
            this.#attachInitialTriangle(triangleIndex)
        }
    }

    /**
     * Returns the owned triangle array represented by the index.
     *
     * @returns {number[][]} Mutable triangle index triplets.
     */
    get triangles() {
        return this.#triangles
    }

    /**
     * Returns the live record for one canonical edge key.
     *
     * @param {string} key Canonical edge key.
     * @returns {MutableTriangleEdgeRecord|undefined} Live edge record.
     */
    get(key) {
        return this.getById(this.edgeIdForKey(key))
    }

    /**
     * Returns the live record for one numeric edge identity.
     *
     * @param {number|undefined} edgeId Stable numeric edge identity.
     * @returns {MutableTriangleEdgeRecord|undefined} Live edge record.
     */
    getById(edgeId) {
        return edgeId === undefined ? undefined : this.#recordsById[edgeId]
    }

    /**
     * Resolves a previously registered numeric edge identity from its canonical key.
     *
     * @param {string} key Canonical edge key.
     * @returns {number|undefined} Stable numeric identity, or `undefined` when never registered.
     */
    edgeIdForKey(key) {
        // Numeric callers already have IDs. Build the reverse lookup on its first use, including IDs of retired edges.
        if (!this.#edgeIdsByKey) {
            this.#edgeIdsByKey = new Map()
            for (let edgeId = 0; edgeId < this.#edgeKeysById.length; edgeId += 1) {
                this.#edgeIdsByKey.set(this.#edgeKeysById[edgeId], edgeId)
            }
        }
        return this.#edgeIdsByKey.get(key)
    }

    /**
     * Reports whether one canonical edge key is live.
     *
     * @param {string} key Canonical edge key.
     * @returns {boolean} `true` when the edge has at least one incident triangle slot.
     */
    has(key) {
        return this.get(key) !== undefined
    }

    /**
     * Returns all live edge records in ascending first-slot rank.
     *
     * @returns {MutableTriangleEdgeRecord[]} Ranked live edge records.
     */
    orderedRecords() {
        return this.#recordsById.filter(Boolean).sort((firstRecord, secondRecord) => firstRecord.rank - secondRecord.rank)
    }

    /**
     * Replaces triangle triplets and returns allocation-light numeric edge changes.
     *
     * @param {{triangleIndex: number, triangle: number[]}[]} replacements Indexed triangle replacements.
     * @returns {{affectedEdgeIds: number[], liveRecords: MutableTriangleEdgeRecord[], retiredEdgeIds: number[]}} Numeric edge changes.
     */
    replaceTrianglesIndexed(replacements) {
        const affectedEdgeIds = []
        const eventEdgeIds = []
        const eventRanks = []
        const eventDeltas = []

        for (const { triangleIndex, triangle } of replacements) {
            this.#replaceTriangleIndexed(triangleIndex, triangle, true, affectedEdgeIds, eventEdgeIds, eventRanks, eventDeltas)
        }

        const liveRecords = []
        const retiredEdgeIds = []
        this.#finalizeIndexedReplacement(affectedEdgeIds, eventEdgeIds, eventRanks, eventDeltas, liveRecords, retiredEdgeIds)
        return {
            affectedEdgeIds,
            liveRecords,
            retiredEdgeIds
        }
    }

    /**
     * Replaces one adjacent triangle pair using scratch-backed transient change arrays.
     *
     * The supplied triangle arrays become the owned live triangles, and the returned change-set
     * object and its arrays remain valid only until the next reusable paired replacement.
     *
     * @param {number} firstTriangleIndex First triangle array index.
     * @param {number[]} firstTriangle Fresh first replacement triplet transferred to the index.
     * @param {number} secondTriangleIndex Second triangle array index.
     * @param {number[]} secondTriangle Fresh second replacement triplet transferred to the index.
     * @returns {{affectedEdgeIds: number[], liveRecords: MutableTriangleEdgeRecord[], retiredEdgeIds: number[]}} Reusable numeric edge changes.
     */
    replaceTrianglePairIndexedReusable(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle) {
        if (!this.#canUsePairedReplacement(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle)) {
            return this.#replaceTrianglePairIndexedGenericReusable(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle)
        }

        this.#clearReusableChangeSet()
        this.#preparePairedEdgeIds(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle)
        this.#appendPairedAffectedEdgeIds()
        if (!this.#validatePairedIncidentRanks(firstTriangleIndex, secondTriangleIndex)) {
            return this.#replaceTrianglePairIndexedGenericReusable(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle)
        }
        this.#applyPairedSlotChanges(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle)
        this.#finalizePairedReplacement()
        return this.#reusableChangeSet
    }

    /**
     * Clears every scratch-backed reusable replacement output and generic event array.
     *
     * @returns {void}
     * @private
     */
    #clearReusableChangeSet() {
        this.#reusableAffectedEdgeIds.length = 0
        this.#reusableEventEdgeIds.length = 0
        this.#reusableEventRanks.length = 0
        this.#reusableEventDeltas.length = 0
        this.#reusableLiveRecords.length = 0
        this.#reusableRetiredEdgeIds.length = 0
    }

    /**
     * Replaces a pair through the generic event collector while retaining reusable outputs.
     *
     * @param {number} firstTriangleIndex First triangle index.
     * @param {number[]} firstTriangle First replacement.
     * @param {number} secondTriangleIndex Second triangle index.
     * @param {number[]} secondTriangle Second replacement.
     * @returns {{affectedEdgeIds: number[], liveRecords: MutableTriangleEdgeRecord[], retiredEdgeIds: number[]}} Reusable changes.
     * @private
     */
    #replaceTrianglePairIndexedGenericReusable(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle) {
        this.#clearReusableChangeSet()
        this.#replaceTriangleIndexed(
            firstTriangleIndex,
            firstTriangle,
            false,
            this.#reusableAffectedEdgeIds,
            this.#reusableEventEdgeIds,
            this.#reusableEventRanks,
            this.#reusableEventDeltas
        )
        this.#replaceTriangleIndexed(
            secondTriangleIndex,
            secondTriangle,
            false,
            this.#reusableAffectedEdgeIds,
            this.#reusableEventEdgeIds,
            this.#reusableEventRanks,
            this.#reusableEventDeltas
        )
        this.#finalizeIndexedReplacement(
            this.#reusableAffectedEdgeIds,
            this.#reusableEventEdgeIds,
            this.#reusableEventRanks,
            this.#reusableEventDeltas,
            this.#reusableLiveRecords,
            this.#reusableRetiredEdgeIds
        )
        return this.#reusableChangeSet
    }

    /**
     * Reports whether one replacement pair can use the distinct-triangle fixed path.
     *
     * @param {number} firstTriangleIndex First triangle index.
     * @param {number[]} firstTriangle First replacement.
     * @param {number} secondTriangleIndex Second triangle index.
     * @param {number[]} secondTriangle Second replacement.
     * @returns {boolean} Whether fixed-size paired replacement is valid.
     * @private
     */
    #canUsePairedReplacement(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle) {
        return (
            Number.isInteger(firstTriangleIndex) &&
            Number.isInteger(secondTriangleIndex) &&
            firstTriangleIndex >= 0 &&
            secondTriangleIndex >= 0 &&
            firstTriangleIndex < this.#triangles.length &&
            secondTriangleIndex < this.#triangles.length &&
            firstTriangleIndex !== secondTriangleIndex &&
            Array.isArray(firstTriangle) &&
            firstTriangle.length === 3 &&
            Array.isArray(secondTriangle) &&
            secondTriangle.length === 3
        )
    }

    /**
     * Captures six old slot IDs and resolves six new slot IDs before live mutation.
     *
     * @param {number} firstTriangleIndex First triangle index.
     * @param {number[]} firstTriangle First replacement.
     * @param {number} secondTriangleIndex Second triangle index.
     * @param {number[]} secondTriangle Second replacement.
     * @returns {void}
     * @private
     */
    #preparePairedEdgeIds(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle) {
        const firstRank = firstTriangleIndex * 3
        const secondRank = secondTriangleIndex * 3
        this.#reusableOldPairEdgeIds[0] = this.#slotEdgeIds[firstRank]
        this.#reusableOldPairEdgeIds[1] = this.#slotEdgeIds[firstRank + 1]
        this.#reusableOldPairEdgeIds[2] = this.#slotEdgeIds[firstRank + 2]
        this.#reusableOldPairEdgeIds[3] = this.#slotEdgeIds[secondRank]
        this.#reusableOldPairEdgeIds[4] = this.#slotEdgeIds[secondRank + 1]
        this.#reusableOldPairEdgeIds[5] = this.#slotEdgeIds[secondRank + 2]

        this.#reusableNewPairEdgeIds[0] = this.#resolveEdgeId(firstTriangle[0], firstTriangle[1])
        this.#reusableNewPairEdgeIds[1] = this.#resolveEdgeId(firstTriangle[1], firstTriangle[2])
        this.#reusableNewPairEdgeIds[2] = this.#resolveEdgeId(firstTriangle[2], firstTriangle[0])
        this.#reusableNewPairEdgeIds[3] = this.#resolveEdgeId(secondTriangle[0], secondTriangle[1])
        this.#reusableNewPairEdgeIds[4] = this.#resolveEdgeId(secondTriangle[1], secondTriangle[2])
        this.#reusableNewPairEdgeIds[5] = this.#resolveEdgeId(secondTriangle[2], secondTriangle[0])
    }

    /**
     * Preserves generic affected-edge ordering for a paired replacement.
     *
     * @returns {void}
     * @private
     */
    #appendPairedAffectedEdgeIds() {
        for (let slotIndex = 0; slotIndex < 3; slotIndex += 1) {
            this.#pushUniqueEdgeId(this.#reusableAffectedEdgeIds, this.#reusableOldPairEdgeIds[slotIndex])
        }
        for (let slotIndex = 0; slotIndex < 3; slotIndex += 1) {
            this.#pushUniqueEdgeId(this.#reusableAffectedEdgeIds, this.#reusableNewPairEdgeIds[slotIndex])
        }
        for (let slotIndex = 3; slotIndex < 6; slotIndex += 1) {
            this.#pushUniqueEdgeId(this.#reusableAffectedEdgeIds, this.#reusableOldPairEdgeIds[slotIndex])
        }
        for (let slotIndex = 3; slotIndex < 6; slotIndex += 1) {
            this.#pushUniqueEdgeId(this.#reusableAffectedEdgeIds, this.#reusableNewPairEdgeIds[slotIndex])
        }
    }

    /**
     * Validates that every captured old slot is present in its live incident record.
     *
     * @param {number} firstTriangleIndex First triangle index.
     * @param {number} secondTriangleIndex Second triangle index.
     * @returns {boolean} Whether fixed mutation can proceed safely.
     * @private
     */
    #validatePairedIncidentRanks(firstTriangleIndex, secondTriangleIndex) {
        for (let slotIndex = 0; slotIndex < 6; slotIndex += 1) {
            const triangleIndex = slotIndex < 3 ? firstTriangleIndex : secondTriangleIndex
            const rank = triangleIndex * 3 + (slotIndex % 3)
            const record = this.#recordsById[this.#reusableOldPairEdgeIds[slotIndex]]
            if (!record || !record.incidentRanks.includes(rank)) {
                return false
            }
        }
        return true
    }

    /**
     * Commits six prevalidated slot changes and transfers replacement triangle ownership.
     *
     * @param {number} firstTriangleIndex First triangle index.
     * @param {number[]} firstTriangle First replacement.
     * @param {number} secondTriangleIndex Second triangle index.
     * @param {number[]} secondTriangle Second replacement.
     * @returns {void}
     * @private
     */
    #applyPairedSlotChanges(firstTriangleIndex, firstTriangle, secondTriangleIndex, secondTriangle) {
        for (let slotIndex = 0; slotIndex < 6; slotIndex += 1) {
            const previousEdgeId = this.#reusableOldPairEdgeIds[slotIndex]
            const nextEdgeId = this.#reusableNewPairEdgeIds[slotIndex]
            if (previousEdgeId === nextEdgeId) {
                continue
            }
            const triangleIndex = slotIndex < 3 ? firstTriangleIndex : secondTriangleIndex
            const rank = triangleIndex * 3 + (slotIndex % 3)
            const previousRecord = this.#recordsById[previousEdgeId]
            previousRecord.incidentRanks.splice(previousRecord.incidentRanks.indexOf(rank), 1)
        }

        this.#triangles[firstTriangleIndex] = firstTriangle
        this.#triangles[secondTriangleIndex] = secondTriangle

        for (let slotIndex = 0; slotIndex < 6; slotIndex += 1) {
            const previousEdgeId = this.#reusableOldPairEdgeIds[slotIndex]
            const nextEdgeId = this.#reusableNewPairEdgeIds[slotIndex]
            if (previousEdgeId === nextEdgeId) {
                continue
            }
            const triangleIndex = slotIndex < 3 ? firstTriangleIndex : secondTriangleIndex
            const rank = triangleIndex * 3 + (slotIndex % 3)
            const nextRecord = this.#resolveLiveRecord(nextEdgeId, rank, 0)
            this.#insertIncidentRank(nextRecord.incidentRanks, rank)
            this.#slotEdgeIds[rank] = nextEdgeId
        }
    }

    /**
     * Inserts one unique incident rank while retaining ascending order.
     *
     * @param {number[]} incidentRanks Sorted incident ranks.
     * @param {number} rank Rank to insert.
     * @returns {void}
     * @private
     */
    #insertIncidentRank(incidentRanks, rank) {
        let insertionIndex = incidentRanks.length
        for (let rankIndex = 0; rankIndex < incidentRanks.length; rankIndex += 1) {
            if (incidentRanks[rankIndex] > rank) {
                insertionIndex = rankIndex
                break
            }
        }
        if (insertionIndex === incidentRanks.length) {
            incidentRanks.push(rank)
        } else {
            incidentRanks.splice(insertionIndex, 0, rank)
        }
    }

    /**
     * Reports whether paired old and new slots change membership for one edge.
     *
     * @param {number} edgeId Stable edge ID.
     * @returns {boolean} Whether at least one incident rank changed.
     * @private
     */
    #didPairedMembershipChange(edgeId) {
        for (let slotIndex = 0; slotIndex < 6; slotIndex += 1) {
            const previousEdgeId = this.#reusableOldPairEdgeIds[slotIndex]
            const nextEdgeId = this.#reusableNewPairEdgeIds[slotIndex]
            if (previousEdgeId !== nextEdgeId && (previousEdgeId === edgeId || nextEdgeId === edgeId)) {
                return true
            }
        }
        return false
    }

    /**
     * Finalizes ranks, versions, live records, and retired IDs for the paired delta.
     *
     * @returns {void}
     * @private
     */
    #finalizePairedReplacement() {
        for (const edgeId of this.#reusableAffectedEdgeIds) {
            const record = this.#recordsById[edgeId]
            if (!record || record.incidentRanks.length === 0) {
                this.#recordsById[edgeId] = undefined
                this.#reusableRetiredEdgeIds.push(edgeId)
                continue
            }
            record.rank = record.incidentRanks[0]
            if (this.#didPairedMembershipChange(edgeId)) {
                record.version = ++this.#versionCounter
            }
            this.#reusableLiveRecords.push(record)
        }
    }

    /**
     * Applies one triangle replacement while collecting exact membership events.
     *
     * @param {number} triangleIndex Triangle array index.
     * @param {number[]} triangle Replacement triangle triplet.
     * @param {boolean} copyTriangle Whether to preserve caller ownership by copying the triplet.
     * @param {number[]} affectedEdgeIds Mutable unique affected edge identities.
     * @param {number[]} eventEdgeIds Mutable membership-event edge identities.
     * @param {number[]} eventRanks Mutable membership-event slot ranks.
     * @param {number[]} eventDeltas Mutable membership-event deltas.
     * @returns {void}
     * @private
     */
    #replaceTriangleIndexed(triangleIndex, triangle, copyTriangle, affectedEdgeIds, eventEdgeIds, eventRanks, eventDeltas) {
        const triangleRank = triangleIndex * 3
        const replacement = copyTriangle ? triangle.slice() : triangle
        const firstEdgeId = this.#resolveEdgeId(replacement[0], replacement[1])
        const secondEdgeId = this.#resolveEdgeId(replacement[1], replacement[2])
        const thirdEdgeId = this.#resolveEdgeId(replacement[2], replacement[0])

        this.#pushUniqueEdgeId(affectedEdgeIds, this.#slotEdgeIds[triangleRank])
        this.#pushUniqueEdgeId(affectedEdgeIds, this.#slotEdgeIds[triangleRank + 1])
        this.#pushUniqueEdgeId(affectedEdgeIds, this.#slotEdgeIds[triangleRank + 2])
        this.#pushUniqueEdgeId(affectedEdgeIds, firstEdgeId)
        this.#pushUniqueEdgeId(affectedEdgeIds, secondEdgeId)
        this.#pushUniqueEdgeId(affectedEdgeIds, thirdEdgeId)

        const newEdgeIds = [firstEdgeId, secondEdgeId, thirdEdgeId]
        for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
            const rank = triangleRank + edgeIndex
            const previousEdgeId = this.#slotEdgeIds[rank]
            const nextEdgeId = newEdgeIds[edgeIndex]
            if (previousEdgeId === nextEdgeId) {
                continue
            }

            const previousRecord = this.#recordsById[previousEdgeId]
            previousRecord.incidentRanks.splice(previousRecord.incidentRanks.indexOf(rank), 1)
            eventEdgeIds.push(previousEdgeId)
            eventRanks.push(rank)
            eventDeltas.push(-1)
        }

        this.#triangles[triangleIndex] = replacement

        for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
            const rank = triangleRank + edgeIndex
            const previousEdgeId = this.#slotEdgeIds[rank]
            const nextEdgeId = newEdgeIds[edgeIndex]
            if (previousEdgeId === nextEdgeId) {
                continue
            }

            const nextRecord = this.#resolveLiveRecord(nextEdgeId, rank, 0)
            nextRecord.incidentRanks.push(rank)
            this.#slotEdgeIds[rank] = nextEdgeId
            eventEdgeIds.push(nextEdgeId)
            eventRanks.push(rank)
            eventDeltas.push(1)
        }
    }

    /**
     * Finalizes record ranks, versions, and retirement after local replacements.
     *
     * @param {number[]} affectedEdgeIds Unique affected edge identities.
     * @param {number[]} eventEdgeIds Membership-event edge identities.
     * @param {number[]} eventRanks Membership-event slot ranks.
     * @param {number[]} eventDeltas Membership-event deltas.
     * @param {MutableTriangleEdgeRecord[]} liveRecords Mutable live-record output.
     * @param {number[]} retiredEdgeIds Mutable retired-identity output.
     * @returns {void}
     * @private
     */
    #finalizeIndexedReplacement(affectedEdgeIds, eventEdgeIds, eventRanks, eventDeltas, liveRecords, retiredEdgeIds) {
        for (const edgeId of affectedEdgeIds) {
            const record = this.#recordsById[edgeId]
            if (!record || record.incidentRanks.length === 0) {
                this.#recordsById[edgeId] = undefined
                retiredEdgeIds.push(edgeId)
                continue
            }

            record.incidentRanks.sort((firstRank, secondRank) => firstRank - secondRank)
            record.rank = record.incidentRanks[0]
            if (this.#didMembershipChange(edgeId, eventEdgeIds, eventRanks, eventDeltas)) {
                record.version = ++this.#versionCounter
            }
            liveRecords.push(record)
        }
    }

    /**
     * Attaches one initial triangle in ascending slot-rank order.
     *
     * @param {number} triangleIndex Triangle array index.
     * @returns {void}
     * @private
     */
    #attachInitialTriangle(triangleIndex) {
        const triangle = this.#triangles[triangleIndex]
        const triangleRank = triangleIndex * 3
        for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
            const rank = triangleRank + edgeIndex
            const edgeId = this.#resolveEdgeId(triangle[edgeIndex], triangle[(edgeIndex + 1) % 3])
            let record = this.#recordsById[edgeId]
            if (!record) {
                record = this.#resolveLiveRecord(edgeId, rank, ++this.#versionCounter)
            }
            record.incidentRanks.push(rank)
            this.#slotEdgeIds[rank] = edgeId
        }
    }

    /**
     * Resolves or registers one canonical numeric edge identity.
     *
     * @param {number} firstIndex First endpoint index.
     * @param {number} secondIndex Second endpoint index.
     * @returns {number} Stable numeric edge identity.
     * @private
     */
    #resolveEdgeId(firstIndex, secondIndex) {
        const canonicalFirstIndex = Math.min(firstIndex, secondIndex)
        const canonicalSecondIndex = Math.max(firstIndex, secondIndex)
        let secondIndexEntries = this.#edgeIdsByFirstIndex.get(canonicalFirstIndex)
        if (!secondIndexEntries) {
            secondIndexEntries = new Map()
            this.#edgeIdsByFirstIndex.set(canonicalFirstIndex, secondIndexEntries)
        }

        let edgeId = secondIndexEntries.get(canonicalSecondIndex)
        if (edgeId !== undefined) {
            return edgeId
        }

        edgeId = this.#edgeKeysById.length
        const key = BoundaryConstraintEdges.edgeKey(canonicalFirstIndex, canonicalSecondIndex)
        secondIndexEntries.set(canonicalSecondIndex, edgeId)
        this.#edgeIdsByKey?.set(key, edgeId)
        this.#edgeKeysById.push(key)
        return edgeId
    }

    /**
     * Resolves or creates one live record for a registered edge identity.
     *
     * @param {number} edgeId Stable numeric edge identity.
     * @param {number} rank First incident slot rank used for a new record.
     * @param {number} version Initial record version.
     * @returns {MutableTriangleEdgeRecord} Live edge record.
     * @private
     */
    #resolveLiveRecord(edgeId, rank, version) {
        let record = this.#recordsById[edgeId]
        if (record) {
            return record
        }

        const key = this.#edgeKeysById[edgeId]
        const separatorIndex = key.indexOf(',')
        record = new MutableTriangleEdgeRecord(
            edgeId,
            key,
            Number(key.slice(0, separatorIndex)),
            Number(key.slice(separatorIndex + 1)),
            rank,
            version,
            this.#slotEntries
        )
        this.#recordsById[edgeId] = record
        return record
    }

    /**
     * Appends one numeric edge identity unless already present in the small affected array.
     *
     * @param {number[]} edgeIds Mutable unique edge identity array.
     * @param {number} edgeId Candidate numeric edge identity.
     * @returns {void}
     * @private
     */
    #pushUniqueEdgeId(edgeIds, edgeId) {
        if (!edgeIds.includes(edgeId)) {
            edgeIds.push(edgeId)
        }
    }

    /**
     * Reports whether net incident-slot membership changed for one affected edge.
     *
     * @param {number} edgeId Stable numeric edge identity.
     * @param {number[]} eventEdgeIds Membership-event edge identities.
     * @param {number[]} eventRanks Membership-event slot ranks.
     * @param {number[]} eventDeltas Membership-event deltas, `-1` for detach and `1` for attach.
     * @returns {boolean} `true` when at least one slot has a non-zero net membership delta.
     * @private
     */
    #didMembershipChange(edgeId, eventEdgeIds, eventRanks, eventDeltas) {
        for (let eventIndex = 0; eventIndex < eventEdgeIds.length; eventIndex += 1) {
            if (eventEdgeIds[eventIndex] !== edgeId) {
                continue
            }

            const rank = eventRanks[eventIndex]
            let netDelta = 0
            for (let candidateIndex = 0; candidateIndex < eventEdgeIds.length; candidateIndex += 1) {
                if (eventEdgeIds[candidateIndex] === edgeId && eventRanks[candidateIndex] === rank) {
                    netDelta += eventDeltas[candidateIndex]
                }
            }
            if (netDelta !== 0) {
                return true
            }
        }
        return false
    }
}
