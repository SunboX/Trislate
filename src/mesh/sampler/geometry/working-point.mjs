import { MeshingScopeTable } from '../../../brep/transfer/step-meshing-scope.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'

/**
 * Compares sampled coordinates with the immutable numeric snapshots retained as their provenance.
 * The checks run on every polygon-node ownership change, so they avoid per-call callbacks.
 */
export class CoordinateSnapshot {
    /**
     * Tests whether every present slot of `values` strictly equals the same slot of `expected`.
     * This is exactly `values.every((value, axis) => value === expected[axis])`: the length is
     * read once, missing slots of `values` are skipped, `0 === -0` holds and NaN never matches.
     * @param {ArrayLike<number>} values Current coordinates, such as a sampled point.
     * @param {ArrayLike<number>} expected Retained coordinate snapshot indexed like `values`.
     * @returns {boolean} Whether the current coordinates still equal the snapshot.
     */
    static matches(values, expected) {
        const length = values.length
        for (let axis = 0; axis < length; axis += 1) {
            if (axis in values && values[axis] !== expected[axis]) {
                return false
            }
        }
        return true
    }

    /**
     * Tests every present slot of `values` against the corresponding retained snapshot slot after
     * dividing that slot by `scale`, exactly as `values.every((value, axis) => value === working[axis] / scale)`.
     * @param {ArrayLike<number>} values Current source-unit coordinates.
     * @param {ArrayLike<number>} working Retained working-unit coordinates.
     * @param {number} scale Working units per source unit.
     * @returns {boolean} Whether every present coordinate equals its converted working coordinate.
     */
    static matchesScaled(values, working, scale) {
        const length = values.length
        for (let axis = 0; axis < length; axis += 1) {
            if (axis in values && values[axis] !== working[axis] / scale) {
                return false
            }
        }
        return true
    }
}

/** Tracks working positions along with their public document coordinates. */
export class WorkingPoint {
    static #retainedPoints = new MeshingScopeTable()

    /**
     * Records a freshly evaluated 3D polygon node in source and transferred units.
     * Exact coordinate clones can share these private numeric snapshots. A later
     * physical-vertex registration belongs only to the particular topological point.
     * @param {number[]} point Fresh curve point evaluation in source coordinates.
     * @param {number[]} working curve point evaluation in working coordinates.
     * @param {number} scale Transfer factor.
     * @returns {number[]} Original source point.
     */
    static retainEvaluated(point, working, scale) {
        const coordinates = [point[0], point[1], point[2]]
        const workingPoint = working === point ? coordinates : [working[0], working[1], working[2]]
        WorkingPoint.#retainedPoints.set(point, { coordinates, workingPoint, scale })
        return point
    }

    /**
     * Retains the transferred XYZ before conversion to source coordinates.
     * @param {number[]} point Source-coordinate sample.
     * @param {number[]} workingPoint Transferred local XYZ.
     * @param {number} scale Working units per source length unit.
     * @param {number[]|null} [registeredPoint=null] Placed curve point evaluation registration, when poles were transformed first.
     * @param {number[][]|null} [location=null] Location used to construct that registered curve.
     * @param {boolean} [physicalVertex=false] Whether this is a generated physical replacement vertex.
     * @returns {number[]} Original source-coordinate sample.
     */
    static retain(point, workingPoint, scale, registeredPoint = null, location = null, physicalVertex = false) {
        const previous = WorkingPoint.#retainedPoints.get(point)
        if (previous?.physicalVertex && previous.scale === scale && CoordinateSnapshot.matches(point, previous.coordinates)) {
            // Edge discretization retains vertex position at each replacement edge endpoint.
            // A later merged view of the original edge must not evaluate that vertex
            // as an ordinary interior point on the source circle.
            physicalVertex = true
            workingPoint = previous.workingPoint
        }
        // Repeated edge incidences can register the same polygon node again. Preserve any
        // location change, physical vertex replacement or change to a signed coordinate.
        if (
            previous && previous.scale === scale && Boolean(previous.physicalVertex) === physicalVertex &&
            !registeredPoint && !location && !previous.registeredPoint && !previous.location &&
            WorkingPoint.#sameStoredPoint(point, previous.coordinates) && WorkingPoint.#sameStoredPoint(workingPoint, previous.workingPoint)
        ) {
            return point
        }
        const coordinates = point.slice()
        WorkingPoint.#retainedPoints.set(point, {
            physicalVertex,
            coordinates,
            workingPoint: workingPoint === point ? coordinates : workingPoint.slice(),
            scale,
            registeredPoint: registeredPoint?.slice(),
            location: location?.map((row) => row.slice())
        })
        return point
    }

    /**
     * Reads unchanged transferred coordinates in the requested unit context.
     * @param {number[]} point Source-coordinate sample.
     * @param {number} scale Requested working units per source length unit.
     * @returns {number[]|null} XYZ, or null for stale/missing provenance.
     */
    static read(point, scale) {
        const retained = WorkingPoint.#retainedPoints.get(point)
        return retained && retained.scale === scale && CoordinateSnapshot.matches(point, retained.coordinates)
            ? retained.workingPoint.slice()
            : null
    }

    /**
     * Returns the identity of a point's current registration, for comparison only.
     * Every registration is a new immutable record, so an unchanged identity proves unchanged provenance.
     * @param {number[]|undefined} point Source-coordinate sample.
     * @returns {object|undefined} Opaque registration identity, or undefined for an unregistered point.
     */
    static registration(point) {
        return WorkingPoint.#retainedPoints.get(point)
    }

    /**
     * Tests whether any working provenance, current or stale, was ever recorded for a point.
     * @param {number[]} point Source-coordinate point.
     * @returns {boolean} Whether a record exists.
     */
    static isRetained(point) {
        return WorkingPoint.#retainedPoints.get(point) !== undefined
    }

    /**
     * Tests whether a reader gets the same working coordinates from a point as from an unregistered copy of it,
     * which it scales itself.
     * @param {number[]} point Source-coordinate point.
     * @returns {boolean} Whether the point has no current provenance, or ordinary provenance equal to its scaled coordinates.
     */
    static readsAsScaled(point) {
        const retained = WorkingPoint.#retainedPoints.get(point)
        if (!retained || !CoordinateSnapshot.matches(point, retained.coordinates)) {
            return true
        }
        return (
            !retained.physicalVertex &&
            !retained.registeredPoint &&
            retained.workingPoint.length === point.length &&
            point.every((value, axis) => Object.is(value * retained.scale, retained.workingPoint[axis]))
        )
    }

    /**
     * Resolves the local node stored by face mesh attachment for an identity face location.
     * A placed curve can differ from a scaled local evaluation even at identity. Its
     * registration takes priority over an explicit sampler position and ordinary XYZ.
     * @param {number[]} point Sampler node in document units.
     * @param {number} scale Working units per document unit.
     * @param {number[][]} location Identity face placement, including the signs of zero components.
     * @param {number[]|null|undefined} computedPosition Optional sampler-supplied working XYZ.
     * @returns {number[]} The sampler node at unit scale, its supplied position, or independent transferred XYZ.
     */
    static readForIdentityLocation(point, scale, location, computedPosition) {
        const retained = WorkingPoint.#retainedPoints.get(point)
        if (retained && retained.scale === scale && CoordinateSnapshot.matches(point, retained.coordinates)) {
            if (retained.registeredPoint && WorkingPoint.#sameLocation(location, retained.location)) {
                return retained.registeredPoint.slice()
            }
            return computedPosition ?? retained.workingPoint.slice()
        }
        return computedPosition ?? (scale === 1 ? point : point.map((value) => value * scale))
    }

    /**
     * Checks each component used to identify a curve registration at a face location.
     * @param {number[][]} location Current face location.
     * @param {number[][]|undefined} saved Location snapshot of the registered curve, if any.
     * @returns {boolean} Whether the registration is at this exact placement.
     */
    static #sameLocation(location, saved) {
        return location.every((row, axis) => row.every((value, column) => Object.is(value, saved?.[axis]?.[column])))
    }

    /**
     * Reads a curve registration already evaluated after transforming its stored poles.
     * @param {number[]} point Unchanged source sample.
     * @param {number} scale Requested working scale.
     * @param {number[][]} location Face location used by face mesh attachment.
     * @returns {number[]|null} Registered occurrence-space XYZ, or absent/stale provenance.
     */
    static readRegistered(point, scale, location) {
        const retained = WorkingPoint.#retainedPoints.get(point)
        if (
            !retained?.registeredPoint ||
            retained.scale !== scale ||
            !CoordinateSnapshot.matches(point, retained.coordinates) ||
            !WorkingPoint.#sameLocation(location, retained.location)
        ) {
            return null
        }
        return retained.registeredPoint.slice()
    }

    /**
     * Copies XYZ only when both coordinate snapshots remain unchanged.
     * @param {number[]} source Original sample.
     * @param {number[]} target Coordinate copy, possibly replaced by a topological vertex.
     * @returns {number[]} Target sample.
     */
    static copy(source, target) {
        if (source === target) {
            return target
        }
        const retained = WorkingPoint.#retainedPoints.get(source)
        if (
            retained &&
            CoordinateSnapshot.matches(source, retained.coordinates) &&
            CoordinateSnapshot.matches(target, source)
        ) {
            const previous = WorkingPoint.#retainedPoints.get(target)
            // All retained records own their numeric values. Replacing the registration
            // of one point installs a new record without modifying another polygon node.
            if (WorkingPoint.#sameStoredPoint(target, retained.coordinates)) {
                if (previous === retained) {
                    return target
                }
                if (
                    !previous?.physicalVertex ||
                    previous.scale !== retained.scale ||
                    !CoordinateSnapshot.matches(target, previous.coordinates)
                ) {
                    WorkingPoint.#retainedPoints.set(target, retained)
                    return target
                }
            }
            WorkingPoint.retain(target, retained.workingPoint, retained.scale, retained.registeredPoint, retained.location, retained.physicalVertex)
        }
        return target
    }

    /**
     * Marks a generated seam vertex whose retained working point belongs to the replacement topology.
     * @param {number[]} point Source-coordinate vertex.
     * @param {number} scale Working units per source unit.
     * @returns {number[]} Original point.
     */
    static markRetainedPhysicalVertex(point, scale) {
        const retained = WorkingPoint.#retainedPoints.get(point)
        if (retained && retained.scale === scale && CoordinateSnapshot.matches(point, retained.coordinates)) {
            if (!retained.physicalVertex) {
                WorkingPoint.#retainedPoints.set(point, { ...retained, physicalVertex: true })
            }
        } else {
            WorkingPoint.retain(point, point.map((value) => value * scale), scale, null, null, true)
        }
        return point
    }

    /**
     * Checks whether an unchanged sample is a retained physical replacement vertex.
     * @param {number[]} point Source-coordinate sample.
     * @param {number} scale Working units per source unit.
     * @returns {boolean} Whether the physical vertex provenance is valid.
     */
    static isRetainedPhysicalVertex(point, scale) {
        const retained = WorkingPoint.#retainedPoints.get(point)
        return !!(retained?.physicalVertex && retained.scale === scale && CoordinateSnapshot.matches(point, retained.coordinates))
    }

    /**
     * Retains healed edge vertices and serializable working-coordinate provenance.
     * @param {object} edge Edge containing source-coordinate start/end arrays.
     * @param {number[][]} workingPoints Transferred start/end vertex coordinates.
     * @param {number} scale Working units per source length unit.
     * @returns {object} Original edge with retained vertex coordinates.
     */
    static retainEdgeVertices(edge, workingPoints, scale) {
        edge.storedWorkingVertices = {
            scale,
            points: [edge.start, edge.end].map((point, index) => {
                WorkingPoint.retain(point, workingPoints[index], scale)
                return [point, workingPoints[index].slice()]
            })
        }
        return edge
    }

    /**
     * Restores unchanged healed vertices after a mesh job crosses a worker boundary.
     * @param {object} face Face with serializable transferred vertex provenance.
     * @param {number} scale Working units per source length unit.
     * @returns {void}
     */
    static restoreEdgeVertices(face, scale) {
        for (const bound of face?.bounds ?? []) {
            const vertex = bound.storedWorkingVertex
            if (vertex?.scale === scale && bound.vertex?.every((value, axis) => value === vertex.point[axis] / scale)) {
                WorkingPoint.retain(bound.vertex, vertex.point, scale)
            }
            for (const edge of bound.edges ?? []) {
                WorkingPoint.#restoreEdgePointRecord(edge.storedWorkingVertices, scale)
                WorkingPoint.#restoreEdgePointRecord(edge.compositeWorkingVertices, scale)
            }
        }
    }

    /**
     * Checks all three stored scalar components, including signed zeros, before sharing a private snapshot.
     * @param {number[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {boolean} Whether the input meets the stored point condition.
     */
    static #sameStoredPoint(first, second) {
        if (first.length !== 3 || second.length !== 3) {
            return false
        }
        for (let axis = 0; axis < 3; axis += 1) {
            const stored = first[axis]
            const other = second[axis]
            // SameValue spelled as comparisons, so both binary64 components stay unboxed instead of becoming
            // heap numbers for an Object.is() call: strictly equal values differ only as +0 and -0, whose
            // reciprocals have opposite signs, and unequal values agree only when both are NaN.
            if (stored === other) {
                if (stored === 0 && 1 / stored !== 1 / other) {
                    return false
                }
            } else if (stored === stored || other === other) {
                return false
            }
        }
        return true
    }

    /**
     * Restores one immutable snapshot only when its source coordinates still agree.
     *
     * @param {object|null} retained Serializable vertex provenance.
     * @param {number} scale Working-coordinate scale.
     * @returns {void}
     * @private
     */
    static #restoreEdgePointRecord(retained, scale) {
        if (retained?.scale !== scale) {
            return
        }
        for (const [point, working] of retained.points) {
            if (CoordinateSnapshot.matchesScaled(point, working, scale)) {
                WorkingPoint.retain(point, working, scale)
            }
        }
    }
}

/** Classifies and evaluates circular surface boundary descriptions. */
export class CircularBoundGeometry {
    /**
     * Linearly interpolates between two scalar values.
     *
     * @param {number} a Start value.
     * @param {number} b End value.
     * @param {number} t Interpolation factor.
     * @returns {number} Interpolated value.
     * @internal
     */
    static lerp(a, b, t) {
        return a + (b - a) * t
    }

    /**
     * Converts a scalar value between two supported length units.
     *
     * @param {number} value Scalar value to convert.
     * @param {string} sourceUnitName Source unit label.
     * @param {string} targetUnitName Target unit label.
     * @returns {number} Converted scalar value.
     * @internal
     */
    static convertBetweenUnits(value, sourceUnitName, targetUnitName) {
        return LengthUnitUtils.convertValue(value, sourceUnitName, targetUnitName)
    }

    /**
     * Returns the oriented plane normal for a face.
     *
     * @param {object} surface Analytic plane descriptor.
     * @param {boolean} sameSense STEP face orientation flag.
     * @returns {number[]} Oriented surface normal.
     * @internal
     */
    static orientedSurfaceNormal(surface, sameSense) {
        const normal = surface.zAxis.slice()
        return sameSense ? normal : normal.map((value) => -value)
    }
}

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

/**
 * Retains ellipse point evaluation after STEP scales its frame and radii into working units.
 * Evaluating first and scaling the resulting point changes cancellation and
 * the triangle area vectors used by indexed triangulation's stored normals.
 * @param {object} ellipse Ellipse descriptor in source units.
 * @param {number} parameter Retained curve parameter.
 * @param {object} settings Unit transfer settings.
 * @returns {number[]} Source point carrying the original transferred XYZ.
 */
export function evaluateTransferredEllipsePoint(ellipse, parameter, settings) {
    const scale = Number(settings.lengthUnitScale) || 1
    const working = {
        ...ellipse,
        origin: ellipse.origin.map((value) => value * scale),
        majorRadius: ellipse.majorRadius * scale,
        minorRadius: ellipse.minorRadius * scale
    }
    return WorkingPoint.retain(AnalyticGeometry.evaluateEllipsePoint(ellipse, parameter), AnalyticGeometry.evaluateEllipsePoint(working, parameter), scale)
}

/**
 * Applies parameter range update to a sampled interval.
 * Periodic support caps its length while retaining the first parameter;
 * nonperiodic support intersects an overlapping geometric interval.
 * @param {number[]} discrete Mutable sampled first/last parameters.
 * @param {number[]} geometric Natural support bounds.
 * @param {boolean} periodic Whether the underlying adaptor is periodic.
 * @returns {void}
 */
export function adjustSurfaceRange(discrete, geometric, periodic) {
    if (discrete[0] < geometric[0] || discrete[1] > geometric[1]) {
        if (periodic) {
            if (discrete[1] - discrete[0] > geometric[1] - geometric[0]) {
                discrete[1] = discrete[0] + geometric[1] - geometric[0]
            }
        } else if (discrete[0] < geometric[1] && discrete[1] > geometric[0]) {
            discrete[0] = Math.max(discrete[0], geometric[0])
            discrete[1] = Math.min(discrete[1], geometric[1])
        }
    }
}
