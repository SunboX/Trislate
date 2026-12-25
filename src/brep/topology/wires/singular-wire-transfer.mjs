import { BsplineWireShifts } from '../../../mesh/sampler/bspline/wires/shifts.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { AnalyticPcurveInterpolation } from '../../../mesh/sampler/bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { ProjectedPcurveEvaluation } from '../../../mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import { transferParametricEdge } from '../../transfer/parametric-edge-transfer.mjs'
import { resolveStepNonperiodicConicRange } from '../../transfer/edge-ranges.mjs'
import { buildStoredConePcurve } from '../../../mesh/sampler/cone/wire-pcurves.mjs'
import { removeRepeatedPcurveNotches } from '../../pcurves/pcurve-wire-repair.mjs'
import { Trigonometry } from '../../surfaces/analytic/numeric/elementary-functions.mjs'
import { resolveBsplineSurfaceClosure } from '../../surfaces/bspline/surface-domain.mjs'
import { resolvePlanarBsplineBounds } from '../../planar/geometry/bspline-bounds.mjs'
import { PlanarWireOrder } from '../../planar/wires/wire-transfer.mjs'
import { CircularCurveParameters } from '../../curves/curve-projection.mjs'
import { WorkingPoint } from '../../../mesh/sampler/geometry/working-point.mjs'
import { CircularRailSampling } from '../../../mesh/sampler/bands/circular-rail-parameters.mjs'
import { LongLists } from '../../../runtime/data-utils.mjs'
import { PeriodicReplacementRange } from '../../../mesh/sampler/periodic/seam-edge-sampling.mjs'
import { NaturalRange } from '../../../mesh/sampler/geometry/bounds/natural-bound-intervals.mjs'

/**
 * Transfers conical pcurves in the slant-distance working coordinates.
 * Retained 3D curve and 2D curve parameter units remain physical for lines and parabolas.
 * @param {object} face Transferred conical face.
 * @param {object} surface Source-coordinate cone.
 * @param {object} settings Transfer units and projection precision.
 * @returns {object[]|null} Stored endpoint chains per bound, or an unsupported transfer.
 */
export function transferConicalFaceWires(face, surface, settings) {
    if (surface.sourceSurfaceOfRevolution) {
        return null
    }
    const scale = settings.lengthUnitScale ?? 1
    const wires = []
    for (const bound of face.bounds) {
        const chains = []
        for (const edge of bound.edges) {
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            if (!['line', 'circle', 'ellipse', 'hyperbola', 'parabola', 'bspline_curve'].includes(curve?.type)) {
                return null
            }
            const transfer = transferParametricEdge(edge, settings)
            const parameterScale = ['line', 'parabola'].includes(curve.type) ? scale : 1
            const domain = ['hyperbola', 'parabola'].includes(curve.type)
                ? resolveStepNonperiodicConicRange(edge, curve, scale).sort((first, last) => first - last)
                : transfer.range.map((value) => value / parameterScale)
            const projected =
                buildStoredConePcurve(edge, surface, settings, domain) ??
                AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve({ ...curve, domain }, surface, settings)
            const pcurve = projected?.workingUnitPcurve ?? projected
            if (!pcurve) {
                return null
            }
            const parameters = domain.map((value) => value * parameterScale)
            if (edge.curveMatchesEdgeOrientation === false) {
                parameters.reverse()
            }
            chains.push(
                parameters.map((parameter, index) => ({
                    position: index === 0 ? edge.start : edge.end,
                    parameter,
                    pcurve,
                    uv: ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter)
                }))
            )
        }
        const reverseWire = (face.sameSense !== false) !== (bound.sameSense !== false)
        // Periodic wire shift correction prohibits U translations across a cone's degenerate apex.
        // Treating that junction as an ordinary cylinder moves the opposite
        // meridian into the wrong period before degenerate edge repair and wire orientation correction.
        const shifted = BsplineWireShifts.fix(bound.edges, chains, surface, settings, reverseWire)
        const repaired = removeRepeatedPcurveNotches(bound.edges, shifted)
        wires.push({ ...repaired, rebuilt: repaired.removedNotches })
    }
    return wires
}

/**
 * Applies missing seam repair's wire validation and singly closed support orientation test.
 * Period-open wires are joined before wire orientation correction; their separate projected
 * contours must not be classified as independent contractible outer/hole wires.
 * @param {object} face Source face with its original bound orientations.
 * @param {object[]} wires Retained pcurve chains in source edge order.
 * @param {object} surface Source-coordinate support descriptor.
 * @param {object} settings Working-unit context.
 * @returns {Map<number, boolean>} Required reversal of each participating working wire.
 */
export function resolvePeriodOpenWireOrientations(face, wires, surface, settings) {
    const result = new Map()
    const scale = settings.lengthUnitScale ?? 1
    let closed, periods
    if (surface.type === 'cone') {
        closed = [true, false]
        periods = [2 * Math.PI, Infinity]
    } else if (surface.type === 'bspline_surface' && (surface.uPeriodic || surface.vPeriodic)) {
        closed = [0, 1].map((axis) => resolveBsplineSurfaceClosure(surface, axis, 1e-7 / scale, 1e-7 / scale).closed)
        periods = [surface.uDomain, surface.vDomain].map((domain) => Math.abs(domain[1] - domain[0]))
    } else {
        return result
    }
    const candidates = []
    for (const [index, wire] of wires.entries()) {
        const reverse = (face.sameSense !== false) !== (face.bounds[index].sameSense !== false)
        const delta = [0, 0]
        for (const chain of wire.chains) {
            for (let axis = 0; axis < 2; axis += 1) {
                delta[axis] += (chain.at(-1).uv[axis] - chain[0].uv[axis]) * (reverse ? -1 : 1)
            }
        }
        // Wire validation uses a tenth-period tolerance, not a
        // tessellated polygon's closure or a count/type signature.
        const mode = delta.map((value, axis) =>
            closed[axis] && Math.abs(Math.abs(value) - periods[axis]) < 0.1 * periods[axis] ? Math.sign(value) : 0
        )
        if (mode.some(Boolean)) {
            candidates.push({ index, wire, mode, reversed: false })
        }
    }
    if (candidates.length === 1 && surface.type === 'cone' && wires.filter((wire) => wire.chains.length > 0).length === 1) {
        const candidate = candidates[0]
        const repair = resolvePeriodicConicalApexRepair(candidate, surface, settings)
        if (repair !== null) {
            result.set(candidate.index, repair.reversed)
        }
        return result
    }
    // A single ring is the border of a cap that ends at a pole. Its direction tells on which side the pole lies.
    if (candidates.length === 1 && surface.type === 'bspline_surface' && NaturalRange.exceedsWires(face, wires, surface, settings)) {
        result.set(candidates[0].index, false)
    }
    if (candidates.length < 2) {
        return result
    }
    const first = candidates[0]
    const second = candidates
        .slice(1)
        .find(
            (candidate) =>
                candidate.mode.every((value, axis) => value === first.mode[axis]) ||
                candidate.mode.every((value, axis) => value === -first.mode[axis])
        )
    if (!second) {
        return result
    }
    if (second.mode.every((value, axis) => value === first.mode[axis])) {
        second.reversed = true
    }
    // Doubly closed supports require the subsequent along-seam period shift;
    // their two already contraversal wires do not use the single-axis row test.
    if (!closed[0] || !closed[1]) {
        const otherAxis = first.mode[0] ? 1 : 0
        const sign = first.mode[0] || -first.mode[1]
        const difference = wireCenter(second.wire, otherAxis) - wireCenter(first.wire, otherAxis)
        if (difference * sign < 0) {
            first.reversed = !first.reversed
            second.reversed = !second.reversed
        }
    }
    result.set(first.index, first.reversed)
    result.set(second.index, second.reversed)
    return result
}

/**
 * Applies periodic singularity repair's single conical wire test before missing seam repair.
 * The generated apex edge supplies the second periodic wire; the original rim's
 * closure is therefore incident to a seam when the second wire gap repair pass runs.
 * @param {object} candidate Period-open physical wire and its cumulative direction.
 * @param {object} surface Source conical support.
 * @param {object} settings Working-unit transfer and topology-repair precision.
 * @returns {boolean|null} Required rim reversal, or null when the solver rejects the apex repair.
 */
function resolvePeriodicConicalApexRepair(candidate, surface, settings) {
    if (Math.abs(surface.semiAngle) <= 1e-7) {
        return null
    }
    const scale = settings.lengthUnitScale ?? 1
    const precision =
        settings.workingRepairPrecision ?? (settings.repairPrecision ?? settings.modelPrecision ?? 1e-7 / scale) * scale
    const endpoints = candidate.wire.chains.flatMap((chain) => [chain[0].uv, chain.at(-1).uv])
    const absoluteDeltaU = candidate.wire.chains.reduce((sum, chain) => sum + Math.abs(chain.at(-1).uv[0] - chain[0].uv[0]), 0)
    const minimumU = LongLists.minimum(endpoints.map(([u]) => u))
    const maximumU = LongLists.maximum(endpoints.map(([u]) => u))
    // Periodic conical loop test uses endpoint spans and the actual
    // Repair precision, rather than wire validation's broader tenth-period test.
    if (Math.abs(absoluteDeltaU - 2 * Math.PI) > precision || !(maximumU - minimumU > 2 * Math.PI - precision)) {
        return null
    }
    const minimumV = LongLists.minimum(endpoints.map(([, v]) => v))
    const maximumV = LongLists.maximum(endpoints.map(([, v]) => v))
    const apexV = (-surface.radius * scale) / Trigonometry.sin(surface.semiAngle)
    if (Math.abs(apexV - minimumV) <= precision || Math.abs(apexV - maximumV) <= precision || (minimumV < apexV && apexV < maximumV)) {
        return null
    }
    return {
        reversed: apexV < minimumV ? candidate.mode[0] > 0 : candidate.mode[0] < 0,
        apexV,
        originU: apexV < minimumV ? minimumU : maximumU,
        directionU: apexV < minimumV ? 1 : -1,
        spanU: Math.abs(maximumU - minimumU)
    }
}

/**
 * Retains the apex wire created by periodic degeneracy repair.
 * Its exact periodic-span and apex-outside-range tests precede construction;
 * this applies to every accepted conical wire rather than only vertex-loop input.
 * @param {object} face Single-wire conical face.
 * @param {object[]} wires Retained working pcurve records.
 * @param {object} surface Source conical support.
 * @param {object} settings Transfer units and precision.
 * @returns {object|null} Generated vertex-loop descriptor.
 */
export function buildPeriodicConicalApexBound(face, wires, surface, settings) {
    if (surface.type !== 'cone' || surface.sourceSurfaceOfRevolution || face.bounds.length !== 1 || wires.length !== 1) {
        return null
    }
    const wire = wires[0]
    if (!wire.chains.length) {
        return null
    }
    const delta = wire.chains.reduce((sum, chain) => sum + chain.at(-1).uv[0] - chain[0].uv[0], 0)
    const reverse = (face.sameSense !== false) !== (face.bounds[0].sameSense !== false)
    const repair = resolvePeriodicConicalApexRepair({ wire, mode: [Math.sign(delta) * (reverse ? -1 : 1), 0] }, surface, settings)
    if (!repair) {
        return null
    }
    const scale = Number(settings.lengthUnitScale) || 1
    const axial = -(surface.radius * scale) / Math.tan(surface.semiAngle)
    const working = surface.origin.map((value, axis) => surface.zAxis[axis] * axial + value * scale)
    return {
        type: 'inner',
        loopType: 'vertex',
        sameSense: true,
        vertex: working.map((value) => value / scale),
        storedWorkingVertex: { scale, point: working },
        periodicConicalApex: { originU: repair.originU, directionU: repair.directionU, spanU: repair.spanU },
        edges: []
    }
}

/**
 * Computes face parameter bounds calculation' center from retained line and bounded B-spline pcurves.
 * @param {object} wire Wire with edge occurrences in traversal order with `chains`.
 * @param {number} axis Axis used by the operation.
 * @returns {number} Value.
 */
function wireCenter(wire, axis) {
    let minimum = Infinity
    let maximum = -Infinity
    for (const chain of wire.chains) {
        const curve = chain[0].pcurve
        const range = [chain[0].parameter, chain.at(-1).parameter].sort((first, last) => first - last)
        const bounds = curve?.type === 'bspline_curve' ? resolvePlanarBsplineBounds(curve, ...range) : null
        const values = bounds ? [bounds.min[axis], bounds.max[axis]] : [chain[0].uv[axis], chain.at(-1).uv[axis]]
        minimum = Math.min(minimum, LongLists.minimum(values))
        maximum = Math.max(maximum, LongLists.maximum(values))
    }
    return 0.5 * (minimum + maximum)
}

/**
 * Moves an end of an edge to a pole of the sphere if the vertex at this end reaches the pole with its tolerance.
 * The file then means the pole, and a rest of the edge beyond it would be shorter than the tolerance.
 * @param {{first: number, last: number, cuts: {parameter: number, point: number[]}[]}} edge Parameter interval of the edge and the poles on it, in
 *     working units.
 * @param {({point: number[], tolerance: number}|undefined)[]} vertices First and last vertex along the curve. An edge without topology has none.
 * @returns {number[]} First and last parameter of the edge.
 */
function limitToPoles({ first, last, cuts }, vertices) {
    const range = [first, last]
    for (const { parameter, point } of cuts) {
        const end = parameter - first < last - parameter ? 0 : 1
        const vertex = vertices[end]
        // The margin of 1 % covers a vertex whose tolerance only just reaches its edge.
        if (vertex && Math.hypot(...point.map((value, axis) => value - vertex.point[axis])) < vertex.tolerance * 1.01) {
            range[end] = parameter
        }
    }
    return range
}

/**
 * Splits circular edges crossing spherical singularities before pcurve regeneration.
 * Edge curve repair projects each surface singularity onto a curve
 * reported as crossing a degenerate boundary, installs physical child edges in
 * Topology replacement, then retries missing pcurve construction separately on those children. All owners
 * receive the same 3D curve intervals and vertices through that shared context.
 * A pole within the tolerance of a vertex splits nothing. The edge then ends at the pole and keeps this vertex.
 * @param {object[]} faces Transferred shell faces.
 * @param {object} options Source-to-working unit conversion.
 * @param {function(): Map<number, {point: number[], tolerance: number}>} collectVertices Reads the vertices of the shell by their identity, in
 *     working units. It runs only if an edge crosses a pole.
 * @returns {object[]} Faces with shared singularity replacements.
 */
export function splitSphericalSingularEdges(faces, options, collectVertices) {
    const scale = Number(options.lengthUnitScale) || 1
    const replacements = new Map()
    let identity = 0
    const wireOwners = new Map()
    for (const face of faces) {
        const type = AnalyticGeometry.describeSurface(face.surface?.entity)?.type
        for (const bound of face.bounds) {
            if (bound.sourceLoopId) {
                wireOwners.set(bound.sourceLoopId, type)
            }
            for (const edge of bound.edges) {
                identity = Math.min(identity, edge.id, edge.startVertexId ?? 0, edge.endVertexId ?? 0)
            }
        }
    }
    identity -= 1
    for (const face of faces) {
        const surface = AnalyticGeometry.describeSurface(face.surface?.entity)
        if (surface?.type !== 'sphere') {
            continue
        }
        // Surface singularity detection uses sphere point evaluation at
        // the natural UV boundary, including cos(pi/2)'s residue.
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const poles = [1, -1].map((sign) => AnalyticGeometry.evaluateSurface(workingSurface, [0, (sign * Math.PI) / 2]).position)
        for (const edge of face.bounds.flatMap((bound) => bound.edges)) {
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            if (curve?.type !== 'circle' || replacements.get(edge.id)?.owners.has(face)) {
                continue
            }
            const workingCurve = { ...curve, origin: curve.origin.map((value) => value * scale), radius: curve.radius * scale }
            const range = CircularRailSampling.resolveTransferredEdgeRange(edge, curve, { ...options, lengthUnitScale: scale })
            const first = Math.min(range.startParameter, range.endParameter)
            const last = Math.max(range.startParameter, range.endParameter)
            const cuts = []
            for (const pole of poles) {
                const parameter = CircularCurveParameters.projectPointParameterInRange(workingCurve, pole, first, last)
                if (parameter === null || parameter - first <= 1e-9 || last - parameter <= 1e-9) {
                    continue
                }
                const point = AnalyticGeometry.evaluateCirclePoint(workingCurve, parameter)
                if (Math.sqrt(point.reduce((sum, value, axis) => sum + (value - pole[axis]) ** 2, 0)) >= 1e-7) {
                    continue
                }
                cuts.push({ parameter, point })
            }
            if (!cuts.length) {
                continue
            }
            // Two balls with different axes can share a circle. Each of them divides it at its own poles.
            const replacement = replacements.get(edge.id) ?? { edge, first, last, cuts: [], owners: new Set(), loopIds: new Set() }
            for (const cut of cuts) {
                if (replacement.cuts.every(({ parameter }) => Math.abs(parameter - cut.parameter) > 1e-9)) {
                    replacement.cuts.push(cut)
                }
            }
            replacement.owners.add(face)
            for (const bound of face.bounds) {
                if (bound.edges.includes(edge)) {
                    replacement.loopIds.add(bound.sourceLoopId)
                }
            }
            replacements.set(edge.id, replacement)
        }
    }
    const vertices = replacements.size ? collectVertices() : null
    for (const replacement of replacements.values()) {
        const { edge } = replacement
        const forward = edge.curveMatchesEdgeOrientation !== false
        const [first, last] = limitToPoles(
            replacement,
            (forward ? [edge.startVertexId, edge.endVertexId] : [edge.endVertexId, edge.startVertexId]).map((id) => vertices.get(id))
        )
        const cuts = replacement.cuts
            .filter(({ parameter }) => parameter > first && parameter < last)
            .map((cut) => ({ ...cut, vertexId: identity-- }))
            .sort((a, b) => a.parameter - b.parameter)
        const endpoints = [
            { parameter: first, position: forward ? edge.start : edge.end, vertexId: forward ? edge.startVertexId : edge.endVertexId },
            ...cuts.map((cut) => ({
                ...cut,
                position: WorkingPoint.retain(
                    cut.point.map((value) => value / scale),
                    cut.point,
                    scale
                )
            })),
            { parameter: last, position: forward ? edge.end : edge.start, vertexId: forward ? edge.endVertexId : edge.startVertexId }
        ]
        replacement.children = endpoints.slice(1).map((end, index) => {
            const start = endpoints[index]
            return {
                id: identity--,
                // A part behind the closing point of the circle lies in its natural turn, where every later copy of the edge puts it.
                // Otherwise a projection made before the copy would have other parameters than the edge.
                transferredParameterRange: PeriodicReplacementRange.placeRange([start.parameter, end.parameter], [0, 2 * Math.PI]),
                start: start.position,
                end: end.position,
                startVertexId: start.vertexId,
                endVertexId: end.vertexId,
                storedWorkingVertices: {
                    scale,
                    points: [start, end].filter((endpoint) => endpoint.point).map((endpoint) => [endpoint.position, endpoint.point])
                }
            }
        })
    }
    if (!replacements.size) {
        return faces
    }
    return faces.map((face) => ({
        ...face,
        bounds: face.bounds.map((bound) => {
            let unordered = false
            const expanded = {
                ...bound,
                // STEP edge loop transfer caches the wire by source loop identity. A
                // later planar owner's degenerate edge repair removes its unsupported pole
                // bridges, and topology replacement publishes that same wire to earlier owners.
                ...(wireOwners.get(bound.sourceLoopId) === 'plane' ? { publishedWireSurfaceType: 'plane' } : {}),
                edges: bound.edges.flatMap((edge) => {
                    const replacement = replacements.get(edge.id)
                    if (!replacement) {
                        return [edge]
                    }
                    const { children } = replacement
                    const forward = edge.curveMatchesEdgeOrientation !== false
                    // Edge curve repair reverses its replacement ordered wire data for a reversed
                    // source occurrence before wire update publishes that owner.
                    // Wire update uses the splitting owner's oriented ordered wire data. A
                    // different source wire receives topology replacement's stored child
                    // container; the occurrence composes directions, not order.
                    const updatedWire = replacement.owners.has(face) || replacement.loopIds.has(bound.sourceLoopId)
                    unordered ||= !forward && !updatedWire
                    return (forward || !updatedWire ? children : children.toReversed()).map((child) => ({
                        ...edge,
                        ...child,
                        sourceEdgeId: edge.sourceEdgeId ?? edge.id,
                        workingParameterRange: undefined,
                        workingParameterScale: undefined,
                        start: forward ? child.start : child.end,
                        end: forward ? child.end : child.start,
                        startVertexId: forward ? child.startVertexId : child.endVertexId,
                        endVertexId: forward ? child.endVertexId : child.startVertexId
                    }))
                })
            }
            // Wire reordering runs after a different wire receives topology replacement children,
            // before wire orientation correction reverses its material side. Keeping the
            // unsorted replacement order changes the first stored planar edge. On any surface, the reversed
            // parts of a wire in that order do not meet, and vertex repair would join different corners.
            const isPlane = AnalyticGeometry.describeSurface(face.surface?.entity)?.type === 'plane'
            if (unordered || (isPlane && bound.edges.some((edge) => replacements.has(edge.id)))) {
                expanded.edges = PlanarWireOrder.reorderPlanarWire(expanded.edges)
            }
            return expanded
        })
    }))
}
