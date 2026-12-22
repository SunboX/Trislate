import { BsplineWireShifts } from '../bspline/wires/shifts.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { buildRetainedPcurveEvaluation } from '../pcurves/retained-pcurve-evaluation.mjs'

/**
 * Runs periodic wire shift correction in the cone adaptor's slant-distance coordinates.
 * Unlike a cylinder, a cone forbids U shifts across its degenerate apex. Keep
 * working coefficients and UV provenance while exposing source axial V to the
 * common sampler API after the wire walk.
 * @param {object[]} edges Source topological occurrences.
 * @param {object[][]} chains Parameterized source-UV pcurve polygons.
 * @param {object} surface Source-coordinate cone.
 * @param {object} settings Transfer units and tolerances.
 * @param {boolean} reverseWire Forward-face working wire orientation.
 * @param {boolean} [reverseProjection=false] Pcurve creation order on the face.
 * @returns {object[][]} Stored curves after period translations.
 */
export function fixConicalWireShifts(edges, chains, surface, settings, reverseWire, reverseProjection = false) {
    // Missing pcurve construction projects a shared seam edge once, then copies
    // that curve for its other occurrence before periodic wire shift correction moves either copy.
    // Reprojecting after the endpoint cache changes can produce a different
    // representation and even omit the surface-driven midpoint splits.
    const seen = new Map()
    chains = chains.map((chain) => chain.map((sample) => ({ ...sample })))
    const indices = edges.map((_, index) => index)
    if (reverseProjection) {
        indices.reverse()
    }
    for (const index of indices) {
        const edge = edges[index]
        if (edge.pcurve || !edge.id || !chains[index]?.length) {
            continue
        }
        if (!seen.has(edge.id)) {
            seen.set(edge.id, index)
            continue
        }
        const source = chains[seen.get(edge.id)]?.[0]?.pcurve
        const evaluation = buildRetainedPcurveEvaluation(source)
        if (!evaluation) {
            continue
        }
        chains[index] = chains[index].map((sample) => ({
            ...sample,
            pcurve: source,
            uv: evaluation.evaluateParameters(sample.parameter)
        }))
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const uvScale = [1, scale / Trigonometry.cos(surface.semiAngle)]
    const workingCurves = new Map()
    const working = chains.map((chain) => chain.map((sample) => {
        const pcurve = sample.pcurve
        if (!workingCurves.has(pcurve)) {
            workingCurves.set(pcurve, {
                ...pcurve,
                ...(pcurve.workingUnitPcurve ?? {}),
                workingUnitPcurve: undefined,
                parameterScaleFactor: undefined
            })
        }
        return {
            ...sample,
            pcurve: workingCurves.get(pcurve),
            uv: WorkingUv.read(sample.uv, uvScale) ?? sample.uv.map((value, axis) => value * uvScale[axis])
        }
    }))
    const shifted = BsplineWireShifts.fix(edges, working, surface, settings, reverseWire)
    const sourceCurves = new Map()
    return shifted.map((chain) => chain.map((sample) => {
        const curve = sample.pcurve
        if (!sourceCurves.has(curve)) {
            sourceCurves.set(curve, {
            ...curve,
            ...(curve.controlPoints ? { controlPoints: curve.controlPoints.map((point) => point.map((value, axis) => value / (uvScale[axis] ?? 1))) } : {}),
            ...(curve.origin ? { origin: curve.origin.map((value, axis) => value / (uvScale[axis] ?? 1)) } : {}),
            ...(curve.direction ? { direction: curve.direction.map((value, axis) => value / (uvScale[axis] ?? 1)) } : {}),
            workingUnitPcurve: curve,
            parameterScaleFactor: uvScale
        })
        }
        return {
            ...sample,
            pcurve: sourceCurves.get(curve),
            uv: WorkingUv.retain(sample.uv.map((value, axis) => value / uvScale[axis]), sample.uv, uvScale)
        }
    }))
}
