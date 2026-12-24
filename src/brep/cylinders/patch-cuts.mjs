import { ParameterAlignment } from '../../mesh/sampler/pcurves/parameter-alignment/repair.mjs'
import { AnalyticSurfacePosition } from '../surfaces/analytic/vector-utils.mjs'
import { WorkingPoint } from '../../mesh/sampler/geometry/working-point.mjs'
import { selectSharedParameterCurve } from '../../mesh/sampler/pcurves/parameter-alignment/correspondence.mjs'
import { trimMatchingDomainPcurve } from '../../mesh/sampler/pcurves/shared-parameters.mjs'
import { applySharedReplacements } from '../placement/shared-edge-replacements.mjs'
import { StraightPcurve } from '../../mesh/sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { BsplineCurve } from '../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { TorusFacePcurveContext } from '../../mesh/sampler/torus/trimmed-faces/pcurves/face-pcurve-context.mjs'
import { PcurveWireHealing } from '../../mesh/sampler/pcurves/wire-healing.mjs'
import { CylinderBoundaryPcurves } from '../../mesh/sampler/cylinder/boundary-pcurves.mjs'
import { resolvePlanarBsplineBounds } from '../planar/geometry/bspline-bounds.mjs'
import { removeRepeatedPcurveNotches } from '../pcurves/pcurve-wire-repair.mjs'
import { createPlanarWireClassifier } from '../planar/wires/wire-explorer.mjs'

/** @import { ParameterRange, PcurveChain, PhysicalChain, WorkingPcurve, WorkingSpline } from './types.mjs' */

/**
 * Converts a trimmed constant-U line on a cylinder to a degree-one B-spline.
 * @param {object} physical Input physical supplying `domain`, `buildU`.
 * @param {object} surface Support surface descriptor for this operation with `zAxis`, `radius`, `origin`.
 * @param {number} scale Multiplier between the source and working coordinate spaces.
 * @returns {object} Seam curve.
 */
function buildSeamCurve(physical, surface, scale) {
    const domain = physical.domain
    const working = { ...surface, radius: surface.radius * scale, origin: surface.origin.map((value) => value * scale) }
    const origin = AnalyticSurfacePosition.evaluateCylinderPosition(working, physical.buildU, 0)
    const [x, y, z] = surface.zAxis
    const squared = x * x + y * y + z * z
    const direction = squared === 1 ? surface.zAxis : surface.zAxis.map((axis) => axis / Math.sqrt(squared))
    const controlPoints = domain.map((parameter) => origin.map((value, axis) => value + parameter * direction[axis]))
    const workingUnitCurve = {
        type: 'bspline_curve',
        degree: 1,
        periodic: false,
        domain: domain.slice(),
        knotVector: [domain[0], domain[0], domain[1], domain[1]],
        controlPoints,
        weights: null
    }
    return {
        name: 'B_SPLINE_CURVE_WITH_KNOTS',
        repairedBsplineCurve: {
            ...workingUnitCurve,
            controlPoints: controlPoints.map((pole) => pole.map((value) => value / scale)),
            workingUnitCurve,
            workingCurveScale: scale
        }
    }
}

/**
 * Builds an oriented edge occurrence from the physical child, its placed 2D curve and its replacement vertices.
 * @param {import("./types.mjs").PhysicalChain} chain Ordered samples and parameter range for one edge occurrence.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {{ lengthUnitScale: number, vertexToleranceById: Map<number, number> }} settings Meshing settings for the current face or occurrence.
 * @param {boolean} [publish=false] Whether to publish.
 * @param {null} [singleOwnerBounds=null] Single owner bounds used by the operation.
 * @returns {unknown} Value produced by the current operation.
 */
function materializeCylinderEdge(chain, surface, settings, publish = false, singleOwnerBounds = null) {
    const { physical, reversed } = chain
    const domain = physical.domain
    // Periodic wire shift correction and wire gap repair use the attached physical 2D curve's own interval.
    // Edge range alignment later reparameterizes the placed curve to the transferred 3D curve interval.
    const matchingDomainTolerance = physical.sharedParameter === false ? 1e-9 : 1e-7
    let pcurve =
        publish && chain.domain.some((value, index) => Math.abs(value - domain[index]) > matchingDomainTolerance)
            ? trimMatchingDomainPcurve(chain.pcurve.workingUnitPcurve ?? chain.pcurve, chain.domain, domain, matchingDomainTolerance)
            : chain.pcurve
    const scale = settings.lengthUnitScale
    const source = physical.sourceEdge ?? chain.edge
    const curve = physical.seam ? (physical.curve ??= buildSeamCurve(physical, surface, scale)) : source.curve
    let tolerance = physical.seam ? 1e-5 / scale : (settings.edgeToleranceById?.get(source.id) ?? source.healedEdgeTolerance)
    if (singleOwnerBounds && pcurve.type === 'bspline_curve') {
        const repaired = fixSingleOwnerPcurve(chain, surface, singleOwnerBounds, pcurve, scale, tolerance)
        pcurve = repaired.pcurve
        tolerance = repaired.tolerance
    }
    const curveType = curve.name
    const parameterScale = curveType === 'LINE' || curveType === 'PARABOLA' ? scale : 1
    const endpoints = reversed ? physical.endpoints.toReversed() : physical.endpoints
    const result = {
        ...source,
        id: physical.id,
        sourceEdgeId: physical.seam ? 0 : (source.sourceEdgeId ?? source.id),
        physicalEdgeIdentity: physical.id,
        curve,
        curveType: physical.seam ? curveType : source.curveType,
        curveMatchesEdgeOrientation: !reversed,
        sameSense: physical.seam ? !reversed : (source.curveSameSense !== false) !== reversed,
        curveSameSense: physical.seam ? true : source.curveSameSense,
        start: endpoints[0].position,
        end: endpoints[1].position,
        startVertexId: endpoints[0].id,
        endVertexId: endpoints[1].id,
        transferredParameterRange: domain.map((value) => value / parameterScale),
        workingParameterRange: domain.slice(),
        workingParameterScale: scale,
        healedEdgeTolerance: tolerance,
        vertexTolerances: endpoints.map((vertex) => vertex.tolerance / scale),
        composedCylinderPcurve: { sourceCurve: curve, surface, scale, pcurve, domain: domain.map((value) => value / parameterScale) }
    }
    return WorkingPoint.retainEdgeVertices(
        result,
        endpoints.map((vertex) => vertex.point),
        scale
    )
}

/**
 * Applies the post-shell edge parameter alignment copy/original comparison to one
 * complete physical 2D curve. Its cylindrical patch supplies the actual geometry evaluation bounds.
 * @param {object} chain Ordered samples and parameter range for one edge occurrence with `physical`, `transfer`.
 * @param {object} surface Support surface descriptor for this operation with `radius`, `origin`.
 * @param {object} bounds Input bounds supplying `rangeU`, `rangeV`.
 * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates with `workingUnitPcurve`.
 * @param {number} scale Multiplier between the source and working coordinate spaces.
 * @param {number} tolerance Comparison tolerance in the same space as the tested values.
 * @returns {{ pcurve: unknown, tolerance: unknown }} Value.
 */
function fixSingleOwnerPcurve(chain, surface, bounds, pcurve, scale, tolerance) {
    const domain = chain.physical.domain
    const workingCurve = { ...chain.transfer.curve, domain }
    const workingSurface = {
        ...surface,
        radius: surface.radius * scale,
        origin: surface.origin.map((coordinate) => coordinate * scale),
        uDomain: bounds.rangeU,
        vDomain: bounds.rangeV,
        uPeriodic: true,
        vPeriodic: false
    }
    const retained = { ...(pcurve.workingUnitPcurve ?? pcurve), domain }
    const workingTolerance = Math.max(1e-7, (tolerance ?? 0) * scale)
    const repair = ParameterAlignment.alignBsplineParameters(workingCurve, workingSurface, retained, workingTolerance)
    if (!repair) {
        return { pcurve, tolerance }
    }
    const selected = selectSharedParameterCurve(workingCurve, workingSurface, retained, repair)
    if (selected.curve === retained) {
        return { pcurve, tolerance }
    }
    return {
        pcurve: { ...selected.curve, controlPoints: selected.curve.controlPoints.map(([u, v]) => [u, v, 0]) },
        tolerance: selected.tolerance / scale
    }
}

/**
 * Publishes faces and their oriented outer and inner wires in child traversal order.
 * @param {object} face Transferred face or face occurrence being processed with `bounds`, `sameSense`.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {object} settings Meshing settings for the current face or occurrence with `edgeOwnerSamplingInputs`.
 * @param {unknown[]} groups Input groups supplying `flat`.
 * @param {unknown[]} roots Roots used by the operation.
 * @param {unknown} surfaceBounds Surface bounds used by the operation.
 * @returns {unknown} Value produced by the current operation.
 */
function materializeCylinderRoots(face, surface, settings, groups, roots, surfaceBounds) {
    const representationCounts = new Map()
    for (const chain of groups.flat()) {
        if (chain.physical.sharedParameter === false || chain.physical.sourceEdge?.sharedParameter === false) {
            representationCounts.set(chain.physical, (representationCounts.get(chain.physical) ?? 0) + 1)
        }
        if (chain.physical.seam && !chain.reversed) {
            chain.physical.buildU ??= chain.pcurve.origin[0]
        }
    }
    return roots.map((indexes, splitFaceIndex) => ({
        ...face,
        splitFaceIndex,
        composedCylinderSurfaceBounds: surfaceBounds,
        bounds: indexes.map((groupIndex, wireIndex) => ({
            ...(groups[groupIndex].find((chain) => chain.sourceBound)?.sourceBound ?? face.bounds[0]),
            type: wireIndex === 0 ? 'outer' : 'inner',
            sameSense: face.sameSense !== false,
            edges: groups[groupIndex].map((chain) => {
                // The decision reads all pcurves on this topology record, including other surfaces or the second curve of a seam.
                const singleOwner =
                    representationCounts.get(chain.physical) === 1 &&
                    settings.edgeOwnerSamplingInputs?.get(chain.physical.sourceEdge?.id)?.length === 1
                return materializeCylinderEdge(chain, surface, settings, true, singleOwner ? surfaceBounds : null)
            })
        }))
    }))
}

/**
 * Applies the topology replacement history from the cylindrical faces to all owners in this shell.
 * Forward child order belongs to the physical edge, while each support keeps its own 2D curve.
 * @param {object[]} sourceFaces Face identities before wire repair.
 * @param {object[]} repaired Corresponding faces after tolerance and pcurve repair.
 * @param {Map<object,object>} plans Per-source-face shell assembly results.
 * @param {number} scale Working units per document length unit.
 * @returns {object[]} Final faces in shell traversal order.
 */
export function publishCylindricalShellReplacements(sourceFaces, repaired, plans, scale) {
    const edgeReplacements = new Map()
    const vertexReplacements = new Map()
    const places = new Map(sourceFaces.map((face, index) => [face, index]))
    for (const [divider, plan] of plans) {
        const faceIndex = places.get(divider)
        for (const [id, vertex] of plan.vertexReplacements) {
            vertexReplacements.set(id, vertex)
        }
        for (const [id, record] of plan.notchReplacements) {
            edgeReplacements.set(id, record)
        }
        for (const [id, children] of plan.splitReplacements) {
            const pieces = children.map((chain) =>
                materializeCylinderEdge({ ...chain, reversed: false }, plan.surface, plan.settings)
            )
            edgeReplacements.set(id, { physicalWire: true, forward: true, pieces, faceIndex })
        }
    }
    return repaired.flatMap((face, index) => {
        const plan = plans.get(sourceFaces[index])
        if (plan) {
            return materializeCylinderRoots(face, plan.surface, plan.settings, plan.groups, plan.roots, plan.surfaceBounds)
        }
        const replacement = applySharedReplacements(face, edgeReplacements, index)
        if (!vertexReplacements.size) {
            return [replacement]
        }
        return [
            {
                ...replacement,
                bounds: replacement.bounds.map((bound) => ({
                    ...bound,
                    edges: bound.edges.map((edge) => applyPhysicalVertices(edge, vertexReplacements, scale))
                }))
            }
        ]
    })
}

/**
 * Carries both the shared shape identity and its original working coordinates through worker serialization.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `start`, `end`, `startVertexId`.
 * @param {Map<unknown, unknown>} replacements Replacements used by the operation.
 * @param {number} scale Multiplier between the source and working coordinate spaces.
 * @returns {unknown} Value produced by the current operation.
 */
function applyPhysicalVertices(edge, replacements, scale) {
    const start = replacements.get(edge.startVertexId)
    const end = replacements.get(edge.endVertexId)
    if (!start && !end) {
        return edge
    }
    const result = {
        ...edge,
        start: start?.position ?? edge.start,
        end: end?.position ?? edge.end,
        startVertexId: start?.id ?? edge.startVertexId,
        endVertexId: end?.id ?? edge.endVertexId,
        vertexTolerances: [
            start ? start.tolerance / scale : edge.vertexTolerances[0],
            end ? end.tolerance / scale : edge.vertexTolerances[1]
        ]
    }
    return WorkingPoint.retainEdgeVertices(
        result,
        [
            start?.point ?? WorkingPoint.read(edge.start, scale) ?? edge.start.map((value) => value * scale),
            end?.point ?? WorkingPoint.read(edge.end, scale) ?? edge.end.map((value) => value * scale)
        ],
        scale
    )
}

/** Classifies cylindrical wire occurrences and finds crossings of the periodic cut. */
export class CylinderCutEvents {
    /**
     * Evaluates the working 2D curve before considering a periodic translation of its coordinates.
     * @param {import("./types.mjs").WorkingPcurve} pcurve Curve descriptor in the owning surface’s UV coordinates.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number[]} Value.
     */
    static valueOnPcurve(pcurve, parameter) {
        return pcurve.type === 'line'
            ? StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)
            : BsplineCurve.evaluateParametricPosition(pcurve, parameter, { clampParameter: false }).slice(0, 2)
    }

    /**
     * Nearest periodic offset, as an additive translation.
     * @param {number} value Input value to evaluate or validate.
     * @param {number} target Target used by the operation.
     * @param {number} period Period in the current parameter space.
     * @returns {number} Value.
     */
    static periodicShift(value, target, period) {
        const delta = value - target
        return Math.abs(delta) <= period / 2 ? 0 : (delta > 0 ? -period : period) * Math.floor(Math.abs(delta) / period + 0.5)
    }

    /**
     * Tests whether a place lies on the seam or on one of its periodic copies.
     * @param {number[]} uv Place in the parameter plane of the cylinder.
     * @param {number} seam U coordinate of the seam.
     * @param {number} period Distance between two copies of the seam.
     * @returns {boolean} Whether the place is on the seam within the intersection tolerance.
     */
    static isOnSeam(uv, seam, period) {
        return CylinderCutEvents.#sideOf(uv[0] + CylinderCutEvents.periodicShift(uv[0], seam, period) - seam) === 0
    }

    /**
     * Transition from the two adjacent pcurves at one original wire junction.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @param {number} seam Seam used by the operation.
     * @param {number} period Period in the current parameter space.
     * @returns {unknown} Value produced by the current operation.
     */
    static junctionEvent(first, second, seam, period) {
        const x = first[0] + CylinderCutEvents.periodicShift(first[0], seam, period) - seam
        const y = second[0] + CylinderCutEvents.periodicShift(second[0], seam, period) - seam
        if ((CylinderCutEvents.#sideOf(x) !== 0 && CylinderCutEvents.#sideOf(x) === CylinderCutEvents.#sideOf(y)) || Math.abs(x - y) >= period / 2) {
            return null
        }
        if (Math.abs(x) < PARAMETRIC_COINCIDENCE_TOLERANCE) {
            return Math.abs(y) < PARAMETRIC_COINCIDENCE_TOLERANCE ? 0.5 * (first[1] + second[1]) : first[1]
        }
        if (Math.abs(y) < PARAMETRIC_COINCIDENCE_TOLERANCE) {
            return second[1]
        }
        return x * y > 0 ? 0.5 * (first[1] + second[1]) : (first[1] * y - second[1] * x) / (y - x)
    }

    /**
     * Encodes interior crossings, point tangencies, and the two ends of overlapping spans.
     * @param {{ index: unknown, parameter: unknown, v: unknown }[]} events Events used by the operation.
     * @param {object} wire Wire with edge occurrences in traversal order.
     * @param {unknown[]} patch Patch used by the operation.
     * @param {unknown} uResolution U resolution used by the operation.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @returns {unknown} Value produced by the current operation.
     */
    static classify(events, wire, patch, uResolution, settings) {
        if (!events.length) {
            return []
        }
        const period = patch[1] - patch[0]
        const values = events.map((event, index) => ({
            ...event,
            side: CylinderCutEvents.#classifySpan(wire, event, events[(index + 1) % events.length], patch[0], period, uResolution, settings)
        }))
        for (let i = 0; i < values.length && values.length > 1; i++) {
            const prev = values.at(i - 1),
                curr = values[i],
                next = values[(i + 1) % values.length]
            if (prev.side === 0 && curr.side === 0 && (curr.v - prev.v) * (next.v - curr.v) > 0) {
                values.splice(i--, 1)
            }
        }
        return values.map((curr, index) => {
            const prev = values.at(index - 1),
                next = values[(index + 1) % values.length]
            const before = CylinderCutEvents.#orientedSide(prev.side, true),
                after = CylinderCutEvents.#orientedSide(curr.side, false)
            let type
            if (!before) {
                type = curr.v > prev.v ? END_TANGENCY : START_TANGENCY
            } else if (!after) {
                type = next.v > curr.v ? START_TANGENCY : END_TANGENCY
            } else if (values.length === 1) {
                type = (before | after) === BOTH ? CROSSING : POINT_TANGENCY
            } else {
                type = before === after ? POINT_TANGENCY : CROSSING
            }
            return { ...curr, before, after, transition: before | after | type }
        })
    }

    /**
     * Selects interior V intervals after reconciling zero-length tangencies at a shared vertex.
     * @param {object} allEvents Input all events supplying `toSorted`.
     * @returns {{ previous: unknown, current: unknown, mayMerge: boolean }[]} Value.
     */
    static intervals(allEvents) {
        const events = allEvents.toSorted((a, b) => a.v - b.v)
        for (let i = 0; i + 1 < events.length; i++) {
            const a = events[i],
                b = events[i + 1],
                first = a.transition,
                second = b.transition
            if (Math.abs(b.v - a.v) > PARAMETRIC_COINCIDENCE_TOLERANCE && a.vertex !== b.vertex) {
                continue
            }
            if ((first & END_TANGENCY && second & START_TANGENCY) || (first & START_TANGENCY && second & END_TANGENCY)) {
                const side = (first | second) & BOTH
                events[i] = { ...a, transition: side | (side === BOTH ? CROSSING : POINT_TANGENCY) }
                events.splice(i + 1, 1)
            }
        }
        let parity = 0,
            tangency = 0,
            initialSide = 0
        const spans = []
        for (const [i, event] of events.entries()) {
            if (tangency === 0 && parity % 2 === 1) {
                spans.push({ previous: events[i - 1], current: event, mayMerge: i > 1 || i + 1 < events.length })
            }
            const t = event.transition,
                side = t & BOTH
            if (t & CROSSING) {
                parity++
            } else if (t & (START_TANGENCY | END_TANGENCY)) {
                tangency += t & START_TANGENCY ? 1 : -1
                if (!initialSide) {
                    initialSide = side
                } else if (initialSide !== side) {
                    parity++
                }
            }
        }
        return spans
    }

    /**
     * Signed deviation from a U-isoparametric line whose direction is increasing V.
     * @param {number} u U coordinate in the surface parameter space.
     * @returns {number} Value.
     */
    static #sideOf(u) {
        return u < -INTERSECTION_TOLERANCE ? LEFT : u > INTERSECTION_TOLERANCE ? RIGHT : 0
    }

    /**
     * Classifies each pcurve span between consecutive intersections.
     * @param {object} wire Wire with edge occurrences in traversal order with `chains`.
     * @param {object} start Input start supplying `index`, `parameter`.
     * @param {object} end Input end supplying `parameter`, `index`.
     * @param {number} seam Seam used by the operation.
     * @param {number} period Period in the current parameter space.
     * @param {number} uResolution U resolution used by the operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`, `modelPrecision`, `edgeToleranceById`.
     * @returns {number} Value.
     */
    static #classifySpan(wire, start, end, seam, period, uResolution, settings) {
        const chains = wire.chains
        const chain = chains[start.index]
        // Two events on the same occurrence can delimit the rest of the closed wire.
        const crossesRangeEnd = chain.reversed ? start.parameter <= end.parameter : start.parameter >= end.parameter
        let wrap = start.index === end.index && crossesRangeEnd
        let first = true,
            shift = 0,
            previous = 0,
            code = 0
        for (let i = start.index; ; i = (i + 1) % chains.length) {
            const c = chains[i]
            const from = i === start.index && first ? start.parameter : c.domain[c.reversed ? 1 : 0]
            const to = i === end.index && !wrap ? end.parameter : c.domain[c.reversed ? 0 : 1]
            const increment = (to - from) / 4
            // Span classification checks five equally spaced evaluations, including both ends.
            const count = Math.abs(increment) < PARAMETRIC_COINCIDENCE_TOLERANCE ? 1 : 5
            const maximum = Math.max(1, (settings.modelPrecision ?? 0) * settings.lengthUnitScale)
            const tol = Math.max(COINCIDENCE_TOLERANCE, Math.min(maximum, (settings.edgeToleranceById.get(c.edge.id) ?? 0) * settings.lengthUnitScale))
            for (let j = 0; j < count; j++) {
                const raw = CylinderCutEvents.valueOnPcurve(c.pcurve, from + j * increment)[0]
                if (first) {
                    shift = CylinderCutEvents.periodicShift(raw, seam, period)
                } else if (j === 0) {
                    shift = CylinderCutEvents.periodicShift(raw - previous, 0, period)
                }
                previous = raw + shift
                const side = CylinderCutEvents.#sideOf(previous - seam)
                if (side && Math.abs(previous - seam) > Math.max(INTERSECTION_TOLERANCE, uResolution * tol)) {
                    code |= side
                }
                first = false
            }
            if (i === end.index) {
                if (!wrap) {
                    break
                }
                wrap = false
            }
        }
        if (code !== 0) {
            const deviation = seam - previous
            if (Math.abs(Math.abs(deviation) - period) < 0.1 * period) {
                return BOTH | (deviation > 0 ? POSITIVE_PERIOD : 0)
            }
            if (code === BOTH) {
                return 0
            }
        }
        return code
    }

    /**
     * Resolves a full-turn flag separately before and after an intersection.
     * @param {unknown} code Code used by the operation.
     * @param {boolean} previous Previous flag in the calculation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #orientedSide(code, previous) {
        if ((code & BOTH) !== BOTH) {
            return code
        }
        return ((code & POSITIVE_PERIOD) !== 0) === previous ? RIGHT : LEFT
    }
}

// Bit flags distinguishing segment sides from intersection transitions.
const LEFT = 1,
    RIGHT = 2,
    BOTH = LEFT | RIGHT,
    POSITIVE_PERIOD = 4
const CROSSING = 8,
    START_TANGENCY = 16,
    END_TANGENCY = 32,
    POINT_TANGENCY = 64
const INTERSECTION_TOLERANCE = 1e-10,
    PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9,
    COINCIDENCE_TOLERANCE = 1e-7

/** Identifies a wire patch and compares the patch indices across cuts. */
export class CylinderPatchIndices {
    static #INTERSECTION_TOLERANCE = 1e-10

    /**
     * Closed-mode grid splitting places the complete wire in the single patch before tightening each actual edge interval.
     * @param {unknown} chains Ordered edge sample chains for the current wire.
     * @param {unknown[]} patch Patch used by the operation.
     * @returns {number[]} Value.
     */
    static forWire(chains, patch) {
        const [minimum, maximum] = TorusFacePcurveContext.wireBounds(chains)[0]
        const period = patch[1] - patch[0]
        const center = 0.5 * (patch[0] + patch[1])
        const shift = CylinderCutEvents.periodicShift(maximum - CylinderPatchIndices.#INTERSECTION_TOLERANCE, center, period)
        return [Math.max(0, indexFor(minimum + shift + CylinderPatchIndices.#INTERSECTION_TOLERANCE)), indexFor(maximum + shift - CylinderPatchIndices.#INTERSECTION_TOLERANCE) + 1]

        /**
         * Patch index lookup for a single U joint interval, including its neighboring periodic copies.
         * @param {number} value Input value to evaluate or validate.
         * @returns {number} For.
         */
        function indexFor(value) {
            const periods = CylinderCutEvents.periodicShift(value, center, period) / period
            return 1 - Math.trunc(periods < 0 ? periods - 0.5 : periods + 0.5)
        }
    }

    /**
     * Patch assignment tightens the current wire's U index bounds to the selected side of its only cylindrical joint.
     * @param {unknown[]} initial Initial used by the operation.
     * @param {unknown} side Side used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static isOnCutSide(initial, side) {
        if (side === undefined) {
            return initial
        }
        return [side & 1 ? initial[0] : Math.max(initial[0], 1), side & 2 ? initial[1] : Math.min(initial[1], 1)]
    }

    /**
     * Recenters one segment by whole periods before testing whether both segments fit on one patch.
     * @param {unknown} first First operand in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {boolean} Whether the input meets the cylinder patch condition.
     */
    static same(first, second) {
        let [minimum, maximum] = first
        const difference = minimum - second[0]
        if (Math.abs(difference) > 1) {
            minimum -= difference
            maximum -= difference
        }
        const width = Math.max(maximum, second[1]) - Math.min(minimum, second[0])
        return width === 0 || width === 1
    }
}

/** Assigns and repairs cylinder patch pcurves and computes their rectangular UV bounds. */
export class CylinderPatchPcurves {
    /**
     * Runs closed-mode periodic wire shift correction, then centers the wire's UV box on the trimmed patch.
     *
     * @param {PcurveChain[]} chains Edge occurrences in wire order, with pcurves in working coordinates.
     * @param {ParameterRange} patch U interval enclosing one angular period, in radians.
     * @returns {PcurveChain[]} Edge occurrences with aligned pcurves and samples in their original traversal direction.
     */
    static assign(chains, patch) {
        const samples = CylinderBoundaryPcurves.alignCircularCylinderPcurvePeriods(
            chains.map((chain) => (chain.reversed ? chain.samples.toReversed() : chain.samples))
        )
        let minimum = Infinity
        let maximum = -Infinity
        // Bound the wire using three samples per curve, including the first point, midpoint and rounded endpoint.
        for (const [index, chain] of samples.entries()) {
            const [first, last] = chains[index].domain
            const step = (last - first) / 2
            for (let i = 0; i <= 2; i++) {
                const u = CylinderCutEvents.valueOnPcurve(chain[0].pcurve, first + i * step)[0]
                minimum = Math.min(minimum, u)
                maximum = Math.max(maximum, u)
            }
        }
        const period = patch[1] - patch[0]
        const difference = 0.5 * (minimum + maximum) - 0.5 * (patch[0] + patch[1])
        if (Math.abs(difference) > 0.5 * period) {
            const shift = (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
            samples.forEach((chain) => CylinderBoundaryPcurves.translateOrderedPcurveChain(chain, shift))
        }
        return chains.map((chain, index) => ({
            ...chain,
            pcurve: samples[index][0].pcurve,
            samples: chain.reversed ? samples[index].toReversed() : samples[index]
        }))
    }

    /**
     * Applies notched edge repair and wire gap repair before classifying the orientation of a physical wire.
     *
     * @param {PhysicalChain[]} chains Physical edge occurrences with endpoint identities and working-space tolerances.
     * @param {object} surface Cylindrical support in document units for evaluating the temporary healing pcurves.
     * @param {{lengthUnitScale: number, vertexToleranceById: Map<number, number>}} settings Unit conversion and mutable per-vertex tolerances.
     * @returns {PhysicalChain[]|null} Repaired working-space occurrences, or null if healing needs an inserted junction.
     */
    static repairWire(chains, surface, settings) {
        const materialized = chains.map((chain) => materializeCylinderEdge(chain, surface, settings))
        const byEdge = new Map(materialized.map((edge, index) => [edge, chains[index]]))
        const orientedWorking = chains.map((chain) => (chain.reversed ? chain.samples.toReversed() : chain.samples))
        const wire = removeRepeatedPcurveNotches(materialized, orientedWorking)
        const scale = settings.lengthUnitScale
        for (const edge of wire.edges) {
            const chain = byEdge.get(edge)
            for (const endpoint of chain.physical.endpoints) {
                settings.vertexToleranceById.set(
                    endpoint.id,
                    Math.max(settings.vertexToleranceById.get(endpoint.id) ?? 0, endpoint.tolerance / scale)
                )
            }
        }
        const sampled = wire.chains.map((workingSamples, index) => {
            const chain = byEdge.get(wire.edges[index])
            const pcurve = CylinderPatchPcurves.#exposeWorkingPcurve(chain, scale)
            return workingSamples.map((sample) => ({
                ...sample,
                pcurve,
                uv: CylinderCutEvents.valueOnPcurve(chain.pcurve, sample.parameter).map((v, i) => (i === 1 ? v / scale : v))
            }))
        })
        const fixed = PcurveWireHealing.fixOrderedLackingPcurveJunctions(sampled, wire.edges, surface, settings)
        if (fixed.insertedJunctionCount) {
            return null
        }
        return fixed.edges.map((edge, index) => {
            const chain = byEdge.get(edge)
            const source = fixed.chains[index][0].pcurve
            const working = source === sampled[index][0].pcurve ? chain.pcurve : CylinderPatchPcurves.#restoreBentPcurve(source, chain, scale)
            return {
                ...chain,
                pcurve: working,
                samples: chain.samples.map((sample) => ({ ...sample, pcurve: working, uv: CylinderCutEvents.valueOnPcurve(working, sample.parameter) }))
            }
        })
    }

    /**
     * Missing seam repair trims the cylinder at its selected joint in U. For the
     * unbounded V support it uses UV bounds of the face before
     * shell assembly cuts any edges. Include each pcurve in the UV bounds with its
     * real parameter range and zero enlargement.
     *
     * @param {{chains: PcurveChain[]}[]} wires Original face wires, before periodic seam cuts. Their pcurves use working coordinates.
     * @param {ParameterRange} patch Single-period U interval selected by seam repair, in radians.
     * @returns {{rangeU: ParameterRange, rangeV: ParameterRange}|null} Independent U and V bounds of the cylindrical patch, or null when a finite V interval cannot be recovered.
     */
    static rectangularBounds(wires, patch) {
        let first = Infinity
        let last = -Infinity
        for (const wire of wires) {
            for (const chain of wire.chains) {
                if (chain.pcurve.type === 'bspline_curve') {
                    // An interior spline extremum can reach farther along the
                    // cylinder axis than either endpoint of the trimmed edge.
                    const bounds = resolvePlanarBsplineBounds(chain.pcurve, chain.domain[0], chain.domain[1], 0)
                    if (!bounds) {
                        return null
                    }
                    first = Math.min(first, bounds.min[1])
                    last = Math.max(last, bounds.max[1])
                } else {
                    const a = chain.samples[0].uv[1]
                    const b = chain.samples.at(-1).uv[1]
                    first = Math.min(first, a, b)
                    last = Math.max(last, a, b)
                }
            }
        }
        if (!Number.isFinite(first) || !Number.isFinite(last)) {
            return null
        }
        if (Math.abs(last - first) < 1e-9) {
            // Missing seam repair expands a collapsed V span by 1000 working units.
            last += 1000
        }
        // Preserve the reconstruction of the upper bound from the span.
        return { rangeU: patch.slice(), rangeV: [first, first + (last - first)] }
    }

    /**
     * Exposes a working-space pcurve in document units for the wire healer.
     *
     * @param {PcurveChain} chain Edge occurrence carrying the original pcurve and its parameter range.
     * @param {number} scale Document-to-working length factor.
     * @returns {WorkingPcurve & {domain: ParameterRange, workingUnitPcurve: WorkingPcurve, parameterScaleFactor: ParameterRange}} Document-space pcurve with its original working geometry attached.
     */
    static #exposeWorkingPcurve(chain, scale) {
        const curve = chain.pcurve
        // U is an angle and keeps its value. V is an axial distance and must
        // be converted along with the healer's distance thresholds.
        const base = { ...curve, domain: chain.domain, workingUnitPcurve: curve, parameterScaleFactor: [1, scale] }
        if (curve.type === 'line') {
            return {
                ...base,
                origin: [curve.origin[0], curve.origin[1] / scale, 0],
                direction: [curve.direction[0], curve.direction[1] / scale, 0]
            }
        }
        return { ...base, controlPoints: curve.controlPoints.map((p) => [p[0], p[1] / scale, 0]) }
    }

    /**
     * Restores working coordinates after the document-space healer bent a pcurve endpoint.
     *
     * @param {WorkingSpline} source Healed document-space spline, including the original working-space metadata.
     * @param {PcurveChain} chain Original edge occurrence and pcurve.
     * @param {number} scale Document-to-working length factor.
     * @returns {WorkingSpline} Rebuilt working-space spline with unchanged axial poles copied exactly.
     */
    static #restoreBentPcurve(source, chain, scale) {
        const original = chain.pcurve.type === 'line' ? chain.domain.map((p) => CylinderCutEvents.valueOnPcurve(chain.pcurve, p)) : chain.pcurve.controlPoints
        const { workingUnitPcurve, parameterScaleFactor, ...output } = source
        return {
            ...output,
            controlPoints: source.controlPoints.map(([u, v], i) => [u, original?.[i]?.[1] / scale === v ? original[i][1] : v * scale, 0])
        }
    }
}

/**
 * Bounded working-space 2D curve adaptors with current physical topological identity.
 * @param {import("./types.mjs").PcurveChain[]} group Group used by the operation.
 * @returns {unknown} Value produced by the current classifier wire.
 */
export function buildClassifierWire(group) {
    return group.map((c) => ({
        id: c.physical,
        curve: c.pcurve,
        pcurve: c.pcurve,
        curveType: c.pcurve.type,
        reversed: c.reversed,
        range: c.domain,
        startVertexId: c.samples[c.reversed ? 1 : 0].computedVertexId,
        endVertexId: c.samples[c.reversed ? 0 : 1].computedVertexId,
        vertexTolerance: Math.max(...c.physical.endpoints.map((p) => p.tolerance)),
        /**
         * Computes value2d for patch roots.
         * @param {unknown} p P used by the operation.
         * @returns {number[]} UV coordinates at the requested curve parameter.
         */
        value2d: (p) => CylinderCutEvents.valueOnPcurve(c.pcurve, p)
    }))
}

/**
 * Patch face construction classifies all collected loops, consumes holes, and appends any remaining roots in order.
 * @param {import('./types.mjs').PhysicalChain[][]} groups Ordered wires with their transferred pcurves on the composed patch.
 * @param {boolean} [retainStates=false] Whether these private wires and their classifiers stay unchanged throughout this call.
 * @returns {number[][]} Groups of input wire indices, each containing its root followed by the assigned holes.
 */
export function classifyAllWireRoots(groups, retainStates = false) {
    if (groups.length === 1) {
        return [[0]]
    }
    const wires = groups.map(buildClassifierWire)
    const cls = wires.map((w) => createPlanarWireClassifier(w)),
        mids = wires.map((w) => w[0].value2d(0.5 * (w[0].range[0] + w[0].range[1])))
    const containers = retainStates ? [] : null
    const roots = [],
        holes = []
    for (const [i, w] of wires.entries()) {
        let root = true,
            edgeIndex = 0
        for (let j = 0; j < wires.length; j++) {
            if (i === j) {
                continue
            }
            const midpointState = cls[j].classify(mids[i])
            let state = midpointState
            while ((state === 2 || state === 3) && edgeIndex < w.length) {
                const edge = w[edgeIndex++]
                state = cls[j].classify(edge.value2d(edge.range[1]))
            }
            if (state !== cls[j].infiniteState) {
                // Patch face construction probes further vertices for an ON or UNKNOWN midpoint.
                // Hole assignment later asks about the original midpoint on this same wire.
                if (containers) {
                    containers[i] = { index: j, state: midpointState }
                }
                root = false
                break
            }
        }
        if (root) {
            roots.push(i)
        } else {
            holes.push(i)
        }
    }
    if (!roots.length) {
        roots.push(...holes.splice(0))
    }
    const groupsOut = []
    for (let i = 0; i < roots.length; i++) {
        const idx = roots[i],
            reverse = cls[idx].infiniteState === 0,
            own = [idx]
        for (let j = 0; j < holes.length; j++) {
            const q = holes[j]
            const container = containers?.[q]
            const state = container?.index === idx ? container.state : cls[idx].classify(mids[q])
            if ((state === 1) === reverse) {
                own.push(q)
                holes.splice(j--, 1)
            }
        }
        groupsOut.push(own)
        if (i === roots.length - 1 && holes.length) {
            roots.push(...holes.splice(0))
        }
    }
    return groupsOut
}
