import { Trigonometry } from '../../surfaces/analytic/numeric/trigonometry.mjs'
import { resolveBsplineSurfaceClosure } from '../../surfaces/bspline/domain/surface-closure.mjs'
import { resolvePlanarBsplineBounds } from '../../planar/geometry/bspline-bounds.mjs'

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
    const minimumU = Math.min(...endpoints.map(([u]) => u))
    const maximumU = Math.max(...endpoints.map(([u]) => u))
    // Periodic conical loop test uses endpoint spans and the actual
    // Repair precision, rather than wire validation's broader tenth-period test.
    if (Math.abs(absoluteDeltaU - 2 * Math.PI) > precision || !(maximumU - minimumU > 2 * Math.PI - precision)) {
        return null
    }
    const minimumV = Math.min(...endpoints.map(([, v]) => v))
    const maximumV = Math.max(...endpoints.map(([, v]) => v))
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
        minimum = Math.min(minimum, ...values)
        maximum = Math.max(maximum, ...values)
    }
    return 0.5 * (minimum + maximum)
}
