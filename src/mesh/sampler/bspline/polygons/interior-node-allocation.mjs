import { WorkingUv } from '../../geometry/working-uv.mjs'
import { UvPairMap } from '../../triangulation/uv-pair-map.mjs'

const evaluationOrigins = new WeakMap()

/**
 * Reads first-registration source indices while the unchanged allocation array is retained.
 * @param {unknown} positions Positions used by the operation.
 * @returns {unknown} Value produced by the current interior node evaluation origins.
 */
export function readInteriorNodeEvaluationOrigins(positions) {
    return evaluationOrigins.get(positions) ?? null
}

/**
 * Registers one insertion batch without changing IDs of existing free nodes.
 *
 * Retry a registered node using its existing ID even when the previous
 * Watson insertion failed. Allocating a
 * duplicate would instead hit the replay's duplicate-coordinate rejection. The
 * controller has already canonicalized coordinates with the vertex tolerance.
 *
 * @param {number[][]} basePositions Existing registered UV coordinates.
 * @param {number[][]} interiorUvs Canonical candidate coordinates.
 * @param {boolean} reuseRegisteredNodes Whether replay owns node allocation.
 * @param {number[]|null} [registeredNodeIndices=null] mesh vertex index IDs in registration order, including repeated IDs.
 * @returns {{positions: number[][], insertedIndices: number[]}} Registry and insertion IDs.
 */
export function allocateInteriorNodeIndices(basePositions, interiorUvs, reuseRegisteredNodes, registeredNodeIndices = null) {
    const positions = basePositions.map(WorkingUv.clone)
    if (registeredNodeIndices) {
        const origins = basePositions.map((uv, index) => index)
        for (const [candidateIndex, nodeIndex] of registeredNodeIndices.entries()) {
            // Node registration has already resolved the tolerance and assigned this ID.
            // An existing ID keeps its original normalized UV and first evaluated XYZ.
            if (nodeIndex < positions.length) {
                continue
            }
            positions.push(WorkingUv.clone(interiorUvs[candidateIndex]))
            origins.push(basePositions.length + candidateIndex)
        }
        evaluationOrigins.set(positions, origins)
        return { positions, insertedIndices: registeredNodeIndices }
    }
    // Keyed exactly like the former `${u},${v}` strings (SameValueZero per coordinate) without formatting them.
    // Without node reuse the former map stayed empty, so no candidate can match and no key is needed.
    const registeredIndices = reuseRegisteredNodes ? new UvPairMap(positions.length + interiorUvs.length) : null
    const origins = reuseRegisteredNodes ? [] : null
    if (reuseRegisteredNodes) {
        // forEach, like the former loop, skips holes of a sparse list; the first index of each coordinate pair wins.
        positions.forEach((uv, index) => {
            registeredIndices.setIfAbsent(uv[0], uv[1], index)
            origins.push(registeredIndices.get(uv[0], uv[1]))
        })
    }
    const insertedIndices = interiorUvs.map((uv, candidateIndex) => {
        const existingIndex = registeredIndices?.get(uv[0], uv[1])
        if (existingIndex !== undefined) {
            return existingIndex
        }
        const index = positions.length
        positions.push(WorkingUv.clone(uv))
        if (reuseRegisteredNodes) {
            registeredIndices.setIfAbsent(uv[0], uv[1], index)
            origins.push(basePositions.length + candidateIndex)
        }
        return index
    })
    if (origins) {
        evaluationOrigins.set(positions, origins)
    }
    return { positions, insertedIndices }
}
