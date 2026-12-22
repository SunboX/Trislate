import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'

/**
 * Applies singular parameter values at a conical working vertex.
 * Cone apex uses the tangent. Its separately stored V parameter
 * uses the sine, and projecting that parameter back to XYZ can change a tolerance comparison.
 * @param {object} bound Input bound supplying `vertex`, `loopType`, `startVertexId`.
 * @param {object} surface Support surface descriptor for this operation with `radius`, `semiAngle`, `origin`.
 * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`, `workingRepairPrecision`, `repairPrecision`.
 * @returns {boolean} Whether the input meets the conical apex vertex condition.
 */
export function isConicalApexVertex(bound, surface, settings) {
    if (surface.type !== 'cone' || bound.loopType !== 'vertex' || !Array.isArray(bound.vertex)) {
        return false
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const offset = -(surface.radius * scale) / Trigonometry.tan(surface.semiAngle)
    const point = WorkingPoint.read(bound.vertex, scale) ?? bound.vertex.map((value) => value * scale)
    const delta = surface.origin.map((value, axis) => value * scale + surface.zAxis[axis] * offset - point[axis])
    const precision = settings.workingRepairPrecision ??
        Number(((Number(settings.repairPrecision ?? settings.modelPrecision) || 0) * scale).toPrecision(6))
    const vertexId = bound.startVertexId ?? bound.vertexId
    const vertexTolerance = Math.max(1e-7, (settings.vertexToleranceById?.get(vertexId) ?? 0) * scale)
    const tolerance = precision < vertexTolerance ? 2 * vertexTolerance : precision
    return Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]) <= tolerance
}

/**
 * Builds the natural degenerate U edge installed by degenerate edge repair.
 * The two apex nodes coincide in XYZ but remain distinct in the periodic UV range.
 * @param {object} bound Source vertex-loop bound.
 * @param {object} face Source face sense.
 * @param {object} surface Conical support.
 * @param {object} settings Working units and topology-repair precision.
 * @returns {object|null} Periodic collapsed wire, or null outside the cone singularity.
 */
export function buildConicalDegenerateWire(bound, face, surface, settings) {
    if (!isConicalApexVertex(bound, surface, settings)) {
        return null
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const cosine = Trigonometry.cos(surface.semiAngle)
    const slant = (-surface.radius * scale) / Trigonometry.sin(surface.semiAngle)
    const axial = (slant * cosine) / scale
    if (!Number.isFinite(slant)) {
        return null
    }
    const period = bound.periodicConicalApex?.spanU ?? Math.PI * 2
    const originU = bound.periodicConicalApex?.originU ?? 0
    const directionU = bound.periodicConicalApex?.directionU ?? 1
    const uvScale = [1, scale / cosine]
    const pcurve = {
        type: 'line',
        origin: [originU, axial, 0],
        direction: [directionU, 0, 0],
        domain: [0, period],
        workingUnitPcurve: { type: 'line', origin: [originU, slant, 0], direction: [directionU, 0, 0], domain: [0, period] },
        parameterScaleFactor: uvScale
    }
    const samples = [0, period].map((parameter) => ({
        parameter,
        pcurve,
        position: WorkingPoint.copy(bound.vertex, bound.vertex.slice()),
        uv: WorkingUv.retain([originU + directionU * parameter, axial], [originU + directionU * parameter, slant], uvScale)
    }))
    const reversed = (face.sameSense !== false) !== (bound.sameSense !== false)
    return {
        chains: [{ edge: { degenerate: true }, curve: { type: 'degenerate' }, domain: [0, period], samples, reversed }],
        delta: directionU * (reversed ? -period : period),
        row: axial
    }
}
