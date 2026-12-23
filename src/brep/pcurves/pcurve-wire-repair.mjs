import { ProjectedPcurveEvaluation } from '../../mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import { TorusIsoCircle } from '../../mesh/sampler/torus/trimmed-faces/pcurves/periodic-pcurve-wire.mjs'
import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { Trigonometry } from '../surfaces/analytic/numeric/elementary-functions.mjs'
import { CircularCurveParameters } from '../curves/curve-projection.mjs'
import { StoredPcurveGeometry } from '../../mesh/sampler/pcurves/stored/geometry.mjs'
import { resolveTransferredLineDirection } from '../transfer/step-meshing-scope.mjs'
import { BsplineCurve } from '../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticPcurveProjection } from '../../mesh/sampler/pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { transferParametricEdge } from '../transfer/parametric-edge-transfer.mjs'
import { buildStoredLinePcurveEvaluation } from '../../mesh/sampler/pcurves/stored/boundary.mjs'
import { buildRetainedPcurveEvaluation } from '../../mesh/sampler/pcurves/owner-pcurves.mjs'

/**
 * Removes complete retracing occurrences of one physical edge on the same pcurve.
 * Notched edge repair calls spurious seam repair when the bounded projection lands at the
 * opposite endpoint. Distinct periodic seam banks remain distinct in UV.
 * @param {object[]} inputEdges Physical edge occurrences in source traversal.
 * @param {object[][]} inputChains Retained, shifted working-space pcurves.
 * @returns {{edges: object[], chains: object[][], removedNotches: boolean}} Repaired wire.
 */
export function removeRepeatedPcurveNotches(inputEdges, inputChains) {
    const edges = inputEdges.slice(),
        chains = inputChains.slice()
    let removedNotches = false
    for (let index = 0; index < edges.length && edges.length > 2; index += 1) {
        const previous = (index + edges.length - 1) % edges.length
        const first = edges[previous],
            second = edges[index]
        if ((first.physicalEdgeIdentity ?? first.id) !== (second.physicalEdgeIdentity ?? second.id)) {
            continue
        }
        if (first.curveMatchesEdgeOrientation === second.curveMatchesEdgeOrientation) {
            continue
        }
        const a = chains[previous],
            b = chains[index]
        if (!a[0]?.pcurve || !b[0]?.pcurve) {
            continue
        }
        const rangeA = [a[0].parameter, a.at(-1).parameter].sort((x, y) => x - y)
        const rangeB = [b[0].parameter, b.at(-1).parameter].sort((x, y) => x - y)
        if (!rangeA.every((value, axis) => Number.isFinite(value) && Math.abs(value - rangeB[axis]) <= 1e-9)) {
            continue
        }
        // Notched edge detection uses minimum tolerance and 23 curve projection probes.
        // For two occurrences of one same-parameter curve, equal parameter UVs
        // establish that complete bounded coincidence without geometric guessing.
        let coincident = true
        for (let probe = 0; probe <= 23; probe += 1) {
            const parameter = rangeA[0] + ((rangeA[1] - rangeA[0]) * probe) / 23
            const uvA = ProjectedPcurveEvaluation.evaluateParameters(a[0].pcurve, parameter)
            const uvB = ProjectedPcurveEvaluation.evaluateParameters(b[0].pcurve, parameter)
            if (!uvA || !uvB || Math.hypot(uvA[0] - uvB[0], uvA[1] - uvB[1]) > 1e-7) {
                coincident = false
                break
            }
        }
        if (!coincident) {
            continue
        }
        for (const remove of [previous, index].sort((x, y) => y - x)) {
            edges.splice(remove, 1)
            chains.splice(remove, 1)
        }
        removedNotches = true
        index = -1
    }
    return { edges, chains, removedNotches }
}

/**
 * Selects the shorter retraced straight pcurve using bounded projections.
 * @param {object} first Previous transferred edge.
 * @param {object} second Current transferred edge.
 * @param {number} tolerance Wire fixer's current minimum tolerance in working units.
 * @returns {{shortSecond: boolean, parameter: number}|null} Notch decision.
 */
export function describeLineNotch(first, second, tolerance) {
    if (first.curve?.type !== 'line' || second.curve?.type !== 'line' || first.id === second.id) {
        return null
    }
    if (first.vertices[1].id !== second.vertices[0].id) {
        return null
    }
    const firstEnd = first.range[first.reversed ? 0 : 1],
        secondStart = second.range[second.reversed ? 1 : 0]
    const a = first.value2d(firstEnd),
        b = second.value2d(secondStart)
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) > tolerance) {
        return null
    }
    const u = first.curve.direction.map((v) => v * (first.reversed ? 1 : -1))
    const v = second.curve.direction.map((v) => v * (second.reversed ? -1 : 1))
    if (Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1])) > 0.1) {
        return null
    }
    const ontoFirst = project(first, second.value2d(second.range[second.reversed ? 0 : 1]))
    const ontoSecond = project(second, first.value2d(first.range[first.reversed ? 1 : 0]))
    if (ontoFirst.distance > tolerance && ontoSecond.distance > tolerance) {
        return null
    }
    const shortSecond = ontoFirst.distance < ontoSecond.distance
    const short = shortSecond ? second : first,
        long = shortSecond ? first : second
    let parameter = short.range[0]
    const step = (short.range[1] - short.range[0]) / 23
    for (let index = 1; index < 23; index += 1, parameter += step) {
        if (project(long, short.value2d(parameter)).distance > tolerance) {
            return null
        }
    }
    return { shortSecond, parameter: (shortSecond ? ontoFirst : ontoSecond).parameter }
}

/**
 * Projects onto a bounded straight pcurve.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `range`, `curve`, `value2d`.
 * @param {number[]} point Point used for this evaluation or geometric test.
 * @returns {{ parameter: number, distance: number }} Value.
 */
function project(edge, point) {
    const { origin, direction } = edge.curve
    const raw = (point[0] - origin[0]) * direction[0] + (point[1] - origin[1]) * direction[1]
    const parameter = Math.max(edge.range[0], Math.min(edge.range[1], raw))
    const projected = edge.value2d(parameter)
    return { parameter, distance: Math.hypot(projected[0] - point[0], projected[1] - point[1]) }
}

/**
 * Retains a curve-less degenerate edge whose supplied pcurve closes on a spindle.
 * STEP edge loop transfer compares both surface endpoints with the
 * vertex even when the 3D curve is absent. Degenerate edge repair removes the other missing-pcurve
 * edges, leaving this period-open wire for missing seam repair's spindle-pole branch.
 * @param {object} edge Collapsed STEP line with its supplied owner pcurve.
 * @param {object} surface Source support.
 * @param {object} options Transfer precision and length units.
 * @returns {object|null} Retained degenerate edge, or a failed pcurve transfer.
 */
export function retainCollapsedPeriodicPcurve(edge, surface, options) {
    if (surface?.type !== 'torus' || !(surface.majorRadius < surface.minorRadius) || !edge.pcurve) {
        return null
    }
    const curve = StoredPcurveGeometry.describePcurve2d(edge.pcurve.curve)
    if (curve?.type !== 'line') {
        return null
    }
    const norm = Math.hypot(...curve.direction)
    if (!(norm > 0)) {
        return null
    }
    let direction = curve.direction.map((value) => value / norm)
    if (direction[1] !== 0 || Math.abs(direction[0]) !== 1) {
        return null
    }
    const angleScale = Number(edge.pcurve.curve.planeAngleUnitScale) || 1
    const origin = curve.origin.map((value) => value * angleScale)
    const scale = options.lengthUnitScale ?? 1
    // Pcurve validation compares endpoint distance against
    // the transferred STEP precision, including its document-unit scaling.
    const precision = (options.modelPrecision ?? 1e-7 / scale) * scale
    const period = 2 * Math.PI
    const bounds = [(0 - origin[0]) / direction[0], (period - origin[0]) / direction[0]].sort((a, b) => a - b)
    const workingSurface = {
        ...surface,
        origin: surface.origin.map((value) => value * scale),
        majorRadius: surface.majorRadius * scale,
        minorRadius: surface.minorRadius * scale
    }
    const circle = TorusIsoCircle.buildVIsoCircle(workingSurface, origin)
    if (direction[0] < 0) {
        circle.yAxis = circle.yAxis.map((value) => -value)
        circle.zAxis = circle.zAxis.map((value) => -value)
    }
    const point = edge.start.map((value) => value * scale)
    /**
     * Evaluates a point on the circle in working coordinates.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number[]} Value.
     */
    const value = (parameter) => {
        const first = circle.radius * Trigonometry.cos(parameter)
        const second = circle.radius * Trigonometry.sin(parameter)
        return circle.origin.map((component, axis) => first * circle.xAxis[axis] + second * circle.yAxis[axis] + component)
    }
    /**
     * Measures 3D distance without reassociating its squared components.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    const distance = (first, second) => {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return Math.sqrt(x * x + y * y + z * z)
    }
    const firstPoint = value(bounds[0])
    const lastPoint = value(bounds[1])
    let parameter = distance(firstPoint, point) <= 1e-7 ? bounds[0] :
        distance(lastPoint, point) <= 1e-7 ? bounds[1] :
        CircularCurveParameters.projectPointParameterInRange(circle, point, bounds[0], bounds[1], precision)
    if (parameter === null) {
        return null
    }
    let first = parameter
    let last = parameter
    if (distance(firstPoint, lastPoint) < 1e-7) {
        if (Math.abs(first - bounds[0]) < 1e-9 && Math.abs(last - bounds[0]) < 1e-9) {
            last = bounds[1]
        } else if (Math.abs(first - bounds[1]) < 1e-9 && Math.abs(last - bounds[1]) < 1e-9) {
            first = bounds[0]
        }
    }
    /**
     * Applies periodic range normalization on the natural surface period.
     * @param {number} value Input value to evaluate or validate.
     * @returns {number} Value produced by the current operation.
     */
    const adjust = (value) => {
        const difference = value - period / 2
        return Math.abs(difference) <= period / 2
            ? value
            : value + (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
    }
    first = adjust(first)
    last = adjust(last)
    if (first >= last) {
        first = -first
        last = -last
        direction = direction.map((component) => -component)
    }
    let domain = [first, last]
    if (Math.abs(first - last) < 1e-9) {
        const line = AnalyticGeometry.describeCurve(edge.curve)
        if (line?.type !== 'line') {
            return null
        }
        const lineDirection = resolveTransferredLineDirection(line, scale)
        const center = point.reduce((sum, coordinate, axis) => sum + (coordinate - line.origin[axis] * scale) * lineDirection[axis], 0)
        domain = [center - 1e-9, center + 1e-9]
    }
    for (const parameter of domain) {
        const uv = origin.map((value, axis) => value + direction[axis] * parameter)
        const position = AnalyticGeometry.evaluateSurface(workingSurface, uv).position
        if (distance(position, point) > precision) {
            return null
        }
    }
    return {
        ...edge,
        endVertexId: edge.startVertexId,
        end: edge.start,
        degenerated: true,
        curve3dMissing: true,
        degeneratePeriodicPcurve: { origin, direction, domain }
    }
}

/**
 * Transfers retained pcurves for surface-independent topology repair intersection cuts.
 * Periodic supports require their earlier seam-shift context and remain unavailable here.
 * @param {object} face Source face with analytic line trims.
 * @param {object} surface Nonperiodic B-spline support descriptor.
 * @param {object} options Working-unit and precision settings.
 * @returns {object[][]|null} Transferred wires, or unsupported pcurve provenance.
 */
export function transferStoredPcurveFaceWires(face, surface, options) {
    if (
        surface.type !== 'bspline_surface' ||
        surface.uPeriodic ||
        surface.vPeriodic ||
        face.bounds.some((bound) => bound.edges.some((edge) => edge.curveType !== 'LINE'))
    ) {
        return null
    }
    const scale = Number(options.lengthUnitScale) || 1
    const vertices = options.transferVertices ?? new Map()
    /**
     * Resolves a shared topological vertex in working coordinates.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `startVertexId`, `endVertexId`, `start`.
     * @param {number} index Zero-based index in the current sequence.
     * @returns {unknown} Value produced by the current operation.
     */
    function vertex(edge, index) {
        const id = index === 0 ? edge.startVertexId : edge.endVertexId
        const point = index === 0 ? edge.start : edge.end
        if (!vertices.has(id)) {
            vertices.set(id, { id, point: point.map((value) => value * scale), tolerance: 1e-7 })
        }
        return vertices.get(id)
    }
    const wires = face.bounds.map((bound) =>
        bound.edges.map((edge) => {
            const evaluation =
                buildStoredLinePcurveEvaluation(edge, surface, options) ??
                buildRetainedPcurveEvaluation(
                    AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(
                        edge,
                        surface,
                        { ...options, skipEdgeAmplification: true },
                        [edge.start, edge.end]
                    )[0]?.pcurve
                )
            if (!evaluation) {
                return null
            }
            const transfer = transferParametricEdge(edge, options)
            const pcurve = evaluation.pcurve
            const adaptor = {
                ...pcurve,
                value: evaluation.evaluateUv,
                /**
                 * Evaluates conic or B-spline derivatives for the 2D intersector.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {{ point: unknown, d1: unknown, d2: number[] }} Value.
                 */
                derivatives(parameter) {
                    if (pcurve.type === 'line') {
                        return { point: evaluation.evaluateUv(parameter), d1: pcurve.direction, d2: [0, 0] }
                    }
                    const [point, d1, d2] = BsplineCurve.evaluateDerivatives(pcurve, parameter, 2)
                    return { point: point.slice(0, 2), d1: d1.slice(0, 2), d2: d2.slice(0, 2) }
                }
            }
            return {
                id: edge.id,
                sourceEdge: edge,
                curve: adaptor,
                pcurve: adaptor,
                curveType: transfer.curve.type,
                range: transfer.range,
                value3d: transfer.value3d,
                value2d: evaluation.evaluateUv,
                vertices: [vertex(edge, 0), vertex(edge, 1)],
                reversed: edge.curveMatchesEdgeOrientation === false,
                sharedParameter: true,
                scale
            }
        })
    )
    return wires.some((wire) => wire.some((edge) => !edge)) ? null : wires
}
