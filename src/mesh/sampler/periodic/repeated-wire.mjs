import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { BsplineEvaluationTrace } from '../../../brep/surfaces/bspline/evaluation/evaluation-trace-context.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'
import { hasCallbackSetting } from '../sampling/callback-settings.mjs'

/**
 * Shares one owner's repaired wires between visits that would repeat the identical repair.
 *
 * Face repair heals a face once and every later algorithm reads the pcurves stored on its edges.
 * The importer derives those pcurves on demand instead, so each shared edge, tolerance pass and
 * mesh job asks for the same owner again. A repeated repair has one effect besides its result: it
 * leaves the endpoint UVs of its last projections on the per-occurrence continuation states.
 *
 * A retained repair is therefore a transition. It records the endpoint UVs of every continuation it
 * read, as they were before its own first access, and the endpoint UVs it left behind. It applies
 * only where all recorded inputs still hold, and then leaves the same endpoint UVs again. Endpoint UVs
 * that a repair replaced without reading them are no input. A predecessor that a repair had to project
 * first counts as found, because the projection stays with the predecessor and is not run again.
 *
 * The inputs are compared, never assumed. A repair receives only the settings of the transfer, and these
 * are compared field by field. Each repair also collects the edge occurrences it visits, including those
 * of the earlier owners whose seam cuts it applies, with all their own fields, the working coordinates
 * registered for their vertices, their owner lists and the healed tolerances of the edge and its
 * vertices. A repair that reads anything else is not retained.
 */
export class RepeatedWire {
    /**
     * Inputs collected for the innermost repair in progress.
     * @type {import('./types.mjs').RepeatedWireReads|null}
     */
    static #reads = null
    // Recorded in place of endpoint UVs that a repair replaced without reading them.
    static #REPLACED = Object.freeze([])
    // Exact-key caches of projected values, and the face-local projector, whose support is checked separately.
    // Membership in the healing path is collected per query, and its extent is compared on its own.
    static #UNCOMPARED_SETTINGS = new Set([
        'activeHealingFaceIds',
        'computedPointProjectionCache',
        'projectionGapCache',
        'stepEdgeParameterCache',
        'storedPcurveProjectionCache',
        'storedPcurveProjectionSurface',
        'toleranceCache'
    ])
    // Settings of later algorithms. STEP representation reader and face repair finish the pcurves of a shape before
    // Incremental meshing receives its deflections, before the document places its occurrences and before
    // any other owner of an edge is meshed. Repairs receive a record without these fields. They therefore
    // cannot depend on them, and visits that differ only here request the same repair.
    static #FOREIGN_SETTINGS = new Set([
        'angularDeflection',
        'averageBoundingBoxSize',
        'boundingBoxGap',
        'deferPlacedSourceBounds',
        'diagnostics',
        'documentAverageBoundingBoxSize',
        'documentBoundingBoxCenter',
        'documentBoundingBoxGap',
        'documentLinearDeflection',
        'documentMaxBoundingBoxSize',
        'documentMinimumCurveLength',
        'edgeOwnerSurfaceTypes',
        'edgePointOverrides',
        'edgeReplacementOrderById',
        'edgeSegmentOverrides',
        'extrusionLengthRatio',
        'extrusionWorkingTransfer',
        'faceShapeToleranceById',
        'indexedOutput',
        'linearDeflection',
        'linearDeflectionRatio',
        'linearDeflectionType',
        'maxBoundingBoxSize',
        'minimumCurveLength',
        'faceChordTolerance',
        'generatedShapeIds',
        'owningFace',
        'pcurveBoundingFaces',
        'retainedPcurveEvaluations',
        'shapeAverageBoundingBoxSize',
        'computedShapeBoundingBoxCenter',
        'shapeBoundingBoxGap',
        'shapeLinearDeflection',
        'shapeMaxBoundingBoxSize',
        'shapeMinimumCurveLength',
        'supportTransform',
        'triangulationWorkingLocation',
        'wireFixToleranceState',
        'workingDeflectionSource',
        'workingLinearDeflection',
        'workingMinimumCurveLength',
        'workingMinimumCurveLengthSource',
        'workingSurfaceTransform',
        'occurrenceAverageBoundingBoxSize',
        'occurrenceBoundingBoxCenter',
        'occurrenceBoundingBoxGap',
        'occurrenceLinearDeflection',
        'occurrenceMaxBoundingBoxSize',
        'occurrenceMinimumCurveLength',
        'occurrenceSurfaceTransform',
        'occurrenceWorkingSurfaceTransform',
        'planeAngleUnitScale',
        'polyloopTransfer',
        'relativeLinearDeflection',
        'replacedVertexIds',
        'scale',
        'shapeBoundingBoxCenter',
        'skipEdgeAmplification',
        'targetLengthUnit',
        'topologyAverageBoundingBoxSize',
        'topologyBoundingBoxCenter',
        'topologyBoundingBoxGap',
        'topologyLinearDeflection',
        'topologyMaxBoundingBoxSize',
        'topologyMinimumCurveLength',
        'usesEdgeGateMeshingSettings',
        'vertexReplacementOrderById'
    ])

    /**
     * Records that the repair in progress depends on state outside the compared inputs.
     * @returns {void}
     */
    static markOpenRead() {
        if (RepeatedWire.#reads) {
            RepeatedWire.#reads.open = true
        }
    }

    /**
     * Records an edge occurrence read by the repair in progress.
     * @param {object} edge Transferred occurrence.
     * @param {object} settings Settings holding the owner and tolerance maps used with this occurrence.
     * @returns {void}
     */
    static readEdge(edge, settings) {
        const reads = RepeatedWire.#reads
        if (reads) {
            if (RepeatedWire.#sharesMaps(reads.settings, settings)) {
                RepeatedWire.#collectEdge(reads, edge)
            } else {
                reads.open = true
            }
        }
    }

    /**
     * Records that the repair in progress depends on which continuation an occurrence has, not yet on its endpoint UVs.
     * @param {import('./types.mjs').ProjectorContinuation} continuation Per-occurrence projector state.
     * @returns {void}
     */
    static visitContinuation(continuation) {
        const continuations = RepeatedWire.#reads?.continuations
        if (continuations && !continuations.has(continuation)) {
            continuations.set(continuation, undefined)
        }
    }

    /**
     * Records the endpoint UVs of a projector continuation that the repair in progress is about to read.
     * @param {import('./types.mjs').ProjectorContinuation|null|undefined} continuation Per-occurrence projector state.
     * @returns {void}
     */
    static readContinuation(continuation) {
        const reads = RepeatedWire.#reads
        if (reads && continuation) {
            if (continuation.preparing) {
                reads.open = true
            } else if (reads.continuations.get(continuation) === undefined) {
                reads.continuations.set(continuation, continuation.endpointUvs)
            }
        }
    }

    /**
     * Records that the repair in progress assigns the endpoint UVs of its own projection. Unless it read the
     * previous ones before, they are no input: the projection starts from its predecessors only.
     * @param {import('./types.mjs').ProjectorContinuation} continuation State about to receive its final endpoint UVs.
     * @returns {void}
     */
    static writeContinuation(continuation) {
        const reads = RepeatedWire.#reads
        if (reads) {
            RepeatedWire.#collectWrite(reads, continuation)
        }
    }

    /**
     * Starts the first projection of a predecessor whose endpoint UVs the repair in progress requires.
     * @param {import('./types.mjs').ProjectorContinuation} continuation Predecessor without endpoint UVs.
     * @returns {import('./types.mjs').ProjectorContinuation|null} Enclosing preparation to pass to `endPreparation`.
     */
    static beginPreparation(continuation) {
        const reads = RepeatedWire.#reads
        const enclosing = reads?.preparation ?? null
        if (reads) {
            reads.preparation = continuation
        }
        continuation.preparing = true
        return enclosing
    }

    /**
     * Completes the first projection of a predecessor. A later repair finds the endpoint UVs in place and skips
     * the projection, so the repair in progress is recorded as if it had found them as well.
     * @param {import('./types.mjs').ProjectorContinuation} continuation Prepared predecessor.
     * @param {import('./types.mjs').ProjectorContinuation|null} enclosing Result of the matching `beginPreparation`.
     * @returns {void}
     */
    static endPreparation(continuation, enclosing) {
        continuation.preparing = false
        const reads = RepeatedWire.#reads
        if (reads) {
            reads.preparation = enclosing
            if (continuation.endpointUvs) {
                reads.continuations.set(continuation, continuation.endpointUvs)
            } else {
                // Without a projection the next request prepares this predecessor again from its current edge.
                reads.open = true
            }
        }
    }

    /**
     * Retires a continuation before its occurrence receives another one. Repairs that read it are not repeated.
     * @param {import('./types.mjs').ProjectorContinuation|undefined} continuation Previous state, or undefined for a new occurrence.
     * @returns {void}
     */
    static replaceContinuation(continuation) {
        if (continuation) {
            continuation.replaced = true
        }
    }

    /**
     * Reads whether a face belongs to the active topology replacement path, and records the answer for the repair in progress.
     * @param {object} settings Settings with the optional active healing path.
     * @param {number} faceId Face identity.
     * @returns {boolean} Whether this face is already being healed.
     */
    static isHealing(settings, faceId) {
        const healing = settings.activeHealingFaceIds?.has(faceId) === true
        RepeatedWire.#reads?.healing.set(faceId, healing)
        return healing
    }

    /**
     * Tests whether new endpoint UVs would leave a continuation with the values it already holds.
     * @param {(number[]|null)[]|null} retained Endpoint UVs owned by the continuation.
     * @param {unknown[]|null} endpointUvs Endpoint UVs about to be copied, where a missing endpoint is not an array.
     * @returns {boolean} Whether coordinates and working-unit provenance agree at every endpoint.
     */
    static sameEndpoints(retained, endpointUvs) {
        if (retained === endpointUvs) {
            return true
        }
        if (!retained || !endpointUvs || retained.length !== endpointUvs.length) {
            return false
        }
        for (let index = 0; index < retained.length; index += 1) {
            const uv = endpointUvs[index]
            if (Array.isArray(uv) ? !retained[index] || !WorkingUv.repeatsClone(uv, retained[index]) : retained[index]) {
                return false
            }
        }
        return true
    }

    /**
     * Returns the retained result of an identical repair, or runs the repair and retains what it can repeat.
     * The result is shared: callers read it and copy whatever they translate.
     * @template T
     * @param {string} kind Name of the repair, separating results of different shape on one support.
     * @param {object} surface Transferred support that owns the pcurves. Its private state keeps the results for this import.
     * @param {object[]} edges Edge occurrences in the order the repair visits them.
     * @param {unknown[]} context Scalar or identity inputs of the repair beyond `settings`, in a fixed order.
     * @param {object} settings Transfer units, precision and owner context passed to the repair.
     * @param {function(object): T} repair Performs the repair with exactly these inputs and the settings it receives,
     *     which lack the fields of later algorithms when the result can be retained.
     * @returns {T} New or previously retained result.
     */
    static resolve(kind, surface, edges, context, settings, repair) {
        const comparable = edges.length > 0 && RepeatedWire.#isComparable(surface, settings)
        const state = comparable ? StepMeshingScope.getUnobservedGeometryState(surface) : null
        if (!state) {
            RepeatedWire.markOpenRead()
            return repair(settings)
        }
        const inputs = [...context, settings.activeHealingFaceIds && settings.activeHealingFaceIds.size > 0]
        const repairSettings = {}
        for (const key of Object.keys(settings)) {
            // Wire validation receives the rail policy in the periodic repair's context.
            // A torus never consults that policy, and sets its own face ID before visiting donors.
            // Neither repair depends on the decision or identity of an enclosing owner.
            if (
                RepeatedWire.#FOREIGN_SETTINGS.has(key) ||
                ((kind === 'periodic' || kind === 'torus') && key === 'includeSingleClosedRail') ||
                (kind === 'periodic' && key === 'ownerFaceId')
            ) {
                continue
            }
            const value = settings[key]
            repairSettings[key] = value
            if (!RepeatedWire.#UNCOMPARED_SETTINGS.has(key)) {
                inputs.push(key, value)
            }
        }
        const kinds = (state.repeatedWires ??= new Map())
        let records = kinds.get(kind)?.get(edges[0])
        for (const record of records ?? []) {
            if (RepeatedWire.#matches(record, edges, inputs, settings)) {
                RepeatedWire.#repeatReads(record.reads, record.writes)
                for (const [continuation, endpointUvs] of record.writes) {
                    continuation.endpointUvs = endpointUvs
                }
                return record.result
            }
        }
        const outer = RepeatedWire.#reads
        const reads = { settings, edges: new Map(), continuations: new Map(), healing: new Map(), preparation: null, open: false }
        let result
        let writes = null
        RepeatedWire.#reads = reads
        try {
            for (const edge of edges) {
                RepeatedWire.#collectEdge(reads, edge)
            }
            result = repair(repairSettings)
            writes = reads.open ? null : RepeatedWire.#collectWrites(reads.continuations)
        } finally {
            RepeatedWire.#reads = outer
            RepeatedWire.#repeatReads(reads, writes)
        }
        if (writes) {
            records = kinds.get(kind) ?? new Map()
            kinds.set(kind, records)
            const record = { edges: edges.slice(), inputs, reads, writes, result }
            if (records.has(edges[0])) {
                records.get(edges[0]).push(record)
            } else {
                records.set(edges[0], [record])
            }
        }
        return result
    }

    /**
     * Limits sharing to a synchronous private import whose projector state is held by the continuations.
     * Supplied occurrences, completed evaluations and a projector bound to this support carry their own history.
     * Symbol keys address output sinks of the enclosing transfer.
     * @param {object} surface Support of the repaired wire.
     * @param {object} settings Projection settings of the current visit.
     * @returns {boolean} Whether the inputs can be compared with a retained repair.
     */
    static #isComparable(surface, settings) {
        if (
            settings.periodicPcurveOccurrences ||
            settings.sphericalProjectionContext ||
            (settings.storedPcurveProjectionCache &&
                (!settings.storedPcurveProjectionSurface || settings.storedPcurveProjectionSurface === surface)) ||
            settings.debugNewton ||
            Object.getOwnPropertySymbols(settings).length > 0 ||
            !StepMeshingScope.hasPrivateStepGeometryInput(surface) ||
            PcurveCache.isProjectionTracing() ||
            hasCallbackSetting(settings)
        ) {
            return false
        }
        const flags = BsplineEvaluationTrace.resolveTraceFlags()
        return !flags.curveCache && !flags.isoCache
    }

    /**
     * Adds the inputs and the replaced endpoint UVs of a nested repair to the repair that requested it.
     * A nested visit extends the healing path by the faces of its callers. An answer that differs from the
     * outer path therefore follows from those callers alone and is no input of the outer repair.
     * @param {import('./types.mjs').RepeatedWireReads} reads Inputs of the nested repair.
     * @param {import('./types.mjs').RepeatedWireRecord['writes']|null} writes Endpoint UVs the nested repair left behind, or null
     *     when it cannot be repeated.
     * @returns {void}
     */
    static #repeatReads(reads, writes) {
        const outer = RepeatedWire.#reads
        if (!outer) {
            return
        }
        if (!writes || !RepeatedWire.#sharesMaps(outer.settings, reads.settings)) {
            outer.open = true
            return
        }
        for (const [edge, entry] of reads.edges) {
            if (!outer.edges.has(edge)) {
                outer.edges.set(edge, entry)
            }
        }
        for (const [continuation, endpointUvs] of reads.continuations) {
            if (outer.continuations.get(continuation) === undefined) {
                outer.continuations.set(continuation, endpointUvs)
            }
        }
        for (const [continuation] of writes) {
            RepeatedWire.#collectWrite(outer, continuation)
        }
        for (const [faceId, healing] of reads.healing) {
            if ((outer.settings.activeHealingFaceIds?.has(faceId) === true) === healing) {
                outer.healing.set(faceId, healing)
            }
        }
    }

    /**
     * Adds one replacement of endpoint UVs to a repair.
     * @param {import('./types.mjs').RepeatedWireReads} reads Repair that replaces the endpoint UVs.
     * @param {import('./types.mjs').ProjectorContinuation} continuation State that receives them.
     * @returns {void}
     */
    static #collectWrite(reads, continuation) {
        if (reads.preparation && reads.preparation !== continuation) {
            // The first projection of a predecessor is skipped later, and this replacement with it.
            reads.open = true
        }
        if (reads.continuations.get(continuation) === undefined) {
            reads.continuations.set(continuation, RepeatedWire.#REPLACED)
        }
    }

    /**
     * Lists the endpoint UVs a completed repair left behind.
     * @param {import('./types.mjs').RepeatedWireReads['continuations']} continuations Continuations with the endpoint UVs read first.
     * @returns {import('./types.mjs').RepeatedWireRecord['writes']|null} Changed continuations with their final endpoint UVs, or null
     *     when the repair found an occurrence without endpoint UVs, which cannot happen again.
     */
    static #collectWrites(continuations) {
        const writes = []
        for (const [continuation, before] of continuations) {
            const after = continuation.endpointUvs
            if (before !== undefined && after !== before) {
                if (!before) {
                    return null
                }
                writes.push([continuation, after])
            }
        }
        return writes
    }

    /**
     * Tests whether two settings records resolve edge owners and healed tolerances through the same maps.
     * @param {object} first First settings record.
     * @param {object} second Second settings record.
     * @returns {boolean} Whether a recorded entry can be checked against either record.
     */
    static #sharesMaps(first, second) {
        return (
            first.edgeOwnerSamplingInputs === second.edgeOwnerSamplingInputs &&
            first.edgeToleranceById === second.edgeToleranceById &&
            first.vertexToleranceById === second.vertexToleranceById
        )
    }

    /**
     * Captures the current fields of one occurrence once per repair.
     * @param {import('./types.mjs').RepeatedWireReads} reads Inputs of the current repair.
     * @param {object} edge Transferred occurrence.
     * @returns {void}
     */
    static #collectEdge({ settings, edges }, edge) {
        if (edges.has(edge)) {
            return
        }
        const keys = Object.keys(edge)
        edges.set(edge, {
            keys,
            values: keys.map((key) => edge[key]),
            start: WorkingPoint.registration(edge.start),
            end: WorkingPoint.registration(edge.end),
            owners: settings.edgeOwnerSamplingInputs?.get(edge.id),
            edgeTolerance: settings.edgeToleranceById?.get(edge.id),
            startTolerance: settings.vertexToleranceById?.get(edge.startVertexId),
            endTolerance: settings.vertexToleranceById?.get(edge.endVertexId)
        })
    }

    /**
     * Compares every recorded input by SameValue, which keeps signed zeros and NaN distinct from other numbers.
     * @param {import('./types.mjs').RepeatedWireRecord} record Retained repair.
     * @param {object[]} edges Current edge occurrences.
     * @param {unknown[]} inputs Current additional inputs followed by the compared setting names and values.
     * @param {object} settings Current settings holding the healing path and the owner and tolerance maps.
     * @returns {boolean} Whether the repair would read identical inputs.
     */
    static #matches(record, edges, inputs, settings) {
        if (record.edges.length !== edges.length || record.inputs.length !== inputs.length) {
            return false
        }
        for (let index = 0; index < edges.length; index += 1) {
            if (record.edges[index] !== edges[index]) {
                return false
            }
        }
        for (let index = 0; index < inputs.length; index += 1) {
            if (!Object.is(record.inputs[index], inputs[index])) {
                return false
            }
        }
        for (const [faceId, healing] of record.reads.healing) {
            if ((settings.activeHealingFaceIds?.has(faceId) === true) !== healing) {
                return false
            }
        }
        for (const [continuation, endpointUvs] of record.reads.continuations) {
            if (
                continuation.replaced ||
                continuation.preparing ||
                (endpointUvs !== undefined &&
                    endpointUvs !== RepeatedWire.#REPLACED &&
                    !RepeatedWire.sameEndpoints(endpointUvs, continuation.endpointUvs))
            ) {
                return false
            }
        }
        for (const [edge, entry] of record.reads.edges) {
            if (!RepeatedWire.#matchesEdge(edge, entry, settings)) {
                return false
            }
        }
        return true
    }

    /**
     * Compares the working coordinates that a repair obtains from a vertex with those it obtained before.
     * Every reader of a repair multiplies an unregistered vertex by the working scale itself. Meshing the
     * edge registers exactly these products, so their first registration changes no input.
     * @param {number[]} point Current vertex position.
     * @param {object|undefined} previous Registration recorded for this position array.
     * @returns {boolean} Whether a repair reads the same working coordinates.
     */
    static #sameRegistration(point, previous) {
        const current = WorkingPoint.registration(point)
        return current === previous || (RepeatedWire.#readsAsScaled(point, current) && RepeatedWire.#readsAsScaled(point, previous))
    }

    /**
     * Tests whether a registration holds nothing beyond the scaled coordinates of its vertex.
     * @param {number[]} point Current vertex position.
     * @param {object|undefined} registration Registration of this position array, or undefined without one.
     * @returns {boolean} Whether a reader gets the products it would calculate without the registration.
     */
    static #readsAsScaled(point, registration) {
        if (!registration) {
            return true
        }
        const { coordinates, workingPoint, scale, physicalVertex, registeredPoint, location } = registration
        if (physicalVertex || registeredPoint || location || workingPoint.length !== point.length) {
            return false
        }
        for (let axis = 0; axis < point.length; axis += 1) {
            if (!Object.is(coordinates[axis], point[axis]) || !Object.is(workingPoint[axis], point[axis] * scale)) {
                return false
            }
        }
        return true
    }

    /**
     * Compares one edge occurrence with its recorded fields, vertex registrations, owners and healed tolerances.
     * Topology repairs and tolerance publications assign new values to edge fields and map entries, so identity
     * of the field values covers replaced vertices, ranges, curves and tolerance pairs.
     * @param {object} edge Transferred occurrence.
     * @param {import('./types.mjs').RepeatedWireEdge} entry Recorded state.
     * @param {object} settings Current settings holding the owner and tolerance maps.
     * @returns {boolean} Whether the occurrence and its shared records are unchanged.
     */
    static #matchesEdge(edge, entry, settings) {
        const { keys, values } = entry
        const current = Object.keys(edge)
        if (current.length !== keys.length) {
            return false
        }
        for (let index = 0; index < keys.length; index += 1) {
            if (current[index] !== keys[index] || !Object.is(edge[keys[index]], values[index])) {
                return false
            }
        }
        return (
            RepeatedWire.#sameRegistration(edge.start, entry.start) &&
            RepeatedWire.#sameRegistration(edge.end, entry.end) &&
            settings.edgeOwnerSamplingInputs?.get(edge.id) === entry.owners &&
            Object.is(settings.edgeToleranceById?.get(edge.id), entry.edgeTolerance) &&
            Object.is(settings.vertexToleranceById?.get(edge.startVertexId), entry.startTolerance) &&
            Object.is(settings.vertexToleranceById?.get(edge.endVertexId), entry.endTolerance)
        )
    }
}
