/** Tracks UV values and their retained working coordinates. */
export class WorkingUv {
    /**
     * Creates an owned two-coordinate UV with six private numeric provenance fields.
     * No caller arrays are retained: the same exact document/working coordinates and
     * unit scales are copied directly, including signed zero. Mutable caller arrays
     * require an independent snapshot of the working coordinates.
     * @param {number} u Document U.
     * @param {number} v Document V.
     * @param {number} workingU Transferred U.
     * @param {number} workingV Transferred V.
     * @param {number} scaleU Working units per document U.
     * @param {number} scaleV Working units per document V.
     * @returns {number[]} Fresh document UV with independently retained provenance.
     */
    static create(u, v, workingU, workingV, scaleU, scaleV) {
        return new OwnedUv([u, v], { u, v, workingU, workingV, scaleU, scaleV })
    }

    /**
     * Converts a curve adaptor's working point to its two document-space ordinates.
     * Topology access stores the transferred 2D point before the unit conversion. A
     * temporary topology repair box only reads the converted point once. A mesh sample
     * also retains the original ordinates and a copy of the complete unit scale.
     * @param {number[]} point Working-unit result from 2D curve point evaluation.
     * @param {number[]} scale Working units per document ordinate.
     * @param {boolean} retain Whether the consumer needs the working coordinates later.
     * @returns {number[]} Newly owned document UV, with provenance when requested.
     */
    static fromWorkingPoint(point, scale, retain) {
        const u = point[0] / scale[0]
        const v = point[1] / scale[1]
        const uv = [u, v]
        if (!retain) {
            return uv
        }
        // Keep the copied scale's full layout just as retain() does, including sparse
        // or additional ordinates supplied by standalone pcurve callers.
        return new OwnedUv(uv, { coordinates: [u, v], workingUv: [point[0], point[1]], scale: scale.slice() })
    }

    /**
     * Retains the exact transferred UV before conversion to document coordinates.
     * @param {number[]} uv Document UV array.
     * @param {number[]} workingUv Transferred UV evaluated from the working coefficients.
     * @param {number[]} scale Working units per document UV unit.
     * @returns {number[]} Original document UV array.
     */
    static retain(uv, workingUv, scale) {
        OwnedUv.store(uv, { coordinates: uv.slice(), workingUv: workingUv.slice(), scale: scale.slice() })
        return uv
    }

    /**
     * Reads unchanged working coordinates expressed in the requested transferred units.
     * @param {number[]} uv Document UV array.
     * @param {number[]} scale Requested working units per document UV unit.
     * @returns {number[]|null} Exact working UV, or null when provenance is unavailable or stale.
     */
    static read(uv, scale) {
        const retained = OwnedUv.lookup(uv)
        if (!retained) {
            return null
        }
        if (retained.coordinates) {
            return WorkingUv.#matchesStoredValues(uv, retained.coordinates) && WorkingUv.#matchesStoredValues(scale, retained.scale)
                ? retained.workingUv.slice()
                : null
        }
        return WorkingUv.#matchesPair(uv, retained.u, retained.v) && WorkingUv.#matchesPair(scale, retained.scaleU, retained.scaleV)
            ? [retained.workingU, retained.workingV]
            : null
    }

    /**
     * Copies UV coordinates and their unchanged provenance through mesh ownership changes.
     * @param {number[]} uv Document UV array.
     * @returns {number[]} Independent document UV array.
     */
    static clone(uv) {
        const copy = uv.slice()
        const retained = OwnedUv.lookup(uv)
        if (
            retained &&
            WorkingUv.#hasOwnSourceCoordinates(uv, copy.length) &&
            (retained.coordinates
                ? WorkingUv.#matchesStoredValues(copy, retained.coordinates)
                : WorkingUv.#matchesPair(copy, retained.u, retained.v))
        ) {
            // Copy the provenance of the coordinates actually materialized by slice. A source accessor
            // may report a different value on a second read. The comparison above proves the copy holds
            // exactly the snapshot's coordinates, and snapshots own their arrays and are never mutated,
            // so the copy shares the snapshot just as createRetainer's installer does.
            OwnedUv.store(copy, retained)
        }
        return copy
    }

    /**
     * Reports whether a new clone of `uv` would repeat a retained clone in every observable value.
     * Coordinates are compared by SameValue. Provenance that clone() would drop counts as absent.
     * @param {number[]} uv Document UV about to be cloned.
     * @param {number[]} retained Unmodified result of an earlier clone().
     * @returns {boolean} Whether both hold the same coordinates and the same working provenance.
     */
    static repeatsClone(uv, retained) {
        if (uv.length !== retained.length || !uv.every((value, axis) => Object.is(value, retained[axis]))) {
            return false
        }
        const candidate = OwnedUv.lookup(uv)
        const current =
            candidate &&
            WorkingUv.#hasOwnSourceCoordinates(uv, uv.length) &&
            (candidate.coordinates
                ? WorkingUv.#matchesStoredValues(uv, candidate.coordinates)
                : WorkingUv.#matchesPair(uv, candidate.u, candidate.v))
                ? candidate
                : undefined
        const previous = OwnedUv.lookup(retained)
        if (current === previous || !current || !previous) {
            return current === previous
        }
        if (current.coordinates && previous.coordinates) {
            return (
                WorkingUv.#matchesStoredValues(current.workingUv, previous.workingUv) &&
                WorkingUv.#matchesStoredValues(current.scale, previous.scale)
            )
        }
        if (current.coordinates || previous.coordinates) {
            // read(), clone() and createRetainer() treat a dense pair alike in both snapshot layouts.
            const [arrays, fields] = current.coordinates ? [current, previous] : [previous, current]
            return (
                WorkingUv.#matchesPair(arrays.workingUv, fields.workingU, fields.workingV) &&
                WorkingUv.#matchesPair(arrays.scale, fields.scaleU, fields.scaleV)
            )
        }
        return (
            WorkingUv.#sameCoordinate(current.workingU, previous.workingU) &&
            WorkingUv.#sameCoordinate(current.workingV, previous.workingV) &&
            WorkingUv.#sameCoordinate(current.scaleU, previous.scaleU) &&
            WorkingUv.#sameCoordinate(current.scaleV, previous.scaleV)
        )
    }

    /**
     * Captures unchanged working UV provenance for independently materialized cache copies.
     * The private snapshot contains only copied numbers, and is never exposed or mutated.
     * A factory can retain it without retaining the source UV or its owning projection.
     * @param {number[]} uv Source UV whose array layout is copied independently.
     * @returns {(function(number[]): number[])|null} Provenance installer, or null for stale/unsupported coordinates.
     */
    static createRetainer(uv) {
        const retained = OwnedUv.lookup(uv)
        if (!retained || uv.length < 2 || uv.length !== (retained.coordinates ? retained.coordinates.length : 2)) {
            return null
        }
        for (let axis = 0; axis < uv.length; axis += 1) {
            if (retained.coordinates && !Object.hasOwn(retained.coordinates, axis)) {
                return null
            }
            const descriptor = Object.getOwnPropertyDescriptor(uv, axis)
            const value = retained.coordinates ? retained.coordinates[axis] : axis === 0 ? retained.u : retained.v
            if (!descriptor || !('value' in descriptor) || !WorkingUv.#sameCoordinate(descriptor.value, value)) {
                return null
            }
        }
        return WorkingUv.#workingUvRetainer(retained)
    }

    /**
     * Compares exact transferred coordinates and preserves the existing rejection of NaN.
     * @param {unknown} value Input value to evaluate or validate.
     * @param {unknown} expected Expected used by the operation.
     * @returns {boolean} Whether the input meets the coordinate condition.
     */
    static #sameCoordinate(value, expected) {
        return value === expected && (value !== 0 || Object.is(value, expected))
    }

    /**
     * Checks a physical 2D point against both of its dense ordinates.
     * @param {number[]} values Values used by the operation.
     * @param {unknown} first First operand in the calculation.
     * @param {unknown} second Second operand in the calculation.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #matchesPair(values, first, second) {
        return (
            values.length === 2 &&
            Object.hasOwn(values, 0) &&
            Object.hasOwn(values, 1) &&
            WorkingUv.#sameCoordinate(values[0], first) &&
            WorkingUv.#sameCoordinate(values[1], second)
        )
    }

    /**
     * Also preserves complete numeric layouts such as three-component stored pcurve poles.
     * @param {number[]} values Values used by the operation.
     * @param {unknown[]} stored Stored used by the operation.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #matchesStoredValues(values, stored) {
        if (stored.length < 2 || values.length !== stored.length) {
            return false
        }
        if (stored.length === 2) {
            return Object.hasOwn(stored, 0) && Object.hasOwn(stored, 1) && WorkingUv.#matchesPair(values, stored[0], stored[1])
        }
        for (let axis = 0; axis < stored.length; axis++) {
            if (!Object.hasOwn(stored, axis) || !Object.hasOwn(values, axis) || !WorkingUv.#sameCoordinate(values[axis], stored[axis])) {
                return false
            }
        }
        return true
    }

    /**
     * Array.prototype.slice can materialize an inherited ordinate when the source is sparse.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @param {number} length Length used by the operation.
     * @returns {boolean} Whether the input meets the own source coordinates condition.
     */
    static #hasOwnSourceCoordinates(uv, length) {
        if (uv.length !== length) {
            return false
        }
        if (length === 2) {
            return Object.hasOwn(uv, 0) && Object.hasOwn(uv, 1)
        }
        for (let axis = 0; axis < length; axis++) {
            if (!Object.hasOwn(uv, axis)) {
                return false
            }
        }
        return true
    }

    /**
     * Captures only immutable private numbers, never the source UV or projection.
     * @param {import('./types.mjs').WorkingUvSnapshot} retained Unmodified snapshot to share with the copy.
     * @returns {(copy: number[]) => number[]} Installs provenance on a copied vector and returns that vector.
     */
    static #workingUvRetainer(retained) {
        return (copy) => {
            OwnedUv.store(copy, retained)
            return copy
        }
    }
}

/** Supplies an existing coordinate array as the receiver of the private snapshot field. */
class UvCoordinates {
    /**
     * Preserves the identity, prototype and public properties of the coordinate array.
     * @param {number[]} uv Document-space coordinates receiving the private snapshot.
     */
    constructor(uv) {
        return uv
    }
}

/** Stores the private working coordinates on the exact UV object, including frozen arrays. */
class OwnedUv extends UvCoordinates {
    #snapshot

    /**
     * JavaScript installs derived private fields on the object returned by super().
     * The private snapshot survives freezing while remaining invisible to reflection and structured clones.
     * @param {number[]} uv Document coordinates newly allocated or retained from a caller.
     * @param {import('./types.mjs').WorkingUvSnapshot} snapshot Private independently retained coordinates and unit scale.
     */
    constructor(uv, snapshot) {
        super(uv)
        this.#snapshot = snapshot
    }

    /**
     * Retrieves the owned snapshot, including provenance installed on an external array.
     * @param {number[]} uv Document coordinates.
     * @returns {import('./types.mjs').WorkingUvSnapshot|undefined} Associated snapshot if any.
     */
    static lookup(uv) {
        return uv !== null && (typeof uv === 'object' || typeof uv === 'function') && #snapshot in uv ? uv.#snapshot : undefined
    }

    /**
     * Replaces the snapshot or installs its private field on a previously unmarked vector.
     * @param {number[]} uv Document coordinates receiving the snapshot.
     * @param {import('./types.mjs').WorkingUvSnapshot} snapshot Private owned values.
     * @returns {void}
     */
    static store(uv, snapshot) {
        if (#snapshot in uv) {
            uv.#snapshot = snapshot
        } else {
            new OwnedUv(uv, snapshot)
        }
    }
}
