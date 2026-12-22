import { AdjacentPlanarWireHealing } from '../../planar/healing/adjacent-wire-healing.mjs'
import { WirePcurveSupport } from '../../../mesh/sampler/pcurves/wire-support.mjs'
import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../surfaces/analytic/vector-utils.mjs'
import { StepMeshingScope } from '../../transfer/private-step-meshing-scope.mjs'
import { transferParametricEdge } from '../../transfer/parametric-edge-transfer.mjs'
import { RecentParameterUvs } from './recent-parameter-uvs.mjs'

/**
 * Applies adjacent intersection repair on retained general surface pcurves.
 * Wire repair uses the same 2D curve intersector and 3D curve deviation checks on every
 * support. Shared vertex copies also rebuild incident edges through topology replacement.
 * @param {object} wire Retained source edges and pcurve endpoint chains.
 * @param {object} surface Source-coordinate support of the retained pcurves.
 * @param {object} settings Transfer precision and working units.
 * @param {object} state Mutable source-unit tolerance maps and copied identities.
 * @param {boolean} reverse Forward-face wire composition.
 * @param {object|null} [privateState=null] Unobserved surface state supplied by the producer of these wire pcurves.
 * @returns {void}
 */
export function healCurvedAdjacentWireTolerances(wire, surface, settings, state, reverse, privateState = null) {
    const vertices = new Map()
    const entries = wire.edges.map((edge, index) => {
        const chain = wire.chains[index]
        const pcurve = chain[0]?.pcurve
        const range = [chain[0].parameter, chain.at(-1).parameter].sort((a, b) => a - b)
        const transfer = transferParametricEdge(edge, settings)
        const vertexPair = [edge.startVertexId, edge.endVertexId].map((id, endpoint) => {
            if (!vertices.has(id)) {
                vertices.set(id, {
                    id,
                    point: (endpoint === 0 ? edge.start : edge.end).map((value) => value * state.scale),
                    tolerance: (state.vertexToleranceById.get(id) ?? 1e-7 / state.scale) * state.scale
                })
            }
            return vertices.get(id)
        })
        const adaptor = createCurvedWirePcurveAdaptor(pcurve, range, surface, privateState)
        return {
            id: edge.id,
            pcurve,
            range,
            reversed: edge.curveMatchesEdgeOrientation === false,
            vertices: vertexPair,
            value2d: adaptor.value,
            /**
             * Evaluates the transferred 3D curve adaptor used by local deviation.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} XYZ coordinates at the requested curve parameter.
             */
            value3d(parameter) {
                return transfer.curve?.type === 'bspline_curve'
                    ? BsplineCurve.evaluateAdaptorPoint(transfer.curve, parameter, transfer.range)
                    : transfer.value3d(parameter)
            },
            curve: pcurve.type === 'bspline_curve' ? { ...pcurve, ...adaptor } : null
        }
    })
    const working = reverse
        ? entries.toReversed().map((entry) => ({
              ...entry,
              reversed: !entry.reversed,
              vertices: entry.vertices.toReversed()
          }))
        : entries
    AdjacentPlanarWireHealing.healPlanarAdjacentWireTolerances(
        [working],
        settings,
        state,
        (tolerance) =>
            2 *
            Math.max(
                WirePcurveSupport.resolvePcurveResolution(surface, 0, tolerance / state.scale, settings),
                WirePcurveSupport.resolvePcurveResolution(surface, 1, tolerance / state.scale, settings)
            )
    )
}

/**
 * Builds an independent 2D curve evaluator for one transferred edge and trim. The polygon
 * and root stages of polyline intersection revisit parameters on this same adaptor.
 * Keep point evaluation separate from second derivative because their endpoint arithmetic differs.
 * @param {object} pcurve Retained, source-coordinate pcurve.
 * @param {number[]} range Increasing parameter interval for this edge occurrence.
 * @param {object} surface Source-coordinate support that owns the transferred pcurve.
 * @param {object|null} [privateState=null] State captured when the owning transfer prepared this wire, or null for ordinary callers.
 * @returns {{value: function(number): number[], derivatives: function(number): {point: number[], d1: number[], d2: number[]}}} UV point and derivative evaluators.
 */
export function createCurvedWirePcurveAdaptor(pcurve, range, surface, privateState = null) {
    const retain = privateState !== null && pcurve.type === 'bspline_curve'
    // A small ring keeps the point evaluation results the intersector revisits, without a boxed key or a retained array per parameter.
    const points = retain ? new RecentParameterUvs() : null
    const derivatives = retain ? new Map() : null
    /**
     * Map treats both signed zeros equally. Reevaluate negative zero so each query
     * keeps its original parameter bits, including after the private surface is exposed.
     * @param {number} parameter Parameter on this edge.
     * @returns {boolean} Whether this exact parameter can use a retained result.
     */
    function canRetain(parameter) {
        return (
            retain &&
            Number.isFinite(parameter) &&
            !Object.is(parameter, -0) &&
            StepMeshingScope.getUnobservedGeometryState(surface) === privateState
        )
    }
    return {
        /**
         * Evaluates the trimmed 2D curve, returning a fresh UV point.
         * @param {number} parameter Parameter on this edge.
         * @returns {number[]} UV coordinates owned by the caller.
         */
        value(parameter) {
            const cache = canRetain(parameter) ? points : null
            const previous = cache !== null ? cache.get(parameter) : null
            if (previous !== null) {
                return previous
            }
            if (pcurve.type !== 'bspline_curve') {
                return CurveGeometry.evaluatePoint(pcurve, parameter).slice(0, 2)
            }
            const uv = [0, 0]
            BsplineCurve.writeAdaptorUv(pcurve, parameter, range, null, uv, 0)
            if (cache !== null) {
                cache.insert(parameter, uv[0], uv[1])
            }
            return uv
        },
        /**
         * Evaluates the first two pcurve derivatives in the same trim as the intersector.
         * @param {number} parameter Parameter on this edge.
         * @returns {{point: number[], d1: number[], d2: number[]}} Independent UV point, tangent, and second derivative.
         */
        derivatives(parameter) {
            const cache = canRetain(parameter) && derivatives
            let terms = cache && cache.get(parameter)
            if (!terms) {
                terms = BsplineCurve.evaluateDerivatives(pcurve, parameter, 2, { adaptorBounds: range, clampParameter: false })
                if (cache) {
                    cache.set(parameter, terms)
                }
            }
            const [point, d1, d2] = terms
            return { point: point.slice(0, 2), d1: d1.slice(0, 2), d2: d2.slice(0, 2) }
        }
    }
}
