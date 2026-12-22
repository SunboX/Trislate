import { BsplineSeamComposition } from './missing-seam.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/transferred-edge-parameter-range.mjs'

const replacementsByOwners = new WeakMap()

/**
 * Returns physical children installed by another face's missing-seam repair.
 * The split replaces the original edge with a wire in the topology
 * replacement map. Applying the map to the shell updates every owner,
 * including planar faces processed before the periodic support was repaired.
 * @param {object} edge Original shared edge occurrence.
 * @param {object} settings Shared owner map and current discretization budget.
 * @returns {{edge: object, samples: object[]}[]|null} Increasing 3D curve-range children.
 */
export function resolveBsplineSharedSeamCuts(edge, settings) {
    const owners = settings.edgeOwnerSamplingInputs
    if (settings.bsplineMissingSeamCompositionActive || !(edge?.id > 0) || !owners) {
        return null
    }
    const candidates = (owners.get(edge.id) ?? []).filter(
        (owner) => owner.surface?.type === 'bspline_surface' && owner.faceBoundCount === 2
    )
    if (!candidates.length) {
        return null
    }
    let cache = replacementsByOwners.get(owners)
    if (!cache) {
        cache = new Map()
        replacementsByOwners.set(owners, cache)
    }
    for (const owner of candidates) {
        const key = JSON.stringify([
            owner.faceId,
            settings.linearDeflection,
            settings.angularDeflection,
            settings.lengthUnitScale,
            settings.modelPrecision,
            settings.workingBaseRepairPrecision
        ])
        if (!cache.has(key)) {
            // Cache the whole repair, rather than a single requested edge: both
            // rails share the same seam selection and physical cut vertices.
            const face = {
                id: owner.faceId,
                sameSense: owner.faceSameSense,
                ...(Object.hasOwn(owner, 'representationPrecision') ? { representationPrecision: owner.representationPrecision } : {}),
                bounds: owner.faceBoundEdges.map((edges, index) => ({ edges, sameSense: owner.faceBoundSameSenses[index] }))
            }
            const wires = BsplineSeamComposition.compose(face, owner.surface, settings)
            const replacements = new Map()
            for (const wire of wires ?? []) {
                for (let index = 0; index < wire.edges.length; index += 1) {
                    const child = wire.edges[index]
                    if (!(child.id > 0)) {
                        continue
                    }
                    const samples = wire.healedEdgeSampleChains[index].samples.slice().sort((a, b) => a.parameter - b.parameter)
                    const children = replacements.get(child.id) ?? []
                    children.push({ edge: child, samples })
                    replacements.set(child.id, children)
                }
            }
            cache.set(key, replacements)
        }
        const children = cache.get(key).get(edge.id)
        const original = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
        const replacement = children?.length === 1 ? TransferredEdgeRange.resolveEdgeParameterRange(children[0].edge, 'curve') : null
        if (children?.length > 1 || (original && replacement && replacement.some((value, index) => value !== original[index]))) {
            return children
                .slice()
                .sort(
                    (a, b) =>
                        TransferredEdgeRange.resolveEdgeParameterRange(a.edge, 'curve')[0] - TransferredEdgeRange.resolveEdgeParameterRange(b.edge, 'curve')[0]
                )
        }
    }
    return null
}
