import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'

/** Retains and releases planar tolerances published during transfer. */
export class PlanarToleranceCache {
    static #shapeReads = new WeakMap()

    /**
     * Opens the initial shape bounding box calculation/maximum face tolerance reads of a transferred STEP shape.
     * The normal tolerance Map retains its existing per-budget entries and semantics.
     * @returns {Map} New import-owned tolerance cache.
     */
    static createTransferredToleranceCache() {
        const cache = new Map()
        PlanarToleranceCache.#shapeReads.set(cache, new WeakMap())
        return cache
    }

    /**
     * Ends this read-only phase before edge discretization can amend any physical polygons or tolerances.
     * Caller-supplied maps and later free shapes retain independent meshing state.
     * @param {Map|undefined} cache Tolerance cache used when building the first shape.
     * @returns {void}
     */
    static releaseTransferredTolerances(cache) {
        PlanarToleranceCache.#shapeReads.delete(cache)
    }

    /**
     * Reads the same planar edge representation before any meshing step can amend this shape.
     * Only an actual 2D line has the same 2D curve with and without finite adaptor bounds.
     * @param {object} edge Physical occurrence in the transferred shape.
     * @param {object} surface Planar support.
     * @param {object} options Owning face and precision.
     * @param {number} scale Source to working coordinate factor.
     * @param {boolean} [requireStraight=false] Require the unbounded straight projection used by the planar box.
     * @returns {number|null} Previously validated tolerance in source units, or no matching representation.
     */
    static readTransferredTolerance(edge, surface, options, scale, requireStraight = false) {
        const lifetime = StepMeshingScope.capturePrivateStepGeometryInput(surface)
        if (!lifetime) {
            return null
        }
        const record = PlanarToleranceCache.#shapeReads.get(Object.getOwnPropertyDescriptor(options, 'toleranceCache')?.value)?.get(edge)
        if (
            !record ||
            record.lifetime !== lifetime ||
            record.surface !== surface ||
            record.face !== options.owningFace ||
            record.curve !== edge.curve ||
            record.orientation !== edge.curveMatchesEdgeOrientation ||
            !Object.is(record.scale, scale) ||
            !Object.is(record.precision, options.modelPrecision) ||
            !Object.is(record.healed, edge.healedEdgeTolerance) ||
            (requireStraight && !record.straight)
        ) {
            return null
        }

        const working = edge.workingParameterScale === scale && Array.isArray(edge.workingParameterRange)
        const range = working ? edge.workingParameterRange : PlanarToleranceCache.#physicalSourceRange(edge)
        if (
            working !== record.working ||
            Boolean(range) !== record.explicit ||
            !Object.is(range?.[0], record.first) ||
            !Object.is(range?.[1], record.last)
        ) {
            return null
        }
        if (!range && (!PlanarToleranceCache.#samePoint(edge.start, record.start) || !PlanarToleranceCache.#samePoint(edge.end, record.end))) {
            return null
        }
        return record.value
    }

    /**
     * Retains a successful topology repair same-parameter measurement on the physical edge and its plane.
     * Parsed surfaces remain read-only during this import. Working or source 3D curve intervals and
     * basis-oriented physical vertices identify the transferred trim that was actually validated.
     * @param {object} edge Physical occurrence in the transferred shape.
     * @param {object} surface Planar support.
     * @param {object} options Owning face and precision.
     * @param {number} scale Source to working coordinate factor.
     * @param {number} value Measured tolerance in source units.
     * @param {boolean} straight Whether preserving the original parameters produced a straight 2D curve.
     * @returns {void}
     */
    static retainTransferredTolerance(edge, surface, options, scale, value, straight) {
        const lifetime = StepMeshingScope.capturePrivateStepGeometryInput(surface)
        if (!lifetime) {
            return
        }
        const owners = PlanarToleranceCache.#shapeReads.get(Object.getOwnPropertyDescriptor(options, 'toleranceCache')?.value)
        if (!owners || !options.owningFace || !Number.isFinite(value)) {
            return
        }
        const working = edge.workingParameterScale === scale && Array.isArray(edge.workingParameterRange)
        const range = working ? edge.workingParameterRange : PlanarToleranceCache.#physicalSourceRange(edge)
        if (range && (!Number.isFinite(range[0]) || !Number.isFinite(range[1]))) {
            return
        }
        owners.set(edge, {
            lifetime,
            surface,
            face: options.owningFace,
            curve: edge.curve,
            orientation: edge.curveMatchesEdgeOrientation,
            scale,
            precision: options.modelPrecision,
            healed: edge.healedEdgeTolerance,
            working,
            explicit: Boolean(range),
            first: range?.[0],
            last: range?.[1],
            start: range ? null : edge.start.slice(),
            end: range ? null : edge.end.slice(),
            value,
            straight
        })
    }

    /**
     * Returns the explicit two-ended document interval accepted by STEP edge transfer.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `transferredParameterRange`.
     * @returns {unknown[]|null} Value, or null when unavailable.
     */
    static #physicalSourceRange(edge) {
        const range = edge.transferredParameterRange
        return Array.isArray(range) && range.length === 2 ? range : null
    }

    /**
     * Compares the original (possibly signed-zero) physical coordinates retained for an implicit edge range.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {boolean} Whether the input meets the point condition.
     */
    static #samePoint(first, second) {
        return Object.is(first[0], second[0]) && Object.is(first[1], second[1]) && Object.is(first[2], second[2])
    }
}
