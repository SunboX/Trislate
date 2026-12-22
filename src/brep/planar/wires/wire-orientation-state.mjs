/** Resolves and applies planar wire reversal with the owner orientation taken into account. */
export class PlanarWireReversal {
    /**
     * Resolves the local wire orientation visited on a forward generated meshing face.
     * STEP face transfer composes raw EDGE_LOOP sense with its face; ordered wire data
     * later publishes a forward wire containing already oriented occurrences.
     * Shape traversal visits that rebuilt wire on a forward face, so its
     * original STEP face sense must not be composed a second time.
     * @param {object} face Source face and its original STEP sense.
     * @param {object} bound Source bound or a rebuilt local wire.
     * @returns {boolean} Whether meshing reverses the stored occurrence sequence.
     */
    static resolveWireReversal(face, bound) {
        if (bound.localWireOrientation === 'forward') {
            return false
        }
        if (bound.localWireOrientation === 'reversed') {
            return true
        }
        return (face.sameSense !== false) !== (bound.sameSense !== false)
    }

    /**
     * Reverses a local wire occurrence while retaining its stored edge identities.
     * Topology repair orientation repair changes the working traversal independently of
     * the original STEP bound flag; both forms must retain that same reversal.
     * @param {object} bound Original bound or rebuilt local wire occurrence.
     * @returns {object} Bound with reversed source and local working orientation.
     */
    static reverseWireOrientation(bound) {
        return {
            ...bound,
            sameSense: bound.sameSense === false,
            ...(bound.localWireOrientation === 'forward'
                ? { localWireOrientation: 'reversed' }
                : bound.localWireOrientation === 'reversed'
                  ? { localWireOrientation: 'forward' }
                  : {})
        }
    }

    /**
     * Resolves the same forward meshing wire after ownership is recorded by mesh repair.
     * @param {object} owner Shared face/edge owner containing retained wire metadata.
     * @param {number} index Source bound index.
     * @returns {boolean} Whether to reverse the stored occurrence sequence.
     */
    static resolvePlanarOwnerWireReversal(owner, index) {
        const orientation = owner.faceBoundLocalWireOrientations?.[index]
        if (orientation === 'forward') {
            return false
        }
        if (orientation === 'reversed') {
            return true
        }
        return ((owner.faceSameSense === false) !== owner.faceBoundSameSenses?.[index]) === false
    }
}
