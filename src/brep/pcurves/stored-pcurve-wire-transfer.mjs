import { BsplineCurve } from '../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticPcurveProjection } from '../../mesh/sampler/pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { transferParametricEdge } from '../transfer/parametric-edge-transfer.mjs'
import { buildStoredLinePcurveEvaluation } from '../../mesh/sampler/pcurves/stored/line-pcurve.mjs'
import { buildRetainedPcurveEvaluation } from '../../mesh/sampler/pcurves/retained-pcurve-evaluation.mjs'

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
