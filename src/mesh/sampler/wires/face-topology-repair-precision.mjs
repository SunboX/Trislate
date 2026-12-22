import { TransferredEdgeRange } from '../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepEdgeParameters } from '../../../brep/transfer/edge-parameter.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { transferCurveGeometry } from '../../../brep/transfer/parametric-edge-transfer.mjs'
import { resolveToleranceCurveDescriptor, resolveTrimmedCurveParameterRange } from '../geometry/bounds/curve-parameters.mjs'

// Corrected precision by the identity from `getPrecisionOwner`: a chain of {scale, saved, value, next} records,
// one per distinct (scale, saved) pair. Faces normally see a single pair, so a lookup is one comparison.
const precisionByFace = new WeakMap()

// Last input and result of roundToSixDigits(). Equal inputs give equal results, so a hit is exact.
let lastRoundedInput = NaN
let lastRoundedOutput = NaN

/**
 * Adjusts the wire projection tolerance to the shortest retained edge on a face.
 *
 * Minimum edge size measures the bounding-box diagonal of each retained 3D
 * curve's first, middle and last points. The face temporarily uses half the
 * smallest size, multiplied by the 1.00001 guard, when it is above linear tolerance
 * and below the saved topology-repair precision. Transfer precision remains independent.
 * @param {object|null} face Topological face before wire healing.
 * @param {object} settings Working-unit and projection settings.
 * @returns {object} Original settings or settings with corrected topology-repair precision.
 */
export function resolveFaceRepairSettings(face, settings) {
    if (!face || (!Array.isArray(face.bounds) && !Array.isArray(face.faceBoundEdges))) {
        return settings
    }
    const scale = Math.max(Number(settings?.workingLengthScale ?? settings?.lengthUnitScale) || 1, 1e-12)
    const current = resolveCurrentRepairPrecision(settings, scale)
    // Representation unit selection resets precision for every representation.
    // Retain that scope even when an assembly combines several representations in one meshing job.
    const hasTransferPrecision = Object.hasOwn(face, 'representationPrecision')
    const transferPrecision = hasTransferPrecision ? Number(face.representationPrecision) || 1e-3 / scale : settings?.modelPrecision
    const saved = hasTransferPrecision
        ? roundToSixDigits(transferPrecision * scale)
        : Number(settings?.workingBaseRepairPrecision) || current
    let corrected = saved
    // Accept a correction only if it lies strictly between
    // the linear tolerance and the saved precision.
    if (saved > 1e-7) {
        // The pair is compared with SameValueZero, the relation of the former `${scale}|${saved}`
        // Map key: String() spells both zeros alike and is otherwise injective on numbers.
        const owner = getPrecisionOwner(face)
        const first = precisionByFace.get(owner)
        let entry = first
        while (entry !== undefined && !(sameValueZero(entry.scale, scale) && sameValueZero(entry.saved, saved))) {
            entry = entry.next
        }
        if (entry === undefined) {
            const size = resolveFaceLeastEdgeSize(face, settings, scale)
            const candidate = Math.min(saved, size / 2) * 1.00001
            entry = { scale, saved, value: saved > candidate && candidate > 1e-7 ? candidate : saved, next: first }
            precisionByFace.set(owner, entry)
        }
        corrected = entry.value
    }
    if (
        corrected === current &&
        settings?.workingRepairPrecision === corrected &&
        settings?.repairPrecision === corrected / scale &&
        (!hasTransferPrecision || settings?.modelPrecision === transferPrecision)
    ) {
        return settings
    }
    return {
        ...settings,
        ...(hasTransferPrecision ? { modelPrecision: transferPrecision } : {}),
        repairPrecision: corrected / scale,
        workingRepairPrecision: corrected,
        workingBaseRepairPrecision: saved
    }
}

/**
 * Reads the topology-repair precision from which `resolveFaceRepairSettings` starts, without measuring any edge.
 * The correction only reduces it, so the projections of the face never use a larger tolerance.
 * @param {object} face Face or owner record.
 * @param {object} settings Working-unit and projection settings.
 * @returns {number} Saved precision in working units.
 */
export function resolveSavedRepairPrecision(face, settings) {
    const scale = Math.max(Number(settings?.workingLengthScale ?? settings?.lengthUnitScale) || 1, 1e-12)
    return Object.hasOwn(face, 'representationPrecision')
        ? roundToSixDigits((Number(face.representationPrecision) || 1e-3 / scale) * scale)
        : Number(settings?.workingBaseRepairPrecision) || resolveCurrentRepairPrecision(settings, scale)
}

/**
 * Reads the precision of the current settings in working units.
 * @param {object} settings Working-unit and projection settings.
 * @param {number} scale Working units per source coordinate unit.
 * @returns {number} Retained working precision, or the source precision rounded to six significant digits.
 */
function resolveCurrentRepairPrecision(settings, scale) {
    return (
        Number(settings?.workingRepairPrecision) ||
        roundToSixDigits((Number(settings?.repairPrecision ?? settings?.modelPrecision) || 1e-7 / scale) * scale)
    )
}

/**
 * Reads the corrected precisions already retained for a face.
 * @param {object} face Face or owner record.
 * @returns {object|undefined} Immutable record chain for `agreesWithRetainedRepairPrecision`, or undefined when none was resolved.
 */
export function getRetainedRepairPrecision(face) {
    return precisionByFace.get(getPrecisionOwner(face))
}

/**
 * Tests whether a face would reuse the precisions that another record of the same face resolved.
 * A precision that the face has not resolved yet follows from its current edges and cannot disagree here.
 * @param {object} face Face or owner record.
 * @param {object|undefined} retained Chain read by `getRetainedRepairPrecision` from the other record.
 * @returns {boolean} Whether no shared working scale and saved precision has two different corrections.
 */
export function agreesWithRetainedRepairPrecision(face, retained) {
    for (let own = precisionByFace.get(getPrecisionOwner(face)); own !== undefined; own = own.next) {
        for (let other = retained; other !== undefined; other = other.next) {
            if (sameValueZero(own.scale, other.scale) && sameValueZero(own.saved, other.saved) && !Object.is(own.value, other.value)) {
                return false
            }
        }
    }
    return true
}

/**
 * Selects the object whose identity stands for the measured edges of a face.
 * The mesher creates one owner record per edge of a face. All of them refer to the same read-only
 * wire table, so the first record to measure these edges answers for the others.
 * @param {object} face Face with `bounds`, or owner record with `faceBoundEdges`.
 * @returns {object} The face itself, or the wire table shared by its owner records.
 */
function getPrecisionOwner(face) {
    return face.bounds ? face : (face.faceBoundEdges ?? face)
}

/**
 * Measures minimum edge size after source-to-working coordinate conversion.
 * @param {object} face Topological face.
 * @param {object} settings Transfer settings.
 * @param {number} scale Working units per source coordinate unit.
 * @returns {number} Minimum edge-box diagonal, or infinity without usable curves.
 */
function resolveFaceLeastEdgeSize(face, settings, scale) {
    let minimumSquared = Infinity
    let faceSettings = null
    /**
     * Supplies the curve and parameter resolvers with settings in this face's working scale.
     * For a private edge they read the four fields below and cannot add a parameter cache to the frozen record,
     * which is therefore shared by the whole face. A foreign edge gets its own complete and extensible copy for every call.
     * @param {boolean} shared Whether the current edge belongs to the private STEP transfer.
     * @returns {object} Settings with `lengthUnitScale` set to the face's working scale.
     */
    const resolveLocal = (shared) => {
        if (!shared) {
            return { ...settings, lengthUnitScale: scale }
        }
        faceSettings ??= Object.freeze({
            lengthUnitScale: scale,
            modelPrecision: settings?.modelPrecision,
            stepEdgeParameterCache: settings?.stepEdgeParameterCache,
            surfaceProjectionResult: settings?.surfaceProjectionResult
        })
        return faceSettings
    }
    const bounds = face.bounds ?? face.faceBoundEdges.map((edges) => ({ edges }))
    for (const bound of bounds) {
        for (const edge of bound.edges ?? []) {
            // 3D line stores a normalized unit direction even when STEP's VECTOR has
            // another magnitude. Its retained boundary representation range is a physical distance.
            const source = AnalyticGeometry.describeCurve(edge.curve)
            const retained = getPrivateRepairBound(source, scale)
            const shared = retained !== null
            const curve = retained?.curve ?? resolveToleranceCurveDescriptor(source, resolveLocal(shared))
            if (retained) {
                retained.curve = curve
            }
            if (!curve) {
                continue
            }
            let range = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
            if (!range && curve.type === 'bspline_curve') {
                const startParameter = StepEdgeParameters.projectStepBsplineEdgeParameter(curve, edge.start, resolveLocal(shared))
                const endParameter = StepEdgeParameters.projectStepBsplineEdgeParameter(curve, edge.end, resolveLocal(shared))
                if (!Number.isFinite(startParameter) || !Number.isFinite(endParameter)) {
                    continue
                }
                // Array.prototype.sort with a numeric comparator moves the second finite
                // parameter first only when it is strictly smaller. Equal values, including
                // signed zeros, keep their projection order.
                range = endParameter < startParameter ? [endParameter, startParameter] : [startParameter, endParameter]
            }
            range ??= resolveTrimmedCurveParameterRange(edge, curve, resolveLocal(shared))
            if (!everyFinite(range)) {
                continue
            }
            // Topology repair measures the transferred 3D curve. Evaluating an
            // analytic curve in source units and scaling its points afterwards
            // rounds differently and changes the subsequent projection precision.
            const workingCurve = retained?.workingCurve ?? transferCurveGeometry(curve, scale)
            if (retained) {
                retained.workingCurve = workingCurve
            }
            const parameterScale = curve.type === 'line' || curve.type === 'parabola' ? scale : 1
            // Only the two retained bounds are measured below; read or scale them without a copy.
            const workingRange = TransferredEdgeRange.resolveWorkingEdgeParameterRange(edge, scale, 'curve')
            const firstParameter = workingRange ? workingRange[0] : range[0] * parameterScale
            const lastParameter = workingRange ? workingRange[1] : range[1] * parameterScale
            if (retained && Object.is(firstParameter, retained.first) && Object.is(lastParameter, retained.last)) {
                minimumSquared = Math.min(minimumSquared, retained.squaredSize)
                continue
            }
            const value = curve.type === 'bspline_curve' ? BsplineCurve.evaluateParametricPosition : CurveGeometry.evaluatePoint
            const first = value(workingCurve, firstParameter)
            const last = value(workingCurve, lastParameter)
            const middle = value(workingCurve, (lastParameter + firstParameter) / 2)
            const x = Math.max(first[0], last[0], middle[0]) - Math.min(first[0], last[0], middle[0])
            const y = Math.max(first[1], last[1], middle[1]) - Math.min(first[1], last[1], middle[1])
            const z = Math.max(first[2], last[2], middle[2]) - Math.min(first[2], last[2], middle[2])
            const squaredSize = x * x + y * y + z * z
            if (retained) {
                retained.first = firstParameter
                retained.last = lastParameter
                retained.squaredSize = squaredSize
            }
            minimumSquared = Math.min(minimumSquared, squaredSize)
        }
    }
    return Math.sqrt(minimumSquared)
}

/**
 * Computes `Number(value.toPrecision(6))`, the six-significant-digit precision that
 * Topology repair settings store, reusing the result of the previous call for an equal input.
 * Both zeros format as "0.00000" and NaN never equals itself, so a reused result is exact.
 * @param {number} value precision in working units.
 * @returns {number} Value rounded to six significant decimal digits.
 */
function roundToSixDigits(value) {
    if (value !== lastRoundedInput) {
        lastRoundedOutput = Number(value.toPrecision(6))
        lastRoundedInput = value
    }
    return lastRoundedOutput
}

/**
 * Tests two numbers with SameValueZero, the key relation of `Map`.
 * @param {number} first First number.
 * @param {number} second Second number.
 * @returns {boolean} Whether they are equal, treating both zeros alike and NaN as equal to NaN.
 */
function sameValueZero(first, second) {
    return first === second || (first !== first && second !== second)
}

/**
 * Applies `values.every(Number.isFinite)` without passing elements to a builtin callback:
 * it reads the length once and tests only present indices, so holes are skipped as `every` does.
 * @param {ArrayLike<unknown>} values Parameter range or other array.
 * @returns {boolean} Whether every present element is a finite number.
 */
function everyFinite(values) {
    const length = values.length
    for (let index = 0; index < length; index += 1) {
        if (index in values && !Number.isFinite(values[index])) {
            return false
        }
    }
    return true
}

/**
 * Keeps the transferred 3D curve and its last measured topology access interval private to
 * this STEP import. Topology repair reads shared edges through several incident faces. A new
 * Topology replacement range must be measured even when the underlying curve is unchanged.
 * @param {object|null} source Read-only source geometry.
 * @param {number} scale Working length units per document unit.
 * @returns {object|null} Private measurement storage, or null for a foreign curve.
 */
function getPrivateRepairBound(source, scale) {
    const state = StepMeshingScope.getUnobservedGeometryState(source)
    if (!state) {
        return null
    }
    if (state.repairBound?.scale !== scale) {
        state.repairBound = { scale }
    }
    return state.repairBound
}
