import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { PcurveEndpoints } from './endpoint-utils.mjs'
import { WirePcurveSupport } from './wire-support.mjs'
import { BsplineBasis } from '../../../brep/surfaces/bspline/evaluation/basis-evaluation.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry, GeometryMath } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { validateBentPcurve } from './bending-validation.mjs'
import { resolveTransferredCurveVertexTolerance } from '../wires/transferred-vertex-tolerance.mjs'
import { selectLackingPcurveFix } from './lacking-pcurve-fix.mjs'
import { buildDegeneratedPcurveSamples } from './degenerated-pcurve.mjs'

/** Repairs wire junctions and reconciles shared pcurve endpoints. */
export class PcurveWireHealing {
    /**
     * Applies wire gap repair for a connected B-spline-surface wire.
     *
     * Wire repair measures the shared vertex tolerance in 3D, converts it to the owning surface's U/V
     * resolution, and validates proposed endpoint-pole changes against the 3D curves before choosing
     * pcurve bending or vertex-tolerance increase. Keeping this operation before the mesh-repair
     * ownership pass preserves the accepted endpoint-pole influence on interior pcurve samples.
     *
     * @param {{position: number[], uv: number[], parameter?: number, pcurve?: object|null}[][]} rawEdgeSampleChains
     *     Source pcurve samples, in topological edge order. Bends modify copies only.
     * @param {object[]} edges Source-oriented topological edge occurrences in the same order.
     * @param {object} surface Owning support, with resolution in its own parameter coordinates.
     * @param {{lengthUnitScale?: number, repairPrecision?: number, modelPrecision?: number, surfaceProjectionResult?: object,
     *     closedPcurveEdgeIds?: Set<number>, periodOpenWire?: boolean, vertexToleranceById?: Map<number, number>,
     *     edgeToleranceById?: Map<number, number>}} settings Working scale and precision, optional projection output,
     *     seam classification and shared source-unit tolerances. Accepted repairs can increase the supplied tolerances.
     * @param {boolean} [reverseWire=false] Whether the forward face reverses the source wire.
     * @returns {{edges: object[], chains: object[][], fixedJunctionCount: number, insertedJunctionCount: number}}
     *     Repaired wire in source order, including any inserted degeneracies and the count of accepted bends.
     */
    static fixOrderedLackingPcurveJunctions(rawEdgeSampleChains, edges, surface, settings, reverseWire = false) {
        if (reverseWire) {
            // Topology repair inserts edges into its face-oriented ordered wire data. Restoring
            // source orientation must also reverse the new edge's physical pcurve.
            const fixed = PcurveWireHealing.fixOrderedLackingPcurveJunctions(
                rawEdgeSampleChains.toReversed().map((chain) => chain.toReversed()),
                edges.toReversed().map(PcurveWireHealing.#reverseSourceEdge),
                surface,
                settings
            )
            return {
                ...fixed,
                edges: fixed.edges.toReversed().map(PcurveWireHealing.#reverseSourceEdge),
                chains: fixed.chains.toReversed().map((chain) => chain.toReversed())
            }
        }
        // Wire gap detection compares first derivative endpoints against twice the maximum U/V resolution.
        // Topological tolerance starts at linear tolerance. B-spline surface parameter resolution multiplies
        // by fixed nonnegative inverse derivative bounds. On an unbounded cone V resolution is the working
        // distance. This gives a lower bound before projecting either incident vertex onto its curve.
        const canReject =
            StepMeshingScope.getUnobservedGeometryState(surface) &&
            !settings?.surfaceProjectionResult &&
            (surface.type === 'bspline_surface' || surface.type === 'cone')
        let minimumGap
        let fixedJunctionCount = 0
        const missingEdgeIndexes = new Set()
        const sourceChains = rawEdgeSampleChains.map((samples, sourceIndex) => ({
            samples,
            sourceIndex
        }))
        const fixedChains = PcurveWireHealing.averageCoincidentBoundaryChainJunctionUvs(sourceChains, {
            // Wire gap repair also tests both ends of one physical closed edge after notched edge repair.
            allowSingleEdge: edges.length === 1 && Number.isFinite(edges[0].startVertexId) && edges[0].startVertexId === edges[0].endVertexId,
            endpointUv: PcurveWireHealing.#resolveLackingPcurveEndpointUv,
            /**
             * Verifies the incident gap, publishes any tolerance changes and records missing edges.
             * @param {object} previousSample Last sample of the preceding oriented chain.
             * @param {object} currentSample First sample of the current oriented chain.
             * @param {number} previousChainIndex Index of the previous occurrence, wrapping around at the start.
             * @param {number} currentChainIndex Index of the current occurrence.
             * @param {{samples: object[]}[]} chains Working chains with any earlier bends applied.
             * @returns {boolean} True if the caller should bend both pcurve poles at this junction.
             */
            shouldAverage: (previousSample, currentSample, previousChainIndex, currentChainIndex, chains) => {
                // Wire gap detection reads adaptor first derivative, independently of the discretized
                // Point evaluation polygon. Preserve the polygon unless a bend is accepted.
                const previousUv = PcurveWireHealing.#resolveLackingPcurveEndpointUv(previousSample)
                const currentUv = PcurveWireHealing.#resolveLackingPcurveEndpointUv(currentSample)
                // Face repair joins period-open wires with a seam before its
                // second wire pass enables wire gap repair. The two original latitude
                // endpoints are incident to that seam, not directly to each other.
                if (settings?.periodOpenWire && currentChainIndex === 0) {
                    return false
                }
                const sharedVertexId = PcurveWireHealing.#resolveSharedEdgeVertexId(edges[previousChainIndex], edges[currentChainIndex])
                if (!Number.isFinite(sharedVertexId)) {
                    return false
                }

                const baseTolerance = 1e-7 / Math.max(Number(settings?.lengthUnitScale) || 1, 1e-18)
                const gap2d = Math.hypot(previousUv[0] - currentUv[0], previousUv[1] - currentUv[1])
                if (canReject) {
                    minimumGap ??=
                        2 *
                        Math.max(
                            WirePcurveSupport.resolvePcurveResolution(surface, 0, baseTolerance, settings),
                            WirePcurveSupport.resolvePcurveResolution(surface, 1, baseTolerance, settings)
                        )
                    // Equality still needs the transferred vertex tolerance and the full repair decision.
                    if (gap2d < minimumGap) {
                        return false
                    }
                }
                const tolerance3d = Math.max(
                    Number(settings?.vertexToleranceById?.get?.(sharedVertexId)) || 0,
                    resolveTransferredCurveVertexTolerance(
                        edges[previousChainIndex],
                        edges[currentChainIndex],
                        sharedVertexId,
                        baseTolerance,
                        settings
                    )
                )
                const tolerance2d =
                    2 *
                    Math.max(
                        WirePcurveSupport.resolvePcurveResolution(surface, 0, tolerance3d, settings),
                        WirePcurveSupport.resolvePcurveResolution(surface, 1, tolerance3d, settings)
                    )
                if (globalThis.process?.env?.TRACE_CAD_PCURVE_LACKING === '1') {
                    console.error(
                        'TRACE_PCURVE_LACKING',
                        JSON.stringify({
                            previousEdge: edges[previousChainIndex].id,
                            currentEdge: edges[currentChainIndex].id,
                            sharedVertexId,
                            tolerance3d,
                            tolerance2d,
                            gap2d,
                            retainedVertexTolerance: Number(settings?.vertexToleranceById?.get?.(sharedVertexId)) || 0,
                            previousUv,
                            currentUv
                        })
                    )
                }
                if (!(tolerance2d > 0 && gap2d >= tolerance2d)) {
                    return false
                }
                previousSample = { ...previousSample, uv: previousUv }
                currentSample = { ...currentSample, uv: currentUv }
                const targetUv = previousSample.uv.map((value, axis) => (value + currentSample.uv[axis]) * 0.5)
                const previousEdge = edges[previousChainIndex]
                const currentEdge = edges[currentChainIndex]
                const hasSeam = settings.closedPcurveEdgeIds?.has(previousEdge.id) || settings.closedPcurveEdgeIds?.has(currentEdge.id)
                const previousBendTolerance = hasSeam ? Infinity : validateBentPcurve(
                    previousEdge,
                    chains[previousChainIndex].samples,
                    previousSample,
                    targetUv,
                    surface,
                    settings
                )
                const currentBendTolerance = hasSeam ? Infinity : validateBentPcurve(
                    currentEdge,
                    chains[currentChainIndex].samples,
                    currentSample,
                    targetUv,
                    surface,
                    settings
                )
                const previousTolerance = Math.max(baseTolerance, Number(settings?.edgeToleranceById?.get?.(previousEdge.id)) || 0)
                const currentTolerance = Math.max(baseTolerance, Number(settings?.edgeToleranceById?.get?.(currentEdge.id)) || 0)
                const increaseTolerance = (tolerance3d * gap2d) / tolerance2d
                // The default maximum 3D repair tolerance is one working millimetre.
                const maximumTolerance = 1 / Math.max(Number(settings?.lengthUnitScale) || 1, 1e-18)
                const repair = selectLackingPcurveFix(
                    surface,
                    {
                        previous: previousSample,
                        current: currentSample,
                        previousVertex: previousEdge.endVertexId === sharedVertexId ? previousEdge.end : previousEdge.start,
                        currentVertex: currentEdge.startVertexId === sharedVertexId ? currentEdge.start : currentEdge.end,
                        tolerance: tolerance3d,
                        increaseTolerance,
                        precision: Number(settings?.repairPrecision) || Number(settings?.modelPrecision) || baseTolerance,
                        maximumTolerance,
                        bendTolerances: [previousBendTolerance, currentBendTolerance],
                        edgeTolerances: [previousTolerance, currentTolerance]
                    },
                    settings
                )
                if (globalThis.process?.env?.TRACE_CAD_PCURVE_LACKING === '1') {
                    console.error(
                        'TRACE_PCURVE_LACKING_REPAIR',
                        JSON.stringify({
                            previousEdge: previousEdge.id,
                            currentEdge: currentEdge.id,
                            repair,
                            increaseTolerance,
                            precision: settings.repairPrecision ?? settings.modelPrecision,
                            bend: [previousBendTolerance, currentBendTolerance],
                            edgeTolerances: [previousTolerance, currentTolerance]
                        })
                    )
                }
                const { operation } = repair
                if (operation === 'degenerated' && !previousEdge.degenerated && !currentEdge.degenerated) {
                    missingEdgeIndexes.add(currentChainIndex)
                }
                const shouldBend = operation === 'bend'
                if (shouldBend) {
                    fixedJunctionCount += 1
                    // Wire gap repair stores each accepted bend tolerance
                    // on its edge and both endpoint vertices before visiting later wires.
                    for (const [edge, tolerance] of [
                        [previousEdge, previousBendTolerance],
                        [currentEdge, currentBendTolerance]
                    ]) {
                        PcurveWireHealing.#increaseHealingTolerance(settings?.edgeToleranceById, edge.id, tolerance)
                        PcurveWireHealing.#increaseHealingTolerance(settings?.vertexToleranceById, edge.startVertexId, tolerance)
                        PcurveWireHealing.#increaseHealingTolerance(settings?.vertexToleranceById, edge.endVertexId, tolerance)
                    }
                }
                if (repair.increaseTolerance !== undefined) {
                    // The tolerance-only repair retains both pcurves. Its
                    // 1.001 safety factor is visible to every subsequent owner.
                    PcurveWireHealing.#increaseHealingTolerance(settings?.vertexToleranceById, sharedVertexId, repair.vertexTolerance ?? 1.001 * repair.increaseTolerance)
                }
                return shouldBend
            }
        })
        const resultEdges = []
        const resultChains = []
        for (let index = 0; index < edges.length; index += 1) {
            if (missingEdgeIndexes.has(index)) {
                const previousIndex = (index + edges.length - 1) % edges.length
                const previous = fixedChains[previousIndex].samples.at(-1)
                const current = fixedChains[index].samples[0]
                resultEdges.push({
                    id: null,
                    curveType: 'DEGENERATED',
                    degenerated: true,
                    curveMatchesEdgeOrientation: true,
                    sameSense: true,
                    startVertexId: edges[previousIndex].endVertexId,
                    endVertexId: edges[index].startVertexId,
                    start: previous.position,
                    end: current.position
                })
                resultChains.push(buildDegeneratedPcurveSamples(previous, current))
            }
            resultEdges.push(edges[index])
            resultChains.push(fixedChains[index].samples)
        }
        return { edges: resultEdges, chains: resultChains, fixedJunctionCount, insertedJunctionCount: missingEdgeIndexes.size }
    }

    /**
     * Bends face-local pcurve endpoints to the midpoint at selected coincident chain junctions.
     *
     * The wire fixer converts supported pcurves to B-splines and moves their endpoint poles. The
     * endpoint-pole delta therefore also affects retained interior samples through the B-spline basis.
     *
     * @param {{samples: {position: number[], uv: number[], parameter?: number, pcurve?: object}[]}[]} orientedEdgeSampleChains Oriented per-edge sample chains.
     * @param {{endpointUv?: (sample: object) => number[], shouldAverage?: (previousSample: object, currentSample: object, previousChainIndex: number, currentChainIndex: number, chains: object[]) => boolean}} [options={}] Optional gap and validation predicate.
     * @returns {{samples: {position: number[], uv: number[], parameter?: number, pcurve?: object}[]}[]} Cloned chains with selected junctions bent.
     */
    static averageCoincidentBoundaryChainJunctionUvs(orientedEdgeSampleChains, options = {}) {
        if ((orientedEdgeSampleChains?.length ?? 0) < (options.allowSingleEdge ? 1 : 2)) {
            return orientedEdgeSampleChains ?? []
        }

        const harmonizedChains = orientedEdgeSampleChains.map((chain) => ({
            ...chain,
            samples: (chain?.samples ?? []).map((sample) => PcurveEndpoints.cloneBoundaryChainSample(sample))
        }))

        for (let chainIndex = 0; chainIndex < harmonizedChains.length; chainIndex += 1) {
            const previousSamples = harmonizedChains[(chainIndex + harmonizedChains.length - 1) % harmonizedChains.length]?.samples ?? []
            const currentSamples = harmonizedChains[chainIndex]?.samples ?? []
            const previousSample = previousSamples[previousSamples.length - 1]
            const currentSample = currentSamples[0]
            if (!PcurveWireHealing.#shouldAverageCoincidentBoundaryChainJunction(previousSample, currentSample)) {
                continue
            }
            const previousChainIndex = (chainIndex + harmonizedChains.length - 1) % harmonizedChains.length
            if (
                typeof options?.shouldAverage === 'function' &&
                !options.shouldAverage(previousSample, currentSample, previousChainIndex, chainIndex, harmonizedChains)
            ) {
                continue
            }

            const previousUv = options.endpointUv?.(previousSample) ?? previousSample.uv
            const currentUv = options.endpointUv?.(currentSample) ?? currentSample.uv
            const uvDistance = Math.hypot(previousUv[0] - currentUv[0], previousUv[1] - currentUv[1])
            const averagedUv = [(previousUv[0] + currentUv[0]) * 0.5, (previousUv[1] + currentUv[1]) * 0.5]
            if (currentSamples === previousSamples) {
                // Both pcurve endpoint adjustment calls start from the original representation.
                // When E1 and E2 are the same edge, edge update(E2) publishes its independent candidate last.
                PcurveWireHealing.#applyPcurveEndpointDeltaToChainSamples(currentSamples, currentSample, averagedUv)
                continue
            }
            PcurveWireHealing.#applyPcurveEndpointDeltaToChainSamples(previousSamples, previousSample, averagedUv)
            PcurveWireHealing.#applyPcurveEndpointDeltaToChainSamples(currentSamples, currentSample, averagedUv)
            previousSample.uv = averagedUv.slice()
            currentSample.uv = averagedUv.slice()
            if (uvDistance > 1e-9) {
                previousSample.averagedPcurveJunction = true
                currentSample.averagedPcurveJunction = true
            }
        }

        return harmonizedChains
    }

    /**
     * Reverses one topological occurrence while retaining its physical curve parameterization.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `vertexTolerances`, `transferredVertexTolerances`, `end`.
     * @returns {object} Value.
     */
    static #reverseSourceEdge(edge) {
        return {
            ...edge,
            start: edge.end,
            end: edge.start,
            startVertexId: edge.endVertexId,
            endVertexId: edge.startVertexId,
            curveMatchesEdgeOrientation: edge.curveMatchesEdgeOrientation === false,
            ...(edge.vertexTolerances ? { vertexTolerances: edge.vertexTolerances.toReversed() } : {}),
            ...(edge.transferredVertexTolerances ? { transferredVertexTolerances: edge.transferredVertexTolerances.toReversed() } : {})
        }
    }

    /**
     * Applies topology builder's monotone tolerance update to a shared topological identity.
     * @param {Map<unknown, unknown>} tolerances Tolerances used by the operation.
     * @param {number|null} id Identity used to look up or register this item.
     * @param {number} value Input value to evaluate or validate.
     * @returns {void}
     */
    static #increaseHealingTolerance(tolerances, id, value) {
        if (tolerances instanceof Map && Number.isFinite(id) && Number.isFinite(value)) {
            tolerances.set(id, Math.max(tolerances.get(id) ?? 0, value))
        }
    }

    /**
     * Finds the topological vertex shared by two adjacent source edges.
     *
     * @param {object|null} previousEdge Previous edge.
     * @param {object|null} currentEdge Current edge.
     * @returns {number|null} Shared STEP vertex id.
     * @private
     */
    static #resolveSharedEdgeVertexId(previousEdge, currentEdge) {
        // Wire gap detection joins the previous end vertex to the next start vertex.
        if (Number.isFinite(previousEdge?.endVertexId) && previousEdge.endVertexId === currentEdge?.startVertexId) {
            return previousEdge.endVertexId
        }
        const previousVertexIds = [previousEdge?.startVertexId, previousEdge?.endVertexId]
        const currentVertexIds = new Set([currentEdge?.startVertexId, currentEdge?.endVertexId].filter(Number.isFinite))
        return previousVertexIds.find((vertexId) => Number.isFinite(vertexId) && currentVertexIds.has(vertexId)) ?? null
    }

    /**
     * Reads the endpoint point from wire gap detection's first derivative adaptor.
     * A degree-one curve can retain a different last bit from its point evaluation endpoint pole;
     * that distinction enters the midpoint passed to pcurve endpoint adjustment.
     * @param {object} sample Retained pcurve sample and physical curve parameter.
     * @returns {number[]} Analysis-only UV, without changing the meshing polygon.
     */
    static #resolveLackingPcurveEndpointUv(sample) {
        const pcurve = sample?.pcurve
        const curve = pcurve?.workingUnitPcurve ?? pcurve
        if (curve?.type !== 'bspline_curve' || !Number.isFinite(sample.parameter)) {
            return sample.uv
        }
        const knots = curve.knotVector
        const domain = [knots[curve.degree], knots[knots.length - curve.degree - 1]]
        const point = BsplineCurve.evaluateDerivatives(curve, sample.parameter, 1, { clampParameter: false, adaptorBounds: domain })[0]
        return point.slice(0, 2).map((value, axis) => value / (pcurve.parameterScaleFactor?.[axis] ?? 1))
    }

    /**
     * Applies a moved endpoint control pole to all retained samples from the same pcurve.
     *
     * @param {{uv: number[], parameter?: number, pcurve?: object}[]} chainSamples Samples from one oriented edge chain.
     * @param {{uv: number[], parameter?: number, pcurve?: object}|null} endpointSample Endpoint sample whose pcurve endpoint is averaged.
     * @param {number[]} averagedUv Averaged endpoint UV.
     * @private
     * @returns {void}
     */
    static #applyPcurveEndpointDeltaToChainSamples(chainSamples, endpointSample, averagedUv) {
        if (
            !endpointSample?.pcurve ||
            !Number.isFinite(endpointSample.parameter) ||
            !Array.isArray(endpointSample.uv) ||
            !Array.isArray(averagedUv)
        ) {
            return
        }

        const sourcePcurve = endpointSample.pcurve
        const bentPcurve = PcurveWireHealing.#buildBentEndpointPcurve(sourcePcurve, endpointSample.parameter, averagedUv)
        if (bentPcurve) {
            // Pcurve endpoint adjustment stores the changed curve on a copied edge. 2D tessellation evaluates
            // that representation at every retained parameter, including later endpoint bends.
            for (const sample of chainSamples) {
                if (sample.pcurve === sourcePcurve && Number.isFinite(sample.parameter)) {
                    sample.pcurve = bentPcurve
                    sample.uv = BsplineCurve.evaluatePoint(bentPcurve, sample.parameter).slice(0, 2)
                }
            }
            return
        }

        const controlTarget = PcurveEndpoints.resolveEndpointControlTarget(endpointSample.pcurve, endpointSample.parameter)
        if (!controlTarget) {
            return
        }

        const deltaU = averagedUv[0] - endpointSample.uv[0]
        const deltaV = averagedUv[1] - endpointSample.uv[1]
        if (!Number.isFinite(deltaU) || !Number.isFinite(deltaV) || (Math.abs(deltaU) <= 0 && Math.abs(deltaV) <= 0)) {
            return
        }

        for (const sample of chainSamples ?? []) {
            if (sample?.pcurve !== endpointSample.pcurve || !Number.isFinite(sample.parameter) || !Array.isArray(sample.uv)) {
                continue
            }

            const weight = PcurveWireHealing.#evaluatePcurveEndpointBasisWeight(controlTarget, sample.parameter)
            if (Number.isFinite(weight) && Math.abs(weight) > 0) {
                sample.uv = [sample.uv[0] + deltaU * weight, sample.uv[1] + deltaV * weight]
            }
        }
    }

    /**
     * Copies a retained pcurve and moves a clamped endpoint as wire repair does.
     *
     * 2D geometry conversion represents a trimmed line as a degree-one B-spline. Keeping that
     * representation after the first bend makes subsequent bends operate on its changed poles.
     *
     * @param {object} pcurve Retained line or B-spline pcurve.
     * @param {number} parameter Parameter of the endpoint being moved.
     * @param {number[]} targetUv Accepted endpoint position.
     * @returns {object|null} Copied B-spline with the moved endpoint, or null for a segmented representation.
     * @private
     */
    static #buildBentEndpointPcurve(pcurve, parameter, targetUv) {
        const domain = pcurve?.domain
        if (!Array.isArray(domain) || domain.length !== 2 || !domain.every(Number.isFinite) || domain[0] >= domain[1]) {
            return null
        }
        let curve
        if (pcurve.type === 'line') {
            curve = {
                type: 'bspline_curve',
                degree: 1,
                controlPoints: domain.map((value) => CurveGeometry.evaluatePoint(pcurve, value).slice(0, 2)),
                knotVector: [domain[0], domain[0], domain[1], domain[1]],
                weights: null,
                domain: domain.slice()
            }
        } else if (pcurve.type === 'bspline_curve' && pcurve.controlPoints?.length >= 2) {
            curve = { ...pcurve, controlPoints: pcurve.controlPoints.map((point) => point.slice()) }
        } else {
            return null
        }
        const poleIndex =
            Math.abs(parameter - domain[0]) < 1e-9 ? 0 : Math.abs(parameter - domain[1]) < 1e-9 ? curve.controlPoints.length - 1 : -1
        if (poleIndex < 0) {
            return null
        }
        curve.controlPoints[poleIndex] = targetUv.slice(0, 2)
        return curve
    }

    /**
     * Evaluates one endpoint control pole's influence at a pcurve parameter.
     *
     * @param {{curve: object, controlIndex: number}} controlTarget Endpoint control target.
     * @param {number} parameter Pcurve parameter.
     * @returns {number} Basis influence for the endpoint control point.
     * @private
     */
    static #evaluatePcurveEndpointBasisWeight(controlTarget, parameter) {
        const curve = controlTarget?.curve
        if (curve?.type !== 'bspline_curve' || !Number.isInteger(controlTarget?.controlIndex)) {
            return 0
        }

        const controlPointCount = curve.controlPoints?.length ?? 0
        const degree = Math.max(1, Math.min(Number(curve.degree) || 1, controlPointCount - 1))
        const domain = PcurveEndpoints.resolveBsplineDomain(curve)
        if (!domain || controlPointCount < 2 || !Array.isArray(curve.knotVector)) {
            return 0
        }

        const tolerance = Math.max(Math.abs(domain[1] - domain[0]) * 1e-9, 1e-12)
        if (parameter < domain[0] - tolerance || parameter > domain[1] + tolerance) {
            return 0
        }

        const clampedParameter = Math.min(Math.max(parameter, domain[0]), domain[1])
        const span = GeometryMath.findBsplineSpan(curve.knotVector, controlPointCount - 1, degree, clampedParameter)
        const localIndex = controlTarget.controlIndex - (span - degree)
        if (localIndex < 0 || localIndex > degree) {
            return 0
        }

        const basis = BsplineBasis.evaluateBasisFunctions(curve.knotVector, span, clampedParameter, degree)
        if (!Array.isArray(curve.weights)) {
            return basis[localIndex] ?? 0
        }

        let denominator = 0
        for (let basisIndex = 0; basisIndex <= degree; basisIndex += 1) {
            denominator += (basis[basisIndex] ?? 0) * (curve.weights[span - degree + basisIndex] ?? 1)
        }
        return Math.abs(denominator) > 1e-18 ? ((basis[localIndex] ?? 0) * (curve.weights[controlTarget.controlIndex] ?? 1)) / denominator : 0
    }

    /**
     * Reports whether two adjacent samples are one topological classifier vertex.
     *
     * @param {{position: number[], uv: number[]}|null} previousSample Previous edge terminal sample.
     * @param {{position: number[], uv: number[]}|null} currentSample Current edge first sample.
     * @returns {boolean} Whether the junction is eligible for pcurve bending.
     * @private
     */
    static #shouldAverageCoincidentBoundaryChainJunction(previousSample, currentSample) {
        if (!previousSample || !currentSample || !Array.isArray(previousSample.uv) || !Array.isArray(currentSample.uv)) {
            return false
        }

        // The caller validates topological vertex identity and surface-derived tolerances. A fixed
        // UV-distance cap cannot express either condition across different surface parameter units.
        return previousSample.uv.every(Number.isFinite) && currentSample.uv.every(Number.isFinite)
    }
}
