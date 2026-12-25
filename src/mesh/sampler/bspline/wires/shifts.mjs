import { PlanarWireIntersectionCuts } from '../../../../brep/planar/healing/wire-intersection-cuts.mjs'
import { StepMeshingScope, resolveTransferredLineDirection } from '../../../../brep/transfer/step-meshing-scope.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { RevolutionTips } from '../../../../brep/surfaces/analytic/adaptors/revolution-parameters.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { createPrivateBsplineCurvePointEvaluator } from '../../../../brep/surfaces/bspline/curves/step-curves.mjs'
import { resolveTransferredCurveVertexTolerance } from '../../wires/degenerated-surface-wire-edges.mjs'
import { ParameterAlignment } from '../../pcurves/parameter-alignment/repair.mjs'
import { TransferredEdgeRange } from '../../../../brep/transfer/edge-ranges.mjs'
import { BsplinePcurveWalk } from '../projected-pcurves/projection-walk.mjs'
import { trimMatchingDomainPcurve } from '../../pcurves/shared-parameters.mjs'
import { createValidationSurfaceContext } from '../../../evaluation-scopes.mjs'
import { transferParametricEdge } from '../../../../brep/transfer/parametric-edge-transfer.mjs'
import { resolveOrderedWorkingBsplineSurface } from '../../../../brep/surfaces/bspline/adaptors/surface-adaptor.mjs'
import { selectSharedParameterCurve } from '../../pcurves/parameter-alignment/correspondence.mjs'
import { CachedSurfaceEvaluation } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { WirePcurveSupport } from '../../pcurves/wire-pcurves.mjs'
import { StepEdgeParameters } from '../../../../brep/transfer/edge-parameter.mjs'
import { WorkingTangentialCurve } from '../rails/working-tangential-curve.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { ProjectedPcurveEvaluation } from '../projected-pcurves/iso-pcurve.mjs'
import { resolveBsplineSurfaceClosure } from '../../../../brep/surfaces/bspline/surface-domain.mjs'
import { resolvePcurvePieces } from './tolerances.mjs'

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

/**
 * Repairs retained pcurves of topology edges whose split cleared shared parameterization.
 * Edge repair validates the existing representation against boundary construction's repaired
 * copy; a shortened edge keeps the original pcurve until that comparison wins.
 * @param {object[]} edges Topological edge occurrences.
 * @param {object[][]} chains Retained pcurve sample chains.
 * @param {object} surface Source-unit B-spline support.
 * @param {object} settings Working units and edge tolerances.
 * @param {Function} sampleChains Existing raw pcurve sampler.
 * @returns {object[][]} Chains resampled only when the repair replaces a pcurve.
 */
export function alignBsplineWireParameters(edges, chains, surface, settings, sampleChains) {
    const result = chains.slice()
    for (let index = 0; index < edges.length; index += 1) {
        const edge = edges[index]
        const pcurve = chains[index][0]?.pcurve
        const sourceCurve = AnalyticGeometry.describeCurve(edge.curve)
        const range = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
        if (
            edge.sharedParameter !== false ||
            !['bspline_curve', 'circle'].includes(sourceCurve?.type) ||
            pcurve?.type !== 'bspline_curve' ||
            !range
        ) {
            continue
        }
        const working = sourceCurve.type === 'bspline_curve'
            ? BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry(sourceCurve, surface, settings)
            : {
                  curve: transferParametricEdge(edge, settings, sourceCurve).curve,
                  surface: resolveOrderedWorkingBsplineSurface(surface, Number(settings.lengthUnitScale) || 1)
              }
        const curve = { ...working.curve, domain: range.slice().sort((a, b) => a - b) }
        // Edge repair invokes edge range alignment on its copy after periodic wire shift correction
        // has transformed the original pcurve. Trimming before those shifts
        // changes the control points through floating-point cancellation.
        const deferred = pcurve.deferredMatchingDomain
        const retained = deferred
            ? { ...trimMatchingDomainPcurve(deferred.curve, deferred.interval, deferred.domain, 1e-7), domain: curve.domain.slice() }
            : { ...pcurve, domain: curve.domain.slice() }
        const scale = Math.max(Number(settings.lengthUnitScale) || 1, 1e-12)
        const tolerance = Math.max(1e-7, (Number(settings.edgeToleranceById?.get(edge.id)) || 0) * scale)
        const repair = ParameterAlignment.alignBsplineParameters(
            curve, working.surface, retained, tolerance, {}, createValidationSurfaceContext(working.surface)
        )
        if (!repair) {
            continue
        }
        const selected = selectSharedParameterCurve(curve, working.surface, retained, repair)
        if (globalThis.process?.env?.TRACE_CAD_PARAMETER_ALIGNMENT === '1') {
            console.error('TRACE_PARAMETER_ALIGNMENT', JSON.stringify({
                edgeId: edge.id, sourceEdgeId: edge.sourceEdgeId, range: curve.domain, tolerance,
                originalDegree: pcurve.degree, originalPoles: pcurve.controlPoints.length,
                degree: selected.curve.degree, poles: selected.curve.controlPoints.length,
                toleranceReached: repair.toleranceReached, replaced: selected.curve !== retained
            }))
        }
        if (selected.curve === retained) {
            continue
        }
        const workingPoints = selected.curve.controlPoints.map((point) => [point[0], point[1], 0])
        const replacement =
            deferred && pcurve.workingUnitPcurve
                ? {
                      ...selected.curve,
                      controlPoints: workingPoints.map((point) => point.map((value, axis) => value / (pcurve.parameterScaleFactor?.[axis] ?? 1))),
                      workingUnitPcurve: { ...selected.curve, controlPoints: workingPoints },
                      parameterScaleFactor: pcurve.parameterScaleFactor
                  }
                : { ...selected.curve, controlPoints: workingPoints }
        const sampled = sampleChains([edge], surface, settings, { retainedPcurves: new Map([[edge, replacement]]) })
        if (sampled[0]?.length >= 2) {
            result[index] = sampled[0]
        }
    }
    return result
}

/** Resolves periodic shifts and seam copies for B-spline wires. */
export class BsplineWireShifts {
    /**
     * Applies periodic wire shift correction before insertion of missing singularity edges.
     *
     * Spatially closed B-splines can retain open descriptive STEP flags. Their stored pcurves still
     * require whole-period translations, including the two-singularity meridian correction.
     * Projection caches retain their original probes; only the face's stored pcurves are translated.
     *
     * @param {object[]} edges Source-oriented boundary edges.
     * @param {object[][]} input Source-oriented parameterized pcurve chains.
     * @param {object} surface B-spline, revolution, spherical or analytic extrusion support in document coordinates.
     * @param {object} settings Transfer precision and shared vertex tolerances.
     * @param {boolean} [reverseWire=false] Whether the forward face reverses this STEP wire.
     * @returns {object[][]} Original chains when no repair is published, otherwise independent samples in source order.
     */
    static fix(edges, input, surface, settings, reverseWire = false) {
        if (
            !['bspline_surface', 'surface_of_revolution', 'sphere', 'linear_extrusion', 'cone'].includes(surface?.type) ||
            edges.length !== input.length ||
            input.some((chain) => chain.length < 2)
        ) {
            return input
        }
        const scale = Math.max(Number(settings?.lengthUnitScale) || 1, 1e-18)
        const coincidenceTolerance = 1e-7 / scale
        const precision = Math.max(Number(settings?.repairPrecision) || Number(settings?.modelPrecision) || 0, coincidenceTolerance)
        const revolution = surface.type === 'surface_of_revolution'
        const spherical = surface.type === 'sphere'
        const extrusion = surface.type === 'linear_extrusion'
        const cone = surface.type === 'cone'
        if (cone) {
            surface = { ...surface, uDomain: [0, 2 * Math.PI], vDomain: [-2e100, 2e100] }
        }
        if (extrusion) {
            const workingPrecision = Math.max(settings?.workingRepairPrecision ?? precision * scale, 1e-7)
            if (!BsplineWireShifts.#isExtrusionBasisClosed(surface.basisCurve, scale, workingPrecision)) {
                return input
            }
            surface = {
                ...surface,
                uDomain: surface.uDomain ?? surface.basisCurve.domain ?? [0, 2 * Math.PI],
                vDomain: surface.vDomain ?? [-2e100, 2e100]
            }
        }
        if (spherical) {
            surface = { ...surface, uDomain: [0, 2 * Math.PI], vDomain: [-Math.PI / 2, Math.PI / 2] }
        }
        if (revolution) {
            surface = {
                ...surface,
                uDomain: [0, 2 * Math.PI],
                vDomain: surface.basisCurve.domain ?? (surface.basisCurve.type === 'circle' ? [0, 2 * Math.PI] : [-2e100, 2e100])
            }
        }
        // Periodic wire shift correction treats a spherical V domain as closed for wire centering,
        // while its two degenerate latitude boundaries forbid shifts across poles.
        const closed = cone ? [true, false] : spherical
            ? [true, true]
            : extrusion
              ? [true, false]
              : revolution
                ? [true, surface.basisCurve.type === 'circle' || surface.basisCurve.periodic === true]
                : [0, 1].map((axis) => resolveBsplineSurfaceClosure(surface, axis, precision, coincidenceTolerance).closed)
        if (!closed.some(Boolean)) {
            return input
        }
        const domains = [surface.uDomain, surface.vDomain]
        const periods = domains.map((domain, axis) => (closed[axis] ? Math.abs(domain[1] - domain[0]) : Number.MAX_VALUE))
        const middles = domains.map((domain) => 0.5 * (domain[0] + domain[1]))
        // Periodic wire shift correction reads each stored pcurve before replacing any translated
        // representation. #shiftEntry creates new samples. The unchanged wire can keep its input.
        const entries = edges.map((edge, index) => ({ edge, index, samples: reverseWire ? input[index].toReversed() : input[index] }))
        if (reverseWire) {
            entries.reverse()
        }
        const copiedSeamPcurves = BsplineWireShifts.#prepareSeamPcurveCopies(entries, closed, periods)
        const context = {
            surface,
            settings,
            scale,
            precision,
            coincidenceTolerance,
            reverseWire,
            closed,
            domains,
            periods,
            singularities: extrusion ? [] : BsplineWireShifts.#collectSingularities(surface, settings),
            testsRevolutionIso: revolution && !closed[1]
        }
        const original = entries.map((entry) => entry.samples)
        let { changed, visitedBounds } = BsplineWireShifts.#joinEntries(entries, context, 1 / scale)
        if (context.testsRevolutionIso && BsplineWireShifts.#hasMissedPeriod(entries, periods[0])) {
            // Maximum tolerance can hide a whole ring of a small face. Its vertices are regular points,
            // so the wire has to continue across them in the same period.
            entries.forEach((entry, index) => (entry.samples = original[index]))
            ;({ changed, visitedBounds } = BsplineWireShifts.#joinEntries(entries, context, 0))
        }
        if (!Number.isFinite(visitedBounds.min[0])) {
            return input
        }
        if (
            !changed &&
            periods.every(
                (period, axis) => Math.abs(visitedBounds.min[axis] + visitedBounds.max[axis] - domains[axis][0] - domains[axis][1]) < period
            )
        ) {
            return copiedSeamPcurves ? BsplineWireShifts.#restoreSourceChainOrder(entries, input, reverseWire) : input
        }
        const finalBounds = BsplineWireShifts.#emptyBounds()
        for (const entry of entries) {
            // Periodic wire shift correction centers the stored 2D curve itself.
            // Its direct point evaluation differs from the adaptor's cached polynomial at some
            // periodic half-range ties, which changes the selected translation.
            const first = entry.samples[0]
            BsplineWireShifts.#addBounds(
                finalBounds,
                first.pcurve && Number.isFinite(first.parameter)
                    ? ProjectedPcurveEvaluation.evaluateParameters(first.pcurve, first.parameter)
                    : first.uv
            )
            BsplineWireShifts.#addBounds(finalBounds, BsplineWireShifts.#midpointUv(entry))
        }
        const finalShift = periods.map((period, axis) =>
            closed[axis]
                ? BsplineWireShifts.#adjustByPeriod(0.5 * (finalBounds.min[axis] + finalBounds.max[axis]), middles[axis], period)
                : 0
        )
        if (finalShift.some((value) => value !== 0)) {
            for (const entry of entries) {
                BsplineWireShifts.#shiftEntry(entry, finalShift)
            }
        }
        return BsplineWireShifts.#restoreSourceChainOrder(entries, input, reverseWire)
    }

    /**
     * Continues each pcurve in the period in which the preceding one ends. Singular points keep their gap.
     * @param {{edge: object, index: number, samples: object[]}[]} entries Wire in forward-face order. Shifted entries receive new samples.
     * @param {object} context Support with its domains, periods and singularities, and the transfer tolerances of the wire.
     * @param {number} isoTolerance Length below which a complete ring of a revolution counts as one point.
     *     A ring within the tolerance of its vertex always does.
     * @returns {{changed: boolean, visitedBounds: {min: number[], max: number[]}}} Whether an entry moved, and the bounds of the visited junctions.
     */
    static #joinEntries(entries, context, isoTolerance) {
        const { surface, settings, precision, coincidenceTolerance, reverseWire, closed, domains, periods, testsRevolutionIso } = context
        let stoppedAtSingularity = false
        let previousSingularity = null
        let oppositeIndex = null
        let stop = entries.length - 1
        let end = entries.length === 0
        let changed = false
        const visitedBounds = BsplineWireShifts.#emptyBounds()
        for (let current = 0, previous = entries.length - 1; !end; previous = current, current = (current + 1) % entries.length) {
            if (current === stop) {
                end = true
            }
            const first = entries[previous]
            const second = entries[current]
            if (first.edge.degenerated || second.edge.degenerated) {
                if (!stoppedAtSingularity) {
                    stop = current
                    stoppedAtSingularity = true
                }
                continue
            }
            const vertex = reverseWire ? second.edge.end : second.edge.start
            const vertexId = reverseWire ? second.edge.endVertexId : second.edge.startVertexId
            if (!Array.isArray(vertex)) {
                continue
            }
            const tolerance = Math.max(
                precision,
                Number(settings?.vertexToleranceById?.get?.(vertexId)) || 0,
                resolveTransferredCurveVertexTolerance(first.edge, second.edge, vertexId, coincidenceTolerance, settings)
            )
            const singularity = BsplineWireShifts.#selectSingularity(context.singularities, vertex, tolerance)
            let axisOfDegeneration = singularity?.axis ?? -1
            // Periodic wire shift correction tests a complete revolution iso against
            // Maximum tolerance, even when it is not a true surface singularity. Do not
            // shift across it when the preceding edge itself is non-degenerate.
            if (testsRevolutionIso && axisOfDegeneration < 0) {
                const v = first.samples.at(-1).uv[1]
                const limit = Math.max(isoTolerance, tolerance)
                if (
                    WirePcurveSupport.isPcurveSegmentDegenerated(surface, [domains[0][0], v], [domains[0][1], v], limit, settings) &&
                    !WirePcurveSupport.isPcurveSegmentDegenerated(surface, first.samples[0].uv, first.samples.at(-1).uv, limit, settings)
                ) {
                    axisOfDegeneration = 0
                }
            }
            if (globalThis.process?.env?.TRACE_CAD_WIRE_SHIFT === '1') {
                console.error(
                    'TRACE_WIRE_SHIFT',
                    JSON.stringify({
                        current,
                        previous,
                        edgeId: second.edge.id,
                        previousUv: first.samples.at(-1).uv,
                        currentUv: second.samples[0].uv,
                        axisOfDegeneration
                    })
                )
            }
            if (axisOfDegeneration >= 0) {
                if (!stoppedAtSingularity) {
                    stop = current
                    stoppedAtSingularity = true
                }
                if (!previousSingularity) {
                    previousSingularity = { index: current, vertex }
                } else if (BsplineWireShifts.#squareDistance(previousSingularity.vertex, vertex) < precision * precision) {
                    previousSingularity.index = current
                } else {
                    oppositeIndex = current
                    if (BsplineWireShifts.#shiftBetweenMeridians(entries, previousSingularity.index, current, closed, periods)) {
                        changed = true
                        continue
                    }
                }
            }
            const firstUv = first.samples.at(-1).uv
            const secondUv = second.samples[0].uv
            BsplineWireShifts.#addBounds(visitedBounds, firstUv)
            const shift = [0, 0]
            for (let axis = 0; axis < 2; axis += 1) {
                if (!closed[axis] || axisOfDegeneration === axis) {
                    continue
                }
                const gap = Math.abs(secondUv[axis] - firstUv[axis])
                if (gap > periods[axis] - periods[axis] * 0.2) {
                    shift[axis] = BsplineWireShifts.#adjustByPeriod(secondUv[axis], firstUv[axis], periods[axis])
                } else if (gap > periods[axis] * 0.2 && stop === entries.length - 1) {
                    stop = current
                }
            }
            if (shift.some((value) => value !== 0)) {
                BsplineWireShifts.#shiftEntry(second, shift)
                changed = true
            }
        }
        // At the opposite singularity, the curves behind it could still lie in another period than those before the first one.
        // Only the joined wire shows on which side of both singularities the face lies.
        if (
            oppositeIndex !== null &&
            BsplineWireShifts.#shiftBetweenMeridians(entries, previousSingularity.index, oppositeIndex, closed, periods)
        ) {
            changed = true
        }
        return { changed, visitedBounds }
    }

    /**
     * Tests whether the wire jumps by a whole period more often than it winds around the axis.
     * A wire that ends in the period in which it began has no such jump. Each turn around the axis allows one of them.
     * @param {{samples: object[]}[]} entries Joined wire in forward-face order.
     * @param {number} period Period in U.
     * @returns {boolean} Whether at least one junction misses its translation.
     */
    static #hasMissedPeriod(entries, period) {
        let displacement = 0
        let jumps = 0
        entries.forEach(({ samples }, index) => {
            const previous = entries[(index + entries.length - 1) % entries.length].samples
            displacement += samples.at(-1).uv[0] - samples[0].uv[0]
            jumps += Math.abs(samples[0].uv[0] - previous.at(-1).uv[0]) > 0.8 * period ? 1 : 0
        })
        return jumps > Math.abs(Math.round(displacement / period))
    }

    /**
     * Publishes independent sample positions and restores the original STEP edge and traversal order.
     * @param {{index: number, samples: object[]}[]} entries Pcurve chains after forward-face traversal and shifting.
     * @param {object[][]} input Original UV and XYZ samples in STEP edge order.
     * @param {boolean} reverseWire Whether the forward-face traversal reversed each input chain.
     * @returns {object[][]} Repaired source-order chains with copied positions and independent UV coordinates.
     */
    static #restoreSourceChainOrder(entries, input, reverseWire) {
        const output = new Array(input.length)
        for (const entry of entries) {
            output[entry.index] = input[entry.index].map((original, index) => {
                const sample = entry.samples[reverseWire ? entry.samples.length - 1 - index : index]
                // A transformed pcurve produces a fresh UV with its own working-unit provenance.
                // An unchanged sample still refers to the source UV and needs an independent copy.
                const uv = sample === original ? sample.uv.slice() : sample.uv
                return { ...sample, position: WorkingPoint.copy(sample.position, sample.position.slice()), uv }
            })
        }
        return output
    }

    /**
     * Tests the working basis for extrusion closure test along U and the
     * finite-curve gap check of U closure test. The midpoint
     * check rejects a short open curve whose ends are farther apart than its span.
     * @param {object} basis Document-coordinate extrusion basis.
     * @param {number} scale The solver units per document unit.
     * @param {number} precision topology repair tolerance in the solver coordinates, including linear tolerance.
     * @returns {boolean} Whether topology repair can translate the second seam pcurve by the U range.
     */
    static #isExtrusionBasisClosed(basis, scale, precision) {
        if (basis?.type === 'circle' || basis?.type === 'ellipse' || basis?.periodic === true) {
            return true
        }
        if (basis?.type !== 'bspline_curve' || !basis.controlPoints?.length || !basis.knotVector?.length || basis.domain?.length !== 2) {
            return false
        }
        const curve = WorkingTangentialCurve.buildOrderedCurve(basis, scale)
        if (StepEdgeParameters.isBsplineCurveClosed(curve)) {
            return true
        }
        const [first, last] = curve.domain
        // Surface analysis applies its gap test only on finite extrusion bases.
        if (!(Math.abs(first) < 1e100 && Math.abs(last) < 1e100)) {
            return false
        }
        const start = BsplineCurve.evaluateParametricPosition(curve, first)
        const end = BsplineCurve.evaluateParametricPosition(curve, last)
        const gap = Math.sqrt(BsplineWireShifts.#squareDistance(start, end))
        if (gap > precision) {
            return false
        }
        const midpoint = BsplineCurve.evaluateParametricPosition(curve, 0.5 * (first + last))
        const middleDistance = Math.sqrt(BsplineWireShifts.#squareDistance(start, midpoint))
        return middleDistance === 0 || gap <= middleDistance
    }

    /**
     * Constructs the second seam pcurve on a support closed in one direction.
     * @param {{ edge: unknown, index: number, samples: unknown[] }[]} entries Entries used by the operation.
     * @param {boolean[]} closed Closed used by the operation.
     * @param {number[]} periods Periods used by the operation.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #prepareSeamPcurveCopies(entries, closed, periods) {
        const axis = closed[0] && !closed[1] ? 0 : closed[1] && !closed[0] ? 1 : -1
        if (axis < 0) {
            return false
        }
        let changed = false
        const occurrences = new Map()
        for (const entry of entries) {
            const edgeId = entry.edge.physicalEdgeIdentity ?? entry.edge.id
            if (edgeId === null || edgeId === undefined || edgeId === 0) {
                continue
            }
            if (!occurrences.has(edgeId)) {
                occurrences.set(edgeId, [])
            }
            occurrences.get(edgeId).push(entry)
        }
        for (const group of occurrences.values()) {
            if (group.length < 2) {
                continue
            }
            for (const entry of group) {
                // A reversed seam occurrence uses its second pcurve.
                // Wire reversal has already reversed this chain's source parameter walk.
                if (!(entry.samples[0].parameter > entry.samples.at(-1).parameter)) {
                    continue
                }
                const shift = axis === 0 ? [periods[axis], 0] : [0, periods[axis]]
                BsplineWireShifts.#shiftEntry(entry, shift)
                changed = true
            }
        }
        return changed
    }

    /**
     * Tests for two singularities and translates the meridian between them by a whole period.
     * @param {{ edge: unknown, index: number, samples: unknown[] }[]} entries Entries used by the operation.
     * @param {number} savedIndex Index or identity for saved.
     * @param {number} currentIndex Index or identity for current.
     * @param {boolean[]} closed Closed used by the operation.
     * @param {number[]} periods Periods used by the operation.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #shiftBetweenMeridians(entries, savedIndex, currentIndex, closed, periods) {
        const count = entries.length
        const savedPrevious = entries[(savedIndex + count - 1) % count]
        const savedCurrent = entries[savedIndex]
        const currentPrevious = entries[(currentIndex + count - 1) % count]
        const current = entries[currentIndex]
        const pd1 = savedPrevious.samples.at(-1).uv
        const pd2 = savedCurrent.samples[0].uv
        const pn1 = currentPrevious.samples.at(-1).uv
        const pn2 = current.samples[0].uv
        const axis = closed[0] ? 0 : 1
        const crossAxis = axis === 0 ? 1 : 0
        const crossSign = axis === 0 ? -1 : 1
        const rot1 = (pn1[crossAxis] - pd2[crossAxis]) * crossSign
        const rot2 = (pd1[crossAxis] - pn2[crossAxis]) * crossSign
        const scld = pd2[axis] - pd1[axis]
        const scln = pn2[axis] - pn1[axis]
        const period = periods[axis]
        if (!(
            rot1 * rot2 < -1e-9 &&
            scld * scln < -1e-9 &&
            Math.abs(scln) > 0.1 * period &&
            Math.abs(scld) > 0.1 * period &&
            rot1 * scld > 1e-9 &&
            rot2 * scln > 1e-9
        )) {
            return false
        }
        const sign = rot2 > 0 ? 1 : -1
        const deep1 = Math.min(
            ...[pn2, pd1, current.samples.at(-1).uv, savedPrevious.samples[0].uv, BsplineWireShifts.#midpointUv(current), BsplineWireShifts.#midpointUv(savedPrevious)].map(
                (uv) => sign * uv[axis]
            )
        )
        const deep2 = Math.max(
            ...[
                pn1,
                pd2,
                currentPrevious.samples[0].uv,
                savedCurrent.samples.at(-1).uv,
                BsplineWireShifts.#midpointUv(currentPrevious),
                BsplineWireShifts.#midpointUv(savedCurrent)
            ].map((uv) => sign * uv[axis])
        )
        const offset = BsplineWireShifts.#adjustByPeriod(deep2 - deep1, 0.5 * (1e-9 + period + 1e-9), period) * (scld > 0 ? -1 : 1)
        if (globalThis.process?.env?.TRACE_CAD_WIRE_SHIFT === '1') {
            console.error(
                'TRACE_WIRE_SHIFT_MERIDIANS',
                JSON.stringify({ savedIndex, currentIndex, pd1, pd2, pn1, pn2, rot1, rot2, scld, scln, deep1, deep2, offset })
            )
        }
        const shift = axis === 0 ? [offset, 0] : [0, offset]
        for (let index = savedIndex; index !== currentIndex; index = (index + 1) % count) {
            BsplineWireShifts.#shiftEntry(entries[index], shift)
        }
        return true
    }

    /**
     * Evaluates a stored pcurve at its true parameter midpoint, independent of tessellation density.
     * @param {{ edge: unknown, index: number, samples: unknown[] }} entry Entry selected from the current index or cache.
     * @returns {unknown} Value produced by the current operation.
     */
    static #midpointUv(entry) {
        const first = entry.samples[0]
        const last = entry.samples.at(-1)
        const parameter = 0.5 * (first.parameter + last.parameter)
        const pieces = resolvePcurvePieces(entry.samples)
        const pcurve = (pieces.find((piece) => piece.first <= parameter && parameter <= piece.last) ?? pieces[0]).pcurve
        if (pcurve && Number.isFinite(parameter)) {
            return ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter)
        }
        return first.uv.map((value, axis) => 0.5 * (value + last.uv[axis]))
    }

    /**
     * Translates only stored face pcurves and their sampled UVs, preserving original projection-cache probes.
     * @param {{ edge: unknown, index: number, samples: unknown[] }} entry Entry selected from the current index or cache.
     * @param {number[]} shift Shift used by the operation.
     * @returns {void}
     */
    static #shiftEntry(entry, shift) {
        const curves = new Map()
        entry.samples = entry.samples.map((sample) => {
            let pcurve = sample.pcurve
            if (pcurve) {
                if (!curves.has(pcurve)) {
                    const moved = Object.defineProperties({}, Object.getOwnPropertyDescriptors(pcurve))
                    if (pcurve.controlPoints) {
                        moved.controlPoints = pcurve.controlPoints.map((point) => point.map((value, axis) => value + (shift[axis] ?? 0)))
                    }
                    if (pcurve.origin) {
                        moved.origin = pcurve.origin.map((value, axis) => value + (shift[axis] ?? 0))
                    }
                    if (pcurve.workingUnitPcurve) {
                        const working = pcurve.workingUnitPcurve
                        const workingShift = shift.map((value, axis) => value * (pcurve.parameterScaleFactor?.[axis] ?? 1))
                        moved.workingUnitPcurve = {
                            ...working,
                            ...(working.controlPoints
                                ? {
                                      controlPoints: working.controlPoints.map((point) =>
                                          point.map((value, axis) => value + (workingShift[axis] ?? 0))
                                      )
                                  }
                                : {}),
                            ...(working.origin ? { origin: working.origin.map((value, axis) => value + (workingShift[axis] ?? 0)) } : {})
                        }
                    }
                    if (pcurve.deferredMatchingDomain) {
                        const deferred = pcurve.deferredMatchingDomain
                        const delta = shift.map((value, axis) => value * (pcurve.parameterScaleFactor?.[axis] ?? 1))
                        moved.deferredMatchingDomain = {
                            ...deferred,
                            curve: {
                                ...deferred.curve,
                                controlPoints: deferred.curve.controlPoints.map((point) => point.map((value, axis) => value + (delta[axis] ?? 0)))
                            }
                        }
                    }
                    curves.set(pcurve, moved)
                }
                pcurve = curves.get(pcurve)
            }
            // The solver transforms coefficients before the mesh adaptor samples the stored pcurve.
            const uv =
                pcurve && Number.isFinite(sample.parameter)
                    ? ProjectedPcurveEvaluation.evaluateUv(pcurve, sample.parameter)
                    : sample.uv.map((value, axis) => value + shift[axis])
            return { ...sample, uv, ...(pcurve ? { pcurve } : {}) }
        })
    }

    /**
     * Computes and selection-sorts the four singularities of a bounded surface and the tips of a turned line or circle.
     * @param {object} surface Support surface descriptor for this operation with `radius`, `semiAngle`, `uDomain`.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`.
     * @returns {{ point: number[]|null, axis: number, gap: number }[]} Singularities, or null when unavailable.
     */
    static #collectSingularities(surface, settings) {
        if (surface.type === 'cone') {
            const slant = -(surface.radius * (Number(settings.lengthUnitScale) || 1)) / Trigonometry.sin(surface.semiAngle)
            return [{ point: WirePcurveSupport.evaluatePcurvePoint(surface, [0, slant], settings), axis: 0, gap: 0 }]
        }
        const [uf, ul] = surface.uDomain
        const [vf, vl] = surface.vDomain
        const boundaries = [
            [
                [uf, vl],
                [uf, vf]
            ],
            [
                [ul, vf],
                [ul, vl]
            ],
            [
                [uf, vf],
                [ul, vf]
            ],
            [
                [ul, vl],
                [uf, vl]
            ]
        ]
        const result = boundaries.map(([firstUv, lastUv], index) => {
            /**
             * Evaluates this boundary in the support's parameterization.
             * @param {number[]} uv Point in the support surface’s UV parameter space.
             * @returns {number[]|null} Value, or null when unavailable.
             */
            const value = (uv) =>
                surface.type === 'bspline_surface'
                    ? CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv)
                    : WirePcurveSupport.evaluatePcurvePoint(surface, uv, settings)
            const first = value(firstUv)
            const last = value(lastUv)
            const point = value(firstUv.map((value, axis) => 0.5 * (value + lastUv[axis])))
            return {
                point,
                axis: index < 2 ? 1 : 0,
                gap: Math.sqrt(Math.max(BsplineWireShifts.#squareDistance(first, last), BsplineWireShifts.#squareDistance(point, first), BsplineWireShifts.#squareDistance(point, last)))
            }
        })
        if (surface.type === 'surface_of_revolution') {
            result.push(...RevolutionTips.collect(surface).map(({ position, gap }) => ({ point: position, axis: 0, gap })))
        }
        for (let index = 0; index < result.length - 1; index += 1) {
            let minimum = index
            for (let candidate = index + 1; candidate < result.length; candidate += 1) {
                if (result[minimum].gap > result[candidate].gap) {
                    minimum = candidate
                }
            }
            if (minimum !== index) {
                [result[index], result[minimum]] = [result[minimum], result[index]]
            }
        }
        return result
    }

    /**
     * Chooses the closest singularity satisfying both boundary-gap and vertex-distance tests.
     * @param {{ point: number[]|null, axis: number, gap: number }[]} singularities Singularities used by the operation.
     * @param {object} vertex Vertex used by the operation.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @returns {{ point: number[]|null, axis: number, gap: number }|null} Value produced by the current singularity.
     */
    static #selectSingularity(singularities, vertex, tolerance) {
        let best = null
        let bestDistance = Number.MAX_VALUE
        for (const singularity of singularities) {
            if (singularity.gap > tolerance) {
                break
            }
            const distance = Math.sqrt(BsplineWireShifts.#squareDistance(singularity.point, vertex))
            if (distance <= tolerance && bestDistance > distance) {
                best = singularity
                bestDistance = distance
            }
        }
        return best
    }

    /**
     * Returns the nearest whole-period translation, including the half-period tie rule.
     * @param {number} value Input value to evaluate or validate.
     * @param {number} target Target used by the operation.
     * @param {number} period Period in the current parameter space.
     * @returns {number} Value.
     */
    static #adjustByPeriod(value, target, period) {
        const difference = value - target
        const distance = Math.abs(difference)
        const size = Math.abs(period)
        if (distance <= 0.5 * size) {
            return 0
        }
        if (size < 1e-100) {
            return difference
        }
        return (difference > 0 ? -size : size) * Math.floor(distance / size + 0.5)
    }

    /**
     * Creates an initially void UV box.
     * @returns {{ min: number[], max: number[] }} Value.
     */
    static #emptyBounds() {
        return { min: [Infinity, Infinity], max: [-Infinity, -Infinity] }
    }

    /**
     * Enlarges a UV box with one point.
     * @param {{ min: number[], max: number[] }} bounds Input bounds supplying `min`, `max`.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {void}
     */
    static #addBounds(bounds, point) {
        for (let axis = 0; axis < 2; axis += 1) {
            bounds.min[axis] = Math.min(bounds.min[axis], point[axis])
            bounds.max[axis] = Math.max(bounds.max[axis], point[axis])
        }
    }

    /**
     * Computes the squared 3D distance in coordinate order.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} last Last sequence in the calculation.
     * @returns {number} Value.
     */
    static #squareDistance(first, last) {
        const delta = first.map((value, axis) => value - last[axis])
        return delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]
    }
}
