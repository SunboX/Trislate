import { bsplineCompactKnotCount } from '../../curves/bspline-knots.mjs'
import { PcurveWireOrder } from '../../../mesh/sampler/pcurves/wire-order.mjs'
import { TransferredEdgeRange } from '../../transfer/edge-ranges.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { WorkingPoint } from '../../../mesh/sampler/geometry/working-point.mjs'
import { CurveGeometry } from '../../surfaces/analytic/vector-utils.mjs'
import { resolveTransferredLineDirection } from '../../transfer/step-meshing-scope.mjs'
import { transferParametricEdge } from '../../transfer/parametric-edge-transfer.mjs'
import { SurfaceChart } from '../../../mesh/sampler/general/surface-chart.mjs'
import { ParameterLoops } from '../../../mesh/sampler/general/boundary-check.mjs'
import { MultiwireFrontier } from '../../../mesh/sampler/triangulation/frontier.mjs'
import { PlanarGeometry } from '../../../mesh/sampler/planar/geometry-utils.mjs'
import { Vector3 } from '../../placement/vector3-utils.mjs'
import { StepEdgeGeometry, isSeamWire } from './edge-curves.mjs'

/**
 * Computes the fourfold intersection sample count budget shared by
 * Curve sampling and UV face classifier setup.
 * @param {import('./types.mjs').WirePcurveAdaptor} edge Bounded pcurve adaptor.
 * @returns {number} Number of sample parameters, including both endpoints.
 */
export function wireSampleCount(edge) {
    if (edge.curveType === 'line') {
        return 2
    }
    let count = 20
    if (edge.curveType === 'bspline_curve') {
        count = Math.min(300, Math.max(2, bsplineCompactKnotCount(edge.curve) * edge.curve.degree))
    } else if (edge.curveType === 'circle' && edge.radius > 1) {
        count = Math.max(count, Math.trunc((edge.range[1] - edge.range[0]) / 0.283079))
    }
    return count > 2 ? count * 4 : count
}

/**
 * Computes signed wire area with the curve sampling budget.
 * @param {import('./types.mjs').WirePcurveAdaptor[]} edges Stored pcurve adaptors in forward-face traversal order.
 * @returns {number} Signed area, including the closing segment.
 */
export function pcurveWireArea(edges) {
    let firstU, firstV, previousU, previousV
    let area = 0
    let coordinates = new Float64Array(0)
    for (const edge of edges) {
        const [lower, upper] = edge.range
        const count = wireSampleCount(edge)
        const step = (upper - lower) / (count - 1)
        const sampleCount = Math.trunc(count)
        if (coordinates.length < sampleCount * 2) {
            coordinates = new Float64Array(sampleCount * 2)
        }
        // Curve sampling appends each 2D point by value before signed wire area
        // reverses the completed sequence. Keep the same ascending point evaluation calls
        // even when an adaptor reuses its evaluation buffer.
        const valueInto = edge.value2dInto
        for (let index = 0; index < sampleCount; index += 1) {
            const parameter = index === count - 1 ? upper : lower + step * index
            if (valueInto) {
                valueInto(parameter, coordinates, index * 2)
            } else {
                const uv = edge.value2d(parameter)
                coordinates[index * 2] = uv[0]
                coordinates[index * 2 + 1] = uv[1]
            }
        }
        const stride = edge.reversed ? -2 : 2
        let offset = edge.reversed ? (sampleCount - 1) * 2 : 0
        for (let index = 0; index < sampleCount; index += 1) {
            const u = coordinates[offset]
            const v = coordinates[offset + 1]
            if (firstU === undefined) {
                firstU = previousU = u
                firstV = previousV = v
            }
            area += ((previousU - u) * (previousV + v)) / 2
            previousU = u
            previousV = v
            offset += stride
        }
    }
    return firstU === undefined ? 0 : area + ((previousU - firstU) * (previousV + firstV)) / 2
}

/** Heals shared composite endpoints and restores their working coordinates. */
export class CompositeWireVertices {
    static #LINEAR_COINCIDENCE_TOLERANCE = 1e-7
    static #MIN_VECTOR_NORM = 2.2250738585072014e-308

    /**
     * Applies translated composite-curve edge construction vertices and wire connectivity repair before meshing.
     *
     * Composite curve transfer runs wire reordering followed by wire connectivity repair
     * on independently created curve edges. Adjacent vertex tolerances are combined
     * in descending joint order; the stored source-curve intervals stay unchanged.
     * @param {object[]} faces Topology faces in document coordinates.
     * @param {{lengthUnitScale?: number, modelPrecision?: number}} settings Transfer context.
     * @returns {void}
     */
    static healWireVertices(faces, settings) {
        const scale = Math.max(Number(settings.lengthUnitScale) || 1, 1e-12)
        const precision = (Number(settings.modelPrecision) || CompositeWireVertices.#LINEAR_COINCIDENCE_TOLERANCE / scale) * scale
        if (!faces.some((face) => face.sourceKind === 'curve_bounded_surface' && !face.compositeVerticesHealed)) {
            return
        }
        // Composite curve transfer's edge construction creates independent topology records after the other STEP
        // faces have been collected. Their healed vertices already occupy part of this ID space.
        let nextVertexId = -1
        for (const face of faces) {
            for (const bound of face.bounds ?? []) {
                if (bound.startVertexId <= nextVertexId) {
                    nextVertexId = bound.startVertexId - 1
                }
                if (bound.endVertexId <= nextVertexId) {
                    nextVertexId = bound.endVertexId - 1
                }
                for (const edge of bound.edges ?? []) {
                    if (edge.startVertexId <= nextVertexId) {
                        nextVertexId = edge.startVertexId - 1
                    }
                    if (edge.endVertexId <= nextVertexId) {
                        nextVertexId = edge.endVertexId - 1
                    }
                }
            }
        }
        /**
         * Creates one edge construction vertex, with identity shared by subsequent replacements.
         * @param {unknown} point Point used for this evaluation or geometric test.
         * @param {number} [tolerance] Comparison tolerance in the same space as the tested values.
         * @returns {{ id: number, point: unknown, tolerance: number }} Value.
         */
        const vertex = (point, tolerance = CompositeWireVertices.#LINEAR_COINCIDENCE_TOLERANCE) => ({ id: nextVertexId--, point, tolerance })
        for (const face of faces) {
            if (face.sourceKind !== 'curve_bounded_surface' || face.compositeVerticesHealed) {
                continue
            }
            for (const bound of face.bounds ?? []) {
                const records = (bound.edges ?? []).map((edge) => {
                    const points = CompositeWireVertices.#resolveCompositeEdgeEndpoints(edge, scale)
                    const closed = CompositeWireVertices.#distance(points[0], points[1]) <= CompositeWireVertices.#LINEAR_COINCIDENCE_TOLERANCE
                    // Edge construction shares the natural curve-first vertex before the
                    // COMPOSITE_CURVE_SEGMENT sense reverses its edge occurrence.
                    const first = vertex(closed && edge.curveMatchesEdgeOrientation === false ? points[1] : points[0])
                    const last = closed ? first : vertex(points[1])
                    return { edge, first, last }
                })
                if (!records.length) {
                    continue
                }
                const order = PcurveWireOrder.resolveSpatialWireOrder(
                    records.map((record) => record.first.point),
                    records.map((record) => record.last.point)
                )
                const ordered = order.map((signedIndex) => {
                    const record = records[Math.abs(signedIndex) - 1]
                    return signedIndex > 0 ? record : { ...record, first: record.last, last: record.first, reversed: true }
                })
                if (ordered.length !== records.length) {
                    continue
                }
                const stop = bound.compositeClosed === false ? 1 : 0
                for (let index = ordered.length - 1; index >= stop; index -= 1) {
                    const previous = ordered[(index + ordered.length - 1) % ordered.length]
                    const current = ordered[index]
                    const first = previous.last
                    const second = current.first
                    if (first === second) {
                        continue
                    }
                    const gap = CompositeWireVertices.#distance(first.point, second.point)
                    if (gap > precision) {
                        continue
                    }
                    const combined =
                        gap <= CompositeWireVertices.#MIN_VECTOR_NORM
                            ? current.first === current.last
                                ? second
                                : first
                            : CompositeWireVertices.#combineVertices(first, second, gap, vertex)
                    for (const record of ordered) {
                        if (record.first === first || record.first === second) {
                            record.first = combined
                        }
                        if (record.last === first || record.last === second) {
                            record.last = combined
                        }
                    }
                }
                bound.edges = ordered.map((record) => {
                    const edge = record.edge
                    if (record.reversed) {
                        edge.sameSense = !edge.sameSense
                        edge.curveMatchesEdgeOrientation = !edge.curveMatchesEdgeOrientation
                    }
                    edge.start = WorkingPoint.retain(record.first.point.map((value) => value / scale), record.first.point, scale)
                    edge.end = WorkingPoint.retain(record.last.point.map((value) => value / scale), record.last.point, scale)
                    // Keep edge construction/wire connectivity repair's authoritative vertex coordinates
                    // serializable: division into source units cannot always be
                    // inverted exactly when a worker later exports the same vertex.
                    edge.compositeWorkingVertices = {
                        scale,
                        points: [[edge.start, record.first.point], [edge.end, record.last.point]]
                    }
                    edge.startVertexId = record.first.id
                    edge.endVertexId = record.last.id
                    edge.transferredVertexTolerances = [record.first.tolerance / scale, record.last.tolerance / scale]
                    return edge
                })
            }
            face.compositeVerticesHealed = true
        }
    }

    /**
     * Restores unchanged transferred composite vertices after worker cloning.
     * @param {object} face Curve-bounded topology with serializable vertex provenance.
     * @param {number} scale Working units per source length unit.
     * @returns {void}
     */
    static restoreWorkingVertices(face, scale) {
        for (const bound of face.bounds ?? []) {
            for (const occurrence of bound.edges ?? []) {
                const retained = occurrence.compositeWorkingVertices
                if (retained?.scale !== scale) {
                    continue
                }
                for (const [point, working] of retained.points) {
                    if (point.every((value, axis) => value === working[axis] / scale)) {
                        WorkingPoint.retain(point, working, scale)
                    }
                }
            }
        }
    }

    /**
     * Resolves edge construction's curve-evaluated endpoints after transfer, before vertex joining.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `curve`, `start`, `end`.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {unknown} Value produced by the current composite edge endpoints.
     */
    static #resolveCompositeEdgeEndpoints(edge, scale) {
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        const range = TransferredEdgeRange.resolveEdgeParameterRange(edge)
        if (!curve || !range || !['line', 'circle', 'ellipse', 'bspline_curve'].includes(curve.type)) {
            return [edge.start, edge.end].map((point) => point.map((value) => value * scale))
        }
        const working =
            curve.type === 'bspline_curve'
                ? {
                      ...curve,
                      controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale))
                  }
                : {
                      ...curve,
                      origin: curve.origin.map((value) => value * scale),
                      ...(curve.type === 'line' ? { direction: resolveTransferredLineDirection(curve, scale) } : {}),
                      ...(curve.type === 'circle' ? { radius: curve.radius * scale } : {}),
                      ...(curve.type === 'ellipse' ? { majorRadius: curve.majorRadius * scale, minorRadius: curve.minorRadius * scale } : {})
                  }
        return range.map((parameter) =>
            curve.type === 'bspline_curve'
                ? BsplineCurve.evaluateParametricPosition(working, parameter)
                : CurveGeometry.evaluatePoint(working, curve.type === 'line' ? parameter * scale : parameter)
        )
    }

    /**
     * Encloses both vertices in a single tolerance ball and checks the tolerance limit.
     * @param {object} first First operand with `tolerance`, `point`.
     * @param {object} second Second operand with `tolerance`, `point`.
     * @param {number} gap Gap used by the operation.
     * @param {(point: unknown, tolerance?: number) => { id: number, point: unknown, tolerance: number }} vertex Vertex used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #combineVertices(first, second, gap, vertex) {
        let point
        let tolerance
        if (gap + second.tolerance <= first.tolerance) {
            point = first.point.slice()
            tolerance = first.tolerance
        } else if (gap + first.tolerance <= second.tolerance) {
            point = second.point.slice()
            tolerance = second.tolerance
        } else {
            tolerance = 0.5 * (gap + first.tolerance + second.tolerance)
            const shift = gap > 0 ? (second.tolerance - first.tolerance) / gap : 0
            point = first.point.map((value, axis) => 0.5 * ((1 - shift) * value + (1 + shift) * second.point[axis]))
        }
        return vertex(point, 1.0001 * tolerance)
    }

    /**
     * Computes the 3D distance in component order.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #distance(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return Math.sqrt(x * x + y * y + z * z)
    }
}

/**
 * Removes edges that a wire walks out and straight back.
 *
 * Both walks follow one curve in opposite directions and enclose nothing, so the wire bounds the same face without them. The seam of a
 * closed surface looks the same in space. Its walks lie one period apart, because the wire turns around the surface between them. A wire
 * without its seam bounds the same face only when another wire turns around the surface as well.
 */
export class RetracedEdges {
    /**
     * Removes all such pairs from a wire. Pairs can enclose other pairs like the branches of a tree.
     * @param {{surface?: {entity?: object}, bounds: {edges?: object[]}[], representationPrecision?: number}} face Face of the wire.
     * @param {{edges: object[]}} bound Bound of the face whose edges form a closed wire, each starting at the end of the preceding one.
     * @param {{lengthUnitScale?: number, modelPrecision?: number}} settings Working units and precision of the document.
     * @returns {void} The bound gets a shorter list of edges. It keeps its list when the wire has no such pair, consists of nothing else or
     *     needs the pair as its seam.
     */
    static remove(face, bound, settings) {
        const { edges } = bound
        if (edges.length < 3 || !edges.some((edge, index) => RetracedEdges.#isPair(edges.at(index - 1), edge))) {
            return
        }
        const surface = AnalyticGeometry.describeSurface(face.surface?.entity)
        if (!surface) {
            return
        }
        const scale = Number(settings.lengthUnitScale) || 1
        const chart = new SurfaceChart(surface, Number(face.representationPrecision ?? settings.modelPrecision) || 1e-3 / scale)
        /**
         * Tests whether two successive edges can leave the wire. A pair that ends at a pole is the seam of a cap in nearly all files.
         * @param {object} first Edge towards the point at which the wire turns back.
         * @param {object} second Edge from there.
         * @returns {boolean} Whether they are both walks along a curve that ends at a regular point.
         */
        const isSpike = (first, second) => RetracedEdges.#isPair(first, second) && chart.poleAt(first.end) === null
        const kept = []
        for (const edge of edges) {
            if (kept.length > 0 && isSpike(kept.at(-1), edge)) {
                kept.pop()
            } else {
                kept.push(edge)
            }
        }
        let start = 0
        while (kept.length - start > 1 && isSpike(kept.at(-1), kept[start])) {
            kept.pop()
            start += 1
        }
        const rest = kept.slice(start)
        if (rest.length === 0 || rest.length === edges.length) {
            return
        }
        const others = face.bounds.filter((other) => other !== bound && other.edges?.length > 0)
        if (
            !RetracedEdges.#turnsAround(rest, chart, settings) ||
            others.some((other) => RetracedEdges.#turnsAround(other.edges, chart, settings))
        ) {
            bound.edges = rest
        }
    }

    /**
     * Tests whether the second edge walks back along the first one. Two different straight edges between the same vertices do so as well.
     * @param {object} first Edge of a wire.
     * @param {object} second Next edge of the wire.
     * @returns {boolean} Whether both walks follow the same curve in opposite directions.
     */
    static #isPair(first, second) {
        if (first.startVertexId !== second.endVertexId || first.endVertexId !== second.startVertexId) {
            return false
        }
        if (first.id === second.id) {
            return first.curveMatchesEdgeOrientation !== second.curveMatchesEdgeOrientation
        }
        return first.curveType === 'LINE' && second.curveType === 'LINE' && first.startVertexId !== first.endVertexId
    }

    /**
     * Tests whether a wire turns around a closed surface instead of returning to its start in the parameter plane.
     * @param {object[]} edges Edges of the closed wire in document units.
     * @param {SurfaceChart} chart Parameter plane of the surface.
     * @param {{lengthUnitScale?: number, modelPrecision?: number}} settings Working units and precision of the document.
     * @returns {boolean} Whether its ends lie at least one period apart.
     */
    static #turnsAround(edges, chart, settings) {
        if (chart.periods.every((period) => period === null)) {
            return false
        }
        const start = chart.project(edges[0].start)
        let end = start
        for (const edge of edges) {
            for (const point of StepEdgeGeometry.trace(edge, settings)) {
                end = chart.continueFrom(chart.project(point), end)
            }
        }
        return chart.periods.some((period, axis) => period !== null && Math.abs(end[axis] - start[axis]) > 0.5 * period)
    }
}

/**
 * Finds out which half of a whole circle or ellipse a face means when the curve turns around one of its diameters.
 *
 * Both halves pass the same places, one of them with the outer and the other one with the inner normal of the surface. The file states
 * the whole curve, so that only the face itself tells the half. Its wires have the material on their left when seen against the normal of
 * the face. On the wrong half they would run the other way, and the face would be everything that they leave out. A face without a border
 * encloses its body alone. The normals of a closed shell lead out of the space inside, even around a cavity, where the solid turns the
 * whole shell around.
 */
export class ProfileHalf {
    /**
     * Notes the half in the surface of a face.
     * @param {object} entity Surface entity of the face.
     * @param {({sameSense: boolean, vertex?: number[], edges: object[]}|null)[]} bounds Bounds of the face in document units. One that is
     *     not readable is null.
     * @param {boolean} sameSense Whether the face has the direction of its surface.
     * @param {{lengthUnitScale?: number, modelPrecision?: number}} settings Working units and precision of the document.
     * @returns {object} A copy of the entity with the half. The given entity when its profile is no such curve or the bounds do not tell
     *     the half.
     */
    static select(entity, bounds, sameSense, settings) {
        const surface = AnalyticGeometry.describeSurface(entity)
        const profile = surface.basisCurve
        if (!profile?.statedProfile) {
            return entity
        }
        const tolerance = Number(settings.modelPrecision) || 1e-3 / (Number(settings.lengthUnitScale) || 1)
        const wires = bounds.filter(Boolean).map((bound) => ({
            bound,
            edges: bound.edges.map((edge) => ({
                curve: AnalyticGeometry.describeCurve(edge.curve),
                points: StepEdgeGeometry.trace(edge, settings)
            }))
        }))
        const chart = new SurfaceChart(surface, tolerance)
        const { borders, marks } = ProfileHalf.#unroll(wires, chart, sameSense)
        if (borders.length === 0) {
            // The normal is the outer one where the curve runs towards the end of the axis.
            return { ...entity, profileSide: sameSense ? -1 : 1 }
        }
        const direction = ProfileHalf.#compareDirections(borders, marks, chart)
        const edges = wires.flatMap((wire) => wire.edges)
        const middle = CurveGeometry.evaluatePoint(profile, 0.5 * (profile.domain[0] + profile.domain[1]))
        const profileSide =
            direction * ProfileHalf.#findSide([middle], profile.zAxis, surface, tolerance) ||
            ProfileHalf.#findMeridian(edges, surface, tolerance)
        return profileSide === 0 ? entity : { ...entity, profileSide }
    }

    /**
     * Unrolls the wires of a face into the parameter plane of one half.
     * @param {{bound: object, edges: {points: number[][]}[]}[]} wires Bounds with the points along their edges.
     * @param {SurfaceChart} chart Parameter plane of the surface with this half.
     * @param {boolean} sameSense Whether the face has the direction of its surface.
     * @returns {{borders: import('../../../mesh/sampler/general/types.mjs').ParameterLoop[],
     *     marks: {nodes: {position: number[], uv: number[]}[]}[]}} Wires with the material on their left if the face means this half, and
     *     points and seams inside of the face, which have no direction.
     */
    static #unroll(wires, chart, sameSense) {
        const borders = []
        const marks = []
        for (const { bound, edges } of wires) {
            const positions = bound.vertex ? [bound.vertex] : edges.flatMap(({ points }) => points)
            const samples = positions.map((position) => ({ position, uv: chart.project(position) }))
            const loop = bound.vertex ? { nodes: samples } : ParameterLoops.unroll(samples, chart)
            if (loop && (bound.vertex || isSeamWire(bound.edges))) {
                marks.push(loop)
            } else if (loop) {
                borders.push((bound.sameSense !== false) === sameSense ? loop : ParameterLoops.reverse(loop))
            }
        }
        return { borders, marks }
    }

    /**
     * Compares the directions of the wires with those that they have on one of the halves.
     *
     * A single loop beside the axis can bound the part inside of it on one half, or everything else on the other half. It always counts
     * as the outer border here. A face that runs all the way around the axis contains a seam or a point in a file with whole curves, and
     * this mark lies outside of the loop then. A single ring around the axis bounds a cap on both halves and tells nothing.
     * @param {import('../../../mesh/sampler/general/types.mjs').ParameterLoop[]} borders Wires around the face, at least one.
     * @param {{nodes: {uv: number[]}[]}[]} marks Points and seams inside of the face.
     * @param {SurfaceChart} chart Parameter plane of the surface with this half.
     * @returns {-1|0|1} 1 when the wires bound a face on this half, -1 when they do so on the other one, and 0 when they fit both of them.
     */
    static #compareDirections(borders, marks, chart) {
        const rings = borders.filter(({ turns }) => turns[0] !== 0)
        const loops = borders.filter(({ turns }) => turns[0] === 0)
        if (rings.length > 0) {
            // The face lies above a ring that runs forward and below one that runs backward.
            const [ring, ...others] = rings
            const places = [...others, ...loops, ...marks]
            const sides = new Set(places.map((place) => ring.turns[0] * ProfileHalf.#compareHeight(place, ring, chart)))
            const isBand = others.length === 0 || (others.length === 1 && others[0].turns[0] === -ring.turns[0])
            return isBand && sides.size === 1 ? [...sides][0] : 0
        }
        const polygons = loops.map(({ nodes }) => nodes.map(({ uv }) => uv))
        const outer = loops[MultiwireFrontier.selectOuterWire(polygons)]
        // A loop through both tips divides the surface into two parts of the same kind.
        if (!outer || new Set(outer.nodes.filter(({ pole }) => pole).map(({ uv }) => uv[1])).size > 1) {
            return 0
        }
        const polygon = outer.nodes.map(({ uv }) => uv)
        const isBorder = [...loops, ...marks].every((place) => place === outer || ProfileHalf.#isInside(place, polygon, chart))
        return Math.sign(PlanarGeometry.signedArea2D(polygon)) * (isBorder ? 1 : -1)
    }

    /**
     * Tests on which side of a ring another wire lies.
     * @param {{nodes: {uv: number[]}[]}} place Wire or point.
     * @param {{nodes: {uv: number[]}[], turns: number[]}} ring Wire around the axis.
     * @param {SurfaceChart} chart Parameter plane of the surface.
     * @returns {-1|1} 1 when most of its nodes lie above the ring, otherwise -1.
     */
    static #compareHeight({ nodes }, ring, { periods: [period], limits }) {
        const [first, height] = ring.nodes[0].uv
        const end = first + ring.turns[0] * period
        const top = limits[1][1]
        const above = [...ring.nodes.map(({ uv }) => uv), [end, height], [end, top], [first, top]]
        const left = Math.min(first, end)
        // Another ring can start at any angle, so that every node has its own place in the period of the first ring.
        const higher = nodes.filter(({ uv: [u, v] }) =>
            PlanarGeometry.pointInsidePolygon([u - Math.floor((u - left) / period) * period, v], above)
        )
        return higher.length * 2 > nodes.length ? 1 : -1
    }

    /**
     * Tests whether a wire lies inside a polygon of the parameter plane.
     * @param {{nodes: {uv: number[]}[]}} place Wire or point.
     * @param {number[][]} polygon Closed polygon.
     * @param {SurfaceChart} chart Parameter plane of the surface.
     * @returns {boolean} Whether most of its nodes lie inside in one of the periods.
     */
    static #isInside({ nodes }, polygon, { periods }) {
        const uvs = nodes.map(({ uv }) => uv)
        return MultiwireFrontier.resolveHolePlacement(uvs, polygon, periods) !== null
    }

    /**
     * Reads the half from an edge along the turned curve.
     *
     * Where the turn starts, such an edge lies on the stated curve itself. Half a turn further, an edge lies on this curve as well, but on
     * its other half. The curves of the edges then show more. Those that turned together with the stated one still pass the same places
     * relative to the axis, and each edge has kept its part of the curve.
     * @param {{curve: object|null, points: number[][]}[]} edges Curves of all edges with points along the edges.
     * @param {object} surface Surface of revolution.
     * @param {number} tolerance Distance below which two points count as the same.
     * @returns {-1|0|1} Side of the axis on which the half lies, as `describeHalfProfile()` expects it. 0 when no edge shows it or several
     *     edges contradict each other.
     */
    static #findMeridian(edges, surface, tolerance) {
        const { basisCurve, origin, zAxis } = surface
        /**
         * Describes how a circle or ellipse lies beside the axis.
         * @param {object} curve Curve descriptor.
         * @returns {number[]} Height and distance from the axis of two of its points, seen against the normal of the curve.
         */
        const locate = (curve) =>
            [0, Math.PI / 2].flatMap((parameter) => {
                const offset = Vector3.subtract(CurveGeometry.evaluatePoint(curve, parameter), origin)
                return [zAxis, Vector3.cross(curve.zAxis, zAxis)].map((direction) => Vector3.dot(offset, direction))
            })
        const places = locate(basisCurve.statedProfile)
        const turned = edges.filter(
            ({ curve }) =>
                curve?.type === basisCurve.type && locate(curve).every((value, index) => Math.abs(value - places[index]) <= tolerance)
        )
        const statements = [
            edges.map(({ points }) => ProfileHalf.#findSide(points, basisCurve.zAxis, surface, tolerance)),
            turned.map(({ curve, points }) => ProfileHalf.#findSide(points, curve.zAxis, surface, tolerance))
        ]
        for (const statement of statements) {
            const sides = new Set(statement.filter(Boolean))
            if (sides.size === 1) {
                return [...sides][0]
            }
        }
        return 0
    }

    /**
     * Finds the side of the axis on which points lie.
     * @param {number[][]} points Points in document units.
     * @param {number[]} normal Normal of a plane that contains the axis.
     * @param {{origin: number[], zAxis: number[]}} surface Surface of revolution.
     * @param {number} tolerance Distance below which two points count as the same.
     * @returns {-1|0|1} 1 for the direction of the cross product of the normal and the axis, -1 for the other one. 0 when the points leave
     *     the plane, lie on both sides or only on the axis.
     */
    static #findSide(points, normal, { origin, zAxis }, tolerance) {
        const across = Vector3.cross(normal, zAxis)
        const offsets = points.map((point) => Vector3.subtract(point, origin))
        const distances = offsets.map((offset) => Vector3.dot(offset, across)).filter((distance) => Math.abs(distance) > tolerance)
        const isInPlane = offsets.every((offset) => Math.abs(Vector3.dot(offset, normal)) <= tolerance)
        const isOneSided = distances.every((distance) => distance > 0 === distances[0] > 0)
        return isInPlane && isOneSided && distances.length > 0 ? Math.sign(distances[0]) : 0
    }
}

/**
 * Applies wire connectivity repair in descending junction order.
 * STEP representation reader uses max(read precision, maximum read precision), whose
 * default maximum is one working millimetre.
 * @param {object[]} faces Transferred shape faces sharing STEP vertex identities.
 * @param {object} options Working scale and read precision.
 * @returns {object[]} Faces with shared topology replacement-style vertex replacements.
 */
export function healConnectedWireVertices(faces, options = {}) {
    const scale = Number(options.lengthUnitScale) || 1
    const maximum = Math.max(1, (Number(options.modelPrecision) || 1e-7 / scale) * scale)
    const vertices = new Map()
    const replacements = new Map()
    let identity = -1
    for (const face of faces) {
        for (const bound of face.bounds ?? []) {
            for (const edge of bound.edges ?? []) {
                for (const [index, id] of [edge.startVertexId, edge.endVertexId].entries()) {
                    identity = Math.min(identity, id - 1)
                    const point = index === 0 ? edge.start : edge.end
                    const tolerance = Math.max(1e-7, (edge.vertexTolerances?.[index] ?? 0) * scale)
                    if (!vertices.has(id)) {
                        vertices.set(id, { id, point: point.map((value) => value * scale), tolerance })
                    } else {
                        vertices.get(id).tolerance = Math.max(vertices.get(id).tolerance, tolerance)
                    }
                }
            }
        }
    }
    /**
     * Resolves the current shared vertex after earlier junction replacements.
     * @param {unknown} id Identity used to look up or register this item.
     * @returns {unknown} Value produced by the current operation.
     */
    function vertex(id) {
        let value = vertices.get(id)
        while (replacements.has(value)) {
            value = replacements.get(value)
        }
        return value
    }
    for (const face of faces) {
        if (!['PLANE', 'CYLINDRICAL_SURFACE'].includes(face.surface?.type)) {
            continue
        }
        for (const bound of face.bounds ?? []) {
            const reverseBound = bound.sameSense === false
            let edges = reverseBound ? bound.edges.toReversed() : bound.edges
            if (
                bound.physicalWireReplacements &&
                edges.some((edge, index) => {
                    const previous = edges[(index + edges.length - 1) % edges.length]
                    return (reverseBound ? previous.startVertexId : previous.endVertexId) !== (reverseBound ? edge.endVertexId : edge.startVertexId)
                })
            ) {
                // Ordered wire data prepends edges of a reversed wire. Once a
                // Topology replacement child wire is flattened, that storage order can have
                // gaps even when the physical wire is connected. Wire reordering
                // precedes wire connectivity repair; retain the stored order for meshing.
                const starts = edges.map((edge) => vertex(reverseBound ? edge.endVertexId : edge.startVertexId).point)
                const ends = edges.map((edge) => vertex(reverseBound ? edge.startVertexId : edge.endVertexId).point)
                const order = PcurveWireOrder.resolveSpatialWireOrder(starts, ends)
                if (order.length === edges.length) {
                    edges = order.map((signed) => {
                        const edge = edges[Math.abs(signed) - 1]
                        return signed > 0 ? edge : { startVertexId: edge.endVertexId, endVertexId: edge.startVertexId }
                    })
                }
            }
            for (let index = edges.length - 1; index >= 0; index -= 1) {
                const current = edges[index],
                    previous = edges[(index + edges.length - 1) % edges.length]
                const first = vertex(reverseBound ? previous.startVertexId : previous.endVertexId)
                const second = vertex(reverseBound ? current.endVertexId : current.startVertexId)
                if (first === second) {
                    continue
                }
                const gap = distance(first.point, second.point)
                if (gap > maximum) {
                    continue
                }
                let combined
                if (gap <= 2.2250738585072014e-308) {
                    combined = vertex(current.startVertexId) === vertex(current.endVertexId) ? second : first
                } else {
                    const sphere = combineOrderedVertices(first, second, gap)
                    combined = { id: identity--, ...sphere }
                }
                if (first !== combined) {
                    replacements.set(first, combined)
                }
                if (second !== combined) {
                    replacements.set(second, combined)
                }
            }
        }
    }
    if (!replacements.size) {
        return faces
    }
    for (const face of faces) {
        for (const bound of face.bounds ?? []) {
            for (const edge of bound.edges ?? []) {
                const first = vertex(edge.startVertexId),
                    last = vertex(edge.endVertexId)
                if (first === vertices.get(edge.startVertexId) && last === vertices.get(edge.endVertexId)) {
                    continue
                }
                // Edge copy with replacement vertices retains the existing curve interval.
                const transfer = transferParametricEdge(edge, options)
                edge.transferredParameterRange = transfer.range.map((value) => (transfer.curve?.type === 'line' ? value / scale : value))
                edge.workingParameterRange = transfer.range.slice()
                edge.workingParameterScale = scale
                edge.startVertexId = first.id
                edge.endVertexId = last.id
                edge.start = first.point.map((value) => value / scale)
                edge.end = last.point.map((value) => value / scale)
                edge.vertexTolerances = [first.tolerance / scale, last.tolerance / scale]
                WorkingPoint.retainEdgeVertices(edge, [first.point, last.point], scale)
            }
        }
    }
    return faces
}

/**
 * Applies vertex merging's enclosing spheres and 1.0001 guard.
 * @param {{ point: number[], tolerance: number }} first First sequence with `tolerance`, `point`.
 * @param {object} second Second operand with `tolerance`, `point`.
 * @param {number} gap Gap used by the operation.
 * @returns {{ point: unknown, tolerance: number }} Value.
 */
export function combineOrderedVertices(first, second, gap) {
    let point, tolerance
    if (gap + second.tolerance <= first.tolerance) {
        point = first.point.slice()
        tolerance = first.tolerance
    } else if (gap + first.tolerance <= second.tolerance) {
        point = second.point.slice()
        tolerance = second.tolerance
    } else {
        tolerance = 0.5 * (gap + first.tolerance + second.tolerance)
        const shift = gap > 0 ? (second.tolerance - first.tolerance) / gap : 0
        point = first.point.map((value, axis) => 0.5 * ((1 - shift) * value + (1 + shift) * second.point[axis]))
    }
    return { point, tolerance: tolerance * 1.0001 }
}

/**
 * Computes 3D distance in component order.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {unknown[]} second Second sequence in the calculation.
 * @returns {number} Value.
 */
function distance(first, second) {
    const delta = first.map((value, axis) => value - second[axis])
    return Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2])
}
