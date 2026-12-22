import { BsplineWireShifts } from '../../../bspline/wires/shifts.mjs'
import { TransferredEdgeRange } from '../../../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { CylinderWirePcurveContext } from '../../../cylinder/wire-pcurve-context.mjs'
import { SphericalWireHealing } from '../wire-healing.mjs'
import { PeriodicCircleSeam } from '../../../periodic/circular-periodic-seam-sampling.mjs'
import { WireHealingTolerances } from '../../../wires/mesh-repair-tolerance-map.mjs'
import { StepMeshingScope } from '../../../../../brep/transfer/private-step-meshing-scope.mjs'
import { WorkingPoint } from '../../../geometry/working-point.mjs'
import { SphericalCircleProjection } from './projected-circle-pcurves.mjs'
import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { PeriodicReplacementRange } from '../../../periodic/replacement-range.mjs'
import { CircularRailSampling } from '../../../bands/circular-rail-parameters.mjs'
import { createSphericalCircleTransferProjector } from './circle-transfer-projector.mjs'

/** Builds a projected spherical wire and tracks replacements and pole registration. */
export class SphericalCircleTransfer {
    /**
     * Projects every physical circle with the face-local pcurve construction endpoint cache,
     * then places stored pcurves in wire repair's forward-face order.
     * @param {object} face Source sphere face.
     * @param {object} surface Sphere in source units.
     * @param {object} settings Projection precision and occurrence topology.
     * @param {Function|null} [sampleEdge=null] Supplies the retained mesh nodes; geometric transfer samples the physical endpoints.
     * @returns {object|null} Replaced face, source and face-oriented chains.
     */
    static buildProjectedSphericalCircleWire(face, surface, settings, sampleEdge = null) {
        const original = face
        face = SphericalCircleTransfer.#applyEarlierSphericalCircleReplacements(face, settings)
        // A mesh sampler can carry deflection-dependent nodes. Only topology repair's geometric endpoint pass
        // has already observed this pole bridge, and earlier topology replacements must be applied first.
        const poleObservation = !sampleEdge && face === original ? SphericalCircleTransfer.#readSphericalPoleObservation(surface, face.bounds[0].edges) : null
        if (SphericalCircleTransfer.#reuseSphericalPoleObservation(poleObservation, face, surface, settings)) {
            return null
        }
        if (!sampleEdge) {
            const project = createSphericalCircleTransferProjector(surface)
            sampleEdge = (edge, curve, support, projection) => {
                const range = CircularRailSampling.resolveTransferredEdgeRange(edge, curve, projection)
                return SphericalCircleProjection.sampleProjectedCircleEdge(
                    edge, curve, support, [range.startParameter, range.endParameter], projection, project
                )
            }
        }
        const edges = face.bounds[0].edges
        const reverseWire = (face.sameSense !== false) !== (face.bounds[0].sameSense !== false)
        const projectionSettings = { ...settings, sphericalProjectionContext: { endpoints: [], evaluators: new WeakMap() } }
        const order = edges.map((unused, index) => index)
        if (reverseWire) {
            order.reverse()
        }
        const sourceChains = []
        for (const index of order) {
            const circle = AnalyticGeometry.describeCurve(edges[index].curve)
            sourceChains[index] = circle?.type === 'circle' ? sampleEdge(edges[index], circle, surface, projectionSettings) : []
        }
        if (sourceChains.some((chain) => chain.length < 2)) {
            return null
        }
        const chains = BsplineWireShifts.fix(
            edges,
            sourceChains.map((chain) =>
                chain.map((sample) => ({
                    ...sample,
                    pcurve: sample.projectedUvEvaluator.surfacePcurve
                }))
            ),
            surface,
            settings,
            reverseWire
        ).map((chain) => {
            const evaluator = SphericalCircleProjection.createSphericalPcurveEvaluator(chain[0].pcurve)
            return chain.map((sample) => ({ ...sample, projectedUvEvaluator: evaluator }))
        })
        const working = reverseWire ? chains.toReversed().map((chain) => chain.toReversed()) : chains
        if (
            working.some((chain, index) =>
                SphericalWireHealing.shouldInsertDegeneratedEdge(surface, chain.at(-1), working[(index + 1) % working.length][0], settings)
            )
        ) {
            SphericalCircleTransfer.#rememberSphericalPoleObservation(poleObservation, face, surface, settings, sourceChains, order)
            return null
        }
        return { face, chains, working }
    }

    /**
     * Resolves the later topology replacements that the already-projected sphere receives at the end of shell transfer.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `id`, `parentCircleOccurrence`.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @param {unknown} faceId Face ID used by the operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `edgeOwnerSamplingInputs`.
     * @returns {{ stages: unknown, seamVertices: unknown }|null} Later spherical circle replacements, or null when unavailable.
     */
    static resolveLaterSphericalCircleReplacements(edge, curve, faceId, settings) {
        const owners = settings.edgeOwnerSamplingInputs?.get(edge.id) ?? []
        const index = owners.findIndex((owner) => owner.faceId === faceId)
        if (index < 0 || !owners.slice(index + 1).some((owner) => ['sphere', 'cylinder', 'cone', 'torus'].includes(owner.surface?.type))) {
            return null
        }
        const shared = PeriodicCircleSeam.resolveMissingSeamCuts(edge.parentCircleOccurrence ?? edge, curve, settings, { includeStages: true })
        if (!shared) {
            return null
        }
        const stages = shared.stages.slice(index + 1).filter((stage) => stage.cuts.length)
        return stages.length ? { stages, seamVertices: shared.seamVertices } : null
    }

    /**
     * Registers a private circle wire for the active synchronous transfer.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {unknown[]} bounds Bounds used by the operation.
     * @returns {void}
     */
    static registerSphericalPoleWire(surface, bounds) {
        if (surface.type !== 'sphere' || bounds.length !== 1) {
            return
        }
        const state = StepMeshingScope.getPrivateStepGeometryState(surface)
        if (!state) {
            return
        }
        const wires = state.sphericalPoleWires ??= new WeakMap()
        if (!wires.has(bounds[0])) {
            wires.set(bounds[0], {})
        }
    }

    /**
     * Face repair applies topology replacement before transferring this face's pcurves.
     * @param {object} face Transferred face or face occurrence being processed with `bounds`, `id`.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @returns {unknown} Value produced by the current operation.
     */
    static #applyEarlierSphericalCircleReplacements(face, settings) {
        const edges = face.bounds[0].edges
        let expanded = null
        for (const [index, edge] of edges.entries()) {
            const split = edge.curveType === 'CIRCLE'
                ? PeriodicCircleSeam.resolveMissingSeamCuts(edge, AnalyticGeometry.describeCurve(edge.curve), settings, { beforeFaceId: face.id, includeStages: true })
                : null
            if (!split) {
                expanded?.push(edge)
                continue
            }
            expanded ??= edges.slice(0, index)
            const domain = [split.first, split.last]
            const reverse = edge.curveMatchesEdgeOrientation === false
            const vertices = reverse ? [edge.end, edge.start] : [edge.start, edge.end]
            const children = PeriodicReplacementRange.applyCircleRangeReplacements([{ domain, sourceDomain: domain, vertices }], split)
            if (reverse) {
                children.reverse()
            }
            for (const child of children) {
                expanded.push({
                    ...edge,
                    start: child.vertices[reverse ? 1 : 0],
                    end: child.vertices[reverse ? 0 : 1],
                    transferredParameterRange: child.domain,
                    parentCircleOccurrence: edge
                })
            }
        }
        return expanded ? { ...face, bounds: [{ ...face.bounds[0], edges: expanded }] } : face
    }

    /**
     * Only original, still-unreplaced physical wires can reuse a previously observed inserted pole edge.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {unknown} edges Edges used by the operation.
     * @returns {unknown} Value produced by the current spherical pole observation.
     */
    static #readSphericalPoleObservation(surface, edges) {
        return StepMeshingScope.getPrivateStepGeometryState(surface)?.sphericalPoleWires?.get(edges)
    }

    /**
     * Validates the exact geometry and vertex tolerance inputs consumed by periodic wire shift correction and degenerate edge repair.
     * @param {object} face Transferred face or face occurrence being processed with `bounds`, `sameSense`.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `vertexToleranceById`, `edgeOwnerSamplingInputs`, `lengthUnitScale`.
     * @returns {unknown[]|null} Value, or null when unavailable.
     */
    static #captureInputs(face, surface, settings) {
        const lifetime = StepMeshingScope.capturePrivateStepGeometryInput(surface)
        if (!lifetime || CylinderWirePcurveContext.isWireProjectionTracing()) {
            return null
        }
        const tolerances = settings.vertexToleranceById
        if (tolerances != null) {
            const direct =
                Object.getPrototypeOf(tolerances) === Map.prototype || WireHealingTolerances.hasShapeToleranceReader(settings.edgeOwnerSamplingInputs, tolerances)
            if (!direct || tolerances.get !== mapGet) {
                return null
            }
        }
        const bound = face.bounds[0]
        const inputs = [face.sameSense, bound.sameSense, settings.lengthUnitScale, settings.repairPrecision, settings.modelPrecision]
        for (const edge of bound.edges) {
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            if (curve?.type !== 'circle' || StepMeshingScope.capturePrivateStepGeometryInput(curve) !== lifetime) {
                return null
            }
            if (
                !Array.isArray(edge.start) || edge.start.length !== 3 || !edge.start.every(Number.isFinite) ||
                !Array.isArray(edge.end) || edge.end.length !== 3 || !edge.end.every(Number.isFinite)
            ) {
                return null
            }
            const startTolerance = tolerances?.get(edge.startVertexId)
            const endTolerance = tolerances?.get(edge.endVertexId)
            if (
                (startTolerance != null && typeof startTolerance !== 'number') ||
                (endTolerance != null && typeof endTolerance !== 'number')
            ) {
                return null
            }
            const range = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
            inputs.push(
                curve, edge.start, ...edge.start, edge.end, ...edge.end, edge.startVertexId, edge.endVertexId,
                edge.curveMatchesEdgeOrientation, edge.degenerated, range?.[0], range?.[1], startTolerance, endTolerance
            )
        }
        return inputs
    }

    /**
     * Registers the projected circle endpoints again when the checked physical wire is unchanged.
     * @param {object} record Input record supplying `inputs`, `registrations`.
     * @param {object} face Transferred face or face occurrence being processed.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #reuseSphericalPoleObservation(record, face, surface, settings) {
        if (!record?.inputs) {
            return false
        }
        const inputs = SphericalCircleTransfer.#captureInputs(face, surface, settings)
        if (
            !inputs || inputs.length !== record.inputs.length ||
            inputs.some((value, index) => !Object.is(value, record.inputs[index]))
        ) {
            return false
        }
        const scale = Number(settings.lengthUnitScale) || 1
        for (const point of record.registrations) {
            const working = WorkingPoint.read(point, scale) ?? point.map((value) => value * scale)
            WorkingPoint.retain(point, working, scale)
        }
        return true
    }

    /**
     * Retains the original sampled endpoint aliases and the observed result of the real pole-bridge predicate.
     * @param {object} record Input record supplying `inputs`, `registrations`.
     * @param {object} face Transferred face or face occurrence being processed with `bounds`.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @param {unknown[]} sourceChains Source chains used by the operation.
     * @param {unknown} order Order used by the operation.
     * @returns {void} Updates the supplied settings.
     */
    static #rememberSphericalPoleObservation(record, face, surface, settings, sourceChains, order) {
        if (!record) {
            return
        }
        const inputs = SphericalCircleTransfer.#captureInputs(face, surface, settings)
        if (!inputs) {
            return
        }
        const registrations = []
        for (const index of order) {
            const edge = face.bounds[0].edges[index]
            const chain = sourceChains[index]
            if (chain[0].position === edge.start) {
                registrations.push(edge.start)
            }
            if (chain.at(-1).position === edge.end) {
                registrations.push(edge.end)
            }
        }
        record.inputs = inputs
        record.registrations = registrations
    }
}

const mapGet = Map.prototype.get
