import { CoordinateSnapshot } from './coordinate-snapshot.mjs'
import { MeshingScopeTable } from '../../../brep/transfer/meshing-scope-table.mjs'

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
