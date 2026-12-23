/**
 * Resolves every oriented face use before assembly and topology transfer.
 * Ordinary STEP shell transfer reads FACE_SURFACE members and skips ORIENTED_FACE.
 * @param {object} document Linked STEP document owned by this read.
 * @returns {void}
 */
export function expandOrientedFaceOccurrences(document) {
    for (const occurrence of document.entities.values()) {
        if (occurrence.name !== 'ORIENTED_FACE' || occurrence.expandedOrientedFace !== undefined) {
            continue
        }
        const path = []
        let face = occurrence
        while (face?.name === 'ORIENTED_FACE' && face.expandedOrientedFace === undefined) {
            path.push(face)
            // An unresolved use encountered again on this walk closes a cycle.
            face.expandedOrientedFace = null
            face = face.linkedArgs?.[2]
        }
        let resolved = face?.name === 'ADVANCED_FACE' || face?.name === 'FACE_SURFACE'
            ? { element: face, reversed: false }
            : face?.expandedOrientedFace ?? null
        for (let index = path.length - 1; index >= 0; index--) {
            const use = path[index]
            const orientation = use.linkedArgs?.[3]
            if (orientation === '.F.' || orientation === false) {
                if (resolved) {
                    resolved = { element: resolved.element, reversed: !resolved.reversed }
                }
            } else if (orientation !== '.T.' && orientation !== true) {
                resolved = null
            }
            use.expandedOrientedFace = resolved
        }
    }
}

/** Tracks intersections and tangent zones between projected curve polygons. */
export class PolygonInterference {
    static #EXTERNAL = 0
    static #EDGE = 2
    static #VERTEX = 3
    static #ANGULAR_PRECISION = 1e-12
    static #tangentZoneRanges = new WeakMap()
    // 2D bounding box corners [minU, minV, maxU, maxV] of the current first segment (slot 0) and of every
    // second segment (slot index + 1). compute() fills and reads it synchronously and never re-enters.
    static #segmentBoxes = new Float64Array(4 * 64)

    /**
     * Computes polygon interference test section points and ordered tangent zones.
     *
     * Polygon points contain both endpoints of every adjacent segment, including an explicit last
     * point for a closed polygon. Parameters are deliberately not interpolated here: section
     * occurrences identify a one-based segment or vertex and its local fraction, which the curve
     * intersector later converts through its own sampled-parameter array.
     *
     * @param {{points: number[][], deflection: number, closed?: boolean, bounds?: object}} first First polygon.
     * @param {object|null} [second=null] Second polygon, or null for self interference.
     * @returns {{sectionPoints: object[], tangentZones: object[][]}} Ordered interference.
     */
    static compute(first, second = null) {
        const self = second == null
        second ??= first
        const result = { sectionPoints: [], tangentZones: [] }
        const firstBounds = first.bounds ?? PolygonInterference.#polygonBounds(first.points, first.deflection)
        const secondBounds = second.bounds ?? PolygonInterference.#polygonBounds(second.points, second.deflection)
        if (!self && PolygonInterference.#boxesAreDisjoint(firstBounds, secondBounds)) {
            return result
        }
        const deflectionFirst = first.deflection ?? 0
        const deflectionSecond = second.deflection ?? 0
        const tolerance = deflectionFirst + deflectionSecond || PolygonInterference.#numberEpsilon(1000)
        const state = {
            ...result,
            tolerance,
            self,
            closed: first.closed === true,
            // Start the self-intersection scan with no second polygon.
            firstSegmentCount: self ? 0 : first.points.length - 1
        }
        // Reuse the 2D bounding box storage across all segment pairs.
        // for every pair. Retain the exact same enlarged boxes once per second segment:
        // slot secondIndex of the shared scratch holds the box of second segment secondIndex.
        const secondPoints = second.points
        const secondPointCount = secondPoints.length
        const boxes = PolygonInterference.#reserveSegmentBoxes(secondPointCount)
        for (let secondIndex = 1; secondIndex < secondPointCount; secondIndex += 1) {
            PolygonInterference.#writeSegmentBox(boxes, secondIndex * 4, secondPoints[secondIndex - 1], secondPoints[secondIndex])
        }
        // 2D bounding box margin assignment stores the absolute deflection of each segment box.
        const firstGap = Math.abs(deflectionFirst)
        const secondGap = Math.abs(deflectionSecond)
        const segmentGap = firstGap + secondGap
        for (let firstIndex = 1; firstIndex < first.points.length; firstIndex += 1) {
            const startFirst = first.points[firstIndex - 1]
            const endFirst = first.points[firstIndex]
            PolygonInterference.#writeSegmentBox(boxes, 0, startFirst, endFirst)
            if (PolygonInterference.#boxIsDisjointFromSegment(secondBounds, boxes, firstGap)) {
                continue
            }
            for (let secondIndex = self ? firstIndex + 1 : 1; secondIndex < secondPointCount; secondIndex += 1) {
                const startSecond = secondPoints[secondIndex - 1]
                const endSecond = secondPoints[secondIndex]
                if (!PolygonInterference.#segmentBoxesAreDisjoint(boxes, secondIndex * 4, segmentGap)) {
                    PolygonInterference.#intersectSegments(state, firstIndex, secondIndex, startFirst, endFirst, startSecond, endSecond)
                }
            }
        }
        PolygonInterference.#cleanInterference(state)
        return result
    }

    /**
     * Runs endpoint incidence, crossing, and tangent-zone construction for one segment pair.
     *
     * @param {object} state Mutable interference state.
     * @param {number} firstIndex First segment index.
     * @param {number} secondIndex Second segment index.
     * @param {number[]} firstStart First segment start.
     * @param {number[]} firstEnd First segment end.
     * @param {number[]} secondStart Second segment start.
     * @param {number[]} secondEnd Second segment end.
     * @returns {void}
     * @private
     */
    static #intersectSegments(state, firstIndex, secondIndex, firstStart, firstEnd, secondStart, secondEnd) {
        if (state.self && Math.abs(firstIndex - secondIndex) <= 1) {
            return
        }
        const firstVector = PolygonInterference.#subtract(firstEnd, firstStart)
        const secondVector = PolygonInterference.#subtract(secondEnd, secondStart)
        const secondLength = Math.sqrt(PolygonInterference.#dot(secondVector, secondVector))
        const firstLength = Math.sqrt(PolygonInterference.#dot(firstVector, firstVector))
        if (secondLength <= 0 || firstLength <= 0) {
            return
        }
        const sign = PolygonInterference.#dot(firstVector, secondVector) > 0 ? 1 : -1
        const floatGap = PolygonInterference.#numberEpsilon(firstLength + secondLength)
        const incidence = Math.abs(PolygonInterference.#cross(firstVector, secondVector)) / firstLength / secondLength
        const tolerance = state.tolerance
        const interferenceRadius = incidence > 0 ? tolerance / incidence : 0
        const points = []
        const firstParameters = []
        const secondParameters = []

        /**
         * Appends a classified endpoint with its original local segment fractions.
         * @param {number[]} point Point used for this evaluation or geometric test.
         * @param {number} firstDimension First dimension used by the operation.
         * @param {number} firstAddress First address used by the operation.
         * @param {number} firstParameter First parameter used by the operation.
         * @param {number} secondDimension Second dimension used by the operation.
         * @param {number} secondAddress Second address used by the operation.
         * @param {number} secondParameter Second parameter used by the operation.
         * @param {number} firstFraction First fraction used by the operation.
         * @param {number} secondFraction Second fraction used by the operation.
         * @returns {void}
         */
        function append(
            point,
            firstDimension,
            firstAddress,
            firstParameter,
            secondDimension,
            secondAddress,
            secondParameter,
            firstFraction,
            secondFraction
        ) {
            points.push(
                PolygonInterference.#sectionPoint(point, firstDimension, firstAddress, firstParameter, secondDimension, secondAddress, secondParameter, incidence)
            )
            firstParameters.push(firstFraction)
            secondParameters.push(secondFraction)
        }
        /**
         * Appends an external interference-radius endpoint.
         * @param {number} firstParameter First parameter used by the operation.
         * @param {number} secondParameter Second parameter used by the operation.
         * @returns {void}
         */
        function appendExternal(firstParameter, secondParameter) {
            append(
                PolygonInterference.#pointAlong(firstStart, firstVector, firstParameter),
                PolygonInterference.#EXTERNAL,
                firstIndex,
                firstParameter,
                PolygonInterference.#EXTERNAL,
                secondIndex,
                secondParameter,
                firstParameter,
                secondParameter
            )
        }

        const firstStartDistance = PolygonInterference.#crossOfDifference(firstStart, secondStart, secondVector) / secondLength
        const startsDistance = PolygonInterference.#distance(firstStart, secondStart)
        const firstStartSecondEndDistance = PolygonInterference.#distance(firstStart, secondEnd)
        if (Math.abs(firstStartDistance) <= tolerance) {
            if (startsDistance <= tolerance) {
                append(firstStart, PolygonInterference.#VERTEX, firstIndex, 0, PolygonInterference.#VERTEX, secondIndex, 0, 0, 0)
            }
            if (firstStartSecondEndDistance <= tolerance) {
                append(firstStart, PolygonInterference.#VERTEX, firstIndex, 0, PolygonInterference.#VERTEX, secondIndex + 1, 0, 0, 1)
            }
            if (
                startsDistance > tolerance &&
                firstStartSecondEndDistance > tolerance &&
                startsDistance + firstStartSecondEndDistance <= secondLength + tolerance
            ) {
                append(firstStart, PolygonInterference.#VERTEX, firstIndex, 0, PolygonInterference.#EDGE, secondIndex, startsDistance / secondLength, 0, startsDistance / secondLength)
            }
        }

        const firstEndDistance = PolygonInterference.#crossOfDifference(firstEnd, secondStart, secondVector) / secondLength
        const firstEndSecondStartDistance = PolygonInterference.#distance(firstEnd, secondStart)
        const endsDistance = PolygonInterference.#distance(firstEnd, secondEnd)
        if (Math.abs(firstEndDistance) <= tolerance) {
            if (firstEndSecondStartDistance <= tolerance) {
                append(firstEnd, PolygonInterference.#VERTEX, firstIndex + 1, 0, PolygonInterference.#VERTEX, secondIndex, 0, 1, 0)
            }
            if (endsDistance <= tolerance) {
                append(firstEnd, PolygonInterference.#VERTEX, firstIndex + 1, 0, PolygonInterference.#VERTEX, secondIndex + 1, 0, 1, 1)
            }
            if (
                firstEndSecondStartDistance > tolerance &&
                endsDistance > tolerance &&
                firstEndSecondStartDistance + endsDistance <= secondLength + tolerance
            ) {
                append(
                    firstEnd,
                    PolygonInterference.#VERTEX,
                    firstIndex + 1,
                    0,
                    PolygonInterference.#EDGE,
                    secondIndex,
                    firstEndSecondStartDistance / secondLength,
                    1,
                    firstEndSecondStartDistance / secondLength
                )
            }
        }

        const secondStartDistance = PolygonInterference.#crossOfDifference(secondStart, firstStart, firstVector) / firstLength
        if (
            Math.abs(secondStartDistance) <= tolerance &&
            startsDistance > tolerance &&
            firstEndSecondStartDistance > tolerance &&
            startsDistance + firstEndSecondStartDistance <= firstLength + tolerance
        ) {
            append(secondStart, PolygonInterference.#EDGE, firstIndex, startsDistance / firstLength, PolygonInterference.#VERTEX, secondIndex, 0, startsDistance / firstLength, 0)
        }
        const secondEndDistance = PolygonInterference.#crossOfDifference(secondEnd, firstStart, firstVector) / firstLength
        if (
            Math.abs(secondEndDistance) <= tolerance &&
            firstStartSecondEndDistance > tolerance &&
            endsDistance > tolerance &&
            firstStartSecondEndDistance + endsDistance <= firstLength + tolerance
        ) {
            append(
                secondEnd,
                PolygonInterference.#EDGE,
                firstIndex,
                firstStartSecondEndDistance / firstLength,
                PolygonInterference.#VERTEX,
                secondIndex + 1,
                0,
                firstStartSecondEndDistance / firstLength,
                1
            )
        }

        let edgeCrossing = false
        let crossingFirst = 0
        let crossingSecond = 0
        /**
         * Creates the true line-line crossing in arithmetic order.
         * @returns {{ point: unknown, first: { dimension: unknown, segmentIndex: unknown, parameter: unknown }, second: { dimension: unknown, segmentIndex: unknown, parameter: unknown }, incidence: unknown }} Value.
         */
        function crossingPoint() {
            return PolygonInterference.#sectionPoint(
                PolygonInterference.#pointAlong(firstStart, firstVector, crossingFirst),
                PolygonInterference.#EDGE,
                firstIndex,
                crossingFirst,
                PolygonInterference.#EDGE,
                secondIndex,
                crossingSecond,
                incidence
            )
        }
        if (Math.abs(firstStartDistance - firstEndDistance) > floatGap && Math.abs(secondStartDistance - secondEndDistance) > floatGap) {
            crossingFirst = firstStartDistance / (firstStartDistance - firstEndDistance)
            crossingSecond = secondStartDistance / (secondStartDistance - secondEndDistance)
            if (firstStartDistance * firstEndDistance <= 0 && secondStartDistance * secondEndDistance <= 0) {
                edgeCrossing = true
            } else if (points.length === 0) {
                return
            }
            if (points.length === 0 && incidence > PolygonInterference.#ANGULAR_PRECISION) {
                points.push(crossingPoint())
                firstParameters.push(crossingFirst)
                secondParameters.push(crossingSecond)
            } else if (interferenceRadius >= tolerance) {
                const deltaFirst = interferenceRadius / firstLength
                const deltaSecond = interferenceRadius / secondLength
                let firstBegin = crossingFirst - deltaFirst
                let firstFinish = crossingFirst + deltaFirst
                let secondBegin = crossingSecond - sign * deltaSecond
                let secondFinish = crossingSecond + sign * deltaSecond
                if (points.length === 0) {
                    appendExternal(firstBegin, secondBegin)
                    appendExternal(firstFinish, secondFinish)
                } else if (points.length === 1) {
                    let extra = null
                    if (0 < firstBegin && firstBegin < 1 && 0 < secondBegin && secondBegin < 1) {
                        extra = [firstBegin, secondBegin]
                    } else if (0 < firstFinish && firstFinish < 1 && 0 < secondFinish && secondFinish < 1) {
                        extra = [firstFinish, secondFinish]
                    }
                    if (extra && PolygonInterference.#distance(points[0].point, PolygonInterference.#pointAlong(firstStart, firstVector, extra[0])) >= tolerance / 4) {
                        appendExternal(extra[0], extra[1])
                    }
                } else {
                    const firstMin = Math.min(...firstParameters)
                    const firstMax = Math.max(...firstParameters)
                    const secondMin = Math.min(...secondParameters)
                    const secondMax = Math.max(...secondParameters)
                    if (firstBegin < 0) {
                        const delta = -firstBegin
                        firstBegin = 0
                        secondBegin += sign * (delta * (deltaSecond / deltaFirst))
                    }
                    if (firstFinish > 1) {
                        const delta = firstFinish - 1
                        firstFinish = 1
                        secondFinish -= sign * (delta * (deltaSecond / deltaFirst))
                    }
                    if (sign > 0) {
                        if (secondBegin < 0) {
                            const delta = -secondBegin
                            secondBegin = 0
                            firstBegin += delta * (deltaFirst / deltaSecond)
                        }
                        if (secondFinish > 1) {
                            const delta = secondFinish - 1
                            secondFinish = 1
                            firstFinish -= delta * (deltaFirst / deltaSecond)
                        }
                    } else {
                        if (secondBegin > 1) {
                            const delta = secondBegin - 1
                            secondBegin = 1
                            firstBegin += delta * (deltaFirst / deltaSecond)
                        }
                        if (secondFinish < 0) {
                            const delta = -secondFinish
                            secondFinish = 0
                            firstFinish -= delta * (deltaFirst / deltaSecond)
                        }
                    }
                    if (
                        (firstBegin < firstMin && firstMin > 0) ||
                        (sign > 0 && secondBegin < secondMin && secondMin > 0) ||
                        (sign < 0 && secondBegin > secondMax && secondMax < 1)
                    ) {
                        appendExternal(Math.max(0, Math.min(1, firstBegin)), Math.max(0, Math.min(1, secondBegin)))
                    }
                    if (
                        (firstFinish > firstMax && firstMax < 1) ||
                        (sign < 0 && secondFinish < secondMin && secondMin > 0) ||
                        (sign > 0 && secondFinish > secondMax && secondMax < 1)
                    ) {
                        appendExternal(Math.min(1, Math.max(0, firstFinish)), Math.min(1, Math.max(0, secondFinish)))
                    }
                }
            }
        }

        // The solver suppresses nearby consecutive section points but intentionally leaves the parallel
        // parameter buffers in their original order for subsequent extrema selection.
        let removed
        do {
            removed = false
            for (let index = 1; !removed && index < points.length; index += 1) {
                const gap = PolygonInterference.#distance(points[index].point, points[index - 1].point) * 50
                if (gap < secondLength && gap < firstLength) {
                    points.splice(index, 1)
                    removed = true
                }
            }
        } while (removed)

        if (points.length === 1) {
            const point = edgeCrossing ? crossingPoint() : points[0]
            if (!state.self) {
                if (!state.sectionPoints.some((other) => PolygonInterference.#sameSectionOccurrence(point, other))) {
                    state.sectionPoints.push(point)
                }
            } else if (secondIndex - firstIndex !== 1 && (!state.closed || (firstIndex !== 1 && secondIndex !== state.firstSegmentCount))) {
                state.sectionPoints.push(point)
            }
        } else if (points.length >= 2) {
            const zone = []
            if (points.length === 2) {
                PolygonInterference.#insertZonePoint(zone, points[0])
                PolygonInterference.#insertZonePoint(zone, points[1])
            } else {
                const [firstMin, firstMax] = PolygonInterference.#extremaIndexes(firstParameters, points.length)
                PolygonInterference.#insertZonePoint(zone, points[firstMin])
                PolygonInterference.#insertZonePoint(zone, points[firstMax])
                const [secondMin, secondMax] = PolygonInterference.#extremaIndexes(secondParameters, points.length)
                if (secondMin !== firstMin && secondMin !== firstMax) {
                    PolygonInterference.#insertZonePoint(zone, points[secondMin])
                }
                if (secondMax !== firstMin && secondMax !== firstMax) {
                    PolygonInterference.#insertZonePoint(zone, points[secondMax])
                }
            }
            if (edgeCrossing) {
                PolygonInterference.#insertZonePoint(zone, crossingPoint())
            }
            PolygonInterference.#mergeTangentZone(state.tangentZones, zone)
        }
    }

    /**
     * Cleans local tangent zones and removes section points contained in their parameter ranges.
     * @param {{ tolerance: unknown, self: boolean, closed: boolean, firstSegmentCount: number, sectionPoints: never[], tangentZones: never[] }} state Working state shared by this operation.
     * @returns {void} Updates the supplied state.
     */
    static #cleanInterference(state) {
        // The solver declares this flag outside its zone loop; its state carries to later zones.
        let onlyOneSegment = false
        for (let zoneIndex = 0; zoneIndex < state.tangentZones.length; zoneIndex += 1) {
            const zone = state.tangentZones[zoneIndex]
            const range = PolygonInterference.#zoneRanges(zone)
            const deltaFirst = range.first[1] - range.first[0]
            const deltaSecond = range.second[1] - range.second[0]
            if ((deltaFirst < 1 && deltaSecond < 1) || deltaFirst === 0 || deltaSecond === 0) {
                onlyOneSegment = true
            }
            let edgePoint = -1
            let otherPoint = -1
            for (let index = 0; index < zone.length; index += 1) {
                const point = zone[index]
                if (point.incidence <= PolygonInterference.#ANGULAR_PRECISION) {
                    edgePoint = otherPoint = -1
                    break
                }
                if (point.first.dimension === PolygonInterference.#EDGE && point.second.dimension === PolygonInterference.#EDGE) {
                    otherPoint = -1
                    if (edgePoint >= 0) {
                        edgePoint = -1
                        onlyOneSegment = false
                        break
                    }
                    edgePoint = index
                } else if (point.first.dimension !== PolygonInterference.#EXTERNAL && point.second.dimension !== PolygonInterference.#EXTERNAL) {
                    otherPoint = index
                }
            }
            const index = edgePoint >= 0 ? edgePoint : onlyOneSegment ? otherPoint : -1
            if (index >= 0) {
                state.sectionPoints.push(zone[index])
                state.tangentZones.splice(zoneIndex, 1)
                zoneIndex -= 1
            }
        }
        for (let index = 0; index < state.sectionPoints.length; index += 1) {
            const point = state.sectionPoints[index]
            if (state.tangentZones.some((zone) => PolygonInterference.#rangeContains(PolygonInterference.#zoneRanges(zone), point))) {
                state.sectionPoints.splice(index, 1)
                index -= 1
            }
        }
    }

    /**
     * Merges every existing zone with a common range, preserving discovery and insertion order.
     * @param {unknown[]} zones Input zones supplying `splice`.
     * @param {unknown} incoming Incoming used by the operation.
     * @returns {void}
     */
    static #mergeTangentZone(zones, incoming) {
        const range = PolygonInterference.#zoneRanges(incoming)
        const indexes = []
        for (let index = 0; index < zones.length; index += 1) {
            const other = PolygonInterference.#zoneRanges(zones[index])
            if (
                range.first[0] <= other.first[1] &&
                other.first[0] <= range.first[1] &&
                range.second[0] <= other.second[1] &&
                other.second[0] <= range.second[1]
            ) {
                indexes.push(index)
            }
        }
        if (indexes.length === 0) {
            zones.push(incoming)
            return
        }
        const target = zones[indexes[0]]
        for (const point of incoming) {
            PolygonInterference.#insertZonePoint(target, point)
        }
        for (let index = 1; index < indexes.length; index += 1) {
            const sourceIndex = indexes[index] - index + 1
            for (const point of zones[sourceIndex]) {
                PolygonInterference.#insertZonePoint(target, point)
            }
            zones.splice(sourceIndex, 1)
        }
    }

    /**
     * Applies tangency polygon insertion, which does not globally sort or deduplicate points.
     * @param {unknown[]} zone Input zone supplying `unshift`.
     * @param {{ point: unknown, first: { dimension: unknown, segmentIndex: unknown, parameter: unknown }, second: { dimension: unknown, segmentIndex: unknown, parameter: unknown }, incidence: unknown }} point Point used for this evaluation or geometric test.
     * @returns {void}
     */
    static #insertZonePoint(zone, point) {
        const parameter = point.first.segmentIndex - 1 + point.first.parameter
        const range = PolygonInterference.#zoneRanges(zone)
        if (zone.length > 0 && parameter < range.first[1] && parameter >= range.first[0]) {
            zone.unshift(point)
        } else {
            zone.push(point)
        }
        // Ordered tangency region insertion update their stored extrema directly.
        // Recomputing every prior point here makes long tangent zones quadratic.
        PolygonInterference.#extendZoneRanges(range, point)
    }

    /**
     * Returns a zone's inclusive local polygon parameter ranges.
     * @param {unknown} zone Zone used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #zoneRanges(zone) {
        let range = PolygonInterference.#tangentZoneRanges.get(zone)
        if (!range) {
            range = { first: [Number.MAX_VALUE, -Number.MAX_VALUE], second: [Number.MAX_VALUE, -Number.MAX_VALUE] }
            for (const point of zone) {
                PolygonInterference.#extendZoneRanges(range, point)
            }
            PolygonInterference.#tangentZoneRanges.set(zone, range)
        }
        return range
    }

    /**
     * Extends stored parameter extrema without changing discovery or insertion order.
     * @param {number[]} range Parameter interval used by the evaluation.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {void}
     */
    static #extendZoneRanges(range, point) {
        for (const side of ['first', 'second']) {
            const parameter = point[side].segmentIndex - 1 + point[side].parameter
            if (parameter < range[side][0]) {
                range[side][0] = parameter
            }
            if (parameter > range[side][1]) {
                range[side][1] = parameter
            }
        }
    }

    /**
     * Tests the exact inclusive parameter box used by tangency interval containment test.
     * @param {object} range Parameter interval used by the evaluation with `first`, `second`.
     * @param {object} point Point used for this evaluation or geometric test with `first`, `second`.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #rangeContains(range, point) {
        const first = point.first.segmentIndex - 1 + point.first.parameter
        const second = point.second.segmentIndex - 1 + point.second.parameter
        return range.first[0] <= first && first <= range.first[1] && range.second[0] <= second && second <= range.second[1]
    }

    /**
     * Returns the first extrema indexes, including the else-if tie behavior.
     * @param {number[]} values Values used by the operation.
     * @param {number} count Count used by the operation.
     * @returns {number[]} Value.
     */
    static #extremaIndexes(values, count) {
        let min = 0
        let max = 0
        for (let index = 1; index < count; index += 1) {
            if (values[index] < values[min]) {
                min = index
            } else if (values[index] > values[max]) {
                max = index
            }
        }
        return [min, max]
    }

    /**
     * Creates a section point with the two-dimensional occurrence fields.
     * @param {object} point Point used for this evaluation or geometric test.
     * @param {number} firstDimension First dimension used by the operation.
     * @param {number} firstIndex Index or identity for first.
     * @param {number} firstParameter First parameter used by the operation.
     * @param {number} secondDimension Second dimension used by the operation.
     * @param {number} secondIndex Index or identity for second.
     * @param {number} secondParameter Second parameter used by the operation.
     * @param {number} incidence Incidence used by the operation.
     * @returns {{ point: unknown, first: { dimension: unknown, segmentIndex: unknown, parameter: unknown }, second: { dimension: unknown, segmentIndex: unknown, parameter: unknown }, incidence: unknown }} Value.
     */
    static #sectionPoint(point, firstDimension, firstIndex, firstParameter, secondDimension, secondIndex, secondParameter, incidence) {
        return {
            point: point.slice(),
            first: { dimension: firstDimension, segmentIndex: firstIndex, parameter: firstParameter },
            second: { dimension: secondDimension, segmentIndex: secondIndex, parameter: secondParameter },
            incidence
        }
    }

    /**
     * Applies intersection point equality test, which compares types and addresses but not fractions.
     * @param {{ point: unknown, first: { dimension: unknown, segmentIndex: unknown, parameter: unknown }, second: { dimension: unknown, segmentIndex: unknown, parameter: unknown }, incidence: unknown }} first First operand with `first`, `second`.
     * @param {object} second Second operand with `first`, `second`.
     * @returns {boolean} Whether the input meets the section occurrence condition.
     */
    static #sameSectionOccurrence(first, second) {
        return (
            first.first.dimension === second.first.dimension &&
            first.first.segmentIndex === second.first.segmentIndex &&
            first.second.dimension === second.second.dimension &&
            first.second.segmentIndex === second.second.segmentIndex
        )
    }

    /**
     * Builds the non-open 2D bounding box representation of a point chain.
     * @param {number[][]} points Points used by the operation.
     * @param {number} [gap=0] Gap used by the operation.
     * @returns {{ min: number[], max: number[], gap: number, void: boolean }} Value.
     */
    static #polygonBounds(points, gap = 0) {
        const box = {
            min: [Infinity, Infinity],
            max: [-Infinity, -Infinity],
            gap: Math.abs(gap ?? 0),
            void: points.length === 0
        }
        for (const point of points) {
            for (let axis = 0; axis < 2; axis += 1) {
                if (point[axis] < box.min[axis]) {
                    box.min[axis] = point[axis]
                }
                if (point[axis] > box.max[axis]) {
                    box.max[axis] = point[axis]
                }
            }
        }
        return box
    }

    /**
     * Tests non-open 2D bounding box separation with the sum of stored gaps.
     * @param {{ min: number[], max: number[], gap: number, void: boolean }} first First sequence with `min`, `max`, `void`.
     * @param {{ min: number[], max: number[], gap: number, void: boolean }} second Second sequence with `max`, `min`, `void`.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #boxesAreDisjoint(first, second) {
        if (first.void || second.void) {
            return true
        }
        const gap = (first.gap ?? 0) + (second.gap ?? 0)
        return (
            first.min[0] - second.max[0] > gap ||
            second.min[0] - first.max[0] > gap ||
            first.min[1] - second.max[1] > gap ||
            second.min[1] - first.max[1] > gap
        )
    }

    /**
     * Returns the shared segment-box scratch with room for the first-segment slot and one slot per second point.
     * @param {number} pointCount Number of points of the second polygon.
     * @returns {Float64Array} Class-owned scratch; valid until the next compute() call, contents unspecified.
     */
    static #reserveSegmentBoxes(pointCount) {
        const required = 4 * (pointCount + 1)
        if (PolygonInterference.#segmentBoxes.length < required) {
            PolygonInterference.#segmentBoxes = new Float64Array(Math.max(required, PolygonInterference.#segmentBoxes.length * 2))
        }
        return PolygonInterference.#segmentBoxes
    }

    /**
     * Writes the non-open 2D bounding box corners of one segment, with the comparisons of #polygonBounds([start, end]).
     * A NaN or missing coordinate never replaces the running bound, so an all-NaN axis keeps its infinite corner.
     * @param {Float64Array} boxes Destination scratch; receives minU, minV, maxU, maxV at `offset`..`offset + 3`.
     * @param {number} offset First destination index.
     * @param {number[]} start Segment start UV.
     * @param {number[]} end Segment end UV.
     * @returns {void}
     */
    static #writeSegmentBox(boxes, offset, start, end) {
        let minU = Infinity
        let minV = Infinity
        let maxU = -Infinity
        let maxV = -Infinity
        if (start[0] < minU) {
            minU = start[0]
        }
        if (start[0] > maxU) {
            maxU = start[0]
        }
        if (start[1] < minV) {
            minV = start[1]
        }
        if (start[1] > maxV) {
            maxV = start[1]
        }
        if (end[0] < minU) {
            minU = end[0]
        }
        if (end[0] > maxU) {
            maxU = end[0]
        }
        if (end[1] < minV) {
            minV = end[1]
        }
        if (end[1] > maxV) {
            maxV = end[1]
        }
        boxes[offset] = minU
        boxes[offset + 1] = minV
        boxes[offset + 2] = maxU
        boxes[offset + 3] = maxV
    }

    /**
     * Evaluates #boxesAreDisjoint(box, firstSegmentBox) for the first-segment box stored in slot 0.
     * @param {{ min: number[], max: number[], gap?: number, void: boolean }} box Whole-polygon 2D bounding box, used as the first operand.
     * @param {Float64Array} boxes Segment-box scratch whose slot 0 holds the tested segment.
     * @param {number} gap Stored gap of the segment box.
     * @returns {boolean} Whether the two boxes are separated by more than the sum of their gaps.
     */
    static #boxIsDisjointFromSegment(box, boxes, gap) {
        if (box.void) {
            return true
        }
        const sum = (box.gap ?? 0) + gap
        return box.min[0] - boxes[2] > sum || boxes[0] - box.max[0] > sum || box.min[1] - boxes[3] > sum || boxes[1] - box.max[1] > sum
    }

    /**
     * Evaluates #boxesAreDisjoint(firstSegmentBox, secondSegmentBox) for slot 0 and the slot at `offset`.
     * @param {Float64Array} boxes Segment-box scratch written by #writeSegmentBox.
     * @param {number} offset First index of the second segment box.
     * @param {number} gap First segment gap plus second segment gap, added in that order.
     * @returns {boolean} Whether the two segment boxes are separated by more than `gap`.
     */
    static #segmentBoxesAreDisjoint(boxes, offset, gap) {
        return (
            boxes[0] - boxes[offset + 2] > gap ||
            boxes[offset] - boxes[2] > gap ||
            boxes[1] - boxes[offset + 3] > gap ||
            boxes[offset + 1] - boxes[3] > gap
        )
    }

    /**
     * Returns the spacing toward positive infinity for a nonnegative value.
     * @param {number} value Input value to evaluate or validate.
     * @returns {number} Value.
     */
    static #numberEpsilon(value) {
        epsilonFloat[0] = Math.abs(value)
        epsilonInteger[0] += 1n
        return epsilonFloat[0] - Math.abs(value)
    }

    /**
     * Subtracts two planar points component by component.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number[]} Value.
     */
    static #subtract(first, second) {
        return [first[0] - second[0], first[1] - second[1]]
    }

    /**
     * Computes the 2D cross product of `first - second` with `vector`, exactly as
     * `#cross(#subtract(first, second), vector)` but without the difference array.
     * @param {number[]} first Point whose offset is measured.
     * @param {number[]} second Origin of the offset.
     * @param {number[]} vector Segment direction vector.
     * @returns {number} Signed parallelogram area spanned by the offset and `vector`.
     */
    static #crossOfDifference(first, second, vector) {
        return (first[0] - second[0]) * vector[1] - (first[1] - second[1]) * vector[0]
    }

    /**
     * Computes the signed two-dimensional cross product.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #cross(first, second) {
        return first[0] * second[1] - first[1] * second[0]
    }

    /**
     * Computes the two-dimensional scalar product.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #dot(first, second) {
        return first[0] * second[0] + first[1] * second[1]
    }

    /**
     * Computes 2D point's direct square-sum distance without Math.hypot's different rounding.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #distance(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        return Math.sqrt(x * x + y * y)
    }

    /**
     * Interpolates a segment with the operation order used by crossing construction.
     * @param {number[]} start Start used by the operation.
     * @param {number[]} vector Direction or displacement components used by the computation.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number[]} Value produced by the current operation.
     */
    static #pointAlong(start, vector, parameter) {
        return [start[0] + vector[0] * parameter, start[1] + vector[1] * parameter]
    }
}

const epsilonBuffer = new ArrayBuffer(8)
const epsilonFloat = new Float64Array(epsilonBuffer)
const epsilonInteger = new BigUint64Array(epsilonBuffer)
