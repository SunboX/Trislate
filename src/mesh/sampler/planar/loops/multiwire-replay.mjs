import { PlanarAnalyticWire } from './analytic-wire.mjs'
import { PlanarWireReversal } from '../../../../brep/planar/wires/wire-orientation-state.mjs'
import { CircularBoundGeometry } from '../../geometry/circular-bound-descriptors.mjs'
import { BsplineRangeScale } from '../../bspline/refinement/range-scale.mjs'
import { ScaledConstraintTriangulation } from '../../bspline/refinement/scaled-constrained-triangulation.mjs'
import { PlanarGeometry } from '../geometry-utils.mjs'
import { resolveFaceWireOrientations } from '../../../../brep/topology/faces/face-wire-orientation.mjs'
import { wireArea } from './wire-area.mjs'
import { samplePolyloopPcurves } from './polyloop-pcurves.mjs'
import { allocatePlanarWire } from './wire-replay.mjs'
import { createPlanarNodeRegistry } from '../node-registry.mjs'

/**
 * Applies meshing's outer-first planar wire allocation and constrained Watson mesh.
 * Outer wire selection selects the first nonnegative sampled pcurve area,
 * defaulting to the last wire. Bound labels do not determine wire order.
 * @param {object} face Source planar face with multiple wires.
 * @param {object} surface Plane descriptor.
 * @param {object} settings Shared edge sampling and working-unit context.
 * @returns {object|null} Complete boundary mesh, or unavailable pcurve provenance.
 */
export function samplePlanarMultiwireFace(face, surface, settings) {
    if (surface?.type !== 'plane' || face.bounds.length < 2) {
        return null
    }
    const traceWire = globalThis.process?.env?.TRACE_CAD_PLANAR_MULTIWIRE_FACE === String(face.id)
    const wires = face.bounds.map((bound) => {
        const wireFace = { ...face, bounds: [bound] }
        const wire = samplePolyloopPcurves(wireFace, surface, settings) ?? PlanarAnalyticWire.samplePlanarAnalyticWire(wireFace, surface, settings)
        return wire && { ...wire, face: wire.face ?? wireFace }
    })
    if (wires.some((wire) => !wire)) {
        return null
    }
    // Topology repair first classifies every wire relative to the others. Choosing the
    // first positive area before that repair can select a reversed inner loop.
    const reversals = face.wireOrientationHealed
        ? wires.map(() => false)
        : resolveFaceWireOrientations(wires.map(buildStoredWireAdaptors))
    for (const [index, reverse] of reversals.entries()) {
        if (!reverse) {
            continue
        }
        const wire = wires[index]
        const bound = wire.face.bounds[0]
        const wireFace = { ...wire.face, bounds: [PlanarWireReversal.reverseWireOrientation(bound)] }
        const orientedWire =
            samplePolyloopPcurves(wireFace, surface, settings) ?? PlanarAnalyticWire.samplePlanarAnalyticWire(wireFace, surface, settings)
        if (!orientedWire) {
            return null
        }
        wires[index] = { ...orientedWire, face: orientedWire.face ?? wireFace }
    }
    const outerIndex = wires.findIndex((wire, index) => index === wires.length - 1 || wireArea(wire) >= 0)
    if (outerIndex > 0) {
        wires.unshift(...wires.splice(outerIndex, 1))
    }
    const rangeScale = BsplineRangeScale.buildSurfaceRangeScale(
        wires[0].surface,
        // Node insertion excludes open inner wires from classifier and
        // range collection, while mesh generation still allocates their frontier.
        wires.filter((wire, index) => index === 0 || !wire.wireOpen).flatMap((wire) => wire.samples.map((sample) => sample.uv)),
        wires[0].settings
    )
    const context = { samples: [], registry: createPlanarNodeRegistry(rangeScale, wires[0].settings) }
    if (rangeScale) {
        rangeScale.replaySquaredTolerance = context.registry.replaySquaredTolerance
    }
    const links = []
    const registeredLinks = new Set()
    const fixedLinks = new Set()
    for (let index = 0; index < wires.length; index += 1) {
        const wire = wires[index]
        const allocated = allocatePlanarWire(wire.face, wire.samples, {
            context,
            materialOrientation: index === 0 ? 1 : -1
        })
        if (!allocated) {
            return null
        }
        // Mesh initialization fixes repeated links of inner wires.
        // They constrain triangulation without cutting a hole of zero area.
        for (const link of allocated.links) {
            const key = undirectedLinkKey(link)
            if (index > 0 && registeredLinks.has(key)) {
                fixedLinks.add(key)
            }
            registeredLinks.add(key)
        }
        links.push(...allocated.links)
    }
    const boundary = context.samples.map((sample) => sample.uv)
    if (boundary.length < 3) {
        return null
    }
    const result = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(boundary, [], rangeScale, 'bowyer_watson', 'replay', {
        constraintEdges: links,
        constraintBoundaryEdges: links.filter((link) => !fixedLinks.has(undirectedLinkKey(link))),
        applyReplayFrontierAdjust: true,
        preserveReplayTriangleOrder: true,
        debugBoundaryReplay: traceWire,
        retainReplayState: traceWire
    })
    if (traceWire) {
        console.error(
            'TRACE_PLANAR_MULTIWIRE_FACE',
            JSON.stringify({
                faceId: face.id,
                boundary,
                samples: context.samples,
                links,
                rangeScale,
                indices: result.indices,
                replay: result,
                wires: wires.map((wire) => ({
                    open: wire.wireOpen,
                    surface: wire.surface,
                    scale: wire.settings.lengthUnitScale,
                    pcurves: wire.analyticEdges?.map(({ pcurve, first, last }) => ({
                        first,
                        last,
                        type: pcurve.type,
                        origin: pcurve.origin,
                        direction: pcurve.direction,
                        majorRadius: pcurve.majorRadius,
                        minorRadius: pcurve.minorRadius,
                        xAxis: pcurve.xAxis,
                        yAxis: pcurve.yAxis
                    })),
                    edges: wire.face.bounds[0].edges.map((edge) => ({ id: edge.id, start: edge.startVertexId, end: edge.endVertexId })),
                    order: wire.samples.wireEdgeOrder,
                    chains: wire.samples.edgeSampleChains?.map((chain) => [chain[0], chain.at(-1)])
                }))
            })
        )
    }
    // Triangle collection returns a null triangulation
    // for an empty element domain. Triangulation lookup then emits
    // no nodes or triangles; successful replay must not trigger a fallback mesh.
    if (result.indices.length === 0) {
        return { ...PlanarGeometry.createEmptySample(), replayComplete: true }
    }
    const normal = CircularBoundGeometry.orientedSurfaceNormal(surface, face.sameSense)
    // Triangle collection exports the retained element directions.
    // Face serializer reverses them only for a reversed face; an area-vs-normal pass
    // would change valid surviving clockwise elements after frontier cleanup.
    const indices = result.indices.slice()
    if (face.sameSense === false) {
        for (let index = 0; index < indices.length; index += 3) {
            const second = indices[index + 1]
            indices[index + 1] = indices[index + 2]
            indices[index + 2] = second
        }
    }
    return {
        positions: context.samples.map((sample) => sample.position),
        normals: PlanarGeometry.createRepeatedNormals(context.samples.length, normal),
        indices,
        preserveWinding: true,
        // Mesh generation retains registered UV node identities even when two
        // different nodes export the same topological vertex's 3D point.
        preserveVertices: true,
        preserveUnusedVertices: true
    }
}

/**
 * Identifies a mesh link independently of its occurrence direction.
 * @param {[number, number]} endpoints Node indices at the two ends of the link.
 * @returns {string} Key formed from the two node indices in ascending order.
 */
function undirectedLinkKey([first, second]) {
    return first < second ? `${first}:${second}` : `${second}:${first}`
}

/**
 * Builds stored planar pcurve adaptors before mesh repair's sampled frontier is allocated.
 * @param {object} wire Wire with edge occurrences in traversal order with face, `orientationEdges`, `analyticEdges`.
 * @returns {unknown} Value produced by the current stored wire adaptors.
 */
function buildStoredWireAdaptors(wire) {
    const reverseWire = PlanarWireReversal.resolveWireReversal(wire.face, wire.face.bounds[0])
    const adaptors = (wire.orientationEdges ?? wire.analyticEdges).map(({ pcurve, first, last, reversed }) => ({
        curve: pcurve.pcurve ?? pcurve,
        curveType: pcurve.type,
        radius: pcurve.majorRadius,
        range: [first, last],
        reversed: reversed !== reverseWire,
        /**
         * Computes value2d for multiwire replay.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} UV coordinates at the requested curve parameter.
         */
        value2d: (parameter) => pcurve.evaluateUv(parameter)
    }))
    return reverseWire ? adaptors.reverse() : adaptors
}
