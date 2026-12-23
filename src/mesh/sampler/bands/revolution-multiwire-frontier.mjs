import { AnalyticWireReplay } from '../ruled-surfaces/boundaries/analytic-wire-replay.mjs'
import { MultiwireFrontier } from '../triangulation/multiwire-frontier.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { RevolutionWireTolerance } from '../ruled-surfaces/revolution-owner-tolerance.mjs'
import { allocateRevolutionWire } from '../ruled-surfaces/revolution-wire-allocation.mjs'
import { buildRevolutionWirePcurveContext } from './revolution-wire-pcurve-context.mjs'
import { createMeshClassifier } from '../triangulation/mesh-classifier.mjs'
import { withLackingPcurveTolerances } from '../pcurves/lacking-pcurve-tolerances.mjs'

const TAU = Math.PI * 2

/**
 * Allocates an outer wire of a revolution face, which can contain its own seam, together with the holes inside it.
 * Every wire passes through the same projection, repair and node allocation as the only wire of a face.
 * @param {object} face Transferred face with at least two wires.
 * @param {object} surface Surface of revolution.
 * @param {object} settings Occurrence meshing settings.
 * @returns {object|null} Common frontier with its classifiers for the revolution mesher, or null when a wire is open
 *     around the axis or cannot be projected.
 */
export function buildRevolutionMultiwireFrontier(face, surface, settings) {
    const wires = []
    for (const bound of face.bounds) {
        const wire = allocateWire({ ...face, bounds: [bound] }, surface, settings)
        if (!wire) {
            return null
        }
        wires.push(wire)
    }
    const polygons = wires.map((wire) => wire.allocated.classifierSamples.map((sample) => sample.uv))
    const outerIndex = MultiwireFrontier.selectOuterWire(polygons)
    const { scale, workingSurface, wireSettings } = wires[outerIndex].context
    const periods = [TAU, closedMeridianPeriod(workingSurface.basisCurve)]
    for (const [index, wire] of wires.entries()) {
        const shift = index === outerIndex ? [0, 0] : MultiwireFrontier.resolveHolePlacement(polygons[index], polygons[outerIndex], periods)
        if (!shift) {
            return null
        }
        translateWire(wire.allocated, shift)
        // Classification counts the turns of each wire: positive around the material, negative around a hole.
        const samples = wire.allocated.classifierSamples
        const positive = PlanarGeometry.signedArea2D(samples.map((sample) => sample.uv)) >= 0
        wire.classifierSamples = positive === (index === outerIndex) ? samples : samples.toReversed()
        wire.frontier = orientWire(wire.allocated, positive)
    }
    const ordered = MultiwireFrontier.outerFirst(wires, outerIndex)
    const frontier = MultiwireFrontier.merge(
        wires.map((wire) => wire.frontier),
        outerIndex
    )
    const { tolerances, range } = wires[outerIndex].allocated
    return {
        scale,
        workingSurface,
        wireSettings,
        edges: wires.flatMap((wire) => wire.edges),
        frontier: frontier.frontierLoop,
        constraintEdges: frontier.constraintEdges,
        boundaryConstraintEdges: frontier.boundaryConstraintEdges,
        classifierSamples: wires[outerIndex].classifierSamples,
        innerBoundaryUvs: ordered.slice(1).map((wire) => wire.classifierSamples.map((sample) => sample.uv)),
        rangeSamples: ordered.flatMap((wire) => wire.classifierSamples),
        classify: createMeshClassifier(
            ordered.map((wire) => wire.classifierSamples.map((sample) => sample.uv)),
            tolerances,
            range.rangeU,
            range.rangeV
        )
    }
}

/**
 * Projects, repairs and allocates one wire of the face.
 * @param {object} face Face that contains only this wire.
 * @param {object} surface Surface of revolution.
 * @param {object} settings Occurrence meshing settings.
 * @returns {{context: object, edges: object[], allocated: object}|null} Allocated wire, or null when a stage does not support it.
 */
function allocateWire(face, surface, settings) {
    const replay = AnalyticWireReplay.buildWireReplay(face.bounds[0], surface, settings, face.sameSense)
    if (!replay) {
        return null
    }
    const original = settings.revolutionWireTolerances?.get(face.bounds[0].edges)
    const context = buildRevolutionWirePcurveContext(face, surface, withLackingPcurveTolerances(settings, original), replay)
    if (!context || !isClosedInParameterPlane(context)) {
        return null
    }
    const fixed = RevolutionWireTolerance.fixWire(context, context.wireSettings)
    const allocated = allocateRevolutionWire(
        { ...face, bounds: [{ ...face.bounds[0], edges: fixed.edges }] },
        context.workingSurface,
        fixed.chains,
        { ...settings, lengthUnitScale: 1 },
        context.scale
    )
    return allocated && { context, edges: fixed.edges, allocated }
}

/**
 * Tests whether a wire returns to its start without a turn around the axis.
 * @param {{chainsBySource: {samples: object[]}[]}} context Projected wire.
 * @returns {boolean} Whether the sum of its edge displacements is closer to zero than to a turn.
 */
function isClosedInParameterPlane(context) {
    const turn = context.chainsBySource.reduce((sum, { samples }) => sum + samples.at(-1).uv[0] - samples[0].uv[0], 0)
    return Math.abs(turn) < TAU / 2
}

/**
 * Reads the period of a closed meridian. A trimmed curve is open, although its supporting curve can be periodic.
 * @param {object} basisCurve Meridian in working units.
 * @returns {number|null} Parameter period, or null for an open meridian.
 */
function closedMeridianPeriod(basisCurve) {
    const domain = basisCurve?.domain
    if (basisCurve?.type === 'circle') {
        return !domain || Math.abs(domain[1] - domain[0] - TAU) <= 1e-9 ? TAU : null
    }
    return basisCurve?.periodic === true && domain ? domain[1] - domain[0] : null
}

/**
 * Moves the allocated nodes and classifier samples of a wire by whole periods.
 * @param {object} allocated Allocated wire that this frontier owns.
 * @param {number[]} shift Translation in U and V.
 * @returns {void}
 */
function translateWire(allocated, shift) {
    if (shift.every((value) => value === 0)) {
        return
    }
    const move = (sample) => ({ ...sample, uv: sample.uv.map((value, axis) => value + shift[axis]) })
    allocated.frontier = allocated.frontier.map(move)
    allocated.classifierSamples = allocated.classifierSamples.map(move)
}

/**
 * Directs the links of a wire so that the area that it encloses lies on their left.
 * @param {object} allocated Allocated wire.
 * @param {boolean} positive Whether the links already run in this direction.
 * @returns {object} Frontier for the combination with the other wires.
 */
function orientWire(allocated, positive) {
    return {
        frontierLoop: allocated.frontier,
        constraintEdges: allocated.constraintEdges,
        boundaryConstraintEdges: positive
            ? allocated.boundaryConstraintEdges
            : allocated.boundaryConstraintEdges.map(([start, end]) => [end, start]),
        edgePolygons: allocated.edgePolygons,
        edgeParameters: []
    }
}
