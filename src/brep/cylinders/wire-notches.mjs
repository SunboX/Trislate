import { PeriodicReplacementRange } from '../../mesh/sampler/periodic/replacement-range.mjs'
import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { CylinderCutEvents } from './cut-events.mjs'
import { WorkingPoint } from '../../mesh/sampler/geometry/working-point.mjs'
import { reverseSharedEdgeOccurrence } from '../placement/shared-edge-replacements.mjs'
import { transferParametricEdge } from '../transfer/parametric-edge-transfer.mjs'
import { describeLineNotch } from '../pcurves/straight-pcurve-notch.mjs'
import { combineOrderedVertices } from '../topology/wires/connected-wire-vertices.mjs'

/**
 * Suppresses a retracing 2D curve notch before missing seam repair chooses either winding wire.
 * @param {unknown} wires Wires in face traversal order.
 * @param {unknown} frame Frame used by the operation.
 * @param {object} settings Meshing settings for the current face or occurrence with `workingRepairPrecision`, `lengthUnitScale`.
 * @param {object[]} registry Input registry supplying `fresh`, `original`, `allocateId`.
 * @returns {Map<unknown, unknown>} Value.
 */
export function repairCylindricalWireNotches(wires, frame, settings, registry) {
    const minTolerance = Math.min(1e-7, settings.workingRepairPrecision ?? Infinity)
    const representations = new Map()
    const scale = settings.lengthUnitScale
    for (const wire of wires) {
        for (let index = 0; index < wire.chains.length && wire.chains.length > 2; index++) {
            const previous = (index + wire.chains.length - 1) % wire.chains.length
            const first = wire.chains[previous]
            const second = wire.chains[index]
            if (first.pcurve.type !== 'line' || second.pcurve.type !== 'line') {
                continue
            }
            const left = describe(first)
            const right = describe(second)
            const found = describeLineNotch(left, right, minTolerance)
            if (!found) {
                continue
            }
            const kept = found.shortSecond ? first : second
            const removed = found.shortSecond ? second : first
            const physical = found.shortSecond ? left : right
            const discarded = found.shortSecond ? right : left
            const from = physical.range[kept.reversed ? 1 : 0]
            const to = physical.range[kept.reversed ? 0 : 1]
            const cut = found.parameter
            if (Math.abs((found.shortSecond ? to : from) - cut) <= 1e-9) {
                continue
            }
            if (Math.abs((found.shortSecond ? from : to) - cut) <= 1e-9) {
                const a = left.vertices[0],
                    b = right.vertices[1]
                const shared = combine(a, b)
                const survivor = copyDummySeamEdge(second, right, shared)
                record(first, [reverseSharedEdgeOccurrence(survivor)])
                record(second, [survivor])
                wire.chains = wire.chains.filter((_, i) => i !== index && i !== previous)
                index = -1
                continue
            }
            const fresh = registry.fresh(AnalyticGeometry.evaluateSurface(frame, CylinderCutEvents.valueOnPcurve(kept.pcurve, cut)).position, 1e-7)
            const endpoint = discarded.vertices[found.shortSecond ? 1 : 0]
            const shared = found.shortSecond ? combine(fresh, endpoint) : combine(endpoint, fresh)
            const retained = found.shortSecond
                ? piece(kept, [from, cut], [physical.vertices[0], shared])
                : piece(kept, [cut, to], [shared, physical.vertices[1]])
            const overlap = found.shortSecond
                ? piece(kept, [cut, to], [shared, physical.vertices[1]])
                : piece(kept, [from, cut], [physical.vertices[0], shared])
            // Spurious seam repair copies its second edge with the combined end
            // vertex. The first edge is replaced by that same topology record reversed.
            const overlapForLong = found.shortSecond
                ? reverseSharedEdgeOccurrence(copyDummySeamEdge(removed, discarded, shared))
                : overlap.edge
            record(kept, found.shortSecond ? [retained.edge, overlapForLong] : [overlapForLong, retained.edge])
            record(removed, [reverseSharedEdgeOccurrence(overlapForLong)])
            const removeIndex = found.shortSecond ? index : previous
            const retainIndex = found.shortSecond ? previous : index
            wire.chains = wire.chains.map((chain, i) => (i === retainIndex ? retained : chain)).filter((_, i) => i !== removeIndex)
            index = -1
        }
    }
    return representations

    /**
     * Normalizes the replacement wire to the forward parent before topology replacement records it.
     * @param {object} source Input source supplying `edge`, reversed.
     * @param {unknown[]} pieces Input pieces supplying `toReversed`.
     * @returns {void}
     */
    function record(source, pieces) {
        representations.set(source.edge.id, {
            forward: true,
            physicalWire: true,
            pieces: source.reversed ? pieces.toReversed().map(reverseSharedEdgeOccurrence) : pieces
        })
    }

    /**
     * Copies the actual second curve and range of the coincident pair, including its transferred 3D curve interval.
     * @param {object} second Second operand with `domain`, reversed.
     * @param {{ id: unknown, curve: unknown, range: unknown, reversed: unknown, vertices: unknown[], value2d: (p: unknown) => number[] }} descriptor Input descriptor supplying `vertices`.
     * @param {unknown} merged Merged used by the operation.
     * @returns {unknown} Value produced by the current dummy seam edge.
     */
    function copyDummySeamEdge(second, descriptor, merged) {
        const vertices = descriptor.vertices
        const first = vertices[0].replacement ?? vertices[0]
        const orientedRange = second.reversed ? second.domain.toReversed() : second.domain
        return piece(second, orientedRange, [first, merged]).edge
    }

    /**
     * Supplies the existing planar UV notch projector with the occurrence and vertex data of this support.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with pcurve, reversed, `edge`.
     * @returns {{ id: unknown, curve: unknown, range: unknown, reversed: unknown, vertices: unknown[], value2d: (p: unknown) => number[] }} Value.
     */
    function describe(chain) {
        const edge = chain.edge
        const ends =
            edge.curveMatchesEdgeOrientation === false
                ? [
                      [edge.endVertexId, edge.end],
                      [edge.startVertexId, edge.start]
                  ]
                : [
                      [edge.startVertexId, edge.start],
                      [edge.endVertexId, edge.end]
                  ]
        const vertices = ends.map(([id, point]) => registry.original(id, point))
        return {
            id: edge.id,
            curve: chain.pcurve,
            range: chain.domain,
            reversed: chain.reversed,
            vertices: chain.reversed ? vertices.toReversed() : vertices,
            /**
             * Computes value2d for wire notches.
             * @param {unknown} p P used by the operation.
             * @returns {number[]} UV coordinates at the requested curve parameter.
             */
            value2d: (p) => CylinderCutEvents.valueOnPcurve(chain.pcurve, p)
        }
    }
    /**
     * Merges the two free vertices using the same rule as spurious seam repair.
     * @param {object} first First operand with `point`, `replacement`.
     * @param {object} second Second operand with `point`, `replacement`.
     * @returns {unknown} Value produced by the current operation.
     */
    function combine(first, second) {
        const d = first.point.map((v, i) => v - second.point[i])
        const info = combineOrderedVertices(first, second, Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]))
        const merged = registry.fresh(info.point, info.tolerance)
        first.replacement = second.replacement = merged
        return merged
    }
    /**
     * Retains the 3D curve and current 2D curve of a subinterval and its signed physical vertices.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with `curve`, `domain`, `edge`.
     * @param {number[]} orientedRange Input oriented range supplying `toReversed`.
     * @param {object[]} vertices Input vertices supplying `toReversed`.
     * @returns {object} Value.
     */
    function piece(chain, orientedRange, vertices) {
        const reversed = orientedRange[1] < orientedRange[0]
        const range = reversed ? orientedRange.toReversed() : orientedRange
        const fraction = range.map((u) => (u - chain.domain[0]) / (chain.domain[1] - chain.domain[0]))
        const spatial = transferParametricEdge(chain.edge, settings, chain.curve).range
        const domain = fraction.map((a) => chain.domain[0] + a * (chain.domain[1] - chain.domain[0]))
        let curveDomain = fraction.map((a) => spatial[0] + a * (spatial[1] - spatial[0]))
        if (chain.curve.type === 'circle' || chain.curve.type === 'ellipse') {
            curveDomain = PeriodicReplacementRange.placeRange(curveDomain, [0, 2 * Math.PI])
        } else if (chain.curve.type === 'bspline_curve' && chain.curve.periodic) {
            curveDomain = PeriodicReplacementRange.placeRange(curveDomain, chain.curve.domain)
        }
        const end = reversed ? vertices.toReversed() : vertices
        const parameterScale = ['line', 'parabola'].includes(chain.curve.type) ? scale : 1
        const edge = {
            ...chain.edge,
            id: registry.allocateId(),
            sourceEdgeId: chain.edge.sourceEdgeId ?? chain.edge.id,
            start: vertices[0].position,
            end: vertices[1].position,
            startVertexId: vertices[0].id,
            endVertexId: vertices[1].id,
            curveMatchesEdgeOrientation: !reversed,
            vertexTolerances: vertices.map((v) => v.tolerance / scale),
            workingParameterScale: scale,
            workingParameterRange: curveDomain,
            transferredParameterRange: curveDomain.map((v) => v / parameterScale)
        }
        WorkingPoint.retainEdgeVertices(
            edge,
            vertices.map((v) => v.point),
            scale
        )
        return {
            ...chain,
            edge,
            reversed,
            domain,
            samples: domain.map((parameter, i) => ({
                parameter,
                pcurve: chain.pcurve,
                uv: CylinderCutEvents.valueOnPcurve(chain.pcurve, parameter),
                position: end[i].position,
                computedVertexId: end[i].id,
                vertex: end[i]
            }))
        }
    }
}
