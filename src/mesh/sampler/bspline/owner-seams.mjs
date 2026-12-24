import { BsplineWireShifts } from './wires/shifts.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { WorkingTangentialCurve } from './rails/working-tangential-curve.mjs'
import { EdgePointAccess } from '../sampling/overrides/edge-point-access.mjs'
import { PcurveEvaluation } from './rails/curve-on-surface-evaluation.mjs'
import { AnalyticPcurveProjection } from '../pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../periodic/wire-domain.mjs'
import { BsplineRailSampling } from './rails/sampling-core.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { resolveTrimmedCurveParameterRange } from '../geometry/bounds/meshing-geometry-bounding-gap.mjs'
import { buildStoredPcurveEvaluation } from '../pcurves/stored/boundary.mjs'
import { measureSharedParameterPcurveTolerance, ParameterMeasurements } from '../pcurves/shared-parameters.mjs'
import { transferBsplineFaceWires } from '../../../brep/topology/wires/edge-curves.mjs'
import { resolveBsplineSurfaceClosure } from '../../../brep/surfaces/bspline/surface-domain.mjs'
import { resolveStoredPcurveEndpointUvs } from './rails/rail-pcurves.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineEvaluationTrace } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import { StepMeshingScope } from '../../../brep/transfer/step-meshing-scope.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { pcurveWireArea } from '../../../brep/topology/wires/wire-vertices.mjs'
import { resolveFaceWireOrientations, resolveFaceWireDisposition } from '../../../brep/topology/faces/face-bounds.mjs'
import { PlanarEdgeAmplification } from '../planar/edge-amplification.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { BsplineSeamComposition } from './missing-seam.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/edge-ranges.mjs'
import { PeriodicReplacementRange } from '../periodic/seam-edge-sampling.mjs'
import { CachedSurfaceEvaluation } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { BsplineProjectionResolution } from '../../../brep/surfaces/bspline/projection/surface-projection-resolution.mjs'

/** Resolves working tolerance for a B-spline edge from its owner face. */
export class BsplineOwnerTolerance {
    static #ownerPcurves = new WeakMap()

    /**
     * Measures a retained B-spline-owner pcurve on the transferred geometry.
     *
     * Curve projection onto a surface retains its generated line or interpolated pcurve.
     * Edge validation measures that curve through the adaptors' polynomial caches,
     * rather than projecting fresh points in source units. The resulting edge
     * tolerance also widens planar co-owners' 3D bounding box and changes relative deflection.
     * @param {object} edge Owner-local topological edge.
     * @param {object} surface B-spline support in source coordinates.
     * @param {object} options STEP transfer precision and working-unit context.
     * @returns {number|null} Tolerance in source units, or null for an unsupported pcurve kind.
     */
    static resolve(edge, surface, options) {
        const curve = AnalyticGeometry.describeCurve(edge?.curve)
        if (surface?.type !== 'bspline_surface' || !['bspline_curve', 'line', 'circle', 'ellipse'].includes(curve?.type)) {
            return null
        }
        const scale = Number(options?.workingLengthScale ?? options?.lengthUnitScale ?? 1)
        if (!(scale > 0)) {
            return null
        }
        // Bounding-box callers carry the conversion as workingLengthScale.
        // STEP edge transfer must project vertices in those same units before linear tolerance
        // decides whether to retain the natural knot endpoint.
        const domain = BsplineOwnerTolerance.#resolveOwnerCurveDomain(edge, curve, { ...options, lengthUnitScale: scale })
        const settings = {
            ...options,
            lengthUnitScale: scale,
            trimmedDomain: domain,
            modelPrecision: options?.repairPrecision ?? options?.modelPrecision
        }
        return withBsplineSurfaceEvaluationContext(surface, () => {
            const retained = BsplineOwnerTolerance.#resolveTransferredOwnerPcurve(edge, surface, options, scale)
            const pcurve = retained ?? BsplineOwnerTolerance.#selectValidatedOwnerPcurve(edge, curve, surface, settings)
            if (!['bspline_curve', 'line'].includes(pcurve?.type)) {
                return null
            }
            // Away from unit scale the support below is new in every call, so its adaptor starts without spans, like the
            // one of a wire replay. At unit scale the projection above may have moved the spans of the shared adaptor.
            const measurements =
                scale !== 1 && curve.type === 'bspline_curve' && !curve.workingUnitCurve && domain
                    ? ParameterMeasurements.of(curve, surface)
                    : null
            const known = measurements && ParameterMeasurements.find(measurements, surface, pcurve, domain, scale)
            if (known) {
                return known.tolerance === null ? null : known.tolerance / scale
            }
            const workingCurve = BsplineOwnerTolerance.#buildOwnerWorkingCurve(curve, scale)
            const workingSurface =
                scale === 1
                    ? surface
                    : {
                          ...surface,
                          controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * scale)))
                      }
            return withBsplineSurfaceEvaluationContext(workingSurface, () => {
                const tolerance = measureSharedParameterPcurveTolerance(workingCurve, workingSurface, pcurve, { domain })
                if (measurements) {
                    ParameterMeasurements.retain(measurements, surface, pcurve, domain, scale, tolerance)
                }
                if (globalThis.process?.env?.DEBUG_PROJECTED_PCURVE_EDGE_ID === String(edge.id)) {
                    console.error(
                        'DEBUG_BSPLINE_OWNER_TOLERANCE',
                        JSON.stringify({
                            edgeId: edge.id,
                            faceId: options.owningFace?.id,
                            domain,
                            scale,
                            pcurve,
                            tolerance,
                            modelPrecision: options.modelPrecision,
                            repairPrecision: options.repairPrecision,
                            workingRepairPrecision: options.workingRepairPrecision
                        })
                    )
                }
                return tolerance === null ? null : tolerance / scale
            })
        })
    }

    /**
     * Retains the face projector's endpoint cache and serialized repair precision before validation.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `curve`.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} options Optional overrides for this operation with `modelPrecision`, `repairPrecision`, `owningFace`.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {unknown} Value produced by the current transferred owner pcurve.
     */
    static #resolveTransferredOwnerPcurve(edge, surface, options, scale) {
        const face = options?.owningFace
        if (!face?.bounds) {
            return null
        }
        let contexts = BsplineOwnerTolerance.#ownerPcurves.get(face)
        if (!contexts) {
            contexts = new Map()
            BsplineOwnerTolerance.#ownerPcurves.set(face, contexts)
        }
        const key = `${scale}|${options.modelPrecision}|${options.repairPrecision}|${options.workingRepairPrecision}`
        if (!contexts.has(key)) {
            contexts.set(key, {
                pcurves: new Map(),
                settings: { ...options, lengthUnitScale: scale, edgeOwnerSamplingInputs: EdgePointAccess.buildEdgeOwnerSamplingInputs([face]) }
            })
        }
        const context = contexts.get(key)
        if (!context.pcurves.has(edge)) {
            // Resolve the transfer-order predecessor chain without building
            // unrelated later pcurves merely to measure this owner's tolerance.
            const projection = {
                endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, context.settings, surface),
                reverseProjectionWalk: BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(edge, context.settings, surface)
            }
            const pcurve = BsplineOwnerTolerance.#selectValidatedOwnerPcurve(edge, AnalyticGeometry.describeCurve(edge.curve), surface, { ...context.settings, ...projection })
            context.pcurves.set(edge, pcurve)
            const endpoints = resolveStoredPcurveEndpointUvs(pcurve)
            if (endpoints) {
                BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, context.settings, endpoints, surface)
            }
        }
        const precision = Math.max(Number(options.repairPrecision ?? options.modelPrecision) || 0, 1e-7 / scale)
        context.hasClosedAxis ??= [0, 1].some((axis) => resolveBsplineSurfaceClosure(surface, axis, precision, 1e-7 / scale).closed)
        if (context.hasClosedAxis) {
            if (!context.shiftedPcurves) {
                context.shiftedPcurves = BsplineOwnerTolerance.#resolveShiftedOwnerPcurves(face, surface, context)
            }
            return context.shiftedPcurves.get(edge) ?? context.pcurves.get(edge)
        }
        return context.pcurves.get(edge)
    }

    /**
     * Retains periodic wire shift correction's whole-wire pcurve translations before shared parameterization validation.
     * Spatially closed supports can remain nonperiodic; extrapolating an unshifted
     * pcurve there measures a different geometric continuation and inflates tolerance.
     * @param {object} face Source owner face.
     * @param {object} surface Source support.
     * @param {{pcurves:Map<object,object>,settings:object}} context Face projector context.
     * @returns {Map<object,object>} Translated stored pcurves in source edge order.
     * @private
     */
    static #resolveShiftedOwnerPcurves(face, surface, context) {
        for (const bound of face.bounds) {
            for (const edge of bound.edges) {
                const curve = AnalyticGeometry.describeCurve(edge.curve)
                if (curve?.type !== 'bspline_curve' || context.pcurves.has(edge)) {
                    continue
                }
                const settings = {
                    ...context.settings,
                    endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, context.settings, surface),
                    reverseProjectionWalk: BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(edge, context.settings, surface)
                }
                const pcurve = BsplineOwnerTolerance.#selectValidatedOwnerPcurve(edge, curve, surface, settings)
                context.pcurves.set(edge, pcurve)
                const endpoints = resolveStoredPcurveEndpointUvs(pcurve)
                if (endpoints) {
                    BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, context.settings, endpoints, surface)
                }
            }
        }
        const result = new Map()
        const wires = transferBsplineFaceWires(face, surface, context.settings, { retainedPcurves: context.pcurves })
        for (const [index, wire] of (wires ?? []).entries()) {
            const reverseWire = (face.sameSense !== false) !== (face.bounds[index].sameSense !== false)
            const shifted = BsplineWireShifts.fix(wire.edges, wire.chains, surface, context.settings, reverseWire)
            wire.edges.forEach((edge, edgeIndex) => result.set(edge, shifted[edgeIndex][0].pcurve))
        }
        return result
    }

    /**
     * Applies pcurve validation's replacement trial after successful same-range transfer.
     * Shape processor tries missing pcurve construction when the stored curve's tolerance
     * exceeds min(1, 2 * read precision), then keeps the curve with lower tolerance.
     * @param {object} edge Owner-local edge, optionally carrying a supplied pcurve.
     * @param {object} curve Source 3D spline or analytic curve.
     * @param {object} surface Source B-spline support.
     * @param {object} settings Transfer precision, working scale and projector context.
     * @returns {object|null} Retained supplied or generated pcurve.
     */
    static #selectValidatedOwnerPcurve(edge, curve, surface, settings) {
        const original = BsplineOwnerTolerance.#resolveOwnerPcurve(edge, curve, surface, settings)
        if (!original || !edge.pcurve || !buildStoredPcurveEvaluation(edge, surface, settings)) {
            return original
        }
        const scale = Number(settings.workingLengthScale ?? settings.lengthUnitScale ?? 1)
        const precision = Number(settings.modelPrecision) > 0 ? Number(settings.modelPrecision) : 1e-7 / scale
        const domain = BsplineOwnerTolerance.#resolveOwnerCurveDomain(edge, curve, { ...settings, lengthUnitScale: scale })
        const workingCurve = BsplineOwnerTolerance.#buildOwnerWorkingCurve(curve, scale)
        const workingSurface =
            scale === 1
                ? surface
                : {
                      ...surface,
                      controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * scale)))
                  }
        return withBsplineSurfaceEvaluationContext(workingSurface, () => {
            const originalTolerance = measureSharedParameterPcurveTolerance(workingCurve, workingSurface, original, { domain })
            if (originalTolerance === null || originalTolerance <= Math.min(1, 2 * precision * scale)) {
                return original
            }
            // Pcurve validation runs before face repair's precision correction and uses
            // read precision directly, without its later six-digit serialization.
            const replacement = BsplineOwnerTolerance.#resolveOwnerPcurve({ ...edge, pcurve: null }, curve, surface, {
                ...settings,
                lengthUnitScale: scale,
                repairPrecision: precision,
                workingRepairPrecision: precision * scale
            })
            if (!replacement) {
                return original
            }
            const replacementTolerance = measureSharedParameterPcurveTolerance(workingCurve, workingSurface, replacement, { domain })
            return replacementTolerance !== null && replacementTolerance < originalTolerance ? replacement : original
        })
    }

    /**
     * Resolves the retained pcurve through the existing spline or analytic transfer path.
     * @param {object} edge Owner-local edge occurrence.
     * @param {object} curve Source 3D curve.
     * @param {object} surface B-spline owner support.
     * @param {object} settings Projection precision and endpoint-cache context.
     * @returns {object|null} Retained line or B-spline pcurve.
     */
    static #resolveOwnerPcurve(edge, curve, surface, settings) {
        if (curve.type === 'bspline_curve') {
            return PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, settings)?.pcurve ?? null
        }
        return AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(
            edge, surface, settings, [edge.start, edge.end], settings
        )[0]?.pcurve ?? null
    }

    /**
     * Resolves the trimmed basis interval, retaining working-length line parameters.
     * @param {object} edge Owner-local edge occurrence.
     * @param {object} curve Source 3D curve.
     * @param {object} settings Working-unit and transferred edge-range context.
     * @returns {number[]|null} The solver basis interval.
     */
    static #resolveOwnerCurveDomain(edge, curve, settings) {
        if (curve.type === 'line') {
            return AnalyticPcurveProjection.resolveLineEdgeDomain(edge, curve, settings)
        }
        if (curve.type === 'circle' || curve.type === 'ellipse') {
            return resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
        }
        return resolveTrimmedCurveParameterRange(edge, curve, settings)
    }

    /**
     * Builds the same transferred 3D curve used while generating its retained pcurve.
     * @param {object} curve Source 3D curve.
     * @param {number} scale Source-to-working unit conversion.
     * @returns {object} Working-unit curve.
     */
    static #buildOwnerWorkingCurve(curve, scale) {
        return curve.type === 'bspline_curve'
            ? WorkingTangentialCurve.buildOrderedCurve(curve, scale)
            : AnalyticPcurveProjection.buildWorkingAnalyticCurve(curve, scale)
    }
}

/** Classifies B-spline face wires and resolves their orientation in the surface domain. */
export class BsplineWireOrientation {
    static #retainedOrientations = new WeakMap()

    /**
     * Classifies the boundary wires by their orientation relative to one another.
     *
     * This transfer-stage decision uses stored pcurves before later owners can change shared
     * edge ranges. It must precede mesh repair and must not use a final tessellation polygon.
     * @param {object[]} wires Prepared pcurve records with owner, boundIndex, edges and chains.
     * @param {{faceId: number, surface: object}|null} [privateOwner=null] Face of importer-owned chains produced in serial STEP transfer.
     * @returns {boolean[]|null} Independently writable occurrence reversals, or null for unsupported pcurve inputs.
     */
    static resolveMultiwireOrientations(wires, privateOwner = null) {
        const adaptors = wires.map((wire) => BsplineWireOrientation.#buildWireAdaptors(wire))
        if (adaptors.some((wire) => !wire)) {
            return null
        }
        if (
            !privateOwner ||
            !Number.isInteger(privateOwner.faceId) ||
            !StepMeshingScope.getUnobservedGeometryState(privateOwner.surface)
        ) {
            return resolveFaceWireOrientations(adaptors)
        }
        const flags = BsplineEvaluationTrace.resolveTraceFlags()
        if (flags.curveCache || flags.isoCache) {
            return resolveFaceWireOrientations(adaptors)
        }
        const input = StepMeshingScope.capturePrivateStepGeometryInput(privateOwner.surface)
        const prior = BsplineWireOrientation.#retainedOrientations.get(input)?.get(privateOwner.faceId)
        if (prior) {
            // The wire count needs no comparison of its own: each wire starts with its edge count.
            // Compare the current values with the prior classification in capture order.
            // A complete match reuses it without materializing another snapshot.
            const matcher = new WireSnapshotMatcher(prior.snapshot)
            if (!BsplineWireOrientation.#captureWires(adaptors, matcher)) {
                return resolveFaceWireOrientations(adaptors)
            }
            if (matcher.matchesAll) {
                return prior.reversed.slice()
            }
        }
        const snapshot = BsplineWireOrientation.#captureWires(adaptors, [])
        if (!snapshot) {
            return resolveFaceWireOrientations(adaptors)
        }
        let faces = BsplineWireOrientation.#retainedOrientations.get(input)
        if (!faces) {
            faces = new Map()
            BsplineWireOrientation.#retainedOrientations.set(input, faces)
        }
        const reversed = resolveFaceWireOrientations(adaptors)
        faces.set(privateOwner.faceId, { snapshot, reversed })
        return reversed.slice()
    }

    /**
     * Captures every wire of a face in source order. The classification of several wires samples and
     * bounds the same pcurves over the same ranges as the signed area of a single one, and these adaptors
     * carry no vertex identities. It receives no surface periods here and therefore translates no wire, so no
     * further input can change its result.
     * @param {import('../../../brep/topology/wires/types.mjs').StoredWireAdaptor[][]} wires Forward-face adaptors of all wires.
     * @param {(number|string|boolean|null|undefined)[]|WireSnapshotMatcher} snapshot Destination or matcher, see `#captureSingleWire`.
     * @returns {(number|string|boolean|null|undefined)[]|WireSnapshotMatcher|null} The destination, or null for an unsupported representation.
     */
    static #captureWires(wires, snapshot) {
        for (let index = 0; index < wires.length; index += 1) {
            // The edge count separates this wire from the next one.
            snapshot.push(wires[index].length)
            if (!BsplineWireOrientation.#captureSingleWire(wires[index], snapshot)) {
                return null
            }
        }
        return snapshot
    }

    /**
     * Captures the oriented edge ranges, sampling budget and geometry used to calculate the signed wire area.
     * Topology repair and mesh repair can copy or alter pcurves between stages. A face ID locates its prior
     * classification, while the numerical values establish whether it still describes the same wire.
     * @param {import('../../../brep/topology/wires/types.mjs').StoredWireAdaptor[]} edges Forward-face adaptors in wire order.
     * @param {(number|string|boolean|null|undefined)[]|WireSnapshotMatcher} snapshot Empty destination array, or a matcher
     * that compares the same ordered values with a prior snapshot instead of storing them.
     * @returns {(number|string|boolean|null|undefined)[]|WireSnapshotMatcher|null} The destination after receiving every
     * ordered scalar input, or null for an unsupported representation.
     */
    static #captureSingleWire(edges, snapshot) {
        // Indexed traversal visits the same adaptors, terms and poles as array iteration
        // without allocating an iterator per vector.
        for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex += 1) {
            const edge = edges[edgeIndex]
            const curve = edge.curve
            snapshot.push(edge.curveType, edge.reversed, edge.range[0], edge.range[1])
            if (curve.type === 'line') {
                if (!BsplineWireOrientation.#appendNumbers(snapshot, curve.origin) || !BsplineWireOrientation.#appendNumbers(snapshot, curve.direction)) {
                    return null
                }
            } else {
                if (
                    !Number.isInteger(curve.degree) ||
                    !Array.isArray(curve.controlPoints) ||
                    (curve.periodic != null && typeof curve.periodic !== 'boolean') ||
                    (curve.parameterPeriodic != null && typeof curve.parameterPeriodic !== 'boolean')
                ) {
                    return null
                }
                snapshot.push(curve.degree, curve.periodic, curve.parameterPeriodic)
                if (
                    !BsplineWireOrientation.#appendNumbers(snapshot, curve.domain) ||
                    !BsplineWireOrientation.#appendNumbers(snapshot, curve.periodicDomain) ||
                    !BsplineWireOrientation.#appendNumbers(snapshot, curve.knots) ||
                    !BsplineWireOrientation.#appendNumbers(snapshot, curve.multiplicities) ||
                    !BsplineWireOrientation.#appendNumbers(snapshot, curve.knotVector) ||
                    !BsplineWireOrientation.#appendNumbers(snapshot, curve.weights)
                ) {
                    return null
                }
                const controlPoints = curve.controlPoints
                snapshot.push(controlPoints.length)
                for (let pointIndex = 0; pointIndex < controlPoints.length; pointIndex += 1) {
                    if (!BsplineWireOrientation.#appendNumbers(snapshot, controlPoints[pointIndex])) {
                        return null
                    }
                }
            }
        }
        return snapshot
    }

    /**
     * Copies a length-prefixed vector into the ordered geometry snapshot, preserving signed zero and absent optional arrays.
     * @param {(number|string|boolean|null|undefined)[]|WireSnapshotMatcher} snapshot Destination owned by this classification,
     * or its matcher.
     * @param {number[]|null|undefined} values Coefficients, knots, weights, domain, or one pole.
     * @returns {boolean} Whether the vector consists of finite numeric data or is absent.
     */
    static #appendNumbers(snapshot, values) {
        if (values === undefined || values === null) {
            snapshot.push(values)
            return true
        }
        if (!Array.isArray(values)) {
            return false
        }
        snapshot.push(values.length)
        for (let index = 0; index < values.length; index += 1) {
            const value = values[index]
            if (!Number.isFinite(value)) {
                return false
            }
            snapshot.push(value)
        }
        return true
    }

    /**
     * Applies relative orientation and outer/inner grouping after composition.
     * @param {object[]} wires Prepared pcurve records.
     * @returns {{reversed: boolean[], groups: number[][]}|null} Face disposition, when supported.
     */
    static resolveMultiwireDisposition(wires) {
        const adaptors = wires.map((wire) => BsplineWireOrientation.#buildWireAdaptors(wire))
        if (adaptors.some((wire) => !wire)) {
            return null
        }
        return resolveFaceWireDisposition(adaptors)
    }

    /**
     * Determines whether a wire forms an outer boundary from its signed area.
     * @param {object} wire Prepared stored-pcurve wire and its face orientation.
     * @param {boolean} [workingPcurves=false] Whether to classify retained working-unit curve geometry.
     * @returns {boolean|null} Whether the wire is outer, or null when its pcurves cannot be classified.
     */
    static isWireOuter(wire, workingPcurves = false) {
        const adaptors = BsplineWireOrientation.#buildWireAdaptors(wire, workingPcurves)
        return adaptors ? pcurveWireArea(adaptors) >= 0 : null
    }

    /**
     * Builds stored pcurve adaptors in the forward face's wire traversal.
     * @param {object} wire Wire with edge occurrences in traversal order with `chains`, `owner`, `boundIndex`.
     * @param {boolean} [workingPcurves=false] Whether to use retained working-unit pcurves.
     * @returns {import('../../../brep/topology/wires/types.mjs').StoredWireAdaptor[]|null} Wire adaptors, or null when unavailable.
     */
    static #buildWireAdaptors(wire, workingPcurves = false) {
        if (!wire.chains?.length) {
            return null
        }
        const result = []
        for (const chain of wire.chains) {
            const first = chain[0]
            const last = chain.at(-1)
            const curve = workingPcurves ? (first?.pcurve?.workingUnitPcurve ?? first?.pcurve) : first?.pcurve
            if (
                !curve ||
                !['line', 'bspline_curve'].includes(curve.type) ||
                !Number.isFinite(first.parameter) ||
                !Number.isFinite(last.parameter)
            ) {
                return null
            }
            const range = [Math.min(first.parameter, last.parameter), Math.max(first.parameter, last.parameter)]
            // Curve sampling constructs a 2D curve evaluator for
            // each edge. Its span cache belongs to that adaptor, not to the mutable pcurve.
            const cacheIdentity = {}
            result.push({
                curve,
                curveType: curve.type,
                range,
                reversed: first.parameter > last.parameter,
                /**
                 * Evaluates an independently owned UV for the face classifier's retained polygon.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} UV coordinates at the requested curve parameter.
                 */
                value2d: (parameter) => {
                    if (curve.type === 'bspline_curve') {
                        const uv = [0, 0]
                        BsplineCurve.writeAdaptorUv(curve, parameter, range, cacheIdentity, uv, 0)
                        return uv
                    }
                    return CurveGeometry.evaluatePoint(curve, parameter).slice(0, 2)
                },
                /**
                 * Writes the spline UV directly into the packed sample array.
                 * @param {number} parameter Parameter in the bounded curve's units.
                 * @param {Float64Array} out UV sequence owned by the wire area computation.
                 * @param {number} offset First output coordinate of this station.
                 * @returns {void}
                 */
                value2dInto: curve.type === 'bspline_curve'
                    ? (parameter, out, offset) => BsplineCurve.writeAdaptorUv(curve, parameter, range, cacheIdentity, out, offset)
                    : null
            })
        }
        const reverseWire = (wire.owner.faceSameSense !== false) !== (wire.owner.faceBoundSameSenses?.[wire.boundIndex] !== false)
        if (reverseWire) {
            result.reverse()
            for (const edge of result) {
                edge.reversed = !edge.reversed
            }
        }
        return result
    }
}

/** Compares ordered snapshot values with a prior single-wire classification without storing them. */
class WireSnapshotMatcher {
    #prior
    #index = 0
    #matches = true

    /**
     * Starts a comparison at the first value of the prior snapshot.
     * @param {(number|string|boolean|null|undefined)[]} prior Snapshot stored with the prior classification.
     */
    constructor(prior) {
        this.#prior = prior
    }

    /**
     * Whether every received value equals the prior snapshot under `Object.is` and both have the same length.
     * @returns {boolean} Whether the prior classification describes the same wire.
     */
    get matchesAll() {
        return this.#matches && this.#index === this.#prior.length
    }

    /**
     * Receives up to four consecutive snapshot values, mirroring `Array.prototype.push` at the capture call sites.
     * Signed zero and NaN follow `Object.is`, exactly as the stored-array comparison did.
     * @param {number|string|boolean|null|undefined} first First value.
     * @param {number|string|boolean|null|undefined} [second] Second value, when supplied.
     * @param {number|string|boolean|null|undefined} [third] Third value, when supplied.
     * @param {number|string|boolean|null|undefined} [fourth] Fourth value, when supplied.
     * @returns {void}
     */
    push(first, second, third, fourth) {
        const count = arguments.length
        if (count > 4) {
            throw new RangeError('WireSnapshotMatcher accepts at most four values per push')
        }
        if (this.#matches) {
            const prior = this.#prior
            const index = this.#index
            this.#matches =
                Object.is(prior[index], first) &&
                (count < 2 || Object.is(prior[index + 1], second)) &&
                (count < 3 || Object.is(prior[index + 2], third)) &&
                (count < 4 || Object.is(prior[index + 3], fourth))
        }
        this.#index += count
    }
}

/**
 * Reads the final shared 3D curve polygon after all mesh repair rounds.
 * Every owner evaluates its own 2D curve on these same parameters. A completed
 * polygon must not enter curve tessellation's owner-split pass a second time.
 * @param {object} edge Topological edge occurrence.
 * @param {object} curve B-spline 3D curve descriptor.
 * @param {object} settings Shared owner map, units and mesh budget.
 * @returns {object[]|null} Final samples in topological edge order, or no amplification.
 */
export function resolveAmplifiedBsplineEdgeSamples(edge, curve, settings) {
    const amplification = PlanarEdgeAmplification.resolveSharedEdgeAmplification(edge, settings)
    if (!amplification || curve?.type !== 'bspline_curve') {
        return null
    }
    const parameters = edge.curveMatchesEdgeOrientation === false ? amplification.parameters.toReversed() : amplification.parameters
    const scale = Number(settings.lengthUnitScale) || 1
    const workingCurve = WorkingTangentialCurve.buildOrderedCurve(curve, scale)
    const bounds = [Math.min(...parameters), Math.max(...parameters)]
    return parameters.map((parameter, index) => {
        let position = index === 0 ? edge.start : index === parameters.length - 1 ? edge.end : null
        if (!position) {
            const point = BsplineCurve.evaluateAdaptorPoint(workingCurve, parameter, bounds)
            position = WorkingPoint.retain(
                point.map((value) => value / scale),
                point,
                scale
            )
        }
        return { parameter, position }
    })
}

const replacementsByOwners = new WeakMap()

/**
 * Returns physical children installed by another face's missing-seam repair.
 * The split replaces the original edge with a wire in the topology
 * replacement map. Applying the map to the shell updates every owner,
 * including planar faces processed before the periodic support was repaired.
 * @param {object} edge Original shared edge occurrence.
 * @param {object} settings Shared owner map and current discretization budget.
 * @returns {{edge: object, samples: object[]}[]|null} Increasing 3D curve-range children.
 */
export function resolveBsplineSharedSeamCuts(edge, settings) {
    const owners = settings.edgeOwnerSamplingInputs
    if (settings.bsplineMissingSeamCompositionActive || !edge?.id || !owners) {
        return null
    }
    const candidates = (owners.get(edge.id) ?? []).filter(
        (owner) => owner.surface?.type === 'bspline_surface' && owner.faceBoundCount === 2
    )
    for (const owner of candidates) {
        const parts = listBsplineParts(owner, edge, settings)
        if (parts) {
            return parts
        }
    }
    return null
}

/**
 * Reads the parts into which the seam of one closed spline face divides an edge.
 * @param {object} owner Spline face on the edge.
 * @param {object} edge Whole edge.
 * @param {object} settings Shared owner map and current discretization budget.
 * @param {number[]|null} [range] First and last parameter of the whole edge on its curve. By default, the transferred ones if known.
 * @returns {{edge: object, samples: object[]}[]|null} Parts with their points along the curve, or null when the edge keeps its range.
 */
export function listBsplineParts(owner, edge, settings, range = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')) {
    const children = composeOwnerWires(owner, settings, false).get(edge.id)
    const replacement = children?.length === 1 ? TransferredEdgeRange.resolveEdgeParameterRange(children[0].edge, 'curve') : null
    if (children?.length > 1 || (range && replacement && replacement.some((value, index) => value !== range[index]))) {
        const parts = children.map((child) => placePartOnEdge(child, edge, range))
        const starts = new Map(parts.map((part) => [part, TransferredEdgeRange.resolveEdgeParameterRange(part.edge, 'curve')[0]]))
        return parts.sort((first, second) => starts.get(first) - starts.get(second))
    }
    return null
}

/**
 * Moves a part of a closed curve into the turn of the whole edge, so that the parts can be joined along the curve.
 * @param {{edge: object, samples: object[]}} part Part of an edge with samples along the curve.
 * @param {object} edge Whole edge.
 * @param {number[]|null} range Parameters at its ends, when they are known.
 * @returns {{edge: object, samples: object[]}} The same part when it already lies in this turn.
 */
function placePartOnEdge(part, edge, range) {
    const own = TransferredEdgeRange.resolveEdgeParameterRange(part.edge, 'curve')
    const middle = 0.5 * (own[0] + own[1])
    const turns = range ? PeriodicReplacementRange.measureTurns(AnalyticGeometry.describeCurve(edge.curve), middle, range) : 0
    return turns === 0
        ? part
        : {
              edge: TransferredEdgeRange.limitEdge(
                  part.edge,
                  own.map((parameter) => parameter + turns)
              ),
              samples: part.samples.map((sample) => ({ ...sample, parameter: sample.parameter + turns }))
          }
}

/**
 * Lists the vertices at which the parts of a circle on the border of a closed spline surface start.
 * @param {object} owner Spline face on the circle.
 * @param {number} edgeId Shared edge.
 * @param {object} settings Shared owner map and transfer precision.
 * @returns {{parameter: number, position: number[]}[]} Circle parameter and position of each start. The parameters can lie in another turn
 *     than those of the edge.
 */
export function listBsplinePartStarts(owner, edgeId, settings) {
    if (settings.bsplineMissingSeamCompositionActive || !edgeId || !(owner.faceBoundCount >= 2)) {
        return []
    }
    const children = composeOwnerWires(owner, settings, true).get(edgeId) ?? []
    return children.map(({ samples: [{ parameter, position }] }) => ({ parameter, position }))
}

/**
 * Closes the open wires of a spline face with its seam, once for all edges.
 * @param {object} owner Spline face on an edge.
 * @param {object} settings Shared owner map and current discretization budget.
 * @param {boolean} projectionOnly Whether only the ends of the parts are needed. They do not depend on the discretization.
 * @returns {Map<number, {edge: object, samples: object[]}[]>} Parts of each edge, with samples in the direction of its curve. The map is
 *     empty when the face needs no seam.
 */
function composeOwnerWires(owner, settings, projectionOnly) {
    const owners = settings.edgeOwnerSamplingInputs
    let cache = replacementsByOwners.get(owners)
    if (!cache) {
        cache = new Map()
        replacementsByOwners.set(owners, cache)
    }
    const key = JSON.stringify([
        owner.faceId,
        projectionOnly || settings.linearDeflection,
        projectionOnly || settings.angularDeflection,
        settings.lengthUnitScale,
        settings.modelPrecision,
        settings.workingBaseRepairPrecision
    ])
    if (!cache.has(key)) {
        // Cache the whole repair, rather than a single requested edge: both
        // rails share the same seam selection and physical cut vertices.
        const face = {
            id: owner.faceId,
            sameSense: owner.faceSameSense,
            ...(Object.hasOwn(owner, 'representationPrecision') ? { representationPrecision: owner.representationPrecision } : {}),
            bounds: owner.faceBoundEdges.map((edges, index) => ({ edges, sameSense: owner.faceBoundSameSenses[index] }))
        }
        // The seam connects the two borders of the band to the first wire. Holes beside the seam keep their edges.
        // An edge that another face divides gets its points from both faces. Asking for them here would never end when two closed faces
        // divide different arcs of a common ring, because each of them would wait for the other.
        const [band] = BsplineSeamComposition.compose(face, owner.surface, settings, { projectionOnly, ownCutsOnly: true }) ?? []
        const replacements = new Map()
        for (const [index, child] of (band?.edges ?? []).entries()) {
            // The seam has no number. The parts of an edge that a pole of a sphere divides have a negative one.
            if (!child.id) {
                continue
            }
            const samples = band.healedEdgeSampleChains[index].samples.slice().sort((a, b) => a.parameter - b.parameter)
            const children = replacements.get(child.id) ?? []
            children.push({ edge: child, samples })
            replacements.set(child.id, children)
        }
        cache.set(key, replacements)
    }
    return cache.get(key)
}

/**
 * Chooses missing seam repair's nearest common endpoint, then its nearest endpoint fallback.
 * @param {unknown[]} rails Rails used by the operation.
 * @param {number} axis Axis used by the operation.
 * @param {unknown} first First operand in the calculation.
 * @param {number} period Period in the current parameter space.
 * @returns {unknown} Value produced by the current B-spline seam anchor.
 */
export function selectBsplineSeamAnchor(rails, axis, first, period) {
    let selected = first
    let found = 0
    const traversals = rails.map((rail) => {
        const parts = rail.reversed ? rail.parts.toReversed() : rail.parts
        return parts.map((part) => ({
            start: (rail.reversed ? part.samples.at(-1) : part.samples[0]).uv[axis],
            end: (rail.reversed ? part.samples[0] : part.samples.at(-1)).uv[axis]
        }))
    })
    for (let index = 0; index < traversals.length; index += 1) {
        for (const edge of traversals[index]) {
            const value = edge.end
            const candidate = value + adjustByPeriod(value, first, period)
            if (found === 2 && Math.abs(candidate) > Math.abs(selected)) {
                if (index === 0) {
                    continue
                }
                break
            }
            if (!found || (found === 1 && Math.abs(candidate) < Math.abs(selected))) {
                selected = candidate
                found = 1
            }
            if (index === 0) {
                for (const otherEdge of traversals[1]) {
                    const other = otherEdge.start
                    const adjusted = other + adjustByPeriod(other, candidate, period)
                    if (Math.abs(adjusted - candidate) < 1e-9 && (found !== 2 || Math.abs(candidate) < Math.abs(selected))) {
                        selected = candidate
                        found = 2
                    }
                }
            }
        }
    }
    if (selected < first || selected > first + period) {
        selected += adjustByPeriod(selected, first + 0.5 * period, period)
    }
    return selected
}

/**
 * Returns nearest periodic offset's integer translation.
 * @param {number} value Input value to evaluate or validate.
 * @param {number} target Target used by the operation.
 * @param {number} period Period in the current parameter space.
 * @returns {number} Value.
 */
function adjustByPeriod(value, target, period) {
    const difference = value - target
    if (Math.abs(difference) <= 0.5 * period) {
        return 0
    }
    return (difference > 0 ? -period : period) * Math.trunc(Math.abs(difference) / period + 0.5)
}

/**
 * Checks whether the cut can reuse a vertex without splitting the wire.
 * A monotone rail has no earlier interior cuts, so the two physical endpoints
 * bracket the candidate. Keep the original edge only when the UV resolution,
 * 3D curve deviation and support midpoint all agree.
 * @param {object} rail Source edge and retained physical samples.
 * @param {object} curve Source 3D curve descriptor.
 * @param {object} surface Supporting B-spline in working coordinates.
 * @param {object} evaluation Direct retained pcurve evaluator.
 * @param {number[]} domain Original increasing physical interval.
 * @param {number} root Intersection parameter.
 * @param {number} closedAxis Closed support axis.
 * @param {number} period Composite patch interval length.
 * @param {number} scale Working units per source coordinate.
 * @returns {{position: number[], discardCut: boolean}|null} Reused physical vertex and UV cut decision, or null for a new vertex.
 */
export function resolveBsplineComposedCutEndpoint(rail, curve, surface, evaluation, domain, root, closedAxis, period, scale) {
    if (curve?.type !== 'bspline_curve') {
        return null
    }
    const workingCurve = WorkingTangentialCurve.buildOrderedCurve(curve, scale)
    const cutUv = evaluation.evaluateParameters(root)
    const cutPoint = surfacePoint(surface, cutUv)
    const curvePoint = BsplineCurve.evaluateParametricPosition(workingCurve, root, { clampParameter: false })
    const resolutions = [0, 1].map((axis) => BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, axis, 1))
    for (const endpoint of [1, 0]) {
        const sample = rail.samples.find((entry) => entry.parameter === domain[endpoint])
        if (!sample) {
            continue
        }
        const sourceIndex = rail.edge.curveMatchesEdgeOrientation === false ? 1 - endpoint : endpoint
        const tolerance = Number(rail.edge.vertexTolerances?.[sourceIndex]) * scale
        if (!(tolerance > 0)) {
            continue
        }
        const vertex = WorkingPoint.read(sample.position, scale) ?? sample.position.map((value) => value * scale)
        const endpointUv = evaluation.evaluateParameters(domain[endpoint])
        const endpointPoint = surfacePoint(surface, endpointUv)
        const middleUv = evaluation.evaluateParameters(0.5 * (root + domain[endpoint]))
        const middlePoint = surfacePoint(surface, middleUv)
        if (
            squaredDistance(cutPoint, vertex) > tolerance * tolerance ||
            squaredDistance(curvePoint, vertex) > (tolerance + 2e-7) ** 2 ||
            squaredDistance(middlePoint, endpointPoint) > tolerance * tolerance
        ) {
            continue
        }
        const uvTolerances = resolutions.map((resolution, axis) =>
            Math.max(1e-10, axis === closedAxis ? Math.min(resolution * tolerance, period / 3) : resolution * tolerance)
        )
        const discardCut = [cutUv, middleUv].every((uv) =>
            uv.every((value, axis) => Math.abs(value - endpointUv[axis]) <= uvTolerances[axis])
        )
        // Wire splitting reuses the vertex even when the UV condition still requires
        // a physical child. Face repair subsequently removes small closed children.
        return { position: sample.position, discardCut }
    }
    return null
}

/**
 * Evaluates the composite patch directly on its B-spline support.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {unknown} uv Point in the support surface’s UV parameter space.
 * @returns {number[]} Value.
 */
function surfacePoint(surface, uv) {
    return CachedSurfaceEvaluation.evaluateLocalDerivativeState(surface, uv, { clampUv: false, derivativeOrder: 0 }).point
}

/**
 * Measures squared 3D distance in the solver axis order.
 * @param {number[]} first First sequence in the calculation.
 * @param {number[]} second Second sequence in the calculation.
 * @returns {number} Value.
 */
function squaredDistance(first, second) {
    const x = first[0] - second[0],
        y = first[1] - second[1],
        z = first[2] - second[2]
    return x * x + y * y + z * z
}
