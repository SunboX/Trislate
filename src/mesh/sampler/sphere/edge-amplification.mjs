import { MeshFaceChecker } from '../triangulation/mesh-face-checker.mjs'
import { MeshShapeTolerances } from '../wires/shape-tolerances.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { EdgeSamplingSettings } from '../sampling/edge-settings.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { PcurveRailSampling } from '../bspline/rails/curve-on-surface-sampling.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { hasSmallAmplificationOuterWire } from '../wires/amplification-outer-wire.mjs'
import { EdgeSampleChainUtils } from '../sampling/edge-sample-chain-utils.mjs'
import { resolveFaceRepairSettings } from '../wires/face-topology-repair-precision.mjs'
import { resolveEdgeEndpointDeflectionSettings } from '../sampling/edge-endpoint-deflection.mjs'
import { buildMixedSphericalTrimBoundary } from './patches/mixed-trim.mjs'
import { buildPeriodicSphericalWire } from './patches/periodic-wire.mjs'
import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'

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
