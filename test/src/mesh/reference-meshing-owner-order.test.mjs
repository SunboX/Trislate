import { EdgePointAccess } from '../../../src/mesh/sampler/sampling/overrides/edge-point-access.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { orderMeshingPcurveOwners } from '../../../src/mesh/sampler/wires/meshing-owner-order.mjs'

/** Builds a generic owner with one shared topological edge. */
function owner(id, name) {
    return {
        id,
        surface: { entity: { name, linkedArgs: ['', null, 2, 0.25] } },
        bounds: [{ edges: [{ id: 1 }] }]
    }
}

for (const reversed of [false, true]) {
    test(`meshing pcurves follow reference surface buckets with stable intra-bucket traversal (${reversed})`, () => {
        const faces = [
            owner(10, 'PLANE'), owner(20, 'CYLINDRICAL_SURFACE'), owner(30, 'TOROIDAL_SURFACE'),
            owner(40, 'SPHERICAL_SURFACE'), owner(50, 'CONICAL_SURFACE'), owner(60, 'CYLINDRICAL_SURFACE')
        ]
        if (reversed) faces.reverse()
        const cylinderOrder = faces.filter((face) => face.surface.entity.name === 'CYLINDRICAL_SURFACE').map((face) => face.id)
        const transferInputs = EdgePointAccess.buildEdgeOwnerSamplingInputs(faces).get(1)
        const inputs = orderMeshingPcurveOwners(transferInputs)
        assert.deepEqual(inputs.map((input) => input.surface.type), ['torus', 'sphere', 'cone', 'cylinder', 'cylinder', 'plane'])
        assert.deepEqual(inputs.filter((input) => input.surface.type === 'cylinder').map((input) => input.faceId), cylinderOrder)
        assert.deepEqual(transferInputs.map((input) => input.faceId), faces.map((face) => face.id))
        assert.deepEqual(faces.map((face) => face.id), reversed ? [60, 50, 40, 30, 20, 10] : [10, 20, 30, 40, 50, 60])
    })
}
