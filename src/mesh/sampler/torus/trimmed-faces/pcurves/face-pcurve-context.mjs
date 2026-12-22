import { WorkingPoint } from '../../../geometry/working-point.mjs'
import { resolvePeriodicLineCutParameters } from '../../../periodic/line-cuts.mjs'
import { hasCallbackSetting } from '../../../sampling/callback-settings.mjs'
import { StepMeshingScope } from '../../../../../brep/transfer/private-step-meshing-scope.mjs'
import { TorusSplineBounds } from './spline-bounds.mjs'
import { CircularTorusPcurve } from './circular-pcurve.mjs'
import { PeriodicCircleSeam } from '../../../periodic/circular-periodic-seam-sampling.mjs'
import { TransferredEdgeRange } from '../../../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { TorusSeamPlacement } from '../missing-seam-placement.mjs'
import { CylinderSplineCuts } from '../../../cylinder/periodic-spline-cuts.mjs'
import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { AnalyticPcurveInterpolation } from '../../../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { TorusPcurveWire } from './periodic-pcurve-wire.mjs'
import { RepeatedWire } from '../../../periodic/repeated-wire.mjs'
import { PlanarGeometry } from '../../../planar/geometry-utils.mjs'
import { CircularRailSampling } from '../../../bands/circular-rail-parameters.mjs'
import { ProjectedCurveOnSurface } from '../../../bspline/projected-pcurves/eligibility.mjs'
import { projectedLineSquareTolerance } from '../../../bspline/projected-pcurves/endpoints/toroidal-endpoint-probes.mjs'
import { projectToroidalReplacementCircles } from './replacement-circle-pcurves.mjs'
import { transferParametricEdge, transferCurveGeometry } from '../../../../../brep/transfer/parametric-edge-transfer.mjs'
import { evaluateProjectionCurveEndpoints } from '../../../bspline/rails/projection-curve-endpoints.mjs'
import { selectToroidalMissingSeam } from '../missing-seam-selection.mjs'
import { placeToroidalLatitudePatch } from '../latitude-patch-placement.mjs'
import { describeProjectionLine } from '../../../sampling/projected-line-samples.mjs'
import { NumericOrder } from '../../../../../runtime/numeric-order.mjs'

/** Builds face pcurve wire state and accumulates its parameter bounds. */
export class TorusFacePcurveContext {
    static #PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

    /**
     * Builds retained owner pcurves before any edge tessellation or surface meshing.
     *
     * Pcurve construction projects in forward working-wire order with its preceding curve's two-endpoint
     * cache. Topology repair then translates actual coefficients, including successive period
     * translations around a missing seam. No polygon sampling budget enters this context.
     * @param {object} face Transferred face topology.
     * @param {object} surface Toroidal support in source coordinates.
     * @param {{modelPrecision?: number, lengthUnitScale?: number, workingUnitScale?: number}} [settings={}] Transfer units and precision.
     * @param {function(object): boolean|null} [acceptWire=null] Optional geometric requirement on each healed physical wire.
     * @returns {{entries: object[], wires: object[], workingSurface: object, workingUnitScale: number}|null} Retained owner context, or null for unsupported curves.
     */
    static buildFacePcurveContext(face, surface, settings = {}, acceptWire = null) {
        if (surface?.type !== 'torus' || !face?.bounds?.length) {
            return null
        }
        const scale = Number(settings.workingUnitScale ?? settings.lengthUnitScale ?? 1)
        if (!Number.isFinite(scale) || scale <= 0) {
            return null
        }
        const transferSettings = { ...settings, lengthUnitScale: scale }
        const wires = TorusFacePcurveContext.buildProjectedPcurveWires(face, surface, transferSettings, acceptWire)
        if (!wires) {
            return null
        }
        // An acceptWire callback can retain or replace the generated UV coefficients.
        const privateProjection = !acceptWire && Boolean(StepMeshingScope.getUnobservedGeometryState(surface))
        const missingSeam = TorusFacePcurveContext.#placeMissingSeamWires(wires, privateProjection)
        const entries = wires.flatMap(({ chains }) =>
            chains.map((chain) => ({
                edge: chain.edge,
                curve: chain.curve,
                domain: chain.domain.slice(),
                pcurve: chain.pcurve,
                workingCurve: TorusFacePcurveContext.#scaleCurve(chain.curve, scale),
                /**
                 * Evaluates UV.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
                 */
                evaluateUv: (parameter) => TorusPcurveWire.evaluatePcurve(chain.pcurve, parameter)
            }))
        )
        return {
            entries,
            wires,
            missingSeam,
            workingUnitScale: scale,
            workingSurface: {
                ...surface,
                origin: surface.origin.map((value) => value * scale),
                majorRadius: surface.majorRadius * scale,
                minorRadius: surface.minorRadius * scale
            }
        }
    }

    /**
     * Builds source-ordered torus pcurves and applies periodic wire shift correction, before missing-seam repair.
     * @param {object} face Face topology.
     * @param {object} surface Toroidal support.
     * @param {object} [settings={}] Transfer precision and working scale.
     * @param {function(object): boolean|null} [acceptWire=null] Stops before projecting later wires when an earlier wire excludes this seam mode.
     * @returns {{bound: object, chains: object[]}[]|null} Wires with parameterized endpoint chains.
     */
    static buildProjectedPcurveWires(face, surface, settings = {}, acceptWire = null) {
        return TorusFacePcurveContext.#projectWires(face, surface, settings, acceptWire, false)
    }

    /**
     * Applies each projected wire, preserving its stored order and all predecessor projection effects.
     * @param {object} face Oriented face with its physical bounds.
     * @param {object} surface Hosting torus.
     * @param {object} settings Transfer units and projection precision.
     * @param {function(object): boolean|null} acceptWire Optional consumer of independent chains, stopping at its first rejection.
     * @param {boolean} borrow Whether a private read-only cut can consume the retained chains directly.
     * @returns {object[]|null} Ordered wires, or null for a rejected or unsupported projection.
     */
    static #projectWires(face, surface, settings, acceptWire, borrow) {
        if (surface?.type !== 'torus' || !face?.bounds?.length) {
            return null
        }
        const scale = Number(settings.workingUnitScale ?? settings.lengthUnitScale ?? 1)
        if (!Number.isFinite(scale) || scale <= 0) {
            return null
        }
        const wires = []
        for (const bound of face.bounds) {
            const reverse = ((face.sameSense === false) !== bound.sameSense) === false
            const workingSettings = { ...settings, lengthUnitScale: scale, ownerFaceId: face.id }
            const repaired = RepeatedWire.resolve('torus', surface, bound.edges ?? [], [face.id, reverse], workingSettings, (repairSettings) =>
                TorusFacePcurveContext.#repairProjectedWire(face, bound, surface, repairSettings, reverse)
            )
            if (!repaired) {
                return null
            }
            // Seam placement and meridian composition translate the chains of their own visit.
            const chains = borrow ? repaired : repaired.map(TorusFacePcurveContext.#copyChain)
            const wire = { bound, chains, reverseWorkingWire: reverse }
            if (acceptWire && !acceptWire(wire)) {
                return null
            }
            wires.push(wire)
        }
        return wires
    }

    /**
     * Resolves physical circle replacements introduced by a torus latitude seam.
     * Shared owners consume those children before selecting their own periodic cut.
     * @param {object} owner Shared toroidal face-owner record.
     * @param {number} edgeId Original shared circle identity.
     * @param {number[]} domain Increasing original circular interval.
     * @param {object} settings Transfer units and projection precision.
     * @returns {number[]} Strictly interior replacement parameters.
     */
    static circleCutParameters(owner, edgeId, domain, settings) {
        if (!TorusFacePcurveContext.#canReadCutStage(owner, settings)) {
            return TorusFacePcurveContext.circleCutSamples(owner, edgeId, domain, settings).map((sample) => sample.parameter)
        }
        return TorusFacePcurveContext.#findCircleCuts(owner, edgeId, domain, settings, true).cuts.map((cut) => cut.parameter)
    }

    /**
     * Retains shell assembly's cut vertices evaluated through the support surface.
     * Evaluate the stored pcurve at the cut parameter and lift its UV to the support surface.
     * @param {object} owner Shared toroidal face-owner record.
     * @param {number} edgeId Original circle identity.
     * @param {number[]} domain Original circular interval.
     * @param {object} settings Transfer units.
     * @returns {{parameter: number, position: number[]}[]} Physical split vertices.
     */
    static circleCutSamples(owner, edgeId, domain, settings) {
        const cutStage = TorusFacePcurveContext.#canReadCutStage(owner, settings)
        const { cuts, wires } = TorusFacePcurveContext.#findCircleCuts(owner, edgeId, domain, settings, cutStage)
        if (!cuts.length) {
            return []
        }

        // Missing seam repair translates only the companion wire in V.
        // This affects the vertex XYZ when edge splitting evaluates the 2D curve on the grid.
        const shift = cuts.some((cut) => cut.companion)
            ? TorusSeamPlacement.resolveTorusWirePlacement(
                  wires,
                  wires.map(({ chains }) => TorusFacePcurveContext.wireBounds(chains)[1])
              ).shifts[1]
            : 0
        const scale = Number(settings.workingUnitScale ?? settings.lengthUnitScale ?? 1)
        const surface = owner.surface
        const workingSurface = {
            ...surface,
            origin: surface.origin.map((value) => value * scale),
            majorRadius: surface.majorRadius * scale,
            minorRadius: surface.minorRadius * scale
        }
        return cuts.map(({ parameter, childParameter, pcurve, companion }) => {
            // 2D line translation changes the line origin before Value multiplies
            // by the curve parameter. Translating the evaluated UV loses rounding.
            const placed = companion && shift ? { ...pcurve, origin: [pcurve.origin[0] + 0, pcurve.origin[1] + shift] } : pcurve
            const uv = TorusPcurveWire.evaluatePcurve(placed, childParameter)
            const point = AnalyticGeometry.evaluateSurface(workingSurface, uv).position
            return {
                parameter,
                position: WorkingPoint.retain(
                    point.map((value) => value / scale),
                    point,
                    scale
                )
            }
        })
    }

    /**
     * Limits partial face evaluation to private synchronous reads. Traces and custom
     * evaluators can observe the complete face projection and wire assignment to surface patches sequence.
     * @param {object} owner Physical incidence carrying the torus descriptor.
     * @param {object} settings Current transfer settings and any caller hooks.
     * @returns {boolean} Whether only the operations consumed by this incidence need to run.
     */
    static #canReadCutStage(owner, settings) {
        return Boolean(StepMeshingScope.getUnobservedGeometryState(owner.surface)) && !hasCallbackSetting(settings)
    }

    /**
     * Intersects the actual periodic wire shift correction pcurves with the vertical seam. Its U and the
     * intersection parameters precede wire assignment to surface patches. V placement cannot
     * change them. Keep child and original parameters separately for edge range copy.
     * @param {object} owner Toroidal owner including face orientation and ordered bounds.
     * @param {number} edgeId Physical circular edge whose occurrences are requested.
     * @param {number[]} domain Original circular interval in radians.
     * @param {object} settings Transfer units and projection settings.
     * @param {boolean} cutStage Whether the caller consumes the unplaced working wires directly.
     * @returns {{cuts: {parameter: number, childParameter: number, pcurve: object, companion: boolean}[], wires?: object[]}}
     *     Interior intersections and, when needed, the source wires for positioning those vertices.
     */
    static #findCircleCuts(owner, edgeId, domain, settings, cutStage) {
        if (
            owner.surface?.type !== 'torus' ||
            (owner.faceBoundEdges?.length === 1 && owner.surface.majorRadius >= owner.surface.minorRadius)
        ) {
            return { cuts: [] }
        }
        const face = {
            id: owner.faceId,
            sameSense: owner.faceSameSense,
            bounds: owner.faceBoundEdges.map((edges, index) => ({ edges, sameSense: owner.faceBoundSameSenses[index] !== false }))
        }
        let wires
        let selection
        if (cutStage) {
            // Missing seam repair reads the retained pcurves before shell assembly translates the companion.
            // Keep these chains private. Only scalar parameters and newly lifted vertices can escape.
            wires = TorusFacePcurveContext.#projectWires(face, owner.surface, settings, null, true)
            selection = selectToroidalMissingSeam(wires)
            if (!selection || !wires.every(TorusSeamPlacement.torusWireUOpening)) {
                return { cuts: [] }
            }
        } else {
            const composition = TorusFacePcurveContext.buildFacePcurveContext(face, owner.surface, settings)?.missingSeam
            if (!composition) {
                return { cuts: [] }
            }
            selection = composition.selection
            // The recorded raw entries have already undergone the companion V translation.
            wires = [{ chains: composition.rawEntries }]
        }
        const cuts = []
        for (const [index, wire] of wires.entries()) {
            for (const chain of wire.chains) {
                if (chain.edge.id !== edgeId) {
                    continue
                }
                const children = chain.replacementChains ?? chain.children
                for (const child of children ?? [chain]) {
                    const pcurve = child.pcurve
                    if (pcurve.controlPoints) {
                        continue
                    }
                    const range = children ? child.domain : domain
                    const parameters = resolvePeriodicLineCutParameters({ type: 'line', ...pcurve }, range, selection.seamU)
                    for (const childParameter of parameters) {
                        const offset = child.sourceDomain ? TAU * Math.round((child.sourceDomain[0] - range[0]) / TAU) : 0
                        const parameter = offset ? childParameter + offset : childParameter
                        if (
                            parameter > domain[0] + TorusFacePcurveContext.#PARAMETRIC_COINCIDENCE_TOLERANCE &&
                            parameter < domain[1] - TorusFacePcurveContext.#PARAMETRIC_COINCIDENCE_TOLERANCE
                        ) {
                            cuts.push({ parameter, childParameter, pcurve, companion: index === 1 })
                        }
                    }
                }
            }
        }
        return { cuts, wires }
    }

    /**
     * Projects one wire, applies periodic wire shift correction and installs the circle replacements of preceding faces.
     * @param {object} face Face whose visit projects the missing pcurves.
     * @param {object} bound Wire of this face.
     * @param {object} surface Toroidal support.
     * @param {object} settings Working units, precision and owner context with this face as the healing owner.
     * @param {boolean} reverse Whether the forward working face traverses the wire in reverse.
     * @returns {object[]|null} One repaired chain per edge occurrence, or null for an unsupported curve.
     */
    static #repairProjectedWire(face, bound, surface, settings, reverse) {
        const chains = TorusFacePcurveContext.#buildProjectedWire(bound, surface, settings, reverse)
        if (!chains) {
            return null
        }
        // Topology repair consumes the forward face wire. Translating in STEP-bound order can
        // shift a different pcurve by +period then -period and change its coefficients.
        const workingChains = reverse
            ? chains.toReversed().map((chain) => Object.assign(chain.toReversed(), { pcurve: chain.pcurve, source: chain }))
            : chains
        TorusPcurveWire.healProjectedPcurveWire(workingChains)
        if (reverse) {
            for (const chain of workingChains) {
                chain.source.pcurve = chain.pcurve
            }
        }
        for (const chain of chains) {
            if (chain.curve?.type !== 'circle' || !TorusFacePcurveContext.#isFullLatitude(chain)) {
                continue
            }
            // Topology replacement exposes replacements from preceding faces before this face projects its pcurves.
            const history = PeriodicCircleSeam.resolveMissingSeamCuts(chain.edge, chain.curve, settings, {
                beforeFaceId: face.id,
                includeStages: true
            })
            if (!history) {
                continue
            }
            const children = projectToroidalReplacementCircles(chain, history, surface, settings, reverse)
            if (children) {
                chain.replacementChains = children
            }
        }
        return chains
    }

    /**
     * Copies the samples and replaceable fields of a repaired chain. Translations assign new pcurves, UVs and
     * domains to a chain and its samples, so the stored coefficients and coordinates can remain shared.
     * @param {object[]} chain Repaired endpoint samples with their pcurve, edge and optional replacement chains.
     * @returns {object[]} Chain whose samples and fields can be reassigned independently.
     */
    static #copyChain(chain) {
        const copy = chain.map((sample) => ({ ...sample }))
        for (const key of Object.keys(chain).slice(chain.length)) {
            copy[key] = key === 'replacementChains' ? chain[key].map(TorusFacePcurveContext.#copyChain) : chain[key]
        }
        return copy
    }

    /**
     * Computes face UV bounds from retained pcurves, never a mesh polygon.
     * @param {object[]} chains Ordered edge sample chains, including any topology repair replacements.
     * @returns {number[][]} Independent [minimum, maximum] intervals in U and V.
     */
    static wireBounds(chains) {
        return TorusFacePcurveContext.#wireBounds(chains, null)
    }

    /**
     * Accumulates curve bounding box calculation over the retained edge representations.
     * @param {object[]} chains Ordered occurrences with increasing 2D curve domains.
     * @param {'projected'|'placed'|null} stage Private topology repair placement stage, or null for an observable wire.
     * @returns {number[][]} Independently owned U and V bounds.
     */
    static #wireBounds(chains, stage) {
        const bounds = [
            [Infinity, -Infinity],
            [Infinity, -Infinity]
        ]
        /**
         * Adds one exact curve value to the box.
         * @param {number[]} point Point used for this evaluation or geometric test.
         * @returns {void}
         */
        function add(point) {
            for (let axis = 0; axis < 2; axis += 1) {
                bounds[axis][0] = Math.min(bounds[axis][0], point[axis])
                bounds[axis][1] = Math.max(bounds[axis][1], point[axis])
            }
        }
        for (const chain of chains.flatMap((chain) => chain.replacementChains ?? [chain])) {
            const pcurve = chain.pcurve
            const [first, last] = chain.domain
            if (!pcurve.controlPoints) {
                add(TorusPcurveWire.evaluatePcurve(pcurve, first))
                add(TorusPcurveWire.evaluatePcurve(pcurve, last))
                continue
            }
            const state = stage && StepMeshingScope.getUnobservedGeometryState(chain.curve)
            const box = TorusSplineBounds.resolve(pcurve, first, last, state, stage)
            add([box[0][0], box[1][0]])
            add([box[0][1], box[1][1]])
        }
        return bounds
    }

    /**
     * Projects one wire while retaining only the original curve endpoints for its cache.
     * @param {object} bound Input bound supplying `edges`.
     * @param {object} surface Support surface descriptor for this operation with `majorRadius`, `minorRadius`.
     * @param {object} settings Meshing settings for the current face or occurrence with `ownerFaceId`, `lengthUnitScale`, `workingRepairPrecision`.
     * @param {boolean} reverseWorkingWire Whether to reverse working wire.
     * @returns {unknown} Value produced by the current projected wire.
     */
    static #buildProjectedWire(bound, surface, settings, reverseWorkingWire) {
        const chains = []
        let endpointProjectionCache = []
        // line fitting clamps its squared transfer precision to squared linear tolerance;
        // tolerances above one working unit also reset to that minimum.
        const scale = settings.lengthUnitScale
        const precision =
            Number(settings.workingRepairPrecision) || (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7) * scale
        const coincidenceToleranceSquared = projectedLineSquareTolerance(precision)
        for (const edge of reverseWorkingWire ? (bound.edges ?? []).toReversed() : (bound.edges ?? [])) {
            let curve = AnalyticGeometry.describeCurve(edge.curve)
            if (!['line', 'circle', 'bspline_curve'].includes(curve?.type)) {
                return null
            }
            // This line replay requires a regular toroidal parameter chart. Horn
            // and spindle tori have R + r*cos(V) = 0 singularities and need their
            // branch/pole healing before replay; retain the existing sampler there.
            if (curve.type === 'line' && surface.majorRadius <= surface.minorRadius) {
                return null
            }
            const line = curve.type === 'line' ? describeProjectionLine(edge, settings) : null
            // At the rotation axis the nearest toroidal U is non-unique. The solver
            // branch healing can replace these curves with whole iso curves;
            // replay requires that healing before its pcurve chart is regular.
            if (line && !TorusFacePcurveContext.#hasRegularToroidalLineProjection(line, surface)) {
                return null
            }
            if (line) {
                curve = line.sourceCurve
            }
            const range = curve.type === 'circle' ? CircularRailSampling.resolveTransferredEdgeRange(edge, curve, settings) : null
            let domain = range
                ? [Math.min(range.startParameter, range.endParameter), Math.max(range.startParameter, range.endParameter)]
                : (line?.domain ??
                  TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve') ??
                  transferParametricEdge(edge, settings, curve).range)
            if (!range && settings.ownerFaceId != null) {
                domain = CylinderSplineCuts.resolvePeriodicCylinderOwnerCuts(edge, domain, settings, settings.ownerFaceId).computedCopiedDomain ?? domain
            }
            const endpoints = evaluateProjectionCurveEndpoints(curve, domain, scale)
            const points = [endpoints.first, endpoints.last]
            const matched = points.map(
                (point) => endpointProjectionCache.find((entry) => PlanarGeometry.squaredDistance3D(entry.point, point) < coincidenceToleranceSquared)?.uv
            )
            const projectionOptions = {
                ...settings,
                ...(line ? { workingParameterRange: NumericOrder.ascending(line.range) } : {}),
                modelPrecision: precision / scale,
                workingModelPrecision: precision,
                endpointProjectionSeeds: matched,
                endpointProjectionCache
            }
            const evaluation = range
                ? null
                : ProjectedCurveOnSurface.buildEvaluation(curve, surface, {
                      ...projectionOptions,
                      trimmedDomain: domain
                  })
            const pcurve = range
                ? CircularTorusPcurve.describe(surface, curve, domain[0], domain[1], projectionOptions)
                : line
                  ? AnalyticPcurveInterpolation.buildInterpolatedToroidalPcurve({ ...curve, domain }, surface, projectionOptions)
                  : evaluation?.pcurve
            if (!pcurve) {
                return null
            }
            const firstDistance = endpointProjectionCache.length
                ? Math.sqrt(PlanarGeometry.squaredDistance3D(endpointProjectionCache[0].point, endpoints.first))
                : Infinity
            const lastDistance = endpointProjectionCache.length
                ? Math.sqrt(PlanarGeometry.squaredDistance3D(endpointProjectionCache[0].point, endpoints.last))
                : Infinity
            const cacheReversed = lastDistance < 1e-7 && firstDistance > lastDistance
            const projected = pcurve.projectionEndpointUvs ?? domain.map((parameter) => TorusPcurveWire.evaluatePcurve(pcurve, parameter))
            endpointProjectionCache = points.map((point, index) => ({ point, uv: projected[index] }))
            if (!cacheReversed) {
                endpointProjectionCache.reverse()
            }
            const parameters = edge.curveMatchesEdgeOrientation === false ? domain.toReversed() : domain
            const chain = parameters.map((parameter, index) => ({
                parameter,
                position: [edge.start, edge.end][index],
                uv: TorusPcurveWire.evaluatePcurve(pcurve, parameter),
                projectionUv: pcurve.projectionEndpointUvs?.[parameter === domain[0] ? 0 : 1]
            }))
            chain.pcurve = pcurve
            chain.evaluation = evaluation
            chain.edge = edge
            chain.curve = curve
            chain.domain = domain
            chain.circleRange = range
            chains.push(chain)
        }
        return chains.length ? (bound.edges ?? []).map((edge) => chains.find((chain) => chain.edge === edge)) : null
    }

    /**
     * Applies the periodic support translations around a full-latitude missing seam.
     * @param {{ bound: object, chains: object[] }[]} wires Wires in face traversal order.
     * @param {boolean} privateProjection Whether the wire's projected coefficients have remained private.
     * @returns {object|undefined} Wire placement and raw pre-dispatch representations, or undefined when no seam is required.
     */
    static #placeMissingSeamWires(wires, privateProjection) {
        const selection = selectToroidalMissingSeam(wires)
        if (!selection) {
            return
        }
        const placement = TorusSeamPlacement.resolveTorusWirePlacement(wires, wires.map(({ chains }) => TorusFacePcurveContext.#wireBounds(chains, privateProjection ? 'projected' : null)[1]))
        if (!placement) {
            return
        }
        // Shared physical cut vertices are constructed on these pre-dispatch pcurves.
        const shift = placement.shifts[1]
        if (shift) {
            for (const chain of wires[1].chains) {
                TorusPcurveWire.translatePcurveChain(chain, [0, shift])
            }
        }
        const [canonicalTrimV, trimMaximumV] = placement.trimV
        const healedVPeriod = trimMaximumV - canonicalTrimV
        const { seamU } = selection
        const rawEntries = wires.flatMap(({ chains }) =>
            chains.map((chain) => ({
                edge: chain.edge,
                domain: chain.domain,
                pcurve: chain.pcurve,
                ...(chain.replacementChains && {
                    children: chain.replacementChains.map(({ domain, sourceDomain, pcurve }) => ({ domain, sourceDomain, pcurve }))
                })
            }))
        )
        // Wire assignment to surface patches calls periodic wire shift correction on the original support before
        // Periodic range normalization moves the wire onto its trimmed patch. For two latitude rails,
        // the inserted straight seams have the same V extrema as the rails. Keep both
        // coefficient translations: the trimmed interval's subtraction can make its
        // period differ from 2*pi by one ULP, even when the net whole-period shift is zero.
        const latitudeBand = wires.every(({ chains }) => chains.length === 1 && TorusFacePcurveContext.#isFullLatitude(chains[0]))
        if (latitudeBand) {
            const placement = placeToroidalLatitudePatch(wires, selection, [canonicalTrimV, trimMaximumV])
            return { selection, rawEntries, ...placement, trimOriginV: canonicalTrimV, trimMaximumV, healedVPeriod }
        }
        const midpointV = 0.5 * (placement.minimum + placement.maximum)
        const patchShiftV = TorusSeamPlacement.adjustTorusParameterByPeriod(midpointV, 0.5 * (canonicalTrimV + trimMaximumV), healedVPeriod)
        const shiftV = patchShiftV
        for (const { chains } of wires) {
            for (const chain of chains) {
                if (patchShiftV !== 0) {
                    TorusPcurveWire.translatePcurveChain(chain, [0, patchShiftV])
                }
                const rangeU = TorusFacePcurveContext.#wireBounds([chain], privateProjection ? 'placed' : null)[0]
                // Wire assignment to surface patches selects a patch from the composed wire's middle
                // point. A rail endpoint microscopically below the cut must not
                // send the complete latitude to the next patch.
                const shiftU = TAU * Math.ceil((seamU - rangeU[0]) / TAU)
                if (shiftU !== 0) {
                    TorusPcurveWire.translatePcurveChain(chain, [shiftU, 0])
                }
            }
        }
        return { selection, rawEntries, shiftV, trimOriginV: canonicalTrimV, trimMaximumV, healedVPeriod }
    }

    /**
     * Identifies a complete latitude rail whose straight seam cannot add a V extremum.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with pcurve, `domain`, `curve`.
     * @returns {boolean} Whether the input meets the full latitude condition.
     */
    static #isFullLatitude(chain) {
        return (
            chain.curve?.type === 'circle' &&
            !chain.pcurve.controlPoints &&
            Math.abs(chain.pcurve.direction[1]) < TorusFacePcurveContext.#PARAMETRIC_COINCIDENCE_TOLERANCE &&
            Math.abs(chain.domain[1] - chain.domain[0] - TAU) < TorusFacePcurveContext.#PARAMETRIC_COINCIDENCE_TOLERANCE
        )
    }

    /**
     * Clones the source curve after STEP's coordinate transfer, before polynomial evaluation.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {unknown} Value produced by the current operation.
     */
    static #scaleCurve(curve, scale) {
        return transferCurveGeometry(curve, scale)
    }

    /**
     * Tests whether a transferred line interval avoids the torus projection axis.
     * Pcurve construction's closest-point U is undefined on that axis; regular replay
     * cannot substitute for the branch/iso-curve replacement performed in healing.
     * @param {object} line Transferred working line and physical interval.
     * @param {object} surface Toroidal support in source coordinates.
     * @returns {boolean} Whether every line point has a unique radial direction.
     */
    static #hasRegularToroidalLineProjection(line, surface) {
        const relative = line.curve.origin.map((value, axis) => value - surface.origin[axis] * line.scale)
        /**
         * Evaluates a XYZ dot product in component order.
         * @param {unknown[]} first First sequence in the calculation.
         * @param {unknown[]} second Second sequence in the calculation.
         * @returns {number} Value.
         */
        const dot = (first, second) => first[0] * second[0] + first[1] * second[1] + first[2] * second[2]
        const x = dot(relative, surface.xAxis)
        const y = dot(relative, surface.yAxis)
        const dx = dot(line.curve.direction, surface.xAxis)
        const dy = dot(line.curve.direction, surface.yAxis)
        const radialSquare = dx * dx + dy * dy
        const [first, last] = NumericOrder.ascending(line.range)
        const parameter = radialSquare > 0 ? Math.max(first, Math.min(last, -(x * dx + y * dy) / radialSquare)) : first
        const nearestX = x + parameter * dx
        const nearestY = y + parameter * dy
        // Linear tolerance in working length units.
        return nearestX * nearestX + nearestY * nearestY >= 1e-7 * 1e-7
    }
}

const TAU = Math.PI * 2
