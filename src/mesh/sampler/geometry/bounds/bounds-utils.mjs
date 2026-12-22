/** Accumulates bounds and coordinate ranges used by surface meshing. */
export class BoundsMath {
    /**
     * Resolves a stable cache key for a STEP surface entity when available.
     *
     * @param {object|null} surfaceEntity STEP surface entity.
     * @returns {string|null} Stable surface entity key.
     * @internal
     */
    static resolveSurfaceEntityCacheKey(surfaceEntity) {
        return Number.isFinite(surfaceEntity?.id) ? `entity:${surfaceEntity.id}` : null
    }

    /**
     * Reports whether a face is represented only by STEP vertex-loop bounds.
     *
     * @param {object} face Topology face descriptor.
     * @returns {boolean} `true` when no trim edges limit the analytic surface.
     * @internal
     */
    static isVertexLoopOnlyFace(face) {
        const bounds = face?.bounds ?? []
        return (
            face?.computedNaturalBoundary === true ||
            (bounds.length > 0 && bounds.every((bound) => bound?.loopType === 'vertex' && (bound?.edges?.length ?? 0) === 0))
        )
    }

    /**
     * Expands one bounding box with a single 3D point.
     *
     * @param {number[]|null|undefined} point Candidate 3D point.
     * @param {number[]} min Bounding-box minimum updated in place.
     * @param {number[]} max Bounding-box maximum updated in place.
     * @returns {void}
     * @internal
     */
    static accumulatePoint(point, min, max) {
        if (!Array.isArray(point) || point.length < 3) {
            return
        }

        for (let axis = 0; axis < 3; axis += 1) {
            min[axis] = Math.min(min[axis], point[axis])
            max[axis] = Math.max(max[axis], point[axis])
        }
    }

    /**
     * Clones a cached bounding box to keep callers from mutating shared cache entries.
     *
     * @param {{min: number[], max: number[]}|null} boundingBox Cached bounding box.
     * @returns {{min: number[], max: number[]}|null} Independent bounding-box copy.
     * @internal
     */
    static clone(boundingBox) {
        if (!boundingBox) {
            return null
        }

        return {
            min: boundingBox.min.slice(),
            max: boundingBox.max.slice()
        }
    }

    /**
     * Clones a cached bounding box with its source marker.
     *
     * @param {{min: number[], max: number[], source?: string}|null} boundingBox Cached bounding box.
     * @returns {{min: number[], max: number[], source?: string}|null} Independent bounding-box copy.
     * @internal
     */
    static cloneWithSource(boundingBox) {
        const clone = BoundsMath.clone(boundingBox)
        if (!clone || !boundingBox?.source) {
            return clone
        }

        return {
            ...clone,
            source: boundingBox.source
        }
    }
}
