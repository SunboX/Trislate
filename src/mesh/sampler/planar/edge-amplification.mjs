import { MeshSplineOccurrences, WireHealingTolerances } from '../wires/mesh-repair-tolerance-map.mjs'
import { PeriodicOwnerWalk, PeriodicCircleSeam, PeriodicReplacementRange } from '../periodic/seam-edge-sampling.mjs'
import { resolvePeriodicMissingSeamEllipseCuts } from '../periodic/seam-cuts.mjs'
import { BsplineSeamComposition } from '../bspline/missing-seam.mjs'
import { MeshFaceChecker, UncrossedPlanarFace } from '../triangulation/mesh-face-checker.mjs'
import { MeshShapeTolerances } from '../wires/shape-tolerances.mjs'
import { PlanarAnalyticPcurve } from '../../../brep/planar/geometry/pcurves.mjs'
import { SphericalEdgeAmplification } from '../sphere/edge-amplification.mjs'
import { BsplineSurfaceWire } from '../ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/edge-ranges.mjs'
import { AnalyticCurveTessellation } from '../ruled-surfaces/boundaries/analytic-curve-tessellation.mjs'
import { WorkingTangentialCurve } from '../bspline/rails/working-tangential-curve.mjs'
import { DenseExtrusionStrips } from '../extrusion/dense-strips.mjs'
import { StepMeshingScope, resolveTransferredLineDirection } from '../../../brep/transfer/step-meshing-scope.mjs'
import { PcurveRailSampling } from '../bspline/rails/curve-on-surface-sampling.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { EdgeSamplingSettings, resolveEdgeEndpointDeflectionSettings } from '../sampling/edge-settings.mjs'
import { PlanarAmplificationCurves, resolvePlanarModelOuterWire } from './transferred-tolerances.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { transferPolyloopLine } from '../../../brep/curves/line-segments.mjs'
import { resolvePcurvePieces } from '../bspline/wires/tolerances.mjs'
import { hasSmallAmplificationOuterWire, inspectMeshRepairComponent, MeshRepairCheckerWires } from '../wires/mesh-repair-snapshot.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../periodic/wire-domain.mjs'
import { transferParametricEdge } from '../../../brep/transfer/parametric-edge-transfer.mjs'
import { buildRetainedPcurveEvaluation } from '../pcurves/owner-pcurves.mjs'
import { findClosestBsplineParameter } from '../bspline/segment-sampling.mjs'
import { NumericOrder } from '../../../runtime/data-utils.mjs'

/** Refines shared planar edges using amplification rules. */
export class PlanarEdgeAmplification {
    static #retainedParametersByOwnerMap = new WeakMap()
    static #preparingResults = new WeakSet()
    // Owner supports and edge kinds of the checker adapters. `Set.prototype.has` and
    // `Array.prototype.includes` both compare with SameValueZero, for every value type.
    static #CHECKED_SURFACES = new Set(['plane', 'bspline_surface', 'linear_extrusion'])
    static #CHECKED_EDGE_CURVES = new Set(['LINE', 'CIRCLE', 'ELLIPSE', 'B_SPLINE_CURVE_WITH_KNOTS'])
    static #CHECKED_CURVES = new Set(['line', 'circle', 'ellipse', 'bspline_curve'])

    /**
     * Resolves mesh repair amplification from retained owner pcurve intersections.
     * The current adapters supply planar and B-spline wires with line, circle and B-spline trims. Unsupported curve adaptors
     * leave this replay unavailable instead of guessing from normals, radii or edge counts.
     * @param {object} edge Shared source edge.
     * @param {object} settings Owner/occurrence sampling settings.
     * @returns {{parameters: number[], deflection: number}|null} Amplified curve-order parameters, or no amplification.
     */
    static resolveSharedEdgeAmplification(edge, settings) {
        if (settings?.skipEdgeAmplification) {
            return null
        }
        const spherical = SphericalEdgeAmplification.resolveSphericalEdgeAmplification(edge, settings)
        if (spherical) {
            return spherical
        }
        // Mesh repair revisits the actual pcurve owners.
        // This path can affect only edges incident to its supported owner surfaces.
        const ownerMap = settings?.edgeOwnerSamplingInputs
        if (!(ownerMap instanceof Map)) {
            return null
        }
        // Most queries reach an edge whose component was already checked. Test for a supported
        // owner without materializing the filtered list; the component walk below builds it.
        const edgeOwners = ownerMap.get(edge.id) ?? []
        if (!edgeOwners.some(PlanarEdgeAmplification.#isCheckedOwner)) {
            return null
        }
        const context = PlanarEdgeAmplification.#amplificationContext(settings)
        if (!context) {
            return null
        }
        const { owners, linearDeflection, result } = context
        if (!Number.isFinite(linearDeflection) || linearDeflection <= 0) {
            return null
        }
        if (result.has(edge.id)) {
            return result.get(edge.id)
        }
        if (PlanarEdgeAmplification.#preparingResults.has(result)) {
            return null
        }
        const resolvedSamplingSettings = context.resolvedSamplingSettings ?? EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        const initialOwners = edgeOwners.filter(PlanarEdgeAmplification.#isCheckedOwner)
        const component = PlanarEdgeAmplification.#collectAmplificationComponent(initialOwners, owners)
        if (globalThis.process?.env?.TRACE_CAD_MESH_REPAIR_COMPONENT === '1') {
            console.error(
                'CHECKER_COMPONENT',
                JSON.stringify({ edgeId: edge.id, faces: [...component.values()].map((f) => [f.faceId, f.surface.type]) })
            )
        }
        const open = PlanarEdgeAmplification.#collectOpenFaces(component, owners, resolvedSamplingSettings)
        let retained = new Map()
        if (open.size > 0) {
            PlanarEdgeAmplification.#preparingResults.add(result)
            try {
                // The faces without a proof show whether any edge needs an amplification. Its rounds can then reach all faces.
                if (open.size < component.size) {
                    retained = PlanarEdgeAmplification.#inspectComponent(open, owners, resolvedSamplingSettings, true)
                }
                if (open.size === component.size || [...retained.values()].some(Boolean)) {
                    retained = PlanarEdgeAmplification.#inspectComponent(component, owners, resolvedSamplingSettings, false)
                }
            } finally {
                PlanarEdgeAmplification.#preparingResults.delete(result)
            }
        }
        for (const owner of component.values()) {
            const originalBounds = owner.originalBoundEdges ?? owner.faceBoundEdges
            result.set(originalBounds[0], retained.get(originalBounds[0]) === true)
            for (const bound of owner.faceBoundEdges) {
                for (const member of bound) {
                    result.set(member.id, retained.get(member.id) ?? null)
                }
            }
        }
        if (!result.has(edge.id)) {
            result.set(edge.id, null)
        }
        return result.get(edge.id) ?? null
    }

    /**
     * Retains mesh repair's Failure status when five edge refinements cannot repair a face.
     * Face discretization skips that face instead of triangulating a provisional polygon.
     * @param {object} face Source face.
     * @param {object} settings Owner and tolerance context.
     * @returns {boolean} Whether the final checker still finds intersecting wire segments.
     */
    static hasSharedEdgeAmplificationFailure(face, settings) {
        const edge = face.bounds?.flatMap((bound) => bound.edges ?? [])[0]
        if (!edge) {
            return false
        }
        PlanarEdgeAmplification.resolveSharedEdgeAmplification(edge, settings)
        return PlanarEdgeAmplification.#amplificationContext(settings)?.result.get(face.bounds[0].edges) === true
    }

    /**
     * Tests whether an incident face is a supported checker owner.
     * @param {{surface?: {type?: string}}} owner Edge incidence record.
     * @returns {boolean} Whether its support has a mesh repair checker adapter.
     */
    static #isCheckedOwner(owner) {
        return PlanarEdgeAmplification.#CHECKED_SURFACES.has(owner.surface?.type)
    }

    /**
     * Resolves the owner/budget/tolerance-map cache shared by edge amplification and final face status.
     * @param {object} settings Meshing settings for the current face or occurrence with `faceShapeToleranceById`, `edgeOwnerSamplingInputs`.
     * @returns {{owners: Map, resolvedSamplingSettings: object|null, linearDeflection: number, result: Map}|null} Budget-scoped status table, or null without an owner map.
     */
    static #amplificationContext(settings) {
        const owners = settings?.edgeOwnerSamplingInputs
        if (!(owners instanceof Map)) {
            return null
        }
        // Mesh repair pass retains one result per discrete face.
        // Querying an already checked edge needs only its effective budget. Preserve
        // the full settings snapshot for diagnostics, where property reads can be observed.
        const resolvedSamplingSettings = StepMeshingScope.hasUnobservedMeshingInput()
            ? null
            : EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        const budget = resolvedSamplingSettings ?? EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings, true)
        const parameters = resolvedSamplingSettings ?? settings
        const linearDeflection = budget.linearDeflection
        // Curve sampling measures placed derivatives. Even an axis permutation changes the
        // ordered squared-component sums, so an unplaced mesh repair result cannot
        // supply the parameters of a later placed tessellation.
        const key = StepMeshingScope.meshingBudgetKey(
            linearDeflection,
            parameters.angularDeflection,
            budget.minimumCurveLength,
            parameters.lengthUnitScale,
            parameters.workingLinearDeflection,
            parameters.workingDeflectionSource,
            parameters.workingMinimumCurveLength,
            parameters.workingMinimumCurveLengthSource,
            parameters.supportTransform,
            parameters.workingSurfaceTransform
        )
        if (key === null) {
            return { owners, resolvedSamplingSettings, linearDeflection, result: new Map() }
        }
        let budgets = PlanarEdgeAmplification.#retainedParametersByOwnerMap.get(owners)
        if (!budgets) {
            PlanarEdgeAmplification.#retainedParametersByOwnerMap.set(owners, (budgets = new Map()))
        }
        let toleranceContexts = budgets.get(key)
        if (!toleranceContexts) {
            budgets.set(key, (toleranceContexts = new Map()))
        }
        let result = toleranceContexts.get(settings?.faceShapeToleranceById)
        if (!result) {
            toleranceContexts.set(settings?.faceShapeToleranceById, (result = new Map()))
        }
        return { owners, resolvedSamplingSettings, linearDeflection, result }
    }

    /**
     * Collects supported owners affected by retessellating any shared member edge.
     * @param {object} initial Initial used by the operation.
     * @param {Map<unknown, unknown>} owners Owners used by the operation.
     * @returns {Map<unknown, unknown>} Amplification component.
     */
    static #collectAmplificationComponent(initial, owners) {
        const faces = new Map()
        const periodic = new Set()
        const pending = initial.slice()
        for (let index = 0; index < pending.length; index += 1) {
            const face = pending[index]
            const bounds = face.faceBoundEdges ?? [face.boundEdges]
            // Topology repair can split one STEP ADVANCED_FACE into several topological faces.
            // Its source identifier is diagnostic provenance, not face identity.
            // Owner records share each fragment's original bound-edge arrays.
            if (faces.has(bounds[0])) {
                continue
            }
            if (
                bounds.some(
                    (bound) => !bound?.length || bound.some((edge) => !PlanarEdgeAmplification.#CHECKED_EDGE_CURVES.has(edge.curveType))
                )
            ) {
                continue
            }
            faces.set(bounds[0], { ...face, faceBoundEdges: bounds })
            const wires = [bounds]
            for (const reached of wires) {
                for (const edge of reached.flat()) {
                    for (const owner of owners.get(edge.id) ?? []) {
                        if (PlanarEdgeAmplification.#isCheckedOwner(owner)) {
                            if (!faces.has(owner.faceBoundEdges?.[0] ?? owner.boundEdges)) {
                                pending.push(owner)
                            }
                        } else if (
                            ['cylinder', 'cone'].includes(owner.surface?.type) &&
                            owner.faceBoundEdges?.length > 1 &&
                            !periodic.has(owner.faceBoundEdges)
                        ) {
                            periodic.add(owner.faceBoundEdges)
                            wires.push(owner.faceBoundEdges)
                        }
                    }
                }
            }
        }
        return faces
    }

    /**
     * Selects the faces of a component whose curves do not already exclude every crossing.
     * @param {Map<object[], object>} component Connected face records by first wire.
     * @param {Map<number, object[]>} owners Face incidences by edge identity.
     * @param {object} settings Edge budget and working scale.
     * @returns {Map<object[], object>} Faces that need a check of their edge polygons, in component order.
     */
    static #collectOpenFaces(component, owners, settings) {
        const open = new Map()
        for (const [identity, face] of component) {
            if (!UncrossedPlanarFace.isProven(face, owners, settings)) {
                open.set(identity, face)
            }
        }
        return open
    }

    /**
     * Checks and amplifies the edge polygons of connected faces.
     * @param {Map<object[], object>} faces Face records by first wire, which stay unchanged.
     * @param {Map<number, object[]>} owners Face incidences by edge identity.
     * @param {object} settings Edge budget, working scale and tolerance maps.
     * @param {boolean} partial Whether other faces of the component are left out. The check then ends at the first crossings.
     * @returns {Map<number|object[], object|boolean|undefined>} Amplified edges by identity and failure status by first wire.
     */
    static #inspectComponent(faces, owners, settings, partial) {
        const privateInput = StepMeshingScope.capturePrivateStepGeometryInput(faces.values().next().value.surface)
        const readOnly = privateInput && PlanarEdgeAmplification.#readOnlyPlanarIncidences(faces, owners, privateInput, settings)
        if (readOnly) {
            return PlanarEdgeAmplification.#amplifyOrderedComponent(
                faces,
                readOnly,
                { ...settings, edgeOwnerSamplingInputs: readOnly, skipEdgeAmplification: true },
                partial
            )
        }
        return inspectMeshRepairComponent(
            faces,
            owners,
            settings,
            privateInput,
            (copies, incidences, checkerSettings) =>
                PlanarEdgeAmplification.#amplifyOrderedComponent(copies, incidences, checkerSettings, partial),
            true
        )
    }

    /**
     * Mesh repair reads topological shape endpoint identity, wire occurrence orientation and transferred
     * 3D curves. Its planar line and circle polygons have independent point chains. A cylindrical
     * or conical co-owner with a single wire supplies only the edge refinement outer-wire count.
     * Missing seam repair returns when the second wire is absent on these surfaces.
     * The sphere, degenerate torus and B-spline singularity cases require an independent checker.
     * @param {Map} component Face records freshly built for this checker.
     * @param {Map} owners Transferred shape incidences, in occurrence order.
     * @param {object} privateInput Current synchronous serial STEP geometry scope.
     * @param {object} settings Current model's generated meshing budget and tolerance maps.
     * @returns {Map|null} Read-only face and edge incidences, or null when owner preparation needs an independent topology graph.
     */
    static #readOnlyPlanarIncidences(component, owners, privateInput, settings) {
        const related = new Map()
        const firstSurface = component.values().next().value?.surface
        // A diagnostic or foreign tolerance reader can retain and change live geometry.
        // Those checks keep their independent topology and surface evaluators.
        const canBorrowAnalyticOwners =
            firstSurface?.type === 'plane' &&
            StepMeshingScope.getUnobservedGeometryState(firstSurface) &&
            WireHealingTolerances.observeFaceTolerancePublication(owners, settings) &&
            !Object.hasOwn(owners, 'get') &&
            Object.getPrototypeOf(settings) === Object.prototype &&
            !Reflect.ownKeys(settings).some((key) => {
                const field = Object.getOwnPropertyDescriptor(settings, key)
                return !field || !('value' in field) || typeof field.value === 'function'
            })
        for (const face of component.values()) {
            if (face.surface.type !== 'plane' || StepMeshingScope.capturePrivateStepGeometryInput(face.surface) !== privateInput) {
                return null
            }
            for (const bound of face.faceBoundEdges) {
                for (const edge of bound) {
                    const curveType = edge.curveType
                    const circle = curveType === 'CIRCLE'
                    if (circle ? !canBorrowAnalyticOwners : curveType !== 'LINE') {
                        return null
                    }
                    const curve = edge.curveDescriptor ?? AnalyticGeometry.describeCurve(edge.curve)
                    if (circle ? curve?.type !== 'circle' : curve && curve.type !== 'line') {
                        return null
                    }
                    if (related.has(edge.id)) {
                        continue
                    }
                    const incidences = owners.get(edge.id) ?? []
                    for (const owner of incidences) {
                        const type = owner.surface?.type
                        const singleWire =
                            canBorrowAnalyticOwners &&
                            (type === 'cylinder' || type === 'cone') &&
                            owner.faceBoundCount === 1 &&
                            owner.faceBoundEdges?.length === 1
                        if (
                            (type !== 'plane' && !singleWire) ||
                            StepMeshingScope.capturePrivateStepGeometryInput(owner.surface) !== privateInput
                        ) {
                            return null
                        }
                    }
                    related.set(edge.id, incidences)
                }
            }
        }
        return related
    }

    /**
     * Applies the five amplification rounds over the connected owner component.
     * @param {Map<unknown, unknown>} faces Input faces supplying `delete`.
     * @param {Map<unknown, unknown>} owners Owners used by the operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`, `linearDeflection`, `workingLinearDeflection`.
     * @param {boolean} [partial=false] Whether faces of the component are missing. The first round then only marks the edges with a crossing.
     * @returns {Map<unknown, unknown>} Value.
     */
    static #amplifyOrderedComponent(faces, owners, settings, partial = false) {
        // The independent checker retains this original incidence table in settings.
        // Its mutable generated seam/fragment records belong to the local Map below.
        WireHealingTolerances.recognizePrivateCheckerToleranceOwners(owners, settings)
        // A missing face is a plane, and such a component has no independently stored spline wires.
        const splineWires = partial ? null : MeshSplineOccurrences.prepare(faces, owners, settings)
        owners = new Map(owners)
        const curves = new Map()
        const fragments = new Map()
        const retained = new Map()
        const evaluations = new WeakMap()
        for (const [identity, face] of faces) {
            if (face.surface.type === 'linear_extrusion') {
                if (face.faceBoundEdges.length !== 1) {
                    faces.delete(identity)
                    continue
                }
                const prepared = DenseExtrusionStrips.prepareLinearExtrusionCheckerChains(
                    {
                        id: face.faceId,
                        sameSense: face.faceSameSense,
                        bounds: [{ edges: face.faceBoundEdges[0], sameSense: face.faceBoundSameSenses[0] }]
                    },
                    face.surface,
                    settings
                )
                if (!prepared) {
                    faces.delete(identity)
                    continue
                }
                face.checkerWires = [
                    prepared.healed.map(({ edge, samples }) => {
                        const evaluation = buildRetainedPcurveEvaluation(samples[0]?.pcurve)
                        if (evaluation) {
                            evaluations.set(edge, evaluation)
                        }
                        return { edge, evaluation, uvScale: [1, Number(settings.lengthUnitScale) || 1] }
                    })
                ]
                if (face.checkerWires[0].some((chain) => !chain.evaluation)) {
                    faces.delete(identity)
                }
                continue
            }
            if (face.surface.type !== 'bspline_surface') {
                continue
            }
            const composed = BsplineSeamComposition.compose(
                {
                    id: face.faceId,
                    sameSense: face.faceSameSense,
                    bounds: face.faceBoundEdges.map((edges, i) => ({ edges, sameSense: face.faceBoundSameSenses[i] }))
                },
                face.surface,
                settings
            )
            if (composed?.some((wire) => wire.edges.some(PlanarEdgeAmplification.#isDividedEdge))) {
                faces.delete(identity)
                continue
            }
            if (composed) {
                face.originalBoundEdges = face.faceBoundEdges
                face.faceBoundEdges = composed.map((wire) =>
                    wire.edges.map((edge) => {
                        if (!edge.physicalIdentity) {
                            return edge
                        }
                        return { ...edge, id: edge.physicalIdentity }
                    })
                )
                composed.forEach((wire, index) => {
                    wire.edges = face.faceBoundEdges[index]
                })
            }
            // The checker evaluates each retained 2D curve at the parameters of its own fresh 3D curve polygon below.
            // It reads only the healed pcurves and their wire ordering occurrence order.
            face.checkerWires = face.faceBoundEdges.map((edges, boundIndex) => {
                const stored = splineWires?.get(edges)
                const wire = stored
                    ? null
                    : (composed?.[boundIndex] ??
                      BsplineSurfaceWire.sampleWireReplay(
                          { edges, sameSense: face.faceBoundSameSenses[boundIndex] },
                          face.surface,
                          settings,
                          {
                              deferAllocation: true,
                              healedPcurveEndpointsOnly: true,
                              faceSameSense: face.faceSameSense,
                              isOuterWire: boundIndex === 0
                          }
                      ))
                if (!stored && (!wire || wire.edges.length !== edges.length)) {
                    return null
                }
                if (!stored && wire.healedEdgeSampleChains.some((chain) => resolvePcurvePieces(chain.samples).length > 1)) {
                    return null
                }
                return (stored ?? wire.healedEdgeSampleChains).map((chain, index, chains) => {
                    const edge = (stored ? edges : wire.edges)[chain.sourceIndex]
                    const evaluation = buildRetainedPcurveEvaluation(stored ? chain.copyPcurve() : chain.samples[0]?.pcurve)
                    if (evaluation) {
                        evaluations.set(edge, evaluation)
                    }
                    const records = (owners.get(edge.id) ?? []).filter(
                        (owner) => owner.faceBoundEdges?.[0] !== (face.originalBoundEdges ?? face.faceBoundEdges)[0]
                    )
                    records.push({
                        ...face,
                        edge,
                        boundEdges: edges,
                        boundEdgeCount: edges.length,
                        faceBoundEdgeCounts: face.faceBoundEdges.map((bound) => bound.length)
                    })
                    owners.set(edge.id, records)
                    return {
                        edge,
                        evaluation,
                        startsRing: wire?.isRing === true && index === 0,
                        endsRing: wire?.isRing === true && index === chains.length - 1
                    }
                })
            })
            if (face.checkerWires.some((wire) => !wire || wire.some((chain) => !chain.evaluation))) {
                faces.delete(identity)
            }
        }
        settings = { ...settings, retainedPcurveEvaluations: evaluations }
        for (const face of faces.values()) {
            for (const edge of face.faceBoundEdges.flat()) {
                if (curves.has(edge.id)) {
                    continue
                }
                const polyline = transferPolyloopLine(edge, face.surface, Number(settings.lengthUnitScale) || 1)
                let curve = polyline?.sourceCurve ?? edge.curveDescriptor ?? AnalyticGeometry.describeCurve(edge.curve)
                if (!PlanarEdgeAmplification.#CHECKED_CURVES.has(curve?.type)) {
                    return retained
                }
                if (curve.type === 'line') {
                    const scale = Number(settings.lengthUnitScale) || 1
                    curve = {
                        ...curve,
                        workingLine: {
                            origin: polyline?.curve.origin ?? curve.origin.map((value) => value * scale),
                            direction: polyline?.curve.direction ?? resolveTransferredLineDirection(curve, scale),
                            scale
                        }
                    }
                }
                const circularRange =
                    curve?.type === 'circle' ? CircularRailSampling.resolveTransferredEdgeRange(edge, curve, settings) : null
                let retainedRange = circularRange
                    ? [circularRange.startParameter, circularRange.endParameter]
                    : curve.type === 'ellipse'
                      ? (() => {
                            const domain = resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
                            return edge.curveMatchesEdgeOrientation === false ? domain.toReversed() : domain
                        })()
                      : TransferredEdgeRange.resolveEdgeParameterRange(edge)
                if (curve.type === 'line') {
                    const projectedRange =
                        polyline?.range ??
                        (retainedRange
                            ? retainedRange.map((parameter) => parameter * curve.workingLine.scale)
                            : transferParametricEdge(edge, settings, curve).range)
                    // Pcurve construction receives the increasing 3D curve adaptor interval;
                    // edge traversal is applied separately to its endpoint checks.
                    const curveRange = projectedRange[0] <= projectedRange[1] ? projectedRange : projectedRange.toReversed()
                    const pcurve =
                        face.surface.type === 'plane'
                            ? (polyline?.pcurve ??
                              PlanarAnalyticPcurve.buildPlanarAnalyticPcurve(curve, face.surface, settings, {
                                  adaptorBounds: curveRange
                              }))
                            : null
                    if (face.surface.type === 'plane' && !pcurve) {
                        return retained
                    }
                    retainedRange =
                        (polyline?.reversed ?? edge.curveMatchesEdgeOrientation === false) ? curveRange.toReversed() : curveRange
                }
                if (curve.type === 'bspline_curve' && !retainedRange) {
                    const curveRange = transferParametricEdge(edge, settings, curve).range
                    retainedRange =
                        (polyline?.reversed ?? edge.curveMatchesEdgeOrientation === false) ? curveRange.toReversed() : curveRange
                }
                const start = retainedRange?.[0] ?? (curve ? findClosestBsplineParameter(curve, edge.start) : 0)
                const end = retainedRange?.[1] ?? (curve ? findClosestBsplineParameter(curve, edge.end) : 1)
                const deflection = curve
                    ? Math.max(
                          Number(settings.linearDeflection),
                          PlanarAmplificationCurves.pointDistance(edge.start, PlanarAmplificationCurves.evaluateCurvePoint(curve, start)),
                          PlanarAmplificationCurves.pointDistance(edge.end, PlanarAmplificationCurves.evaluateCurvePoint(curve, end))
                      )
                    : Number(settings.linearDeflection)
                const scale = Number(settings.lengthUnitScale) || 1
                // `settings` is this pass's own data record. A line reads its budget fields directly,
                // exactly as from the former `{...settings, linearDeflection: deflection }` copy.
                const edgeSettings =
                    curve.type === 'line'
                        ? null
                        : resolveEdgeEndpointDeflectionSettings(
                              edge,
                              curve,
                              settings,
                              // resolveTransferredEdgeParameterRange already follows edge
                              // orientation; flipping it again changes endpoint deflection.
                              [start, end]
                          )
                const workingDeflection =
                    edgeSettings === null
                        ? settings.workingDeflectionSource === deflection && Number.isFinite(settings.workingLinearDeflection)
                            ? settings.workingLinearDeflection
                            : deflection * scale
                        : edgeSettings.workingDeflectionSource === edgeSettings.linearDeflection &&
                            Number.isFinite(edgeSettings.workingLinearDeflection)
                          ? edgeSettings.workingLinearDeflection
                          : edgeSettings.linearDeflection * scale
                // Mesh repair owns a transferred-unit deflection, including its
                // repeated /3 reductions. Keep that value independently of the
                // source-coordinate view consumed by the planar checker.
                // The circle and line branches below never read these settings, so they skip the copy.
                // `settings` is a plain spread record here; skipping its copy runs no accessor.
                const retainedSettings =
                    curve.type === 'circle' || curve.type === 'line'
                        ? null
                        : {
                              ...settings,
                              linearDeflection: deflection,
                              workingLinearDeflection: workingDeflection,
                              workingDeflectionSource: deflection
                          }
                const parameters =
                    curve?.type === 'circle'
                        ? PlanarAmplificationCurves.circularParameters(curve, Math.min(start, end), Math.max(start, end), {
                              ...settings,
                              linearDeflection: deflection
                          })
                        : curve.type === 'ellipse'
                          ? AnalyticCurveTessellation.resolveEllipseTangentialDeflectionParameters(
                                curve,
                                Math.min(start, end),
                                Math.max(start, end),
                                retainedSettings
                            )
                          : curve.type === 'line'
                            ? TangentialDeflection.buildLinearParameterRange(
                                  Math.min(start, end),
                                  Math.max(start, end),
                                  start,
                                  end,
                                  2
                              ).sort((a, b) => a - b)
                            : curve
                              ? TangentialDeflection.resolveBsplineParameters(
                                    curve,
                                    Math.min(start, end),
                                    Math.max(start, end),
                                    retainedSettings
                                )
                              : [0, 1]
                curves.set(edge.id, {
                    edge,
                    curve,
                    start: Math.min(start, end),
                    end: Math.max(start, end),
                    parameters,
                    deflection,
                    workingDeflection
                })
            }
        }
        // Shell assembly replaces each seam-crossed edge with separate edge intervals.
        // The checker has finished building its retained evaluations. All cuts in this pass
        // see the same incidence table and tolerances, before amplification modifies the fragments.
        const cutOptions = { preparedOwners: PeriodicOwnerWalk.begin(faces.values().next().value?.surface, settings, evaluations) }
        for (const entry of curves.values()) {
            if (!['circle', 'ellipse'].includes(entry.curve?.type)) {
                continue
            }
            const cut =
                entry.curve.type === 'circle'
                    ? PeriodicCircleSeam.resolveMissingSeamCuts(entry.edge, entry.curve, settings, cutOptions)
                    : resolvePeriodicMissingSeamEllipseCuts(entry.edge, entry.curve, settings)
            if (!cut?.cuts?.length) {
                continue
            }
            const first = cut.first ?? cut.domain[0],
                last = cut.last ?? cut.domain[1]
            const values = entry.curve.type === 'circle' ? cut.cuts : cut.cuts.map((value) => value.parameter)
            const limits = [first, ...NumericOrder.ascending(values), last]
            entry.parts = limits.slice(0, -1).map((start, index) => {
                const key = Symbol('physical edge interval')
                const end = limits[index + 1]
                const [computedStart, computedEnd] = PeriodicReplacementRange.copyRange(first, last, start, end, Math.PI * 2)
                const part = { ...entry, key, parent: entry, start, end, computedStart, computedEnd, parts: undefined }
                if (entry.curve.type === 'circle') {
                    PlanarAmplificationCurves.samplePhysicalCircle(part, settings)
                } else {
                    PlanarAmplificationCurves.samplePhysicalEllipse(part, settings)
                }
                fragments.set(key, part)
                return part
            })
            entry.parameters = entry.parts.flatMap((part, index) => (index ? part.parameters.slice(1) : part.parameters))
        }
        // Tessellate a fresh 3D curve polygon before visiting its retained owner pcurves.
        // Prepared wire samples can belong to an earlier mesh/amplification context.
        for (const entry of curves.values()) {
            const firstOwner = (owners.get(entry.edge.id) ?? []).find((owner) => evaluations.has(owner.edge))
            if (!firstOwner) {
                continue
            }
            const ownerSettings = {
                ...settings,
                linearDeflection: entry.deflection,
                workingLinearDeflection: entry.workingDeflection,
                workingDeflectionSource: entry.deflection
            }
            const initialNodeCount = entry.parameters.length
            entry.parameters = PcurveRailSampling.resolveOwnerSplitParameters(
                entry.edge,
                entry.curve,
                firstOwner.surface,
                ownerSettings,
                entry.parameters,
                evaluations.get(firstOwner.edge),
                initialNodeCount
            )
        }
        const outerWires = new Map([...faces.values()].map((face) => [face, resolvePlanarModelOuterWire(face, curves, settings)]))
        const smallOuterWires = new Map()
        const coincidenceTolerance = 1e-7 / Math.max(Number(settings.lengthUnitScale) || 1, 1e-12)
        // The mesher checks once before amplification and again after each of its five
        // refinements. The final check publishes Failure, not another refinement.
        let facesToCheck = faces.values()
        for (let iteration = 0; iteration <= 5; iteration += 1) {
            const intersecting = new Set()
            for (const face of facesToCheck) {
                const wires = face.faceBoundEdges.map((bound, boundIndex) =>
                    MeshRepairCheckerWires.build(face, bound, boundIndex, curves, settings)
                )
                const outerIndex = outerWires.get(face)
                if (outerIndex > 0) {
                    wires.unshift(...wires.splice(outerIndex, 1))
                }
                if (iteration === 0) {
                    smallOuterWires.set((face.originalBoundEdges ?? face.faceBoundEdges)[0], wires[0].length <= 2)
                }
                const scale = Number(settings.lengthUnitScale) || 1
                const wireAverage =
                    face.faceBoundEdges.reduce((sum, bound) => {
                        const entries = bound.flatMap((edge) => curves.get(edge.id).parts ?? [curves.get(edge.id)])
                        return sum + entries.reduce((total, entry) => total + entry.workingDeflection, 0) / entries.length
                    }, 0) / face.faceBoundEdges.length
                const sourceThreshold = MeshShapeTolerances.resolveFaceDeflection({ id: face.faceId }, settings)
                const workingThreshold =
                    sourceThreshold === settings.linearDeflection &&
                    settings.workingDeflectionSource === settings.linearDeflection &&
                    Number.isFinite(settings.workingLinearDeflection)
                        ? settings.workingLinearDeflection
                        : sourceThreshold * scale
                const workingFaceDeflection = Math.max(wireAverage, workingThreshold)
                const faceDeflection = workingFaceDeflection / scale
                // The wire intersection test consumes transferred pcurves. Its fixed parametric
                // tolerance is applied in working UV units, even for planar supports.
                const faceIntersections = MeshFaceChecker.collectIntersectingEdges(wires, workingFaceDeflection)
                if (globalThis.process?.env?.TRACE_CAD_PLANAR_AMPLIFICATION_FACE_ID === String(face.faceId)) {
                    console.error(
                        'TRACE_PLANAR_AMPLIFICATION',
                        JSON.stringify({
                            faceId: face.faceId,
                            iteration,
                            faceDeflection,
                            edges: face.faceBoundEdges.flat().map((edge) => ({
                                id: edge.id,
                                deflection: curves.get(edge.id).deflection,
                                parameters: curves.get(edge.id).parameters
                            })),
                            wires,
                            intersecting: [...faceIntersections]
                        })
                    )
                }
                for (const id of faceIntersections) {
                    intersecting.add(id)
                }
                // Mesh repair also refines a single two-edge wire when both polygons contain only endpoints.
                if (wires.length === 1 && wires[0].length === 2 && wires[0].every((chain) => chain.points.length === 2)) {
                    for (const chain of wires[0]) {
                        intersecting.add(chain.edgeId)
                        faceIntersections.add(chain.edgeId)
                    }
                }
                if (iteration === 5) {
                    retained.set((face.originalBoundEdges ?? face.faceBoundEdges)[0], faceIntersections.size > 0)
                }
            }
            if (intersecting.size === 0 || iteration === 5) {
                break
            }
            if (partial) {
                for (const id of intersecting) {
                    retained.set(id, true)
                }
                return retained
            }
            // Edge refinement rechecks only faces owning a pcurve
            // of a changed physical edge. Identify the occurrences in the current
            // discrete model, after replacement edges and face fragments were built.
            facesToCheck = [...faces.values()].filter((face) => PlanarEdgeAmplification.#hasIntersectingPcurve(face, curves, intersecting))
            for (const id of intersecting) {
                const entry = fragments.get(id) ?? curves.get(id)
                const hasSmallOuterWire = (owners.get(entry.edge.id) ?? []).some((owner) =>
                    hasSmallAmplificationOuterWire(owner, smallOuterWires, settings)
                )
                const minimumCount = entry.parameters.length + Number(hasSmallOuterWire)
                entry.workingDeflection = Math.max(entry.workingDeflection / 3, 1e-7)
                entry.deflection = entry.workingDeflection / (Number(settings.lengthUnitScale) || 1)
                if (entry.curve?.type === 'circle') {
                    const circularSettings = {
                        ...settings,
                        linearDeflection: entry.deflection,
                        workingLinearDeflection: entry.workingDeflection,
                        workingDeflectionSource: entry.deflection,
                        minimumCurveLength: coincidenceTolerance,
                        workingMinimumCurveLength: 1e-7,
                        workingMinimumCurveLengthSource: coincidenceTolerance
                    }
                    if (entry.parent) {
                        PlanarAmplificationCurves.samplePhysicalCircle(entry, circularSettings, minimumCount)
                    } else {
                        entry.parameters = PlanarAmplificationCurves.circularParameters(
                            entry.curve,
                            entry.start,
                            entry.end,
                            circularSettings,
                            minimumCount
                        )
                    }
                } else if (entry.curve?.type === 'ellipse') {
                    const ellipseSettings = {
                        ...settings,
                        linearDeflection: entry.deflection,
                        minimumCurveLength: coincidenceTolerance,
                        workingMinimumCurveLength: 1e-7,
                        workingMinimumCurveLengthSource: coincidenceTolerance,
                        workingLinearDeflection: entry.workingDeflection,
                        workingDeflectionSource: entry.deflection
                    }
                    if (entry.parent) {
                        PlanarAmplificationCurves.samplePhysicalEllipse(entry, ellipseSettings, minimumCount)
                    } else {
                        entry.parameters = TangentialDeflection.resolveBsplineParameters(
                            entry.curve,
                            entry.start,
                            entry.end,
                            ellipseSettings,
                            {
                                evaluation: WorkingTangentialCurve.buildEllipseEvaluation(entry.curve, settings),
                                minimumPointCount: minimumCount
                            }
                        )
                    }
                } else if (entry.curve?.type === 'line') {
                    // Mesh repair retessellates lines as well. Linear sampling uses
                    // span / minimum point count, retaining both endpoints after its inner walk.
                    entry.parameters = TangentialDeflection.buildLinearParameterRange(
                        entry.start,
                        entry.end,
                        entry.start,
                        entry.end,
                        minimumCount
                    )
                } else if (entry.curve) {
                    entry.parameters = TangentialDeflection.resolveBsplineParameters(
                        entry.curve,
                        entry.start,
                        entry.end,
                        {
                            ...settings,
                            linearDeflection: entry.deflection,
                            minimumCurveLength: coincidenceTolerance,
                            workingMinimumCurveLength: 1e-7,
                            workingMinimumCurveLengthSource: coincidenceTolerance,
                            workingLinearDeflection: entry.workingDeflection,
                            workingDeflectionSource: entry.deflection
                        },
                        { minimumPointCount: minimumCount }
                    )
                }
                {
                    const firstOwner = (owners.get(entry.edge.id) ?? []).find((owner) => evaluations.has(owner.edge))
                    if (firstOwner) {
                        const splitSettings = {
                            ...settings,
                            linearDeflection: entry.deflection,
                            workingLinearDeflection: entry.workingDeflection,
                            workingDeflectionSource: entry.deflection,
                            minimumCurveLength: coincidenceTolerance,
                            workingMinimumCurveLength: 1e-7,
                            workingMinimumCurveLengthSource: coincidenceTolerance,
                            occurrenceLinearDeflection: undefined,
                            shapeLinearDeflection: undefined
                        }
                        const initialNodeCount = entry.parameters.length
                        entry.parameters = PcurveRailSampling.resolveOwnerSplitParameters(
                            entry.edge,
                            entry.curve,
                            firstOwner.surface,
                            splitSettings,
                            entry.parameters,
                            evaluations.get(firstOwner.edge),
                            initialNodeCount
                        )
                    }
                }
                entry.amplified = true
                retained.set(id, {
                    parameters: entry.parameters.slice(),
                    deflection: entry.deflection,
                    workingLinearDeflection: entry.workingDeflection,
                    ...(entry.curve?.type === 'line'
                        ? {
                              positions: entry.parameters.map((parameter) =>
                                  PlanarAmplificationCurves.evaluateCurvePoint(entry.curve, parameter, true)
                              )
                          }
                        : {})
                })
            }
        }
        for (const [id, entry] of curves) {
            if (!entry.parts?.some((part) => part.amplified)) {
                continue
            }
            retained.set(id, {
                parameters: entry.parts.flatMap((part, index) => (index ? part.parameters.slice(1) : part.parameters)),
                parts: entry.parts.map((part) => ({
                    start: part.start,
                    end: part.end,
                    parameters: part.parameters.slice(),
                    curveParameterValues: part.curveParameterValues?.slice(),
                    deflection: part.deflection
                })),
                deflection: Math.min(...entry.parts.map((part) => part.deflection)),
                workingLinearDeflection: Math.min(...entry.parts.map((part) => part.workingDeflection))
            })
        }
        return retained
    }

    /**
     * Tests for one piece of an edge that the seam of a spline surface divides. The checker keeps one curve interval per shared edge.
     * With the interval of one piece, it would find crossings that do not exist and replace the whole edge by that piece. The face
     * stays unchecked.
     * @param {{physicalEdgeIdentity?: number|object}} edge Edge occurrence of a composed wire.
     * @returns {boolean} Whether the occurrence covers only a part of its edge.
     */
    static #isDividedEdge(edge) {
        return typeof edge.physicalEdgeIdentity === 'object'
    }

    /**
     * Checks pcurve incidences on the actual healed face, including physical replacement intervals.
     * @param {object} face Transferred face or face occurrence being processed with `checkerWires`, `faceBoundEdges`.
     * @param {Map<unknown, unknown>} curves Curves used by the operation.
     * @param {Set<unknown>} intersecting Intersecting used by the operation.
     * @returns {boolean} Whether the input meets the intersecting pcurve condition.
     */
    static #hasIntersectingPcurve(face, curves, intersecting) {
        /**
         * Checks for edge.
         * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `id`.
         * @returns {boolean} Whether the input meets the edge condition.
         */
        const hasEdge = (edge) => {
            const parts = curves.get(edge.id).parts
            return parts ? parts.some((part) => intersecting.has(part.key)) : intersecting.has(edge.id)
        }
        return face.checkerWires
            ? face.checkerWires.some((wire) => wire.some((chain) => hasEdge(chain.edge)))
            : face.faceBoundEdges.some((bound) => bound.some(hasEdge))
    }
}
