import { wireArea } from '../../planar/loops/wire-area.mjs'
import { resolveNaturalBoundIntervals } from '../../geometry/bounds/natural-bound-intervals.mjs'
import { TorusFacePcurveContext } from './pcurves/face-pcurve-context.mjs'
import { TorusSeamCurve, TorusPcurveWire } from './pcurves/periodic-pcurve-wire.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { EdgeSamplingSettings } from '../../sampling/edge-settings.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { RailCurveDerivatives } from '../../bspline/rails/curve-derivative-state.mjs'
import { buildWorkingToroidalSurface } from './periodic-latitude-band.mjs'
import { AnalyticWireReplay } from '../../ruled-surfaces/boundaries/analytic-wire-replay.mjs'
import { MultiwireFrontier } from '../../triangulation/frontier.mjs'
import { LongLists } from '../../../../runtime/data-utils.mjs'

/**
 * Decides whether wire orientation correction reverses the only wire of a toroidal face.
 * The wire has to bound the face from outside, so a wire with a negative area in the forward face is reversed.
 * A trim without its own seam that encloses a hole keeps its orientation. Face repair adds the natural
 * rectangle of the torus around that hole instead.
 * @param {object} face Transferred topology.
 * @param {object} surface Toroidal support in document coordinates.
 * @param {object} settings Face-local repair precision, scale and physical edge incidence.
 * @returns {boolean} Whether the forward face stores the wire in the opposite direction.
 */
export function isToroidalWireReversed(face, surface, settings) {
    // The transfer of a torus with a negative major radius already reverses its face.
    if (face.bounds.length !== 1 || !face.bounds[0].edges?.length || !(surface.majorRadius > 0)) {
        return false
    }
    const context = TorusFacePcurveContext.buildFacePcurveContext(face, surface, settings)
    const area = context && signedWireArea(face, context, face.bounds[0])
    return area < 0 && !resolveToroidalNaturalBoundary(face, context)
}

/**
 * Resolves face repair's natural rectangle when all closed torus trims are holes.
 * The natural-boundary test excludes existing seam and degenerate edges and checks
 * Outer boundary test before free interval subdivision places each new periodic cut.
 * @param {object} face Transferred topology.
 * @param {object} context Retained owner pcurves before natural-bound translations.
 * @returns {object|null} Natural support intervals and per-wire coefficient shifts.
 */
export function resolveToroidalNaturalBoundary(face, context) {
    if (!context?.wires?.length || context.missingSeam) {
        return null
    }
    const wireBounds = []
    for (const wire of context.wires) {
        const { bound, chains } = wire
        // A wire that runs around the torus bounds a band. It is no hole in the natural rectangle.
        if (!isClosedInParameterPlane(wire)) {
            return null
        }
        const edges = bound.edges ?? []
        const ids = edges.map((edge) => edge.id)
        if (!edges.length || edges.some((edge, index) => edge.degenerated || (ids[index] && ids.indexOf(ids[index]) !== index))) {
            return null
        }
        const area = signedWireArea(face, context, bound)
        if (area === null || area >= 0) {
            return null
        }
        const hull = chains.flatMap((chain) => chain.pcurve.controlPoints ?? chain.map((sample) => sample.uv))
        wireBounds.push(
            [0, 1].map((axis) => [LongLists.minimum(hull.map((point) => point[axis])), LongLists.maximum(hull.map((point) => point[axis]))])
        )
    }
    return resolveNaturalBoundIntervals(
        [
            [0, Math.PI * 2],
            [0, Math.PI * 2]
        ],
        wireBounds,
        [true, true]
    )
}

/**
 * Tests whether a wire returns to its start without a turn around either axis of the torus.
 * @param {{chains: object[]}} wire Ordered pcurve chains of one wire.
 * @returns {boolean} Whether the sum of its edge displacements is closer to zero than to a period.
 */
function isClosedInParameterPlane(wire) {
    return [0, 1].every((axis) => {
        let displacement = 0
        for (const chain of wire.chains) {
            displacement += chain.at(-1).uv[axis] - chain[0].uv[axis]
        }
        return Math.abs(displacement) < Math.PI
    })
}

/**
 * Computes the signed area that one wire encloses in the parameter plane of the forward face.
 * @param {object} face Transferred topology.
 * @param {object} context Retained owner pcurves of all wires.
 * @param {object} bound Wire of the face.
 * @returns {number|null} Signed area, or null when an edge has no projected pcurve.
 */
function signedWireArea(face, context, bound) {
    const entries = bound.edges.map((edge) => context.entries.find((entry) => entry.edge === edge))
    if (entries.some((entry) => !entry)) {
        return null
    }
    const analyticEdges = entries.map((entry) => ({
        pcurve: { ...entry.pcurve, evaluateUv: entry.evaluateUv },
        first: entry.domain[0],
        last: entry.domain[1],
        reversed: entry.edge.curveMatchesEdgeOrientation === false
    }))
    return wireArea({ face: { ...face, bounds: [bound] }, analyticEdges })
}

/**
 * Allocates the two physical seam edges of face construction's torus rectangle.
 * UV wire translation rebuilds each shared 3D edge after translating its two pcurves;
 * Meshing then registers both occurrences before visiting the next physical edge.
 * @param {object} surface Toroidal support.
 * @param {object} settings Meshing settings.
 * @param {object} natural Natural rectangle and hole coefficient translations.
 * @param {object} hole Existing wire, or the combined frontier of several wires, after coefficient translation and mesh repair.
 * @returns {object|null} Combined outer and inner frontier in allocation order.
 */
export function buildToroidalNaturalWire(surface, settings, natural, hole) {
    const [[left, right], [bottom, top]] = natural.bounds
    const edgeSettings = EdgeSamplingSettings.resolveTransferredShapeMeshingSettings(settings)
    // Face construction stores the meridian's right pcurve first and the
    // latitude's bottom pcurve first. 3D edge curve reconstruction consumes that representation.
    const meridian = buildIsoEdge(surface, [right, bottom], 1, edgeSettings, [
        [left, bottom],
        [right, bottom]
    ])
    const latitude = buildIsoEdge(surface, [left, bottom], 0, edgeSettings, [
        [left, bottom],
        [left, top]
    ])
    if (!meridian || !latitude) {
        return null
    }
    const frontierLoop = []
    const vertexNodes = new Map()
    const polygons = []
    const constraintEdges = []
    const boundaryConstraintEdges = []
    const scale = Number(settings.lengthUnitScale) || 1
    // Face construction uses the (0, 0) vertex at all four corners. When UV wire translation runs,
    // its last edge is the reversed upper latitude, whose first parameter is its upper end.
    // Natural boundary insertion skips that update for shifts smaller than parameter tolerance.
    const cornerUv = Math.sqrt(left * left + bottom * bottom) < 1e-9 ? [0, 0] : [right, top]
    const cornerPosition = AnalyticGeometry.evaluateSurface(surface, cornerUv).position
    const workingCorner =
        scale === 1 ? cornerPosition : AnalyticGeometry.evaluateSurface(buildWorkingToroidalSurface(surface, scale), cornerUv).position
    for (const [edge, origin, reversed] of [
        [meridian, [left, bottom], true],
        [meridian, [right, bottom], false],
        [latitude, [left, bottom], false],
        [latitude, [left, top], true]
    ]) {
        const polygon = []
        for (let index = 0; index < edge.parameters.length; index++) {
            const parameter = edge.parameters[index]
            const uv = origin.slice()
            uv[edge.axis] += parameter
            const endpoint = index === 0 || index === edge.parameters.length - 1
            const key = endpoint ? `${uv[0]}:${uv[1]}` : null
            let node = endpoint ? vertexNodes.get(key) : undefined
            if (node === undefined) {
                node = frontierLoop.length
                const position = endpoint ? cornerPosition.slice() : BsplineCurve.evaluatePoint(edge.curve, parameter)
                let working = endpoint ? workingCorner : position
                // Curve sampling evaluates the transferred spline poles for the mesh's 3D polygon.
                if (!endpoint && scale !== 1) {
                    working = BsplineCurve.evaluatePoint(edge.curve.workingUnitCurve, parameter)
                }
                frontierLoop.push({ uv, position: WorkingPoint.retain(position, working, scale) })
                if (endpoint) {
                    vertexNodes.set(key, node)
                }
            }
            polygon.push(node)
        }
        polygons.push(polygon)
        for (let index = 0; index + 1 < polygon.length; index++) {
            const pair = [polygon[index], polygon[index + 1]]
            constraintEdges.push(pair)
            boundaryConstraintEdges.push(reversed ? pair.toReversed() : pair)
        }
    }
    const [leftPolygon, rightPolygon, bottomPolygon, topPolygon] = polygons
    const outerCycle = [
        ...leftPolygon.toReversed().slice(0, -1),
        ...bottomPolygon.slice(0, -1),
        ...rightPolygon.slice(0, -1),
        ...topPolygon.toReversed().slice(0, -1)
    ]
    const classifierLoop = outerCycle.map((index) => frontierLoop[index])
    const offset = frontierLoop.length
    frontierLoop.push(...hole.frontierLoop)
    constraintEdges.push(...hole.constraintEdges.map((pair) => pair.map((index) => index + offset)))
    // The isolated analytic allocator puts material on the left of its wire.
    // Natural-bound repair retains that original trim as a hole in the outer face.
    boundaryConstraintEdges.push(...hole.boundaryConstraintEdges.map(([a, b]) => [b + offset, a + offset]))
    classifierLoop.parameterSamples = frontierLoop
    return {
        classifierLoop,
        classifierBoundaryUvs: classifierLoop.map((sample) => sample.uv),
        innerBoundaryUvs: hole.innerBoundaryUvs ?? [hole.classifierBoundaryUvs],
        frontierLoop,
        constraintEdges,
        boundaryConstraintEdges,
        edgePolygons: [...polygons, ...hole.edgePolygons.map((polygon) => polygon.map((index) => index + offset))],
        edgeParameters: [meridian.parameters, meridian.parameters, latitude.parameters, latitude.parameters, ...hole.edgeParameters]
    }
}

/**
 * Samples a rebuilt natural seam and applies every owner-pcurve midpoint split.
 * @param {object} surface Toroidal support.
 * @param {number[]} origin Line origin used to rebuild the shared 3D edge.
 * @param {number} axis Varying parametric axis.
 * @param {object} settings Transferred shape meshing budget.
 * @param {number[][]} pcurveOrigins Both occurrences in stored order.
 * @returns {object|null} Rebuilt curve and retained parameters.
 */
function buildIsoEdge(surface, origin, axis, settings, pcurveOrigins) {
    const period = Math.PI * 2
    const curve = TorusSeamCurve.approximateIsoCurve(surface, origin, axis, 0, period, settings)
    // The shared approximator currently supports a single polynomial span.
    // Fall back when adaptive approximation would need additional spans rather than accepting an inaccurate curve.
    if (curve.maximumApproximationError > 1e-5) {
        return null
    }
    // 3D edge curve reconstruction creates poles directly in transferred coordinates. Preserve that
    // lattice; dividing poles into source units and multiplying them back changes
    // Curve sampling step estimates at non-unit output scales.
    const evaluation = {
        coordinatesInWorkingUnits: true,
        derivativesInWorkingUnits: true,
        /**
         * Evaluates the rebuilt curve before any public-unit conversion.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} XYZ position at the requested parameter.
         */
        evaluatePoint(parameter) {
            return BsplineCurve.evaluatePoint(curve.workingUnitCurve, parameter)
        },
        /**
         * Evaluates the derivative cache on its retained working poles.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {{ point: number[], tangent: number[], secondDerivative: number[] }} Derivative state.
         */
        evaluateDerivativeState(parameter) {
            return RailCurveDerivatives.evaluateBsplineCurveDerivativeState(curve.workingUnitCurve, parameter)
        }
    }
    let parameters = TangentialDeflection.resolveBsplineParameters(curve, 0, period, settings, { evaluation })
    // Pcurve deflection refinement records the original node count before visiting any owners,
    // then reads that many entries from the evolving sorted discretization.
    const initialCount = parameters.length
    for (const pcurveOrigin of pcurveOrigins) {
        parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, curve, surface, settings, {
            initialNodeCount: initialCount,
            evaluation: {
                /**
                 * Evaluates the raw translated 2D line used by segment refinement.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
                 */
                evaluateUv(parameter) {
                    const uv = pcurveOrigin.slice()
                    uv[axis] += parameter
                    return uv
                }
            }
        })
    }
    return { curve, parameters, axis }
}

const TAU = Math.PI * 2
const SEGMENTS_PER_EDGE = 16

/** Builds the common frontier of several toroidal wires that close in the parameter plane. */
export class TorusMultiwireFrontier {
    /**
     * Allocates an outer wire, which can contain its own seam, together with the holes inside it.
     * Missing seam repair handles the wires that run around the torus.
     * @param {object} face Face topology with at least two wires.
     * @param {object} surface Toroidal support.
     * @param {object} settings Transfer and meshing settings.
     * @param {object} context Retained owner pcurves of all wires. The holes are moved into the period of the outer wire.
     * @returns {object|null} Outer classifier wire, hole classifier wires and their common frontier, or null when a wire is
     *     open or cannot be allocated.
     */
    static build(face, surface, settings, context) {
        if (context.missingSeam || !context.wires.every(isClosedInParameterPlane)) {
            return null
        }
        const polygons = context.wires.map((wire) => TorusMultiwireFrontier.#parameterPolygon(wire))
        const outerIndex = MultiwireFrontier.selectOuterWire(polygons)
        for (const [index, wire] of context.wires.entries()) {
            if (index === outerIndex) {
                continue
            }
            const shift = MultiwireFrontier.resolveHolePlacement(polygons[index], polygons[outerIndex], [TAU, TAU])
            if (!shift) {
                return null
            }
            if (shift.some((value) => value !== 0)) {
                for (const chain of wire.chains) {
                    TorusPcurveWire.translatePcurveChain(chain, shift)
                }
            }
        }
        TorusMultiwireFrontier.publishTranslatedPcurves(context)
        const wires = TorusMultiwireFrontier.#allocateWires(face, surface, settings, context)
        if (!wires) {
            return null
        }
        const frontier = MultiwireFrontier.merge(wires, outerIndex)
        const classifierLoop = wires[outerIndex].classifierLoop.slice()
        // The range splitter reads the parameters of every wire.
        classifierLoop.parameterSamples = frontier.frontierLoop
        return {
            ...frontier,
            classifierLoop,
            classifierBoundaryUvs: classifierLoop.map((sample) => sample.uv),
            innerBoundaryUvs: wires.filter((wire, index) => index !== outerIndex).map((wire) => wire.classifierBoundaryUvs)
        }
    }

    /**
     * Combines wires that are all holes. The natural rectangle of the torus becomes their outer wire later.
     * @param {object} face Face topology with at least two wires.
     * @param {object} surface Toroidal support.
     * @param {object} settings Transfer and meshing settings.
     * @param {object} context Retained owner pcurves after the natural boundary has moved the wires.
     * @returns {object|null} Common frontier with the holes in source order, or null when a wire cannot be allocated.
     */
    static buildHoles(face, surface, settings, context) {
        const wires = TorusMultiwireFrontier.#allocateWires(face, surface, settings, context)
        return wires && { ...MultiwireFrontier.merge(wires), innerBoundaryUvs: wires.map((wire) => wire.classifierBoundaryUvs) }
    }

    /**
     * Stores the translated pcurve of every chain in its edge entry.
     * @param {object} context Retained owner pcurves of all wires.
     * @returns {void}
     */
    static publishTranslatedPcurves(context) {
        const pcurves = new Map(context.wires.flatMap((wire) => wire.chains.map((chain) => [chain.edge, chain.pcurve])))
        for (const entry of context.entries) {
            entry.pcurve = pcurves.get(entry.edge)
        }
    }

    /**
     * Allocates the frontier of every wire from its retained pcurves.
     * @param {object} face Face topology.
     * @param {object} surface Toroidal support.
     * @param {object} settings Transfer and meshing settings.
     * @param {object} context Retained owner pcurves of all wires.
     * @returns {object[]|null} Wire replays in source order, or null when a wire has no usable frontier.
     */
    static #allocateWires(face, surface, settings, context) {
        const retainedPcurvesByEdge = new Map(context.entries.map((entry) => [entry.edge, entry]))
        const wires = face.bounds.map((bound) =>
            AnalyticWireReplay.buildWireReplay(bound, surface, settings, face.sameSense !== false, { retainedPcurvesByEdge })
        )
        return wires.every((wire) => wire?.frontierLoop.length >= 3) ? wires : null
    }

    /**
     * Samples a wire in its stored edge order. The retained chains carry only the edge ends, which do not describe a
     * curved pcurve.
     * @param {{chains: object[]}} wire Ordered pcurve chains of one wire.
     * @returns {number[][]} UV samples without the repeated end of each edge.
     */
    static #parameterPolygon(wire) {
        return wire.chains.flatMap((chain) => {
            const [first, last] = [chain[0].parameter, chain.at(-1).parameter]
            return Array.from({ length: SEGMENTS_PER_EDGE }, (unused, index) =>
                TorusPcurveWire.evaluatePcurve(chain.pcurve, first + ((last - first) * index) / SEGMENTS_PER_EDGE)
            )
        })
    }
}
