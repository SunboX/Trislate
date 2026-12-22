import { PcurveWireHealing } from '../pcurves/wire-healing.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { insertDegeneratedSurfaceWireEdges } from '../wires/degenerated-surface-wire-edges.mjs'

/**
 * Applies wire gap repair on cone pcurves in their retained working slant coordinates.
 * Topology repair bends stored coefficients before shape traversal and mesh repair allocate
 * the mesh; copying a neighboring sampled endpoint cannot reproduce that curve.
 * @param {object[][]} chains Source-unit sample chains in topological edge order.
 * @param {object[]} edges Their source topology occurrences.
 * @param {object} surface Conical support in source coordinates.
 * @param {object} settings Transfer units and shape-healing tolerances.
 * @param {boolean} reverseWire Forward-face wire orientation.
 * @returns {{edges: object[], chains: object[][]}} Repaired occurrences and source-unit samples.
 */
export function fixConicalWirePcurveJunctions(chains, edges, surface, settings, reverseWire) {
    const uvScale = [1, (Number(settings.lengthUnitScale) || 1) / Trigonometry.cos(surface.semiAngle)]
    const workingCurves = new WeakMap()
    const sourceCurves = new WeakMap()
    const working = chains.map((chain) => chain.map((sample) => ({
        ...sample,
        uv: WorkingUv.read(sample.uv, uvScale) ?? sample.uv.map((value, axis) => value * uvScale[axis]),
        pcurve: transferPcurve(sample.pcurve, uvScale, workingCurves)
    })))
    // Degenerate edge repair precedes wire gap repair. Keep distinct incident apex UVs and
    // the physical degenerate pcurve instead of bending them into one endpoint.
    const inserted = insertDegeneratedSurfaceWireEdges(
        reverseWire ? edges.toReversed().map(reverseEdge) : edges,
        reverseWire ? working.toReversed().map((chain) => chain.toReversed()) : working,
        surface,
        settings
    )
    const degenerated = reverseWire ? {
        edges: inserted.edges.toReversed().map(reverseEdge),
        chains: inserted.chains.toReversed().map((chain) => chain.toReversed())
    } : inserted
    const fixed = PcurveWireHealing.fixOrderedLackingPcurveJunctions(degenerated.chains, degenerated.edges, surface, settings, reverseWire)
    return {
        edges: fixed.edges,
        chains: fixed.chains.map((chain) => chain.map((sample) => {
            let pcurve = sample.pcurve
            if (pcurve) {
                if (!sourceCurves.has(pcurve)) {
                    sourceCurves.set(pcurve, {
                        ...scalePcurve(pcurve, uvScale.map((value) => 1 / value)),
                        workingUnitPcurve: pcurve,
                        parameterScaleFactor: uvScale
                    })
                }
                pcurve = sourceCurves.get(pcurve)
            }
            return {
                ...sample,
                uv: WorkingUv.retain(sample.uv.map((value, axis) => value / uvScale[axis]), sample.uv, uvScale),
                pcurve
            }
        }))
    }
}

/**
 * Reads the stored working coefficients, transferring only when they have not been retained.
 * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates with `workingUnitPcurve`.
 * @param {number[]} scale Multiplier between the source and working coordinate spaces.
 * @param {WeakMap<WeakKey, unknown>} cache Cache used by the operation.
 * @returns {unknown} Value produced by the current operation.
 */
function transferPcurve(pcurve, scale, cache) {
    if (!pcurve) {
        return pcurve
    }
    if (!cache.has(pcurve)) {
        cache.set(pcurve, pcurve.workingUnitPcurve ?? scalePcurve(pcurve, scale))
    }
    return cache.get(pcurve)
}

/**
 * Scales UV coefficient components while preserving the original curve parameter domain.
 * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates with `controlPoints`, `origin`, `direction`.
 * @param {number[]} scale Multiplier between the source and working coordinate spaces.
 * @returns {object} Value.
 */
function scalePcurve(pcurve, scale) {
    /**
     * Converts a two-dimensional coefficient without changing a stored third zero component.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {number[]} Value produced by the current operation.
     */
    const coefficient = (point) => point.map((value, axis) => axis < 2 ? value * scale[axis] : value)
    const { workingUnitPcurve, parameterScaleFactor, ...curve } = pcurve
    return {
        ...curve,
        ...(pcurve.controlPoints ? { controlPoints: pcurve.controlPoints.map(coefficient) } : {}),
        ...(pcurve.origin ? { origin: coefficient(pcurve.origin) } : {}),
        ...(pcurve.direction ? { direction: coefficient(pcurve.direction) } : {})
    }
}

/**
 * Reverses an occurrence without reversing its physical 3D curve or 2D curve parameter direction.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `end`, `start`, `endVertexId`.
 * @returns {object} Value.
 */
function reverseEdge(edge) {
    return {
        ...edge,
        start: edge.end,
        end: edge.start,
        startVertexId: edge.endVertexId,
        endVertexId: edge.startVertexId,
        curveMatchesEdgeOrientation: edge.curveMatchesEdgeOrientation === false,
        sameSense: edge.sameSense === false
    }
}
