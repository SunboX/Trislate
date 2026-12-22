import { inspectMeshRepairComponent } from '../../../src/mesh/sampler/wires/mesh-repair-snapshot.mjs'

/**
 * Captures the private topology graph that the importer hands to its mesh repair replay.
 *
 * The inspector reports every copied face record as the result of its own first wire, so `failures` shows
 * which private wire answers for which original wire.
 *
 * @param {Map<object[], object>} component Supported connected face records by first wire.
 * @param {Map<number, object[]>} owners Edge incidences by edge identity.
 * @param {object} settings Meshing settings with the shape tolerance maps.
 * @param {object|null} [privateInput=null] Serial import lifetime owning the source geometry.
 * @returns {{faces: Map<object[], object>, owners: Map<number, object[]>, settings: object, failures: Map<object[], object>}}
 * Private graph passed to the inspector, and the results translated back to the original wires.
 */
export function captureMeshRepairSnapshot(component, owners, settings, privateInput = null) {
    let snapshot = null
    const failures = inspectMeshRepairComponent(component, owners, settings, privateInput, (faces, localOwners, localSettings) => {
        snapshot = { faces, owners: localOwners, settings: localSettings }
        return new Map([...faces.values()].map((face) => [face.faceBoundEdges[0], face]))
    })
    return { ...snapshot, failures }
}
