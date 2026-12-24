import { StepMeshingScope } from '../../../brep/transfer/step-meshing-scope.mjs'
import { EllipseExtrema } from '../../../brep/surfaces/analytic/conics.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/edge-ranges.mjs'
import { CircularCurveParameters } from '../../../brep/curves/curve-projection.mjs'
import { EllipseSampleParameters, CircleSampleParameters } from '../sampling/edge-sample-parameters.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineEvaluationTrace } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { WorkingPoint, WorkingUv } from '../geometry/working-point.mjs'
import { hasCallbackSetting } from '../sampling/edge-settings.mjs'

const UV_COINCIDENCE_TOLERANCE = 1e-9

/**
 * Resolves the increasing basis-curve domain behind one oriented periodic edge occurrence.
 *
 * @param {object} edge Topological edge descriptor.
 * @param {object} curve Circle or ellipse descriptor.
 * @param {{lengthUnitScale?: number, modelPrecision?: number}} settings Working length scale and source-unit transfer precision.
 * @returns {number[]|null} Increasing basis-curve domain.
 * @private
 */
export function resolvePeriodicAnalyticEdgeDomain(edge, curve, settings) {
    const retainedRange = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
    if (retainedRange) {
        return retainedRange
    }
    const scale = Math.max(Number(settings?.lengthUnitScale) || 1, 1e-12)
    const precision = curve?.type === 'circle' ? (Number(settings?.modelPrecision) || 1e-3 / scale) * scale : 0
    const reversed = edge?.curveMatchesEdgeOrientation === false
    const firstPoint = reversed ? edge.end : edge?.start
    const lastPoint = reversed ? edge.start : edge?.end
    const state = StepMeshingScope.getUnobservedGeometryState(curve)
    const previous = state?.periodicEdgeDomain
    // STEP edge transfer binds the physical edge and its increasing
    // Analytic curve evaluation interval once. The interval survives an occurrence reversal. A
    // Topology replacement vertex replacement, new transfer factor or precision can change it.
    if (
        previous && previous.scale === scale && previous.precision === precision &&
        sameVertex(previous.start, firstPoint) && sameVertex(previous.end, lastPoint)
    ) {
        return [previous.first, previous.last]
    }
    let first = resolveTransferredAnalyticPointParameter(curve, firstPoint, scale, precision)
    let last = resolveTransferredAnalyticPointParameter(curve, lastPoint, scale, precision)
    if (!Number.isFinite(first) || !Number.isFinite(last)) {
        return null
    }
    if (first >= last) {
        // Periodic interval adjustment retains a positive interval for a full seam.
        const period = Math.PI * 2
        first -= Math.floor(first / period) * period
        if (period - first < UV_COINCIDENCE_TOLERANCE) {
            first -= period
        }
        last -= Math.floor((last - first) / period) * period
        if (last - first < UV_COINCIDENCE_TOLERANCE) {
            last += period
        }
    }
    if (state && firstPoint.length === 3 && lastPoint.length === 3) {
        state.periodicEdgeDomain = { scale, precision, start: firstPoint.slice(), end: lastPoint.slice(), first, last }
    }
    return [first, last]
}

/**
 * Checks the coordinates that generated a previously transferred curve interval.
 * @param {number[]} saved Coordinates retained in the private transfer scope.
 * @param {number[]|undefined} point Current oriented vertex in document coordinates.
 * @returns {boolean} Whether all three coordinates agree, including the sign of zero.
 */
function sameVertex(saved, point) {
    if (!Array.isArray(point) || point.length !== 3) {
        return false
    }
    for (let axis = 0; axis < 3; axis += 1) {
        const stored = saved[axis]
        const current = point[axis]
        // SameValue spelled as comparisons, so the coordinates stay unboxed instead of becoming heap numbers
        // for an Object.is() call: strictly equal values differ only as +0 and -0, whose reciprocals have
        // opposite signs, and unequal values agree only when both are NaN.
        if (stored === current) {
            if (stored === 0 && 1 / stored !== 1 / current) {
                return false
            }
        } else if (stored === stored || current === current) {
            return false
        }
    }
    return true
}

/**
 * Resolves one transferred analytic-curve endpoint parameter with surface projection arithmetic.
 *
 * STEP circle bounds are established by point-to-curve projection, whose analytic path first
 * translates the scaled vertex into the circle plane and then calls signed angle about a reference direction. That
 * operation order is measurably different from directly taking `atan2` after an algebraically
 * equivalent projection. Ellipses use analytic point-to-curve distance extrema's analytical/quartic root path.
 *
 * @param {object} curve Circle or ellipse descriptor in source units.
 * @param {number[]} point Source-unit endpoint.
 * @param {number} scale STEP source-to-working length scale.
 * @param {number} precision Circle transfer precision in working length units.
 * @returns {number} Transferred basis-curve parameter.
 * @private
 */
function resolveTransferredAnalyticPointParameter(curve, point, scale, precision) {
    if (!Array.isArray(point)) {
        return NaN
    }
    if (curve?.type !== 'circle') {
        const workingCurve = {
            ...curve,
            origin: curve.origin.map((component) => component * scale),
            majorRadius: curve.majorRadius * scale,
            minorRadius: curve.minorRadius * scale
        }
        return EllipseExtrema.resolveEllipseClosestParameter(
            workingCurve,
            point.map((component) => component * scale)
        )
    }

    // Analytic point-to-curve distance extrema converts its fixed working-unit distance tolerance to a radius-dependent
    // angular tolerance. Share the same projection and periodic adjustment as the 3D edge path.
    const workingCurve = {
        ...curve,
        origin: curve.origin.map((component) => component * scale),
        radius: curve.radius * scale
    }
    return CircularCurveParameters.projectTransferParameter(workingCurve, point.map((component) => component * scale), precision)
}

/** Unwraps sampled UV loops and normalizes coordinates against periodic support. */
export class PeriodicUv {
    /**
     * Wraps a parameter into the positive natural period.
     * @param {number} parameter Periodic parameter.
     * @param {number} period Period length.
     * @returns {number} Equivalent parameter from 0 to below the period.
     */
    static wrapPositive(parameter, period) {
        const wrapped = parameter % period
        return wrapped < 0 ? wrapped + period : wrapped
    }

    /**
     * Measures the shortest distance between two periodic parameters.
     * @param {number} first First parameter.
     * @param {number} second Second parameter.
     * @param {number} period Period length.
     * @returns {number} Distance of at most half a period.
     */
    static measureDistance(first, second, period) {
        const delta = Math.abs(first - second) % period
        return Math.min(delta, period - delta)
    }

    /**
     * Unwraps periodic U coordinates so a trimmed cylinder/cone loop stays continuous across the seam.
     *
     * @param {object} surface Analytic surface descriptor.
     * @param {{position: number[], uv: number[]}[]} loopSamples Sampled loop values.
     * @returns {number[][]} Continuous UV loop.
     * @internal
     */
    static unwrapLoopUvs(surface, loopSamples) {
        if (surface?.type === 'torus') {
            return PeriodicUv.unwrapCoordinates(loopSamples, [true, true])
        }

        if (surface?.type !== 'cylinder' && surface?.type !== 'cone' && surface?.type !== 'sphere') {
            return loopSamples.map((sample) => sample.uv.slice())
        }

        return PeriodicUv.unwrapCoordinates(loopSamples, [true, false])
    }

    /**
     * Unwraps periodic loop coordinates dimension-by-dimension.
     *
     * @param {{uv: number[]}[]} loopSamples Sampled loop values.
     * @param {boolean[]} periodicAxes Periodicity flags for UV axes.
     * @param {{preserveDirectedBranch?: boolean}} [options={}] Optional full-period branch behavior.
     * @returns {number[][]} Continuous UV loop.
     * @internal
     */
    static unwrapCoordinates(loopSamples, periodicAxes, options = {}) {
        const unwrapped = []
        let previousUv = null
        for (const sample of loopSamples) {
            const currentUv = sample.uv.slice()
            if (previousUv !== null) {
                for (let axisIndex = 0; axisIndex < periodicAxes.length; axisIndex += 1) {
                    if (!periodicAxes[axisIndex]) {
                        continue
                    }
                    while (currentUv[axisIndex] - previousUv[axisIndex] > Math.PI) {
                        currentUv[axisIndex] -= Math.PI * 2
                    }
                    while (currentUv[axisIndex] - previousUv[axisIndex] < -Math.PI) {
                        currentUv[axisIndex] += Math.PI * 2
                    }
                }
            }
            unwrapped.push(currentUv)
            previousUv = currentUv
        }

        if (options?.preserveDirectedBranch !== true) {
            for (let axisIndex = 0; axisIndex < periodicAxes.length; axisIndex += 1) {
                if (!periodicAxes[axisIndex]) {
                    continue
                }
                PeriodicUv.#minimizeAxisSpan(unwrapped, axisIndex)
            }
        }

        return unwrapped
    }

    /**
     * Re-centers one periodic UV axis onto the minimum-span interval that covers all samples.
     *
     * Sequential seam unwrapping keeps neighboring points continuous, but it can still leave the whole
     * loop offset across an arbitrary branch cut. Choosing the interval opposite the largest circular gap
     * implements the periodic pcurve filtering more closely and keeps toroidal trim spans compact.
     *
     * @param {number[][]} uvs Mutable UV coordinates.
     * @param {number} axisIndex Periodic axis index.
     * @returns {void}
     * @private
     */
    static #minimizeAxisSpan(uvs, axisIndex) {
        if ((uvs?.length ?? 0) < 2) {
            return
        }

        const period = Math.PI * 2
        const normalized = uvs.map((uv, index) => ({
            index,
            value: PeriodicUv.normalizeValue(uv[axisIndex], period)
        }))
        const sorted = normalized.slice().sort((left, right) => left.value - right.value)
        let cutValue = sorted[0].value
        let bestGap = -1

        for (let index = 0; index < sorted.length; index += 1) {
            const current = sorted[index].value
            const next = index === sorted.length - 1 ? sorted[0].value + period : sorted[index + 1].value
            const gap = next - current
            if (gap > bestGap) {
                bestGap = gap
                cutValue = next >= period ? next - period : next
            }
        }

        const moved = normalized.map(({ value }) => {
            let coordinate = value
            while (coordinate < cutValue - 1e-9) {
                coordinate += period
            }
            return coordinate
        })
        // A chain that runs all the way around the surface covers the cut. It must not be torn apart there.
        const shift = Math.round((moved[0] - uvs[0][axisIndex]) / period)
        if (moved.some((coordinate, index) => Math.round((coordinate - uvs[index][axisIndex]) / period) !== shift)) {
            return
        }
        uvs.forEach((uv, index) => {
            uv[axisIndex] = moved[index]
        })
    }

    /**
     * Normalizes one periodic coordinate into the `[0, period)` interval.
     *
     * @param {number} value Periodic coordinate.
     * @param {number} period Wrap period.
     * @returns {number} Normalized coordinate.
     * @internal
     */
    static normalizeValue(value, period) {
        let normalized = value % period
        if (normalized < 0) {
            normalized += period
        }
        const seamTolerance = Math.max(Math.abs(period) * 1e-12, 1e-12)
        if (Math.abs(normalized) <= seamTolerance || Math.abs(period - normalized) <= seamTolerance) {
            return 0
        }
        return normalized
    }
}

/**
 * Converts a closed physical conic polygon to its edge occurrence traversal.
 * Edge discretization stores increasing 3D curve parameters; endpoint coordinates alone cannot
 * distinguish the two occurrences of a closed edge. Retained interior parameters
 * establish its direction before pcurve sampling assigns the endpoint parameters.
 * @param {object} edge Topological edge occurrence.
 * @param {number[][]} positions Polygon including both closing endpoint samples.
 * @returns {number[][]} Polygon in topological occurrence order.
 */
export function orientClosedAnalyticPolygon(edge, positions) {
    if (positions.length < 4 || !edge.start.every((value, axis) => value === edge.end[axis])) {
        return positions
    }
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    const read =
        curve?.type === 'circle' ? CircleSampleParameters.getRetainedParameter : curve?.type === 'ellipse' ? EllipseSampleParameters.getRetainedParameter : null
    if (!read) {
        return positions
    }
    const first = read(positions[1], curve),
        last = read(positions.at(-2), curve)
    if (!Number.isFinite(first) || !Number.isFinite(last) || first === last) {
        return positions
    }
    return first < last !== (edge.curveMatchesEdgeOrientation !== false) ? positions.toReversed() : positions
}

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
     * @param {object[][]} wires Edge occurrences of each wire in the order the repair visits them.
     * @param {unknown[]} context Scalar or identity inputs of the repair beyond `settings`, in a fixed order.
     * @param {object} settings Transfer units, precision and owner context passed to the repair.
     * @param {function(object): T} repair Performs the repair with exactly these inputs and the settings it receives,
     *     which lack the fields of later algorithms when the result can be retained.
     * @returns {T} New or previously retained result.
     */
    static resolve(kind, surface, wires, context, settings, repair) {
        const first = wires.find((edges) => edges.length > 0)?.[0]
        const comparable = first !== undefined && RepeatedWire.#isComparable(surface, settings)
        const state = comparable ? StepMeshingScope.getUnobservedGeometryState(surface) : null
        if (!state) {
            RepeatedWire.markOpenRead()
            return repair(settings)
        }
        const inputs = [...context]
        const repairSettings = RepeatedWire.#selectSettings(kind, settings, inputs)
        const kinds = (state.repeatedWires ??= new Map())
        let records = kinds.get(kind)?.get(first)
        for (const record of records ?? []) {
            if (RepeatedWire.#matches(record, wires, inputs, settings)) {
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
            for (const edge of wires.flat()) {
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
            const record = { wires: wires.slice(), edges: wires.flat(), inputs, reads, writes, result, compared: null }
            if (records.has(first)) {
                records.get(first).push(record)
            } else {
                records.set(first, [record])
            }
        }
        return result
    }

    /**
     * Copies the settings that a repair receives, and lists those that decide its result.
     * @param {string} kind Name of the repair.
     * @param {object} settings Settings of the current visit.
     * @param {unknown[]} inputs List to which the healing path and the compared names and values are added.
     * @returns {object} Settings without the fields of later algorithms.
     */
    static #selectSettings(kind, settings, inputs) {
        inputs.push(settings.activeHealingFaceIds && settings.activeHealingFaceIds.size > 0)
        const repairSettings = {}
        for (const key of Object.keys(settings)) {
            // Wire validation receives the rail policy in the periodic repair's context. A torus and a sphere never consult it.
            // Only the wire of a torus reads the owner in the settings, which its visit has replaced by its own face.
            // No repair depends on the decision or identity of an enclosing owner.
            if (
                RepeatedWire.#FOREIGN_SETTINGS.has(key) ||
                key === 'includeSingleClosedRail' ||
                (kind !== 'torus' && key === 'ownerFaceId')
            ) {
                continue
            }
            const value = settings[key]
            repairSettings[key] = value
            if (!RepeatedWire.#UNCOMPARED_SETTINGS.has(key)) {
                inputs.push(key, value)
            }
        }
        return repairSettings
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
     * @param {object[][]} wires Current edge occurrences of each wire.
     * @param {unknown[]} inputs Current additional inputs followed by the compared setting names and values.
     * @param {object} settings Current settings holding the healing path and the owner and tolerance maps.
     * @returns {boolean} Whether the repair would read identical inputs.
     */
    static #matches(record, wires, inputs, settings) {
        // All edges of a face ask for the same wires. Once the topology is complete, an unchanged list still holds unchanged edges.
        const isFinal = StepMeshingScope.hasCompleteTopology()
        const isCompared = isFinal && record.compared !== null && RepeatedWire.#sharesMaps(record.compared, settings)
        if (
            record.inputs.length !== inputs.length ||
            record.wires.length !== wires.length ||
            (!(isCompared && wires.every((edges, index) => edges === record.wires[index])) && !RepeatedWire.#listsEdges(record, wires))
        ) {
            return false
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
        if (isCompared) {
            return true
        }
        for (const [edge, entry] of record.reads.edges) {
            if (!RepeatedWire.#matchesEdge(edge, entry, settings)) {
                return false
            }
        }
        record.compared = isFinal ? settings : null
        return true
    }

    /**
     * Tests whether wires consist of the recorded occurrences in the same order.
     * @param {import('./types.mjs').RepeatedWireRecord} record Retained repair.
     * @param {object[][]} wires Current edge occurrences of each wire.
     * @returns {boolean} Whether all occurrences are the same.
     */
    static #listsEdges({ edges }, wires) {
        let count = 0
        for (const wire of wires) {
            for (const edge of wire) {
                if (edges[count] !== edge) {
                    return false
                }
                count += 1
            }
        }
        return count === edges.length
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
