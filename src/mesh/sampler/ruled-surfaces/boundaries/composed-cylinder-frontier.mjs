import { PeriodicWireTopology } from '../../periodic/seam-edge-sampling.mjs'
import { StraightPcurve } from '../../bspline/projected-pcurves/straight-pcurve.mjs'
import { CylinderStoredPcurve } from '../../cylinder/edge-pcurves.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { WorkingUv } from '../../geometry/working-point.mjs'
import { CylinderBoundaryPcurves, createOrderedCylinderNodeRegistry } from '../../cylinder/boundary-pcurves.mjs'
import { ProjectedPcurveEvaluation } from '../../bspline/projected-pcurves/iso-pcurve.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'
import { createConicalNodeRegistry, buildConicalMeridianCurve } from '../../cone/seam-insertion.mjs'
import { EdgeSampleChainUtils } from '../../sampling/edge-sample-parameters.mjs'
import { evaluateTrimmedPeriodicPcurveUv } from '../../pcurves/analytic-pcurves.mjs'
import { trimMatchingDomainPcurve } from '../../pcurves/shared-parameters.mjs'

/** Heals and allocates the frontier of composed cylindrical components. */
export class ComposedCylinderFrontier {
    /**
     * Collects connected physical wires and applies wire ordering and mesh repair.
     * @param {unknown} pieces Pieces used by the operation.
     * @param {{ physicalSeam: unknown, reversed: boolean, samples: { position: unknown, computedVertexId: unknown, uv: number[] }[] }[]} seamPieces Seam pieces used by the operation.
     * @param {object} surface Support surface descriptor for this operation with `semiAngle`, `origin`, `radius`.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`.
     * @param {number} seam Seam used by the operation.
     * @param {unknown} faceId Face ID used by the operation.
     * @param {number[]} compositionRangeU Composition range u used by the operation.
     * @returns {({ healed: { samples: unknown, reversed?: boolean, sourceIndex?: number }[], classifier: unknown[], area: number }|null)[]|null} Value, or null when unavailable.
     */
    static healCylinderComponents(pieces, seamPieces, surface, settings, seam, faceId, compositionRangeU) {
        const all = [...pieces, ...seamPieces]
        const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
        const uvScale = [1, surface.type === 'cone' ? scale / Trigonometry.cos(surface.semiAngle) : scale]
        /**
         * Supplies the actual transferred UV metric to wire ordering and mesh repair.
         * @param {{ position: number[], uv: number[] }[]} samples Samples used by the operation.
         * @returns {{ uv: number[], position: number[] }[]} Value produced by the current operation.
         */
        const workingSamples = (samples) =>
            samples.map((sample) => ({
                ...sample,
                uv: WorkingUv.read(sample.uv, uvScale) ?? sample.uv.map((value, axis) => value * uvScale[axis])
            }))
        /**
         * Restores source UVs without losing the endpoint ownership chosen by healing.
         * @param {{ position: number[], uv: number[], parameter?: number, pcurve?: object|null }[]} samples Samples used by the operation.
         * @returns {{ uv: number[], position: number[], parameter?: number, pcurve?: object|null }[]} Value produced by the current operation.
         */
        const sourceSamples = (samples) =>
            samples.map((sample) => ({
                ...sample,
                uv: WorkingUv.retain(
                    sample.uv.map((value, axis) => value / uvScale[axis]),
                    sample.uv,
                    uvScale
                )
            }))
        const endpointRegistry = (surface.type === 'cone' ? createConicalNodeRegistry : createOrderedCylinderNodeRegistry)(
            surface,
            all.flatMap((c) => c.samples.map((s) => s.uv)),
            settings
        )
        if (!endpointRegistry) {
            return null
        }
        const topologicalEndpoints = new Map()
        const ends = all.map((chain) => {
            return [chain.samples[0], chain.samples.at(-1)].map((sample) => {
                const vertex = PeriodicWireTopology.resolveSampleVertexId(chain, sample, settings)
                const registered = endpointRegistry.register(sample.uv)
                if (vertex === null || vertex === undefined) {
                    return registered
                }
                // Shell wire collection joins topological shape vertices, before mesh repair closes small
                // pcurve gaps. Keep the two representations of a periodic seam apart.
                const occurrences = topologicalEndpoints.get(vertex) ?? []
                const previous = occurrences.find((entry) => Math.abs(entry.uv[0] - sample.uv[0]) < Math.PI)
                if (previous) {
                    return previous.node
                }
                occurrences.push({ node: registered, uv: sample.uv })
                topologicalEndpoints.set(vertex, occurrences)
                return registered
            })
        })
        const chainsByNode = new Map()
        for (const [index, nodes] of ends.entries()) {
            for (const node of nodes) {
                if (chainsByNode.has(node)) {
                    chainsByNode.get(node).push(index)
                } else {
                    chainsByNode.set(node, [index])
                }
            }
        }
        const seen = new Set()
        const groups = []
        for (const start of all.keys()) {
            if (seen.has(start)) {
                continue
            }
            const group = [start]
            seen.add(start)
            // The list grows while it is walked.
            for (const chain of group) {
                for (const neighbor of ends[chain].flatMap((node) => chainsByNode.get(node))) {
                    if (!seen.has(neighbor)) {
                        seen.add(neighbor)
                        group.push(neighbor)
                    }
                }
            }
            groups.push(group.sort((a, b) => a - b))
        }
        const components = groups.map((group) => {
            const input = group.map((i) => all[i]),
                collected = ComposedCylinderFrontier.#collectUnbranchedPeriodicWire(group, all, ends),
                visitorInput = collected ?? input.map((chain, sourceIndex) => ({ sourceIndex, reversed: chain.reversed })),
                ordered = EdgeSampleChainUtils.orderConnectedWire(
                    visitorInput.map(({ sourceIndex, reversed }) =>
                        workingSamples(reversed ? input[sourceIndex].samples.toReversed() : input[sourceIndex].samples)
                    )
                ).map((chain) => ({
                    ...chain,
                    samples: sourceSamples(chain.samples),
                    sourceIndex: visitorInput[chain.sourceIndex].sourceIndex,
                    reversed:
                        input[visitorInput[chain.sourceIndex].sourceIndex].reversed !==
                        (visitorInput[chain.sourceIndex].reversed !== chain.reversed)
                }))
            if (ordered.length !== input.length) {
                if (globalThis.process?.env?.TRACE_CAD_PERIODIC_CYLINDER_FRONTIER === String(faceId)) {
                    console.error(
                        'TRACE_PERIODIC_COMPONENT_REJECTED',
                        JSON.stringify({
                            faceId,
                            reason: 'wire_order',
                            group,
                            ends,
                            input: input.map((chain) => ({
                                edge: chain.edge?.id,
                                seam: Boolean(chain.physicalSeam),
                                first: chain.samples[0].uv,
                                last: chain.samples.at(-1).uv
                            }))
                        })
                    )
                }
                return null
            }
            // Wire assignment to surface patches fixes the composed wire on the original analytic face,
            // then translates its coefficients into the composite surface patch.
            // Those separate transformations retain different low bits from placing
            // each sampled edge directly in the final periodic interval.
            // Shell wire collection joins physical vertices across periodic patch boundaries.
            // It leaves coefficients on their original branches until periodic wire shift correction.
            // The placed samples above only identify the appropriate patch/side.
            const composed = ordered.map((chain) => {
                const { compositionPcurve: pcurve, domain } = input[chain.sourceIndex]
                return pcurve
                    ? chain.samples.map((sample) => ({
                          ...sample,
                          pcurve,
                          uv:
                              pcurve.type === 'line'
                                  ? StraightPcurve.evaluateSurfaceCurve(pcurve, sample.parameter)
                                  : evaluateTrimmedPeriodicPcurveUv(pcurve, sample.parameter, domain)
                      }))
                    : chain.samples
            })
            const shifted = CylinderBoundaryPcurves.alignCircularCylinderPcurvePeriods(composed)
            if (surface.type === 'cone') {
                const scale = Number(settings.lengthUnitScale) || 1
                const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
                const constructed = new Set()
                for (const entry of visitorInput) {
                    const physical = input[entry.sourceIndex].physicalSeam
                    if (!physical || constructed.has(physical)) {
                        continue
                    }
                    // Wire assignment to surface patches reassigns the first encountered pcurve to the
                    // trimmed patch, leaving its companion on the original surface.
                    // 3D edge curve reconstruction takes indexed representation 1: that remaining
                    // original-surface pcurve, before the second occurrence is moved.
                    const companion = ordered.findIndex(
                        (chain) => chain.sourceIndex !== entry.sourceIndex && input[chain.sourceIndex].physicalSeam === physical
                    )
                    if (companion < 0) {
                        if (globalThis.process?.env?.TRACE_CAD_PERIODIC_CYLINDER_FRONTIER === String(faceId)) {
                            console.error(
                                'TRACE_PERIODIC_COMPONENT_REJECTED',
                                JSON.stringify({
                                    faceId,
                                    reason: 'seam_companion',
                                    group,
                                    ends,
                                    input: input.map((chain) => ({
                                        edge: chain.edge?.id,
                                        seam: Boolean(chain.physicalSeam),
                                        first: chain.samples[0].uv,
                                        last: chain.samples.at(-1).uv
                                    }))
                                })
                            )
                        }
                        return null
                    }
                    physical.workingUnitCurve = buildConicalMeridianCurve(workingSurface, shifted[companion][0].uv[0], physical.domain)
                    constructed.add(physical)
                }
            }
            const bounds = shifted.flatMap((samples) => {
                const pcurve = samples[0].pcurve
                const first = samples[0].parameter
                const step = (samples.at(-1).parameter - first) / 2
                return [0, 1, 2].map(
                    (index) =>
                        (pcurve.type === 'line'
                            ? StraightPcurve.evaluateSurfaceCurve(pcurve, first + index * step)
                            : ProjectedPcurveEvaluation.evaluateUv(pcurve, first + index * step))[0]
                )
            })
            const upper = compositionRangeU[1]
            const dispatchShift = ComposedCylinderFrontier.adjustByPeriod(0.5 * (Math.min(...bounds) + Math.max(...bounds)), 0.5 * (seam + upper), upper - seam)
            if (dispatchShift !== 0) {
                shifted.forEach((samples) => CylinderBoundaryPcurves.translateOrderedPcurveChain(samples, dispatchShift))
            }
            if (globalThis.process?.env?.TRACE_CAD_PERIODIC_CYLINDER_FRONTIER === String(faceId)) {
                console.error(
                    'TRACE_PERIODIC_CYLINDER_DISPATCH',
                    JSON.stringify({
                        faceId,
                        dispatchOrder: visitorInput.map((entry) => {
                            const index = ordered.findIndex((chain) => chain.sourceIndex === entry.sourceIndex)
                            return {
                                ...entry,
                                edge: input[entry.sourceIndex].edge?.id,
                                seam: Boolean(input[entry.sourceIndex].physicalSeam),
                                firstUv: shifted[index][0].uv,
                                lastUv: shifted[index].at(-1).uv
                            }
                        })
                    })
                )
            }
            // Edge range alignment segments the stored basis after wire assignment to surface patches has
            // moved its coefficients onto the patch. Later cuts see that placed parent.
            for (const samples of shifted) {
                const pcurve = samples[0].pcurve
                const deferred = pcurve.deferredMatchingDomain
                if (!deferred) {
                    continue
                }
                const working = trimMatchingDomainPcurve(deferred.curve, deferred.interval, deferred.domain, 1e-7)
                const fitted = pcurve.workingUnitPcurve
                    ? CylinderStoredPcurve.exposePcurve(working, pcurve.parameterScaleFactor[1], deferred.domain)
                    : working
                for (const sample of samples) {
                    sample.pcurve = fitted
                    sample.uv = evaluateTrimmedPeriodicPcurveUv(fitted, sample.parameter, deferred.domain)
                }
            }
            const healed = EdgeSampleChainUtils.healOrderedWire(
                ordered.map((c, index) => ({
                    ...input[c.sourceIndex],
                    samples: workingSamples(shifted[index].toSorted((first, last) => first.parameter - last.parameter)),
                    orientationReversed: input[c.sourceIndex].reversed !== c.reversed
                }))
            ).map((chain) => ({ ...chain, samples: sourceSamples(chain.samples) }))
            const classifier = healed.flatMap((c) => (c.orientationReversed ? c.samples.slice().reverse() : c.samples).slice(0, -1))
            let area = 0
            for (let i = 0; i < classifier.length; i++) {
                const a = classifier[i].uv,
                    b = classifier[(i + 1) % classifier.length].uv
                area += a[0] * b[1] - b[0] * a[1]
            }
            return { healed, classifier, area }
        })
        if (components.some((c) => !c)) {
            return null
        }
        // Shell wire collection retains the source order of independent holes. Only the
        // outer wire moves to the front when the face classifier is constructed.
        const outer = components.reduce(
            (best, component, index) => (Math.abs(component.area) > Math.abs(components[best].area) ? index : best),
            0
        )
        if (outer > 0) {
            components.unshift(...components.splice(outer, 1))
        }
        components.forEach((c, i) => {
            if (c.area > 0 !== (i === 0)) {
                c.healed.forEach((e) => (e.orientationReversed = !e.orientationReversed))
            }
        })
        return components
    }

    /**
     * Allocates curve polygons in physical edge order while retaining oriented links.
     * @param {{ samples: unknown, reversed?: boolean, sourceIndex?: number }[]} healed Input healed supplying `filter`.
     * @param {unknown[]} classifier Classifier used by the operation.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @returns {{ boundary: unknown[], links: unknown[][] }|null} Value, or null when unavailable.
     */
    static allocateCylinderFrontier(healed, classifier, surface, settings) {
        const registry = (surface.type === 'cone' ? createConicalNodeRegistry : createOrderedCylinderNodeRegistry)(
                surface,
                classifier.map((s) => s.uv),
                settings
            ),
            boundary = [],
            links = []
        if (!registry) {
            return null
        }
        const allocatedSeams = new Set()
        for (const c of healed) {
            if (c.physicalSeam && allocatedSeams.has(c.physicalSeam)) {
                continue
            }
            if (c.physicalSeam) {
                allocatedSeams.add(c.physicalSeam)
            }
            // Mesh generation visits every pcurve of a physical edge at its first wire
            // occurrence. The two sides of a seam must therefore allocate together,
            // before the following circle polygon, even when that side occurs later.
            // Wire registration appends each pcurve in its repaired wire order.
            // Mesh generation consumes that list unchanged; a fixed upper-U-first order
            // swaps the seam's registered nodes on oppositely oriented wires.
            const representations = c.physicalSeam ? healed.filter((candidate) => candidate.physicalSeam === c.physicalSeam) : [c]
            for (const representation of representations) {
                const nodes = representation.samples.map((s) => {
                    const i = registry.register(s.uv)
                    if (i === boundary.length) {
                        boundary.push(s)
                    }
                    return i
                })
                for (let j = 1; j < nodes.length; j++) {
                    if (nodes[j - 1] !== nodes[j]) {
                        links.push(representation.orientationReversed ? [nodes[j], nodes[j - 1]] : [nodes[j - 1], nodes[j]])
                    }
                }
            }
        }
        return { boundary, links }
    }

    /**
     * Returns nearest periodic offset's nearest whole-period translation.
     * @param {number} value Input value to evaluate or validate.
     * @param {number} target Target used by the operation.
     * @param {number} [period] Period in the current parameter space.
     * @returns {number} Value.
     */
    static adjustByPeriod(value, target, period = FULL_TURN) {
        return Math.abs(value - target) <= period / 2
            ? 0
            : (value > target ? -period : period) * Math.floor(Math.abs(value - target) / period + 0.5)
    }

    /**
     * Collects a manifold cycle before the mesh visitor's pcurve ordering pass.
     * Shell wire collection starts with the first available segment and appends
     * segments sharing its end vertex. For an unbranched graph the next segment is
     * unique; branched intersections need the tangent/patch priority walk.
     * @param {number[]} group Connected physical-edge indexes.
     * @param {object[]} chains All composed edge representations.
     * @param {number[][]} endpoints Endpoint registry indexes.
     * @returns {object[]|null} Collected cycle, or null for a branched component.
     */
    static #collectUnbranchedPeriodicWire(group, chains, endpoints) {
        const incidence = new Map()
        group.forEach((index, sourceIndex) => {
            endpoints[index].forEach((node, endpoint) => {
                if (!incidence.has(node)) {
                    incidence.set(node, [])
                }
                incidence.get(node).push({ sourceIndex, endpoint })
            })
        })
        if ([...incidence.values()].some((edges) => edges.length !== 2)) {
            return null
        }
        const result = [{ sourceIndex: 0, reversed: chains[group[0]].reversed }]
        const seen = new Set([0])
        while (result.length < group.length) {
            const previous = result.at(-1)
            const node = endpoints[group[previous.sourceIndex]][previous.reversed ? 0 : 1]
            const next = incidence.get(node).find((candidate) => !seen.has(candidate.sourceIndex))
            if (!next) {
                return null
            }
            result.push({ sourceIndex: next.sourceIndex, reversed: next.endpoint === 1 })
            seen.add(next.sourceIndex)
        }
        return result
    }
}

export const FULL_TURN = Math.PI * 2
