import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import assert from 'node:assert/strict'

/**
 * Checks the actual classifier traversal, including the edge occurrence's direction and first point.
 * @param {{source:object,computedFace:object}} pair Ordered sampler replay and original pass for one cylinder.
 * @returns {void}
 */
export function assertCylinderClassifierWire({ source, computedFace }) {
    assert.equal(source.wires.length, 1)
    // The angle stays in radians. Only the axial coordinate changes units.
    const { sourceScaleV } = source.geometryScale
    const classifier = source.wires[0].replay.classifierLoop.map(
        ({ uv }) => WorkingUv.read(uv, [1, sourceScaleV]) ?? [uv[0], uv[1] * sourceScaleV]
    )
    // The sampling trace records individual edge fragments followed by the complete wire.
    const fragments = computedFace.classifierWires.slice(0, -1)
    assert.deepEqual(fragments.flat(), computedFace.classifierWires.at(-1))
    assert.deepEqual(classifier, computedFace.classifierWires.at(-1))
}

/**
 * Compares the reference stored UV slots and every directed triangle from the same face.
 * @param {{source:object,computedFace:object}} pair Ordered sampler replay and original pass for one cylinder.
 * @returns {void}
 */
export function assertCylinderUvTriangles({ source, computedFace }) {
    const { geometryScale: scale, triangulation } = source
    assert.deepEqual([scale.deltaU, scale.deltaV], computedFace.rangeSplitterDelta)
    // The mesher registers a scaled point and then reverses the scaling
    // when storing it in the final triangulation. Inverse surface projection
    // cannot recover a retained pcurve value, especially across a periodic seam.
    const committedUvs = triangulation.positions.map((uv) => {
        const [u, v] = WorkingUv.read(uv, [1, scale.sourceScaleV]) ?? [uv[0], uv[1] * scale.sourceScaleV]
        return [
            ((u - scale.domainBoundsU[0]) / scale.deltaU) * scale.deltaU + scale.domainBoundsU[0],
            ((v - scale.domainBoundsV[0]) / scale.deltaV) * scale.deltaV + scale.domainBoundsV[0]
        ]
    })
    assert.deepEqual(committedUvs, computedFace.uvNodes)
    const triangles = triangulation.indices.slice()
    if (computedFace.reversed) {
        for (let index = 0; index < triangles.length; index += 3) {
            triangles[index + 1] = triangulation.indices[index + 2]
            triangles[index + 2] = triangulation.indices[index + 1]
        }
    }
    assert.deepEqual(triangles, computedFace.triangles)
}
