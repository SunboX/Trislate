import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/edge-ranges.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/step-meshing-scope.mjs'

/**
 * Reports whether a settings record carries a caller-supplied callback among its own enumerable values.
 *
 * Equivalent to `Object.values(settings).some((value) => typeof value === 'function')` without
 * materializing the value array of a meshing settings record (about sixty fields per call).
 * `for...in` visits the own enumerable string keys first, in the same order as Object.values.
 * Every own value is still read, in that order, after a callback is found, so accessor reads match
 * Object.values. Only a function value asks whether its key is inherited: a settings record rarely
 * holds one, and the ownership test costs several times the read that decides it.
 * @param {object} settings Meshing or projection settings.
 * @returns {boolean} Whether at least one own enumerable value is a function.
 * @throws {TypeError} When `settings` is null or undefined, as Object.values does.
 */
export function hasCallbackSetting(settings) {
    if (settings === null || settings === undefined) {
        throw new TypeError('Cannot convert undefined or null to object')
    }
    let found = false
    for (const key in settings) {
        if (typeof settings[key] === 'function' && Object.hasOwn(settings, key)) {
            found = true
        }
    }
    return found
}

/** Resolves per-edge deflection and tolerance settings. */
export class EdgeSamplingSettings {
    /** Distance fields of a split budget that the edge gate copies unchanged from the face settings. */
    static #splitBudgetPassThroughKeys = Object.freeze([
        'workingDeflectionSource',
        'workingLinearDeflection',
        'workingMinimumCurveLength',
        'workingMinimumCurveLengthSource'
    ])

    /**
     * Resolves the meshing settings used for topological edge classification.
     *
     * Face samplers normally keep the document-scoped budget for parity with existing JS meshing rules.
     * Edge tessellation, however, uses the placed free-shape deflection when assembly provides one.
     *
     * @param {{linearDeflection: number, minimumCurveLength?: number, averageBoundingBoxSize?: number, maxBoundingBoxSize?: number, occurrenceLinearDeflection?: number, occurrenceMinimumCurveLength?: number, occurrenceAverageBoundingBoxSize?: number, occurrenceMaxBoundingBoxSize?: number, occurrenceBoundingBoxGap?: number, occurrenceBoundingBoxCenter?: number[], shapeLinearDeflection?: number, shapeMinimumCurveLength?: number, shapeAverageBoundingBoxSize?: number, shapeMaxBoundingBoxSize?: number, shapeBoundingBoxGap?: number, computedShapeBoundingBoxCenter?: number[]}} settings Meshing settings.
     * @param {boolean} [budgetOnly=false] Whether only linear deflection and minimum curve length are needed.
     * @returns {{linearDeflection: number, minimumCurveLength?: number}} Effective edge budget, with all other settings retained unless only the budget was requested.
     */
    static resolveEdgeGateMeshingSettings(settings, budgetOnly = false) {
        const occurrenceLinearDeflection = Number(settings?.occurrenceLinearDeflection)
        if (Number.isFinite(occurrenceLinearDeflection)) {
            const linearDeflection = Math.max(occurrenceLinearDeflection, 1e-9)
            const minimumCurveLength = EdgeSamplingSettings.#scopeMinimumLength(settings.occurrenceMinimumCurveLength, occurrenceLinearDeflection)
            if (budgetOnly) {
                return { linearDeflection, minimumCurveLength }
            }
            const occurrenceAverageBoundingBoxSize = Number(settings?.occurrenceAverageBoundingBoxSize)
            const occurrenceBoundingBoxGap = Number(settings?.occurrenceBoundingBoxGap)
            return {
                ...settings,
                usesEdgeGateMeshingSettings: true,
                linearDeflection,
                minimumCurveLength,
                averageBoundingBoxSize: Number.isFinite(occurrenceAverageBoundingBoxSize)
                    ? occurrenceAverageBoundingBoxSize
                    : settings.averageBoundingBoxSize,
                maxBoundingBoxSize: Number.isFinite(Number(settings?.occurrenceMaxBoundingBoxSize))
                    ? settings.occurrenceMaxBoundingBoxSize
                    : settings.maxBoundingBoxSize,
                boundingBoxGap: Number.isFinite(occurrenceBoundingBoxGap) ? occurrenceBoundingBoxGap : settings.boundingBoxGap,
                shapeBoundingBoxCenter: Array.isArray(settings?.occurrenceBoundingBoxCenter)
                    ? settings.occurrenceBoundingBoxCenter
                    : settings.shapeBoundingBoxCenter
            }
        }

        const shapeLinearDeflection = Number(settings?.shapeLinearDeflection)
        if (!Number.isFinite(shapeLinearDeflection)) {
            return settings
        }

        return EdgeSamplingSettings.resolveTransferredShapeMeshingSettings(settings, budgetOnly)
    }

    /**
     * Resolves the edge-gate fields read by a curve-on-surface split, without copying the complete settings record.
     *
     * A split reads `linearDeflection` with `workingDeflectionSource` and `workingLinearDeflection`,
     * and `tangential deflection.workingSplitSettings` reads `minimumCurveLength` with the retained working minimum
     * and its source. `resolveEdgeGateMeshingSettings` either returns the settings record itself, which the
     * budget-only query then returns too, or a spread copy whose linear deflection and minimum curve length are the
     * budget-only values and whose other fields are the record's own enumerable values. None of the four working
     * fields is overridden there, so reading their own enumerable values directly yields the copy's values for a
     * plain data record, with an inherited or non-enumerable field absent as it is from a spread.
     * @param {object} settings Face meshing settings with optional occurrence or transferred-shape budgets.
     * @returns {{linearDeflection: number, minimumCurveLength?: number, workingDeflectionSource?: number, workingLinearDeflection?: number, workingMinimumCurveLength?: number, workingMinimumCurveLengthSource?: number}}
     *     The settings record itself, or a new record holding the edge budget and the retained working distances.
     */
    static resolveEdgeGateSplitBudget(settings) {
        const budget = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings, true)
        if (budget === settings) {
            return settings
        }
        const result = { linearDeflection: budget.linearDeflection, minimumCurveLength: budget.minimumCurveLength }
        for (const key of EdgeSamplingSettings.#splitBudgetPassThroughKeys) {
            result[key] = Object.prototype.propertyIsEnumerable.call(settings, key) ? settings[key] : undefined
        }
        return result
    }

    /**
     * Checks whether an occurrence's edge gate preserves every setting used to build a face's circle polygon.
     * The gate marker records an already selected budget. Its read must agree on both paths.
     * @param {object} settings Face-level meshing parameters and topology context.
     * @param {object|null} edgeGate Derived edge settings, or null outside a private wire walk.
     * @returns {boolean} Whether both contexts can use the same seam preparation.
     */
    static matchesEdgeGate(settings, edgeGate) {
        return edgeGate !== null && (
            edgeGate === settings ||
            (EdgeSamplingSettings.usesEdgeGateMeshingSettings(settings) &&
                Object.keys(edgeGate).every((key) => key === 'usesEdgeGateMeshingSettings' || Object.is(settings[key], edgeGate[key])))
        )
    }

    /**
     * Reports whether a settings object is already scoped to the topological edge budget.
     *
     * Some face paths copy occurrence-scoped values directly into `linearDeflection` before edge
     * sampling. Treat those as edge-gate settings even when the settings object was not created
     * by `resolveEdgeGateMeshingSettings()`.
     *
     * @param {{linearDeflection?: number, occurrenceLinearDeflection?: number, shapeLinearDeflection?: number, topologyLinearDeflection?: number, usesEdgeGateMeshingSettings?: boolean}|null|undefined} settings Meshing settings.
     * @returns {boolean} Whether the settings already represent the edge-gate budget.
     */
    static usesEdgeGateMeshingSettings(settings) {
        if (settings?.usesEdgeGateMeshingSettings === true) {
            return true
        }

        const linearDeflection = Number(settings?.linearDeflection)
        if (!Number.isFinite(linearDeflection)) {
            return false
        }

        return [settings?.occurrenceLinearDeflection, settings?.shapeLinearDeflection, settings?.topologyLinearDeflection].some(
            (candidate) => EdgeSamplingSettings.#matchesDeflectionBudget(linearDeflection, candidate)
        )
    }

    /**
     * Reports whether a settings object is already scoped to the precise curve tessellation budget.
     *
     * curve tessellator halves the edge deflection before calling
     * tangential deflection sampling. Some ruled-strip paths precompute that precise value before edge
     * sampling; those settings should not receive broad face/open-band floors.
     *
     * @param {{linearDeflection?: number, occurrenceLinearDeflection?: number, shapeLinearDeflection?: number, topologyLinearDeflection?: number, usesPreciseCurveMeshingSettings?: boolean}|null|undefined} settings Meshing settings.
     * @returns {boolean} Whether the settings already represent the precise curve budget.
     */
    static usesPreciseCurveMeshingSettings(settings) {
        if (settings?.usesPreciseCurveMeshingSettings === true) {
            return true
        }

        const linearDeflection = Number(settings?.linearDeflection)
        if (!Number.isFinite(linearDeflection)) {
            return false
        }

        return [settings?.occurrenceLinearDeflection, settings?.shapeLinearDeflection, settings?.topologyLinearDeflection].some(
            (candidate) => EdgeSamplingSettings.#matchesDeflectionBudget(linearDeflection, Number(candidate) * 0.5)
        )
    }

    /**
     * Resolves edge-gate settings for bounding-box-ratio tessellation walks.
     *
     * `averageBoundingBoxSize` is the final dimension after the 3D bounding box expands both limits by its stored
     * gap. Meshing multiplies that final dimension by the configured ratio, so edge-gate
     * consumers must preserve the resolved settings instead of removing any part of the gap again.
     *
     * @param {{linearDeflection: number, minimumCurveLength?: number, averageBoundingBoxSize?: number, boundingBoxGap?: number, linearDeflectionType?: string, linearDeflectionRatio?: number}} settings Meshing settings.
     * @returns {object} Edge settings.
     */
    static resolveEdgeGateBoundingBoxRatioMeshingSettings(settings) {
        return EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
    }

    /**
     * Resolves the meshing settings for the transferred document shape.
     *
     * @param {{linearDeflection: number, minimumCurveLength?: number, averageBoundingBoxSize?: number, maxBoundingBoxSize?: number, boundingBoxGap?: number, shapeBoundingBoxCenter?: number[], shapeLinearDeflection?: number, shapeMinimumCurveLength?: number, shapeAverageBoundingBoxSize?: number, shapeMaxBoundingBoxSize?: number, shapeBoundingBoxGap?: number, computedShapeBoundingBoxCenter?: number[]}} settings Meshing settings.
     * @param {boolean} [budgetOnly=false] Whether only linear deflection and minimum curve length are needed.
     * @returns {{linearDeflection: number, minimumCurveLength?: number}} Effective edge budget, with all other settings retained unless only the budget was requested.
     */
    static resolveTransferredShapeMeshingSettings(settings, budgetOnly = false) {
        const shapeLinearDeflection = Number(settings?.shapeLinearDeflection)
        if (!Number.isFinite(shapeLinearDeflection)) {
            return settings
        }

        const linearDeflection = Math.max(shapeLinearDeflection, 1e-9)
        const minimumCurveLength = EdgeSamplingSettings.#scopeMinimumLength(settings.shapeMinimumCurveLength, shapeLinearDeflection)
        if (budgetOnly) {
            return { linearDeflection, minimumCurveLength }
        }
        const shapeAverageBoundingBoxSize = Number(settings?.shapeAverageBoundingBoxSize)
        const shapeBoundingBoxGap = Number(settings?.shapeBoundingBoxGap)
        return {
            ...settings,
            usesEdgeGateMeshingSettings: true,
            linearDeflection,
            minimumCurveLength,
            averageBoundingBoxSize: Number.isFinite(shapeAverageBoundingBoxSize)
                ? shapeAverageBoundingBoxSize
                : settings.averageBoundingBoxSize,
            maxBoundingBoxSize: Number.isFinite(Number(settings?.shapeMaxBoundingBoxSize))
                ? settings.shapeMaxBoundingBoxSize
                : settings.maxBoundingBoxSize,
            boundingBoxGap: Number.isFinite(shapeBoundingBoxGap) ? shapeBoundingBoxGap : settings.boundingBoxGap,
            shapeBoundingBoxCenter: Array.isArray(settings?.computedShapeBoundingBoxCenter)
                ? settings.computedShapeBoundingBoxCenter
                : settings.shapeBoundingBoxCenter
        }
    }

    /**
     * Expresses an authoritative transferred shape budget in the source geometry's units.
     *
     * A natural extrusion's trim distances remain in working units, so its box need
     * not be a scaled copy of the source-coordinate box. Source-distance predicates
     * must use the actual working budget, just like the transferred curve tessellator.
     * Explicit caller overrides remain authoritative when their source markers differ.
     * @param {object} settings Meshing settings in working and source units.
     * @returns {object} Consistent source-distance and retained working-unit budgets.
     */
    static resolveWorkingBudgetInSourceUnits(settings) {
        const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
        const retainLinear =
            Number.isFinite(settings.workingLinearDeflection) && settings.workingDeflectionSource === settings.linearDeflection
        const retainMinimum =
            Number.isFinite(settings.workingMinimumCurveLength) &&
            settings.workingMinimumCurveLengthSource === settings.minimumCurveLength
        const linearDeflection = retainLinear ? settings.workingLinearDeflection / scale : settings.linearDeflection
        const minimumCurveLength = retainMinimum ? settings.workingMinimumCurveLength / scale : settings.minimumCurveLength
        return {
            ...settings,
            linearDeflection,
            minimumCurveLength,
            workingDeflectionSource: retainLinear ? linearDeflection : settings.workingDeflectionSource,
            workingMinimumCurveLengthSource: retainMinimum ? minimumCurveLength : settings.workingMinimumCurveLengthSource
        }
    }

    /**
     * Resolves the positive source-unit minimum retained for the selected shape or occurrence.
     * @param {number|undefined} value Selected scope's minimum curve length when specified.
     * @param {number} deflection Selected scope's finite linear deflection, before applying its floor.
     * @returns {number} Minimum curve length used for edge discretization.
     */
    static #scopeMinimumLength(value, deflection) {
        const length = Number(value)
        return Math.max(Number.isFinite(length) ? length : deflection * 0.1, 1e-9)
    }

    /**
     * Reports whether two deflection budgets are numerically equivalent.
     *
     * @param {number} linearDeflection Effective linear deflection.
     * @param {number|undefined} candidate Candidate source deflection.
     * @returns {boolean} Whether both values match.
     * @private
     */
    static #matchesDeflectionBudget(linearDeflection, candidate) {
        const candidateDeflection = Number(candidate)
        if (!Number.isFinite(candidateDeflection)) {
            return false
        }

        return Math.abs(linearDeflection - candidateDeflection) <= Math.max(1e-12, Math.abs(candidateDeflection) * 1e-12)
    }
}

/**
 * Includes the retained curve's endpoint deviation in its topological edge deflection.
 *
 * Deflection calculation(mesh edge) measures the 3D curve at the topology access range
 * against the topological vertices before the tessellator halves that deflection. Topology repair may
 * retain a range whose curve endpoints differ from those vertices; projecting the vertices again
 * would erase precisely the deviation that the algorithm uses here.
 *
 * @param {object} edge Oriented topological edge with independent vertex coordinates.
 * @param {object} curve Underlying curve in document coordinates.
 * @param {object} settings Unhalved edge meshing settings.
 * @param {number[]|null} [edgeRange=null] Retained parameters in topological traversal order.
 * @returns {object} Settings including the endpoint deviation, or the original settings.
 */
export function resolveEdgeEndpointDeflectionSettings(edge, curve, settings, edgeRange = null) {
    const range = edgeRange ?? TransferredEdgeRange.resolveEdgeParameterRange(edge)
    if (!range || !curve || !Array.isArray(edge?.start) || !Array.isArray(edge?.end)) {
        return settings
    }
    const workingScale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
    const workingCurve = scaleCurveForEndpointEvaluation(curve, workingScale)
    let workingGap = 0
    for (const [index, vertex] of [edge.start, edge.end].entries()) {
        const parameter = curve.type === 'line' ? range[index] * workingScale : range[index]
        const point = workingCurve.type === 'bspline_curve'
            ? BsplineCurve.evaluateParametricPosition(workingCurve, parameter)
            : CurveGeometry.evaluatePoint(workingCurve, parameter)
        const dx = point[0] - vertex[0] * workingScale
        const dy = point[1] - vertex[1] * workingScale
        const dz = point[2] - vertex[2] * workingScale
        workingGap = Math.max(workingGap, Math.sqrt(dx * dx + dy * dy + dz * dz))
    }
    const gap = workingGap / workingScale
    if (!Number.isFinite(gap) || gap <= (Number(settings?.linearDeflection) || 0)) {
        return settings
    }
    return {
        ...settings,
        linearDeflection: gap,
        workingLinearDeflection: workingGap,
        workingDeflectionSource: gap
    }
}

/**
 * Converts supporting curve lengths before point evaluation endpoint evaluation.
 *
 * @param {object} curve Source curve descriptor.
 * @param {number} scale Document-to-working scale.
 * @returns {object} Curve descriptor in working coordinates.
 * @private
 */
function scaleCurveForEndpointEvaluation(curve, scale) {
    if (curve.type === 'bspline_curve') {
        return scale === 1 ? curve : { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
    }
    const result = { ...curve, origin: curve.origin?.map((value) => value * scale) }
    if (curve.type === 'line') {
        result.direction = resolveTransferredLineDirection(curve, scale)
    }
    for (const key of ['radius', 'majorRadius', 'minorRadius', 'focal']) {
        if (Number.isFinite(curve[key])) {
            result[key] = curve[key] * scale
        }
    }
    return result
}

/**
 * Applies mesh deflection's edge-to-wire-to-face averaging on actual composed wires.
 *
 * The wire loop includes both occurrences of a seam and every retained replacement
 * edge. Sequential addition in transferred units is observable even when every edge
 * has the same budget; averaging source units or counting the original STEP edges
 * changes arc angle increment at rounding boundaries.
 * @param {object[][]} wires Physical edge chains in wire order.
 * @param {object} settings Shape budget and propagated face tolerance.
 * @returns {object} Settings with the working face budget.
 */
export function resolveWireFaceDeflectionSettings(wires, settings) {
    const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
    const base = resolveWorkingEdgeDeflection(settings, scale)
    let sum = 0
    let generatedCurveTolerance = 0
    for (const wire of wires) {
        let wireSum = 0
        for (const chain of wire) {
            if (chain.physicalSeam?.workingUnitCurve) {
                // 3D edge curve reconstruction passes at least 1e-5 working units
                // to boundary construction, which retains that tolerance on a nonplanar seam.
                generatedCurveTolerance = Math.max(generatedCurveTolerance, 1e-5)
            }
            let edgeSettings = settings
            // Edge range validation returns false for a singular edge with
            // no 3D curve; its apex is not compared against a synthetic origin.
            if (chain.samples === null && chain.curve && chain.edge) {
                edgeSettings = resolveEdgeEndpointDeflectionSettings(chain.edge, chain.curve, settings)
            } else if (chain.curve && chain.curve.type !== 'degenerate' && chain.samples?.length >= 2) {
                const first = chain.samples[0]
                const last = chain.samples.at(-1)
                const domain = [first.parameter, last.parameter].map((value) => (chain.curve.type === 'line' ? value / scale : value))
                edgeSettings = resolveEdgeEndpointDeflectionSettings(
                    { ...chain.edge, start: first.position, end: last.position },
                    chain.curve,
                    settings,
                    domain
                )
            }
            wireSum += resolveWorkingEdgeDeflection(edgeSettings, scale)
        }
        sum += wire.length ? wireSum / wire.length : base
    }
    const workingFaceLinearDeflection = Math.max(
        base,
        2 * generatedCurveTolerance,
        // An unchanged discrete face budget is the original working-unit scalar. A
        // source-unit round trip can raise it by one ULP before arc angle increment.
        settings.faceChordTolerance === settings.linearDeflection
            ? base
            : (settings.faceChordTolerance ?? settings.linearDeflection) * scale,
        wires.length ? sum / wires.length : base
    )
    return { ...settings, workingFaceLinearDeflection, faceChordTolerance: workingFaceLinearDeflection / scale }
}

/**
 * Resolves an unchanged edge budget without a source-unit conversion round trip.
 * @param {object} settings Meshing settings for the current face or occurrence with `workingLinearDeflection`, `linearDeflection`, `workingDeflectionSource`.
 * @param {number} scale Multiplier between the source and working coordinate spaces.
 * @returns {number} Working edge deflection.
 */
function resolveWorkingEdgeDeflection(settings, scale) {
    return Number.isFinite(settings?.workingLinearDeflection) && settings.workingDeflectionSource === settings.linearDeflection
        ? settings.workingLinearDeflection
        : settings.linearDeflection * scale
}
