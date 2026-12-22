import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/line-direction.mjs'
import { amplifyComposedConeSeams } from './periodic-insertion.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'

/**
 * Applies seam edge refinement to existing two-pcurve cone edges.
 * A repeated topological edge has separate forward/reversed pcurves on this
 * face. The same amplification used for generated seams must run before
 * frontier registration on these explicitly supplied seams too.
 * @param {object[]} edges Physical wire occurrences.
 * @param {number[]} order shape traversal's forward-face traversal.
 * @param {Map<number,object[]>} samplesBySource mesh repair's endpoint arrays.
 * @param {object} surface Source-coordinate cone.
 * @param {object} settings Meshing settings.
 * @param {boolean} [reversePublishedWire=false] Whether shape traversal reverses the published wire occurrences.
 * @returns {void}
 */
export function amplifyExplicitConeSeams(edges, order, samplesBySource, surface, settings, reversePublishedWire = false) {
    if (surface.type !== 'cone' || surface.sourceSurfaceOfRevolution) {
        return
    }
    const identities = new Map()
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const physical = order.map((index) => {
        const edge = edges[index]
        const identity = edge.physicalEdgeIdentity ?? edge.id ?? edge
        const occurrences = order.filter((other) => (edges[other].physicalEdgeIdentity ?? edges[other].id ?? edges[other]) === identity)
        if (occurrences.length > 1 && !identities.has(identity)) {
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            identities.set(identity, {
                workingUnitCurve: curve?.type === 'line' ? {
                    ...curve,
                    origin: curve.origin.map((value) => value * scale),
                    direction: resolveTransferredLineDirection(curve, scale)
                } : null
            })
        }
        const samples = samplesBySource.get(index)
        return {
            sourceIndex: index,
            physicalSeam: identities.get(identity),
            orientationReversed: (edge.sameSense === false) !== reversePublishedWire,
            samples: samples[0].parameter > samples.at(-1).parameter ? samples.toReversed() : samples.slice()
        }
    })
    amplifyComposedConeSeams([{ healed: physical }], surface, settings)
    for (const entry of physical) {
        const previous = samplesBySource.get(entry.sourceIndex)
        samplesBySource.set(entry.sourceIndex, previous[0].parameter > previous.at(-1).parameter ? entry.samples.toReversed() : entry.samples)
    }
}
