import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { RuledEdgeSampling } from '../../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { PeriodicCircleSeam } from '../../periodic/circular-periodic-seam-sampling.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { WireHealingTolerances } from '../../wires/mesh-repair-tolerance-map.mjs'
import { StepMeshingScope } from '../../../../brep/transfer/private-step-meshing-scope.mjs'

/**
 * Edge budgets of one shape that are tessellated when a sampler first asks for one.
 * Edge discretization stores each edge polygon once and its owners read that polygon. The analytic
 * frontiers do the same, so only samplers that rebuild an incomplete rail consult these counts.
 */
class DeferredEdgeSegments {
    #resolve
    #counts = null

    /**
     * Retains the original tessellation pass.
     * @param {function(): Map<number, number>} resolve Counts every shared edge of the shape.
     */
    constructor(resolve) {
        this.#resolve = resolve
    }

    /**
     * Reads one shared edge budget and tessellates the shape's shared circles on the first call.
     * @param {number} edgeId Topological edge identity.
     * @returns {number|undefined} Segment count, or undefined for an edge without a shared budget.
     */
    get(edgeId) {
        this.#counts ??= this.#resolve()
        return this.#counts.get(edgeId)
    }
}

/** Tracks retained segment-count overrides for shared geometry. */
export class EdgeSegmentOverrides {
    /**
     * Retains shared edge tessellation budgets after ordered topology healing.
     * Planar wire intersections have already split their actual edges and propagated
     * those physical pieces to their other owners; a segment-count increment cannot
     * represent the retained tangent vertex or its independent parameter intervals.
     * @param {object[]} faces Healed faces with shared edge identities.
     * @param {object} settings Edge meshing settings.
     * @returns {Map<number, number>} Shared edge segment counts.
     */
    static build(faces, settings) {
        const overrides = new Map()

        EdgeSegmentOverrides.#appendSharedPlaneCylinderCircleSegmentOverrides(faces, settings, overrides)
        return overrides
    }

    /**
     * Retains the budgets of `build` for samplers that read them, without tessellating unread edges.
     * A serial private import keeps its faces and settings to itself, so the pass can wait for the
     * first reader. It then reads the shape tolerances of this call through copy-on-write forks;
     * a later topology repair update cannot change the result. Mesh workers and callers that can clone or
     * edit the settings receive the complete Map at once.
     * @param {object[]} faces Healed faces with shared edge identities.
     * @param {object} settings Edge meshing settings, owned by the caller and not edited later.
     * @returns {Map<number, number>|DeferredEdgeSegments} Segment counts by edge identity, read through `get`.
     */
    static defer(faces, settings) {
        if (!StepMeshingScope.hasUnobservedMeshingInput()) {
            return EdgeSegmentOverrides.build(faces, settings)
        }
        const forks = WireHealingTolerances.createHealerToleranceCopies(settings, settings.edgeOwnerSamplingInputs)
        const retained = { ...settings }
        for (const field of ['edgeToleranceById', 'vertexToleranceById', 'faceShapeToleranceById']) {
            const fork = forks.get(settings[field])
            if (!fork) {
                return EdgeSegmentOverrides.build(faces, settings)
            }
            retained[field] = fork
        }
        return new DeferredEdgeSegments(() => EdgeSegmentOverrides.build(faces, retained))
    }

    /**
     * Reuses the first pcurve's circle budget across shared plane/cylinder owners.
     *
     * edge discretization discretizes a topological edge once from pcurve index zero. The model
     * builder obtains that order from reverse surface-type ordering, which visits cylinders before
     * planes. Replaying the first cylinder occurrence is therefore essential in both directions: its
     * pcurve can be denser than the planar 3D curve, but it can also be coarser.
     *
     * @param {object[]} faces Supported topology faces.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @param {Map<number, number>} overrides Shared edge-segment overrides under construction.
     * @returns {void}
     * @private
     */
    static #appendSharedPlaneCylinderCircleSegmentOverrides(faces, settings, overrides) {
        const occurrencesByEdgeId = new Map()
        for (const face of faces ?? []) {
            const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
            if (surface?.type !== 'plane' && surface?.type !== 'cylinder') {
                continue
            }

            for (const bound of face?.bounds ?? []) {
                for (const edge of bound?.edges ?? []) {
                    if (edge?.curveType !== 'CIRCLE' || PlanarGeometry.pointsEqual(edge.start, edge.end)) {
                        continue
                    }

                    if (!occurrencesByEdgeId.has(edge.id)) {
                        occurrencesByEdgeId.set(edge.id, [])
                    }
                    occurrencesByEdgeId.get(edge.id).push({ edge, surface })
                }
            }
        }

        let circleWalk
        for (const occurrences of occurrencesByEdgeId.values()) {
            const surfaceTypes = new Set(occurrences.map((occurrence) => occurrence.surface.type))
            if (!surfaceTypes.has('plane') || !surfaceTypes.has('cylinder')) {
                continue
            }

            const computedFirstOccurrence = occurrences.find((occurrence) => occurrence.surface.type === 'cylinder')
            const edgeSamplingSettings = {
                ...settings,
                usesEdgeGateMeshingSettings: true
            }
            // Reading each polygon's segment count leaves the shared owner wires at the same transfer revision.
            if (circleWalk === undefined) {
                const owners = PeriodicCircleSeam.createCircleWireWalkOptions(computedFirstOccurrence.surface, edgeSamplingSettings)
                circleWalk = RuledEdgeSampling.createCircleWireWalk(edgeSamplingSettings, owners)
            }
            const polygon = RuledEdgeSampling.sampleEdgePoints(computedFirstOccurrence.edge, computedFirstOccurrence.surface, edgeSamplingSettings, circleWalk)
            const computedFirstSegmentCount = polygon.length - 1
            if (computedFirstSegmentCount > 0) {
                const edgeId = computedFirstOccurrence.edge.id
                overrides.set(edgeId, Math.max(computedFirstSegmentCount, overrides.get(edgeId) ?? 0))
            }
        }
    }
}
