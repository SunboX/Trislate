import { CylinderWirePcurveContext } from '../cylinder/wire-pcurve-context.mjs'
import { SphericalPoleSeam } from './patches/boundaries/periodic-seams.mjs'
import { SphericalWirePcurves, buildMixedSphericalTrimBoundary, buildPeriodicSphericalWire } from './patches/wire-pcurves.mjs'
import { StoredPcurveOwner } from '../bspline/rails/rail-pcurves.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { CylinderSplineCuts } from '../cylinder/periodic-spline-cuts.mjs'
import { AnalyticPcurveProjection } from '../pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { measureSharedParameterPcurveTolerance } from '../pcurves/shared-parameters.mjs'
import { describeProjectionLine } from '../sampling/projected-line-samples.mjs'
import { resolveFaceRepairSettings, MeshShapeTolerances } from '../wires/shape-tolerances.mjs'
import { NumericOrder, LongLists } from '../../../runtime/data-utils.mjs'
import { MeshFaceChecker } from '../triangulation/mesh-face-checker.mjs'
import { EdgeSamplingSettings, resolveEdgeEndpointDeflectionSettings } from '../sampling/edge-settings.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { PcurveRailSampling } from '../bspline/rails/curve-on-surface-sampling.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { hasSmallAmplificationOuterWire } from '../wires/mesh-repair-snapshot.mjs'
import { EdgeSampleChainUtils } from '../sampling/edge-sample-parameters.mjs'
import { StepMeshingScope } from '../../../brep/transfer/step-meshing-scope.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { SphericalCircleProjection } from './patches/boundaries/circle-transfer.mjs'

const analyticTolerances = new WeakMap()
/**
 * Pcurves of the spherical faces by the scale and the precisions of their transfer.
 * @type {WeakMap<object, Map<string, SphericalOwner|null>>}
 */
const sphericalOwners = new WeakMap()

/** Holds the pcurves of all edges of one spherical face for the measurements of its single edges. */
class SphericalOwner {
    /** @type {Map<object, object[]>} Entries of the transfer context for every edge occurrence. */
    #entries
    #workingSurface
    /** @type {number|null} U of the seam that a missing seam repair adds, or null when no single wire runs around the axis. */
    #seam

    /**
     * Prepares a face.
     * @param {object} face Transferred face and wires.
     * @param {{entries: object[], workingSurface: object}} context Pcurves of all its edges in working units.
     */
    constructor(face, { entries, workingSurface }) {
        this.#workingSurface = workingSurface
        this.#entries = LongLists.group(entries, (entry) => entry.edge)
        const bounds = new Map(face.bounds.flatMap((bound) => (bound.edges ?? []).map((edge) => [edge, bound])))
        const openWires = [...LongLists.group(entries, (entry) => bounds.get(entry.edge)).values()].filter((wire) => {
            const winding = wire.reduce((sum, entry) => sum + entry.samples.at(-1).uv[0] - entry.samples[0].uv[0], 0)
            return Math.abs(Math.abs(winding) - 2 * Math.PI) < 0.2 * Math.PI
        })
        this.#seam = openWires.length === 1 ? SphericalPoleSeam.resolvePoleSeamAnchor(openWires[0].at(-1).samples.at(-1).uv[0]) : null
    }

    /**
     * Measures how far the stored pcurves of an edge deviate from its curve. The seam divides them first.
     * @param {object} edge Edge occurrence of the face.
     * @returns {number|null} Largest deviation in working units, or null for an unknown edge or a curve that cannot be measured.
     */
    measure(edge) {
        let tolerance = null
        for (const entry of this.#entries.get(edge) ?? []) {
            const cuts =
                this.#seam === null ? [] : CylinderSplineCuts.resolvePeriodicPcurveCutParameters(entry.pcurve, entry.domain, this.#seam)
            const parameters = [entry.domain[0], ...NumericOrder.ascending(cuts), entry.domain[1]]
            for (let index = 1; index < parameters.length; index += 1) {
                const measured = measureSharedParameterPcurveTolerance(entry.workingCurve, this.#workingSurface, entry.pcurve, {
                    domain: [parameters[index - 1], parameters[index]]
                })
                if (measured === null) {
                    return null
                }
                tolerance = Math.max(tolerance ?? 0, measured)
            }
        }
        return tolerance
    }
}

/**
 * Measures stored spherical pcurves over each retained circular or shell assembly interval.
 * Edge validation's 23 weighted samples depend on the retained interval: an accurate
 * full-period interpolation can have a much larger deviation on a shortened edge.
 * @param {object} edge Circular or B-spline topological occurrence.
 * @param {object} surface Spherical support in source coordinates.
 * @param {object} options Working-unit and owning face context.
 * @returns {number|null} Tolerance in source units, or an unsupported context.
 */
export function resolveSphericalOwnerTolerance(edge, surface, options) {
    const face = options.owningFace
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    if (!face) {
        return null
    }
    if (curve?.type === 'line' || curve?.type === 'circle') {
        return resolveSphericalAnalyticOwnerTolerance(edge, surface, options)
    }
    if (curve?.type !== 'bspline_curve') {
        return null
    }
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const key = `${scale}|${options.modelPrecision}|${options.repairPrecision}`
    let cache = sphericalOwners.get(face)
    if (!cache) {
        cache = new Map()
        sphericalOwners.set(face, cache)
    }
    if (!cache.has(key)) {
        const context = CylinderWirePcurveContext.buildContext(face, surface, options)
        cache.set(key, context && new SphericalOwner(face, context))
    }
    const tolerance = cache.get(key)?.measure(edge) ?? null
    return tolerance === null ? null : tolerance / scale
}

/**
 * Retains one face's validated analytic edge tolerances for each working scale and projection precision.
 * @param {object} edge Oriented line or circle occurrence.
 * @param {object} surface Spherical support in document coordinates.
 * @param {object} options Transfer and owning face settings.
 * @returns {number|null} Stored same-parameter deviation in document units.
 */
function resolveSphericalAnalyticOwnerTolerance(edge, surface, options) {
    const face = options.owningFace
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const settings = resolveFaceRepairSettings(face, { ...options, lengthUnitScale: scale })
    const key = `${scale}|${settings.modelPrecision}|${settings.repairPrecision}`
    let cache = analyticTolerances.get(face)
    if (!cache) {
        analyticTolerances.set(face, (cache = new Map()))
    }
    if (!cache.has(key)) {
        cache.set(key, measureSphericalAnalyticWireTolerances(face, surface, settings, scale))
    }
    const tolerances = cache.get(key)
    if (tolerances.has(edge)) {
        return tolerances.get(edge)
    }
    for (const [member, tolerance] of tolerances) {
        if (StoredPcurveOwner.orientedEdgeOccurrencesMatch(member, edge)) {
            return tolerance
        }
    }
    return null
}

/**
 * Validates the retained pcurves after the forward wire has passed through its shared edge repair projector.
 * line fitting can select a different chord or interpolant when the preceding curve's endpoints are available.
 * @param {object} face Transferred face and wires.
 * @param {object} surface Spherical support in document units.
 * @param {object} settings Face-local projection settings.
 * @param {number} scale Working units per document unit.
 * @returns {Map<object,number>} Maximum deviations of supported analytic occurrences.
 */
function measureSphericalAnalyticWireTolerances(face, surface, settings, scale) {
    const tolerances = new Map()
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    const projection = { ...settings, sphericalProjectionContext: { endpoints: [], evaluators: new WeakMap() } }
    for (const bound of face.bounds) {
        const chains = SphericalWirePcurves.buildWirePcurves(face, bound, surface, projection)
        if (!chains) {
            continue
        }
        for (const [index, chain] of chains.entries()) {
            const member = bound.edges[index]
            const curve = AnalyticGeometry.describeCurve(member.curve)
            if (curve.type !== 'line' && curve.type !== 'circle') {
                continue
            }
            const isLine = curve.type === 'line'
            const workingCurve = isLine ? describeProjectionLine(member, settings).curve : AnalyticPcurveProjection.buildWorkingAnalyticCurve(curve, scale)
            const evaluateUv = chain[0].projectedUvEvaluator
            const first = Math.min(chain[0].parameter, chain.at(-1).parameter)
            const last = Math.max(chain[0].parameter, chain.at(-1).parameter)
            const parameterScale = isLine ? scale : 1
            const tolerance = measureSharedParameterPcurveTolerance(workingCurve, workingSurface, evaluateUv.surfacePcurve, {
                domain: [first * parameterScale, last * parameterScale],
                evaluateUv: isLine ? (parameter) => evaluateUv(parameter / scale) : evaluateUv
            })
            if (tolerance !== null) {
                tolerances.set(member, tolerance / scale)
            }
        }
    }
    return tolerances
}

/** Refines spherical edge samples and tracks unresolved intersection checks. */
export class SphericalEdgeAmplification {
    static #contexts = new WeakMap()

    /**
     * Retains mesh repair's shared edge polygons after spherical pcurve intersection repair.
     * Mesh boundary repair amplifies intersecting edges five times, dividing their
     * working deflection by three and retaining the preceding polygon's node count
     * as the next tessellator minimum. All owners consume the resulting parameters.
     * @param {object} edge Shared topological edge.
     * @param {object} settings Owner and occurrence settings.
     * @returns {object|null} Amplified curve-order parameters and deflection.
     */
    static resolveSphericalEdgeAmplification(edge, settings) {
        if (settings?.skipEdgeAmplification) {
            return null
        }
        // Mesh repair revisits the actual pcurve owners.
        // This path can affect only edges incident to its supported owner surfaces.
        const owners = settings?.edgeOwnerSamplingInputs
        if (!(owners instanceof Map) || !(owners.get(edge.id) ?? []).some((owner) => owner.surface?.type === 'sphere')) {
            return null
        }
        const context = SphericalEdgeAmplification.#resolveContext(settings)
        if (!context) {
            return null
        }
        if (!context.results.has(edge.id)) {
            SphericalEdgeAmplification.#prepareComponent(edge, context)
        }
        return context.results.get(edge.id) ?? null
    }

    /**
     * Returns the Failure status retained after the last spherical intersection check.
     * @param {object} face Transferred face or face occurrence being processed with `bounds`.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @returns {boolean} Whether the input meets the spherical amplification failure condition.
     */
    static hasSphericalAmplificationFailure(face, settings) {
        const edge = face.bounds?.[0]?.edges?.[0]
        if (!edge) {
            return false
        }
        SphericalEdgeAmplification.resolveSphericalEdgeAmplification(edge, settings)
        return SphericalEdgeAmplification.#resolveContext(settings)?.failures.get(face.bounds[0].edges) === true
    }

    /**
     * Scopes retained polygons to the same owner identities, tolerances and generated meshing budget.
     * @param {object} settings Meshing settings for the current face or occurrence with `faceShapeToleranceById`, `edgeOwnerSamplingInputs`.
     * @returns {object|null} Context, or null when unavailable.
     */
    static #resolveContext(settings) {
        const owners = settings?.edgeOwnerSamplingInputs
        if (!(owners instanceof Map)) {
            return null
        }
        const edgeGateSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        // Curve sampling reduces placed derivative components in a fixed order. A cached
        // unplaced polygon cannot supply the parameters of a located edge.
        const key = StepMeshingScope.meshingBudgetKey(
            edgeGateSettings.linearDeflection,
            edgeGateSettings.angularDeflection,
            edgeGateSettings.minimumCurveLength,
            edgeGateSettings.lengthUnitScale,
            edgeGateSettings.supportTransform,
            edgeGateSettings.workingSurfaceTransform
        )
        if (key === null) {
            return SphericalEdgeAmplification.#createContext(owners, edgeGateSettings)
        }
        let budgets = SphericalEdgeAmplification.#contexts.get(owners)
        if (!budgets) {
            SphericalEdgeAmplification.#contexts.set(owners, (budgets = new Map()))
        }
        let tolerances = budgets.get(key)
        if (!tolerances) {
            budgets.set(key, (tolerances = new Map()))
        }
        let context = tolerances.get(settings.faceShapeToleranceById)
        if (!context) {
            context = SphericalEdgeAmplification.#createContext(owners, edgeGateSettings)
            tolerances.set(settings.faceShapeToleranceById, context)
        }
        return context
    }

    /**
     * Opens the status tables of one budget.
     * @param {Map<number, object[]>} owners Edge incidences of the shape.
     * @param {object} settings Edge budget, tolerances and placement.
     * @returns {{owners: Map<number, object[]>, settings: object, results: Map<number, object|null>, failures: Map<object[], boolean>, unchecked: Set<object[]>}}
     * Retained polygons by edge, final status by first wire, and the first wires of faces without a checker.
     */
    static #createContext(owners, settings) {
        return { owners, settings, results: new Map(), failures: new Map(), unchecked: new Set() }
    }

    /**
     * Builds the connected spherical owner component without recursively applying amplification.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `id`.
     * @param {object} context Context retained across evaluations of this operation with `owners`, `results`, `settings`, `unchecked`.
     * @returns {void}
     */
    static #prepareComponent(edge, context) {
        const pending = (context.owners.get(edge.id) ?? []).filter((owner) => owner.surface?.type === 'sphere')
        const faces = new Map()
        for (let index = 0; index < pending.length; index += 1) {
            const owner = pending[index]
            const bounds = owner.faceBoundEdges
            if (!bounds?.length || faces.has(bounds[0]) || context.unchecked.has(bounds[0])) {
                continue
            }
            const face = {
                id: owner.faceId,
                sameSense: owner.faceSameSense,
                bounds: bounds.map((edges, bound) => ({ edges, sameSense: owner.faceBoundSameSenses[bound] })),
                ...(Object.hasOwn(owner, 'representationPrecision') ? { representationPrecision: owner.representationPrecision } : {})
            }
            const settings = {
                ...resolveFaceRepairSettings(face, context.settings),
                skipEdgeAmplification: true,
                edgePointOverrides: null
            }
            const boundary = buildMixedSphericalTrimBoundary(face, owner.surface, settings)
            let periodicChains = null
            if (Math.abs(Math.abs(boundary.wireUDelta) - 2 * Math.PI) < 0.2 * Math.PI) {
                const periodic = buildPeriodicSphericalWire(face, owner.surface, settings, boundary.projectedChains)
                periodicChains = periodic.classifierChains ?? null
            }
            const chains = boundary.checkerChains
            if (!chains?.length || chains.some((chain) => typeof chain.evaluateUv !== 'function')) {
                // The wire depends only on this context. A later edge of the same face would
                // project and heal it again and find no checker for it either.
                context.unchecked.add(bounds[0])
                continue
            }
            faces.set(bounds[0], { face, surface: owner.surface, settings, chains, periodicChains })
            for (const member of bounds.flat()) {
                for (const neighbor of context.owners.get(member.id) ?? []) {
                    if (neighbor.surface?.type === 'sphere' && !faces.has(neighbor.faceBoundEdges?.[0])) {
                        pending.push(neighbor)
                    }
                }
            }
        }
        SphericalEdgeAmplification.#amplifyComponent(faces, context)
        if (!context.results.has(edge.id)) {
            context.results.set(edge.id, null)
        }
    }

    /**
     * Applies the initial check and five global shared-edge refinement rounds.
     * @param {Map<unknown, unknown>} faces Faces used by the operation.
     * @param {object} context Context retained across evaluations of this operation with `settings`, `failures`, `owners`.
     * @returns {void}
     */
    static #amplifyComponent(faces, context) {
        const curves = new Map()
        const smallOuterWires = new Map()
        const scale = Number(context.settings.lengthUnitScale) || 1
        for (const face of faces.values()) {
            for (const chain of face.chains) {
                const id = chain.edge.id
                if (curves.has(id)) {
                    continue
                }
                const curve = AnalyticGeometry.describeCurve(chain.edge.curve)
                const parameters = chain.samples.map((sample) => sample.parameter)
                const endpointSettings = resolveEdgeEndpointDeflectionSettings(
                    chain.edge,
                    curve,
                    context.settings,
                    chain.edge.curveMatchesEdgeOrientation === false ? [parameters.at(-1), parameters[0]] : [parameters[0], parameters.at(-1)]
                )
                curves.set(id, {
                    edge: chain.edge,
                    curve,
                    parameters,
                    workingDeflection:
                        Number(endpointSettings.workingDeflectionSource) === Number(endpointSettings.linearDeflection)
                            ? Number(endpointSettings.workingLinearDeflection)
                            : endpointSettings.linearDeflection * scale,
                    amplified: false
                })
            }
        }
        for (let iteration = 0; iteration <= 5; iteration += 1) {
            const intersecting = new Set()
            for (const face of faces.values()) {
                const wires = SphericalEdgeAmplification.#buildCheckerWires(face, curves)
                if (iteration === 0) {
                    smallOuterWires.set(face.face.bounds[0].edges, wires[0].length <= 2)
                }
                const wireDeflection =
                    face.chains.reduce((sum, chain) => sum + curves.get(chain.edge.id).workingDeflection, 0) / face.chains.length
                const faceDeflection = MeshShapeTolerances.resolveFaceDeflection(face.face, face.settings)
                // Keep the stored working scalar when it is still the active face
                // budget; a document-unit divide/multiply can change its low bits.
                const workingFaceDeflection =
                    faceDeflection === face.settings.linearDeflection &&
                    Number(face.settings.workingDeflectionSource) === Number(faceDeflection)
                        ? face.settings.workingLinearDeflection
                        : faceDeflection * scale
                const deflection = Math.max(wireDeflection, workingFaceDeflection)
                const affected = MeshFaceChecker.collectIntersectingEdges(wires, deflection)
                for (const id of affected) {
                    intersecting.add(id)
                }
                if (iteration === 5 || affected.size === 0) {
                    context.failures.set(face.face.bounds[0].edges, affected.size > 0)
                }
                if (globalThis.process?.env?.TRACE_CAD_SPHERICAL_AMPLIFICATION_FACE_ID === String(face.face.id)) {
                    console.error(
                        'TRACE_SPHERICAL_AMPLIFICATION',
                        JSON.stringify({
                            faceId: face.face.id,
                            iteration,
                            deflection,
                            wires,
                            intersecting: [...affected],
                            parameters: face.chains.map((chain) => curves.get(chain.edge.id).parameters)
                        })
                    )
                }
            }
            if (intersecting.size === 0 || iteration === 5) {
                break
            }
            for (const id of intersecting) {
                const entry = curves.get(id)
                if (!entry) {
                    continue
                }
                const face = [...faces.values()].find((candidate) => candidate.chains.some((chain) => chain.edge.id === id))
                const chain = face.chains.find((candidate) => candidate.edge.id === id)
                entry.workingDeflection = Math.max(entry.workingDeflection / 3, 1e-7)
                entry.parameters = SphericalEdgeAmplification.#retessellate(entry, chain, face, context.owners, smallOuterWires, scale)
                entry.amplified = true
            }
        }
        for (const [id, entry] of curves) {
            context.results.set(id, entry.amplified ? { parameters: entry.parameters, deflection: entry.workingDeflection / scale } : null)
        }
    }

    /**
     * Evaluates each stored pcurve before mesh repair reconnects its current polygon endpoints.
     * @param {object} face Transferred face or face occurrence being processed with `periodicChains`, `chains`.
     * @param {Map<unknown, unknown>} curves Curves used by the operation.
     * @returns {unknown} Value produced by the current checker wires.
     */
    static #buildCheckerWires(face, curves) {
        if (face.periodicChains?.length) {
            // Mesh repair checks the wire after topology repair has inserted its physical
            // pole seams. Closing the original open pcurves invents intersections.
            return [
                face.periodicChains.map((chain) => {
                    const entry = curves.get(chain.edge?.id)
                    const samples = chain.samples
                    if (!entry?.amplified) {
                        return { edgeId: chain.edge?.id ?? chain, points: samples.map((sample) => sample.uv) }
                    }
                    const domain = [samples[0].parameter, samples.at(-1).parameter]
                    const pcurve = samples[0].pcurve ?? samples[0].projectedUvEvaluator?.surfacePcurve
                    const parameters = [
                        ...new Set([...domain, ...entry.parameters.filter((value) => value > domain[0] && value < domain[1])])
                    ].sort((first, last) => first - last)
                    return {
                        edgeId: chain.edge.id,
                        points: parameters.map((parameter) => ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter))
                    }
                })
            ]
        }
        const chains = face.chains.map((chain) => ({
            samples: curves.get(chain.edge.id).parameters.map((parameter) => ({
                parameter,
                uv: chain.evaluateUv(parameter),
                position: chain.samples[0].position
            }))
        }))
        const healed = EdgeSampleChainUtils.healOrderedWire(chains)
        return [healed.map((chain, index) => ({ edgeId: face.chains[index].edge.id, points: chain.samples.map((sample) => sample.uv) }))]
    }

    /**
     * Rebuilds 3D curve and applies every retained owner's pcurve midpoint split with minimum mesh size.
     * @param {object} entry Entry selected from the current index or cache with `curve`, `parameters`, `workingDeflection`.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with `evaluateUv`.
     * @param {object} face Transferred face or face occurrence being processed with `settings`, surface.
     * @param {Map<unknown, unknown>} owners Owners used by the operation.
     * @param {Map<unknown, unknown>} smallOuterWires Small outer wires used by the operation.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {number[]} Value.
     */
    static #retessellate(entry, chain, face, owners, smallOuterWires, scale) {
        const deflection = entry.workingDeflection / scale
        const minimumLength = 1e-7 / scale
        const settings = {
            ...face.settings,
            linearDeflection: deflection,
            workingLinearDeflection: entry.workingDeflection,
            workingDeflectionSource: deflection,
            minimumCurveLength: minimumLength,
            workingMinimumCurveLength: 1e-7,
            workingMinimumCurveLengthSource: minimumLength,
            occurrenceLinearDeflection: undefined,
            shapeLinearDeflection: undefined
        }
        const first = entry.parameters[0]
        const last = entry.parameters.at(-1)
        // Edge refinement in mesh boundary repair explicitly increments the previous
        // polygon minimum when an owner's outer wire has at most two edges.
        const hasSmallOuterWire = (owners.get(entry.edge.id) ?? []).some((owner) =>
            hasSmallAmplificationOuterWire(owner, smallOuterWires, face.settings)
        )
        const minimumPointCount = entry.parameters.length + Number(hasSmallOuterWire)
        let parameters
        if (entry.curve.type === 'bspline_curve') {
            parameters = TangentialDeflection.resolveBsplineParameters(entry.curve, first, last, settings, { minimumPointCount })
        } else if (entry.curve.type === 'line') {
            parameters = TangentialDeflection.buildLinearParameterRange(first, last, first, last, minimumPointCount)
        } else {
            const segments = Math.max(CircularRailSampling.resolveCurveLevelCircleSegmentCount(entry.curve.radius, last - first, settings), minimumPointCount - 1)
            const step = (last - first) / segments
            parameters = []
            for (let index = 0, parameter = first; index < segments; index += 1, parameter += step) {
                parameters.push(parameter)
            }
            parameters.push(last)
        }
        return PcurveRailSampling.resolveOwnerSplitParameters(entry.edge, entry.curve, face.surface, settings, parameters, {
            evaluateUv: chain.evaluateUv
        })
    }
}

/**
 * Samples the topological edges of a spherical face with mixed circular and B-spline trims.
 *
 * curve tessellation setup starts with the three-dimensional tangential-deflection
 * polygon, then pcurve deflection refinement adds the non-planar pcurve's required midpoint splits.
 * Every coordinate comes from the source curve; dimensions, placement and sampling tolerances
 * therefore affect the result through the same geometric operations as.
 *
 * @param {object} face Face descriptor.
 * @param {object} surface Spherical support surface.
 * @param {object} settings Meshing tolerances.
 * @returns {number[][][]} Edge point chains in wire order, or an empty array for unsupported trims.
 */
export function sampleMixedSphericalBoundaryEdges(face, surface, settings) {
    return sampleMixedSphericalBoundaryEdgeSamples(face, surface, settings).map((samples) => samples.map((sample) => sample.position))
}

/**
 * Retains each edge's 3D points and its generated spherical pcurve parameters together.
 *
 * The mesher registers pcurve UVs in the face data structure. Reprojecting a stored vertex
 * would discard the generated curve's approximation and its singularity handling.
 *
 * @param {object} face Face descriptor.
 * @param {object} surface Spherical support surface.
 * @param {object} settings Meshing tolerances.
 * @returns {{position: number[], uv: number[]}[][]} Edge sample chains in wire order.
 */
function sampleMixedSphericalBoundaryEdgeSamples(face, surface, settings) {
    const edges = face?.bounds?.[0]?.edges ?? []
    if (
        surface?.type !== 'sphere' ||
        !Number.isFinite(settings?.linearDeflection) ||
        !Number.isFinite(settings?.angularDeflection) ||
        face?.bounds?.length !== 1 ||
        edges.length < 2 ||
        !edges.some((edge) => edge.curveType === 'CIRCLE') ||
        !edges.some((edge) => edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS') ||
        edges.some((edge) => !['CIRCLE', 'B_SPLINE_CURVE_WITH_KNOTS'].includes(edge.curveType))
    ) {
        return []
    }

    return edges.map((edge) => {
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        if (curve?.type !== 'circle') {
            return BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings)
        }

        const { startParameter: first, sweep } = CircularRailSampling.resolveTransferredEdgeRange(edge, curve)
        const last = first + sweep
        const segments = CircularRailSampling.resolveCurveLevelCircleSegmentCount(curve.radius, Math.abs(last - first), settings)
        const baseParameters = Array.from({ length: segments + 1 }, (_, index) => first + ((last - first) * index) / segments)
        const evaluateUv = SphericalCircleProjection.buildProjectedCircleUvEvaluator(curve, surface, first, last, settings)
        const parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(baseParameters, curve, surface, settings, {
            evaluation: { evaluateUv }
        })
        return parameters.map((parameter, index) => {
            const position = index === 0
                ? edge.start.slice()
                : index === parameters.length - 1
                    ? edge.end.slice()
                    : AnalyticGeometry.evaluateCirclePoint(curve, parameter)
            return { position, uv: evaluateUv(parameter) }
        })
    })
}
