import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { WirePcurveSnapshot } from './wire-pcurve-snapshot.mjs'

/**
 * Retains the tolerance state read by wire gap repair for one wire.
 * Its checks visit only the incident edges and endpoint vertices. Whole-shape
 * maps retain unrelated owners and allocate quadratically across many wires.
 * @param {object[]} edges Oriented topological occurrences in the wire.
 * @param {object} state Edge and vertex tolerances just before this wire is repaired.
 * @param {object[][]|null} [chains=null] Exact stored-pcurve inputs at this stage.
 * @returns {import('./types.mjs').WireGapTolerances} Independent wire-local state with the exact inputs of given chains.
 */
export function snapshotLackingPcurveTolerances(edges, state, chains = null) {
    const edgeToleranceById = new Map()
    const vertexToleranceById = new Map()
    for (const edge of edges) {
        if (state.edgeToleranceById.has(edge.id)) {
            edgeToleranceById.set(edge.id, state.edgeToleranceById.get(edge.id))
        }
        for (const id of [edge.startVertexId, edge.endVertexId]) {
            if (state.vertexToleranceById.has(id)) {
                vertexToleranceById.set(id, state.vertexToleranceById.get(id))
            }
        }
    }
    return { edgeToleranceById, vertexToleranceById, pcurves: chains ? WirePcurveSnapshot.capture(edges, chains) : null }
}

/**
 * Applies a retained wire with the tolerances present before its original bend.
 * Later owners and shared parameterization may enlarge shared tolerances; using those
 * final values can suppress the earlier accepted bend. Each replay owns its
 * mutable maps, including updates performed by wire gap repair itself. A private
 * Topology repair traversal can update its current state directly when the incident
 * tolerances already equal the original wire's values.
 * @param {object} settings Current projection and meshing settings.
 * @param {object|null|undefined} snapshot Original wire-stage tolerances.
 * @param {object[]|null} [edges=null] Replayed edge occurrences.
 * @param {object[][]|null} [chains=null] Replayed stored-pcurve inputs.
 * @param {object|null} [privateInput=null] Private topology repair traversal owning the current tolerance maps.
 * @returns {object} Settings with the tolerance maps for this wire.
 */
export function withLackingPcurveTolerances(settings, snapshot, edges = null, chains = null, privateInput = null) {
    if (!snapshot) {
        return settings
    }
    // Wire gap detection reads just the two incident edges and their common vertex.
    // Wire gap repair writes its accepted tolerances to these same edges and vertices.
    // When both states agree there, the pcurve identity cannot affect which
    // tolerance values are read or finally published.
    if (
        edges &&
        StepMeshingScope.isPrivateStepGeometryInputActive(privateInput) &&
        edges.every(
            (edge) =>
                Object.is(settings.edgeToleranceById.get(edge.id), snapshot.edgeToleranceById.get(edge.id)) &&
                Object.is(settings.vertexToleranceById.get(edge.startVertexId), snapshot.vertexToleranceById.get(edge.startVertexId)) &&
                Object.is(settings.vertexToleranceById.get(edge.endVertexId), snapshot.vertexToleranceById.get(edge.endVertexId))
        )
    ) {
        return settings
    }
    // Shared topology replacements can change ranges and the subsequently built
    // pcurve. That is a different operation and must use its own tolerance state.
    if (chains && !WirePcurveSnapshot.matches(snapshot.pcurves, edges, chains)) {
        return settings
    }
    return {
        ...settings,
        edgeToleranceById: new Map(snapshot.edgeToleranceById),
        vertexToleranceById: new Map(snapshot.vertexToleranceById)
    }
}
