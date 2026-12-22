import { PcurveWireHealing } from '../pcurves/wire-healing.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { transferConicalFaceWires } from '../../../brep/topology/wires/conical-wire-transfer.mjs'
import { resolvePlanarBsplineBounds } from '../../../brep/planar/geometry/bspline-bounds.mjs'
import { insertDegeneratedSurfaceWireEdges } from '../wires/degenerated-surface-wire-edges.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'

/**
 * Bounds cone pcurves after the same transfer and period placement used by topology repair.
 * UV bounds includes the retained curve's complete trimmed pole hull,
 * including the interpolated fallback when the endpoint chord is rejected.
 * @param {object} bound Source wire.
 * @param {object} surface Cone in document coordinates.
 * @param {object} [options={}] Transfer precision, face orientation and working scale.
 * @returns {number[][]|null} UV support in document axial coordinates.
 */
export function resolveConicalWirePcurveBoundingUvs(bound, surface, options = {}) {
    if (surface?.type !== 'cone' || !bound.edges?.length || surface.sourceSurfaceOfRevolution) {
        return null
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(options.workingLengthScale ?? options.lengthUnitScale) || 1)
    const settings = { ...options, lengthUnitScale: scale }
    const face = { bounds: [bound], sameSense: options.computedFaceSameSense !== false }
    const wire = transferConicalFaceWires(face, surface, settings)?.[0]
    if (!wire) {
        return null
    }
    const points = []
    let stored = wire.chains
    if (bound.conicalLackingBounds?.scale === scale && bound.lackingTolerances) {
        const degenerated = insertDegeneratedSurfaceWireEdges(wire.edges, stored, surface, settings)
        const fixed = PcurveWireHealing.fixOrderedLackingPcurveJunctions(degenerated.chains, degenerated.edges, surface, {
            ...settings,
            edgeToleranceById: new Map(bound.lackingTolerances.edgeToleranceById),
            vertexToleranceById: new Map(bound.lackingTolerances.vertexToleranceById),
            periodOpenWire: bound.conicalLackingBounds.periodOpen
        })
        stored = fixed.chains
    }
    for (const samples of stored) {
        points.push(...samples.map((sample) => sample.uv))
        const pcurve = samples[0]?.pcurve
        if (pcurve?.type !== 'bspline_curve') {
            continue
        }
        const parameters = samples.map((sample) => sample.parameter)
        const bounds = resolvePlanarBsplineBounds(pcurve, Math.min(...parameters), Math.max(...parameters), 0)
        if (!bounds) {
            return null
        }
        points.push(bounds.min, bounds.max)
    }
    const cosine = Trigonometry.cos(surface.semiAngle)
    return points.map(([u, v]) => [u, (v / scale) * cosine])
}
