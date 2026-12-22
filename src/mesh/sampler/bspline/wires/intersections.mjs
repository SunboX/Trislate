import { PlanarWireIntersectionCuts } from '../../../../brep/planar/healing/wire-intersection-cuts.mjs'
import { StepMeshingScope } from '../../../../brep/transfer/private-step-meshing-scope.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { createPrivateBsplineCurvePointEvaluator } from '../../../../brep/surfaces/bspline/curves/private-curve-point-evaluator.mjs'
import { resolveTransferredLineDirection } from '../../../../brep/transfer/line-direction.mjs'
import { resolveTransferredCurveVertexTolerance } from '../../wires/transferred-vertex-tolerance.mjs'

/**
 * Runs nonadjacent intersection repair on stored B-spline surface pcurves.
 *
 * The intersection is two-dimensional; cut acceptance uses the unchanged 3D curve
 * and topological vertex tolerances in working units. Generated singularity
 * edges remain in the wire, since they determine which pairs are nonadjacent.
 *
 * @param {object[]} edges Source-oriented topology edges after degenerate edge repair.
 * @param {object[][]} chains Stored parameterized pcurve chains in the same order.
 * @param {object} settings Working units and vertex tolerances.
 * @param {boolean} [reverseWire=false] Forward-face orientation of the stored wire.
 * @param {object|null} [privateInput=null] Internal private input lifetime from the owning support producer.
 * @param {boolean} [rangesOnly=false] Internal range publication that can release its transient 3D topology.
 * @returns {{ranges: Map<number, number[]>, workingRanges: Map<number, number[]>|null, workingScale: number, transferred: object|null}}
 * Document and cut intervals and the repaired topology.
 */
export function fixBsplineWireIntersections(edges, chains, settings, reverseWire = false, privateInput = null, rangesOnly = false) {
    const scale = Math.max(Number(settings?.lengthUnitScale) || 1, 1e-18)
    // The range publisher consumes only repaired intervals. The algorithm uses the 3D curve
    // and shared vertex tolerance only after its 2D intersection has a result.
    const deferGeometry = rangesOnly && StepMeshingScope.isPrivateStepGeometryInputActive(privateInput)
    const vertices = new Map()
    const transferred = edges.map((edge, index) => {
        const samples = chains[index]
        const curve3d = deferGeometry ? null : workingCurve(edge, scale)
        const pcurve = samples[0]?.pcurve
        const curve = pcurve?.type === 'bspline_curve' ? createPcurveAdaptor(pcurve, privateInput) : null
        const first = samples[0]?.parameter ?? 0
        const last = samples.at(-1)?.parameter ?? 1
        const occurrence = {
            id: edge.id,
            sourceEdge: edge,
            curve,
            range: [first, last].sort((lower, upper) => lower - upper),
            curveType: undefined,
            value3d: null,
            vertices: null,
            reversed: (edge.curveMatchesEdgeOrientation === false) !== reverseWire,
            sharedParameter: edge.sharedParameter !== false
        }
        if (!deferGeometry) {
            attachEdgeGeometry(occurrence, vertices, scale, settings, reverseWire, curve3d)
        }
        return occurrence
    })
    const traversal = reverseWire ? transferred.toReversed() : transferred
    // Edge trimming replaces the parameter pair atomically. The old range stays untouched.
    const originalRanges = traversal.map((edge) => edge.range)
    const repaired = PlanarWireIntersectionCuts.fixPlanarWireIntersections(
        traversal,
        deferGeometry
            ? {
                  /**
                   * Binds shared vertices in original wire order before the first cut.
                   * @returns {void}
                   */
                  prepareGeometry() {
                      for (const occurrence of transferred) {
                          attachEdgeGeometry(occurrence, vertices, scale, settings, reverseWire)
                      }
                  }
              }
            : undefined
    )
    const ranges = new Map()
    let workingRanges = null
    for (const [index, edge] of traversal.entries()) {
        if (edge.range.some((parameter, endpoint) => parameter !== originalRanges[index][endpoint])) {
            workingRanges ??= new Map()
            workingRanges.set(edge.sourceEdge.id, edge.range.slice())
            ranges.set(
                edge.sourceEdge.id,
                edge.range.map((parameter) => (edge.curveType === 'line' ? parameter / scale : parameter))
            )
        }
    }
    return { ranges, workingRanges, workingScale: scale, transferred: deferGeometry ? null : repaired }
}

/**
 * Binds the original 3D curve and both physical vertex handles used for cut/segment acceptance.
 * @param {object} occurrence Stored 2D edge occurrence to complete.
 * @param {Map} vertices Shared physical vertices in original wire order.
 * @param {number} scale Source to working coordinates.
 * @param {object} settings STEP transfer tolerances.
 * @param {boolean} reverseWire Forward face traversal.
 * @param {object|null} [curve3d] Converted supporting curve in the working frame.
 * @returns {void}
 */
function attachEdgeGeometry(occurrence, vertices, scale, settings, reverseWire, curve3d = workingCurve(occurrence.sourceEdge, scale)) {
    const edge = occurrence.sourceEdge
    const orderedVertices = [0, 1].map((endpoint) => {
        const id = endpoint === 0 ? edge.startVertexId : edge.endVertexId
        const position = endpoint === 0 ? edge.start : edge.end
        if (!vertices.has(id)) {
            vertices.set(id, { id, point: position.map((value) => value * scale), tolerance: 1e-7 })
        }
        const vertex = vertices.get(id)
        vertex.tolerance = Math.max(
            vertex.tolerance,
            (Number(settings?.vertexToleranceById?.get?.(id)) || 0) * scale,
            // One measurement of this edge; see BsplineWireTolerances.createWireToleranceState for why the
            // former second pass over the same edge returned the same distance.
            resolveTransferredCurveVertexTolerance(edge, null, id, 1e-7 / scale, settings) * scale
        )
        return vertex
    })
    /**
     * Evaluates the transferred 3D support curve in millimetres.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number[]} XYZ coordinates at the requested curve parameter.
     */
    const value3d = (parameter) =>
        curve3d
            ? CurveGeometry.evaluatePoint(curve3d, curve3d.type === 'line' ? parameter / scale : parameter).map((value) => value * scale)
            : orderedVertices[0].point.slice()
    occurrence.curveType = curve3d?.type
    occurrence.value3d = value3d
    occurrence.vertices = reverseWire ? orderedVertices.toReversed() : orderedVertices
}

/**
 * Converts a 3D curve and retains STEP's normalized working direction for lines.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `curve`.
 * @param {number} scale Multiplier between the source and working coordinate spaces.
 * @returns {unknown} Value produced by the current operation.
 */
function workingCurve(edge, scale) {
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    return curve?.type === 'line' ? { ...curve, direction: resolveTransferredLineDirection(curve, scale) } : curve
}

/**
 * Creates the parametric adaptor with ordinary foreign dispatch on fallback.
 * @param {object} pcurve Retained B-spline data.
 * @param {object|null} privateInput Owning producer lifetime, suspended for callbacks.
 * @returns {object} Independent curve adaptor.
 */
function createPcurveAdaptor(pcurve, privateInput) {
    // 2D curve intersection receives a 2D curve evaluator over the retained pcurve.
    // Its point evaluation extrapolates rather than clamping a rounded polygon parameter.
    const privateValue = createPrivateBsplineCurvePointEvaluator(pcurve, privateInput, () => null)
    return {
        ...pcurve,
        /**
         * Evaluates the value at the requested parameter.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} Value.
         */
        value: (parameter) => (privateValue?.(parameter) ?? BsplineCurve.evaluateAdaptorPoint(pcurve, parameter)).slice(0, 2),
        /**
         * Computes derivatives for intersections.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {{ point: number[], d1: number[], d2: number[] }} Value.
         */
        derivatives: (parameter) => {
            // Second derivative uses local adaptor boundaries and permits extrapolation.
            const [point, d1, d2] = BsplineCurve.evaluateDerivatives(pcurve, parameter, 2, {
                clampParameter: false,
                adaptorBounds: pcurve.domain
            })
            return { point: point.slice(0, 2), d1: d1.slice(0, 2), d2: d2.slice(0, 2) }
        }
    }
}
