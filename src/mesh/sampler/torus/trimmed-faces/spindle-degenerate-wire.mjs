import { PcurveWireOrder } from '../../pcurves/wire-order.mjs'
import { TorusSeamCurve } from './pcurves/seam-curve.mjs'
import { WirePcurveSupport } from '../../pcurves/wire-support.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { PeriodicReplacementRange } from '../../periodic/replacement-range.mjs'
import { resolveSpindlePeriodicDomain } from '../../../../brep/topology/spindle-periodic-domain.mjs'
import { selectLackingPcurveFix } from '../../pcurves/lacking-pcurve-fix.mjs'

/**
 * Applies missing seam repair's degenerate spindle wire and its generated meridian.
 * Face repair places the companion pole at phi or PI+phi, with
 * phi=acos(-R/r), then shell assembly removes the two degenerate latitude edges.
 * The retained boundary therefore consists of two occurrences of one C1 seam.
 * @param {object} face Transferred degenerate period-open face.
 * @param {object} surface Toroidal support in document coordinates.
 * @param {object} settings Meshing units and edge budget.
 * @returns {object|null} Classifier and frontier, or unsupported wire repair.
 */
export function buildSpindleDegenerateWire(face, surface, settings) {
    const domain = resolveSpindlePeriodicDomain(face, surface)
    if (!domain) {
        return null
    }
    const { cut, startV: v0, endV: v1, vShift } = domain
    const scale = Number(settings.lengthUnitScale) || 1
    const working = {
        ...surface,
        origin: surface.origin.map((value) => value * scale),
        majorRadius: surface.majorRadius * scale,
        minorRadius: surface.minorRadius * scale
    }
    const lower = Math.min(v0, v1),
        upper = Math.max(v0, v1)
    const period = 2 * Math.PI
    const cuts = [lower]
    for (let index = Math.floor(lower / period) + 1; index * period < upper; index += 1) {
        const cutV = index * period
        if (cutV - lower > 1e-9 && upper - cutV > 1e-9) {
            cuts.push(cutV)
        }
    }
    cuts.push(upper)
    const parts = []
    for (let index = 1; index < cuts.length; index += 1) {
        const [first, last] = cuts.length > 2
            ? PeriodicReplacementRange.copyEdgeReplacementRange(lower, upper, cuts[index - 1], cuts[index])
            : [cuts[index - 1], cuts[index]]
        const seamU = v0 > v1 ? cut + period : cut
        const curve = TorusSeamCurve.buildMissingSeamCurve(surface, seamU, first, last, false, settings, vShift)
        if (!curve) {
            return null
        }
        let parameters = TangentialDeflection.resolveBsplineParameters(curve, first, last, settings)
        const initialNodeCount = parameters.length
        for (const bank of [cut + period, cut]) {
            parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, curve, surface, settings, {
                initialNodeCount,
                evaluation: {
                    /**
                     * Evaluates UV.
                     * @param {number} parameter Parameter on the input curve, in its own parameterization.
                     * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
                     */
                    evaluateUv: (parameter) => [bank, parameter + vShift] }
            })
        }
        parts.push({ first, last, parameters, transferredCurve: curve.workingUnitCurve })
    }
    const sourceEdge = face.bounds.flatMap((bound) => bound.edges).find((edge) => edge.degeneratePeriodicPcurve)
    const minimumVertexTolerance = 1e-7 / scale
    let healedVertexTolerance = minimumVertexTolerance
    const degenerateParameters = []
    for (const parameter of [lower, upper]) {
        const vertexTolerance = parameter === domain.startV
            ? Math.max(minimumVertexTolerance, ...(sourceEdge?.vertexTolerances ?? [0]))
            : minimumVertexTolerance
        const uvTolerance = 2 * Math.max(
            WirePcurveSupport.resolvePcurveResolution(surface, 0, vertexTolerance, settings),
            WirePcurveSupport.resolvePcurveResolution(surface, 1, vertexTolerance, settings)
        )
        const increaseTolerance = vertexTolerance * (2 * Math.PI) / uvTolerance
        const position = AnalyticGeometry.evaluateSurface(surface, [cut, parameter]).position
        const fix = selectLackingPcurveFix(surface, {
            previous: { uv: [cut, parameter], position },
            current: { uv: [cut + 2 * Math.PI, parameter], position },
            tolerance: vertexTolerance,
            increaseTolerance,
            precision: (Number(settings.workingRepairPrecision) || 1e-7) / scale,
            maximumTolerance: Math.max(1, Number(settings.workingRepairPrecision) || 0) / scale,
            // Wire gap repair does not bend pcurves when either incident edge is closed on the face.
            bendTolerances: null,
            edgeTolerances: null
        }, settings)
        if (fix.operation === 'degenerated') {
            degenerateParameters.push(parameter)
        }
        if (Number.isFinite(fix.increaseTolerance)) {
            healedVertexTolerance = Math.max(healedVertexTolerance, 1.001 * fix.increaseTolerance)
        }
    }
    // Wire gap repair inserts a pole edge at each repaired junction. Wire ordering
    // can rotate or reverse that open chain before meshing registers any nodes.
    const firstBank = v0 < v1 ? 1 : 0
    const secondBank = 1 - firstBank
    const forwardParts = v0 < v1 ? parts : parts.toReversed()
    /**
     * Evaluates a seam bank's translated line pcurve.
     * @param {number} bank Bank used by the operation.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {unknown} Value produced by the current operation.
     */
    const from = (bank, parameter) => [cut + bank * period, parameter + vShift]
    const occurrences = []
    if (degenerateParameters.includes(v0)) {
        occurrences.push({ kind: 'pole', parameter: v0, begin: from(secondBank, v0), end: from(firstBank, v0) })
    }
    for (const part of forwardParts) {
        const begin = v0 < v1 ? part.first : part.last
        const end = v0 < v1 ? part.last : part.first
        occurrences.push({ kind: 'seam', part, bank: firstBank, begin: from(firstBank, begin), end: from(firstBank, end) })
    }
    if (degenerateParameters.includes(v1)) {
        occurrences.push({ kind: 'pole', parameter: v1, begin: from(firstBank, v1), end: from(secondBank, v1) })
    }
    for (const part of forwardParts.toReversed()) {
        const begin = v0 < v1 ? part.last : part.first
        const end = v0 < v1 ? part.first : part.last
        occurrences.push({ kind: 'seam', part, bank: secondBank, begin: from(secondBank, begin), end: from(secondBank, end) })
    }
    const order = PcurveWireOrder.resolvePcurveWireOrder(occurrences.map((edge) => edge.begin), occurrences.map((edge) => edge.end))
    if (order.length !== occurrences.length) {
        return null
    }
    const ordered = order.map((index) => ({ ...occurrences[Math.abs(index) - 1], reversed: index < 0 }))
    const frontierLoop = []
    const constraintEdges = []
    const banks = [[], []]
    const bankNodes = [new Map(), new Map()]
    const originalVertex = sourceEdge?.start
    /**
     * Registers one boundary node, retaining exact shared vertex coordinates.
     * @param {number} bank Bank used by the operation.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {null} [part=null] Input part supplying `transferredCurve`.
     * @param {boolean} [endpoint=true] Whether to endpoint.
     * @returns {unknown} Value produced by the current operation.
     */
    const registerNode = (bank, parameter, part = null, endpoint = true) => {
        let node = bankNodes[bank].get(parameter)
        if (node !== undefined) {
            return node
        }
        const workingPoint = endpoint
            ? (parameter === domain.startV && Array.isArray(originalVertex)
                ? originalVertex.map((value) => value * scale)
                : AnalyticGeometry.evaluateSurface(working, [cut, parameter]).position)
            : BsplineCurve.evaluateAdaptorPoint(part.transferredCurve, parameter)
        const position = workingPoint.map((value) => value / scale)
        WorkingPoint.retain(position, workingPoint, scale)
        node = frontierLoop.length
        frontierLoop.push({ position, uv: from(bank, parameter) })
        bankNodes[bank].set(parameter, node)
        banks[bank].push(node)
        return node
    }
    const registered = new Set()
    for (const edge of ordered) {
        if (edge.kind === 'pole') {
            const fromBank = edge.begin[0] === cut ? 0 : 1
            const toBank = 1 - fromBank
            const first = registerNode(fromBank, edge.parameter)
            const last = registerNode(toBank, edge.parameter)
            constraintEdges.push(edge.reversed ? [last, first] : [first, last])
            continue
        }
        if (registered.has(edge.part)) {
            continue
        }
        registered.add(edge.part)
        // The first occurrence causes mesh generation to register every pcurve of
        // the physical edge in the order added by shape traversal.
        for (const occurrence of ordered.filter((other) => other.kind === 'seam' && other.part === edge.part)) {
            const indices = occurrence.part.parameters.map((parameter, index, values) =>
                registerNode(occurrence.bank, parameter, occurrence.part, index === 0 || index === values.length - 1))
            for (let index = 1; index < indices.length; index += 1) {
                constraintEdges.push(occurrence.bank === 0 ? [indices[index], indices[index - 1]] : [indices[index - 1], indices[index]])
            }
        }
    }
    for (const bank of banks) {
        bank.sort((a, b) => frontierLoop[a].uv[1] - frontierLoop[b].uv[1])
    }
    const classifierLoop = [...banks[1].slice(0, -1), ...banks[0].toReversed().slice(0, -1)].map((index) => frontierLoop[index])
    classifierLoop.parameterSamples = frontierLoop
    return {
        healedVertexTolerance,
        frontierLoop,
        classifierLoop,
        classifierBoundaryUvs: classifierLoop.map((sample) => sample.uv),
        constraintEdges,
        boundaryConstraintEdges: constraintEdges.map((edge) => edge.slice())
    }
}
