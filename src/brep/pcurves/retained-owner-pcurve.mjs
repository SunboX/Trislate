import { PcurveCopyFactory } from '../../mesh/sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { StepGeometryScope } from '../surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { ExactOperationGeometryKeys } from '../surfaces/analytic/exact-operation-geometry-keys.mjs'
import { StepMeshingScope } from '../transfer/step-meshing-scope.mjs'
import { createExactDataKey, createExactDataTupleKey } from '../../runtime/data-utils.mjs'
import { findLineFunctionAllRoots } from '../numeric/line-function-all-roots.mjs'
import { createPlanarBsplineAdaptor } from '../planar/geometry/bspline-bounds.mjs'

/** Retains transferred pcurve snapshots and resolves them in the owner range. */
export class RetainedOwnerPcurve {
    static #copyPlans = new WeakMap()
    static #privateSnapshots = new WeakSet()
    // An untouched curve on a surface uses its original interval and working-unit scale.
    static #unadjustedRangeKey = createExactDataTupleKey(null, null, null, null, null)

    /**
     * Identifies the stored transfer record whose consumers always materialize their own working pcurve.
     * @param {object} record Record used by the operation.
     * @returns {boolean} Whether the input meets the transferred owner pcurve snapshot condition.
     */
    static isTransferredOwnerPcurveSnapshot(record) {
        return RetainedOwnerPcurve.#privateSnapshots.has(record)
    }

    /**
     * Snapshots each missing owner 2D curve before topology repair mutates its wires.
     * @param {object[]} wires Wires in face traversal order.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {WeakMap<object, () => object>|null} [generatedCopies=null] Snapshot factories from the immediately preceding
     * read-only transfer of these wires. A replaced curve, foreign support or diagnostic observer requires a fresh snapshot.
     * @returns {Map<object, object>} Transfer records keyed by their original edge occurrences.
     */
    static retainTransferredOwnerPcurves(wires, scale, surface, generatedCopies = null) {
        const curves = new Map()
        const key = RetainedOwnerPcurve.#supportKey(surface)
        if (key === null) {
            return curves
        }
        // Records created inside an operation scope are read-only for that scope. Their
        // copy plan is compiled from the same source snapshot that materializes the record,
        // so the first resolve does not inspect the stored copy a second time.
        const owner = StepGeometryScope.descriptorOwner(surface)
        const privateCopies = generatedCopies && StepMeshingScope.getUnobservedGeometryState(surface) ? generatedCopies : null
        for (const wire of wires) {
            wire.edges.forEach((edge, index) => {
                const pcurve = wire.chains[index]?.[0]?.pcurve
                if (edge.pcurve || !pcurve) {
                    return
                }
                const copyPcurve = privateCopies?.get(pcurve) ?? PcurveCopyFactory.create(pcurve)
                const copy = copyPcurve()
                const descriptor = Object.getOwnPropertyDescriptor(copy, 'endpointLineProjectionState')
                const endpointUvsDescriptor = Object.getOwnPropertyDescriptor(copy, 'projectionEndpointUvs')
                const hiddenEndpointUvsDescriptor =
                    endpointUvsDescriptor?.enumerable === false && Array.isArray(endpointUvsDescriptor.value) ? endpointUvsDescriptor : null
                // Transport hidden projector metadata beside the geometric curve.
                // Making it enumerable changes the meaning of subsequent spread
                // copies during wire repair, which must retain the original flags.
                const record = {
                    rangeKey: RetainedOwnerPcurve.#projectionRangeKey(edge),
                    scale,
                    sourceCurve: edge.curve,
                    supportKey: key,
                    pcurve: copy,
                    projectionDescriptor: descriptor,
                    pcurvePropertyOrder: descriptor || hiddenEndpointUvsDescriptor ? Object.getOwnPropertyNames(copy) : null,
                    hiddenEndpointUvsDescriptor,
                    hiddenEndpointUvsFrozen: hiddenEndpointUvsDescriptor ? Object.isFrozen(hiddenEndpointUvsDescriptor.value) : false,
                    hiddenEndpointUvItemFrozen: hiddenEndpointUvsDescriptor
                        ? hiddenEndpointUvsDescriptor.value.map((uv) => Array.isArray(uv) && Object.isFrozen(uv))
                        : null
                }
                curves.set(edge, record)
                RetainedOwnerPcurve.#privateSnapshots.add(record)
                if (owner) {
                    // The plan computes `copy` exactly: both come from one capture of the
                    // source pcurve, and the private record copy is never exposed for mutation.
                    RetainedOwnerPcurve.#copyPlans.set(record, {
                        owner,
                        pcurve: copy,
                        descriptor,
                        endpointDescriptor: hiddenEndpointUvsDescriptor,
                        copy: copyPcurve,
                        copyProjection: null,
                        copyHiddenEndpointUvs: null
                    })
                }
            })
        }
        return curves
    }

    /**
     * Copies the transferred pcurve belonging to this unchanged source 3D curve and working unit.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `transferredOwnerPcurve`, `curve`.
     * @param {object} settings Meshing settings for the current face or occurrence with `transferredPcurveContextInvalidated`, `lengthUnitScale`, `workingLengthScale`.
     * @param {object} surface Support surface descriptor for this operation.
     * @returns {unknown} Value produced by the current retained owner pcurve.
     */
    static resolveOwnerPcurve(edge, settings, surface) {
        const retained = edge.transferredOwnerPcurve
        if (settings?.transferredPcurveContextInvalidated) {
            return null
        }
        const scale = Math.max(Number(settings?.lengthUnitScale ?? settings?.workingLengthScale) || 1, 1e-12)
        if (!retained || retained.sourceCurve !== edge.curve || !Object.is(retained.scale, scale)) {
            return null
        }
        if (retained.supportKey !== RetainedOwnerPcurve.#supportKey(surface)) {
            return null
        }
        // The support descriptor owns this synchronous operation's read-only
        // transferred topology. Foreign records and later operations are re-read.
        const owner = RetainedOwnerPcurve.#privateSnapshots.has(retained) ? StepGeometryScope.descriptorOwner(surface) : null
        let plan = owner ? RetainedOwnerPcurve.#copyPlans.get(retained) : null
        if (
            !plan ||
            plan.owner !== owner ||
            plan.pcurve !== retained.pcurve ||
            plan.descriptor !== retained.projectionDescriptor ||
            plan.endpointDescriptor !== retained.hiddenEndpointUvsDescriptor
        ) {
            // Hidden metadata plans are compiled on first use. In-process copies keep both
            // fields, so only records that lost them through worker cloning need the plans.
            plan = {
                owner,
                pcurve: retained.pcurve,
                descriptor: retained.projectionDescriptor,
                endpointDescriptor: retained.hiddenEndpointUvsDescriptor,
                copy: PcurveCopyFactory.create(retained.pcurve),
                copyProjection: null,
                copyHiddenEndpointUvs: null
            }
            if (owner) {
                RetainedOwnerPcurve.#copyPlans.set(retained, plan)
            }
        }
        const copy = plan.copy()
        return RetainedOwnerPcurve.#restorePcurveProjectionMetadata(copy, retained, plan)
    }

    /**
     * Tests whether `resolveOwnerPcurve` returns the transferred pcurve of an edge, without copying it.
     * @param {object} edge Edge occurrence with an optional `transferredOwnerPcurve` record.
     * @param {object} settings Meshing settings of the face.
     * @param {object} surface Support surface of the face.
     * @returns {boolean} Whether the edge keeps its transferred pcurve on this support.
     */
    static retainsOwnerPcurve(edge, settings, surface) {
        const retained = edge.transferredOwnerPcurve
        const scale = Math.max(Number(settings?.lengthUnitScale ?? settings?.workingLengthScale) || 1, 1e-12)
        return (
            !settings?.transferredPcurveContextInvalidated &&
            Boolean(retained) &&
            retained.sourceCurve === edge.curve &&
            Object.is(retained.scale, scale) &&
            retained.supportKey === RetainedOwnerPcurve.#supportKey(surface)
        )
    }

    /**
     * Reports a later shared topology repair range change after this premature 2D curve snapshot.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `transferredOwnerPcurve`.
     * @returns {boolean} Whether the input meets the changed retained owner projection range condition.
     */
    static hasChangedOwnerProjectionRange(edge) {
        const retained = edge.transferredOwnerPcurve
        return Boolean(retained && retained.rangeKey !== RetainedOwnerPcurve.#projectionRangeKey(edge))
    }

    /**
     * Identifies the whole immutable STEP support; mutable foreign supports are inspected every time.
     * @param {object} surface Support descriptor at the retained pcurve's working scale.
     * @returns {string|null} Full support key, or null for uncacheable geometry.
     */
    static #supportKey(surface) {
        const state = StepMeshingScope.getUnobservedGeometryState(StepGeometryScope.keySource(surface))
        if (!state) {
            return createExactDataKey(surface)
        }
        if (state.retainedPcurveSupportKey === undefined) {
            state.retainedPcurveSupportKey = ExactOperationGeometryKeys.supportKey(surface)
        }
        return state.retainedPcurveSupportKey
    }

    /**
     * Restores hidden projection fields in their source property order after worker cloning.
     *
     * @param {object} copy Independently copied retained pcurve.
     * @param {object} retained Serializable surface projection metadata.
     * @param {object} plan Independent metadata-copy factories. Missing hidden-field plans are compiled
     * from the record's read-only descriptors on first use and stored on this plan.
     * @returns {object} Pcurve with its original hidden property order and flags.
     * @private
     */
    static #restorePcurveProjectionMetadata(copy, retained, plan) {
        // In-process copies keep both hidden fields, so the map is created only for a missing one.
        let missing = null
        if (retained.hiddenEndpointUvsDescriptor && !Object.hasOwn(copy, 'projectionEndpointUvs')) {
            plan.copyHiddenEndpointUvs ??= PcurveCopyFactory.create(retained.hiddenEndpointUvsDescriptor.value)
            const endpointUvs = plan.copyHiddenEndpointUvs()
            for (let index = 0; index < endpointUvs.length; index += 1) {
                if (retained.hiddenEndpointUvItemFrozen?.[index] && Array.isArray(endpointUvs[index])) {
                    Object.freeze(endpointUvs[index])
                }
            }
            if (retained.hiddenEndpointUvsFrozen) {
                Object.freeze(endpointUvs)
            }
            missing = new Map()
            missing.set('projectionEndpointUvs', { ...retained.hiddenEndpointUvsDescriptor, value: endpointUvs })
        }
        if (retained.projectionDescriptor && !Object.hasOwn(copy, 'endpointLineProjectionState')) {
            plan.copyProjection ??= PcurveCopyFactory.create(retained.projectionDescriptor.value)
            missing ??= new Map()
            missing.set('endpointLineProjectionState', { ...retained.projectionDescriptor, value: plan.copyProjection() })
        }
        if (missing === null) {
            return copy
        }
        const result = Array.isArray(copy) ? [] : Object.create(Object.getPrototypeOf(copy))
        const seen = new Set()
        for (const key of [...(retained.pcurvePropertyOrder ?? []), ...Reflect.ownKeys(copy), ...missing.keys()]) {
            if (seen.has(key) || (Array.isArray(copy) && key === 'length')) {
                continue
            }
            seen.add(key)
            const descriptor = Object.getOwnPropertyDescriptor(copy, key) ?? missing.get(key)
            if (descriptor) {
                Object.defineProperty(result, key, descriptor)
            }
        }
        if (Array.isArray(copy)) {
            Object.defineProperty(result, 'length', Object.getOwnPropertyDescriptor(copy, 'length'))
        }
        if (!Object.isExtensible(copy)) {
            Object.preventExtensions(result)
        }
        return result
    }

    /**
     * Identifies the actual retained 3D curve interval without conflating copied working ranges.
     * @param {object} edge Edge occurrence carrying any transferred, working and projected range or scale overrides.
     * @returns {string|null} Exact key for the five overrides in transfer order, or null for uncacheable metadata.
     */
    static #projectionRangeKey(edge) {
        const transferred = edge.transferredParameterRange ?? null
        const working = edge.workingParameterRange ?? null
        const workingScale = edge.workingParameterScale ?? null
        const projection = edge.pcurveProjectionWorkingRange ?? null
        const projectionScale = edge.pcurveProjectionScale ?? null
        if (transferred === null && working === null && workingScale === null && projection === null && projectionScale === null) {
            return RetainedOwnerPcurve.#unadjustedRangeKey
        }
        return createExactDataTupleKey(transferred, working, workingScale, projection, projectionScale)
    }
}

/**
 * Intersects a monotone spline with a vertical line using its implicit equation.
 * A monotone polynomial control coordinate has at most one crossing. Its sampled
 * null-interval check routes the remaining work to the scalar root solver.
 * Other curve structures retain the caller's complete intersection path.
 * @param {object} pcurve Stored polynomial B-spline pcurve and its complete basis.
 * @param {number[]} domain Requested intersection range.
 * @param {number} coordinate Vertical line U.
 * @returns {number[]|null} Crossing parameters, or null outside this branch.
 */
export function intersectMonotonePcurveWithVerticalLine(pcurve, domain, coordinate) {
    return intersectMonotonePcurveWithLine(pcurve, domain, { origin: [coordinate, 0], direction: [0, 1] })
}

/**
 * Intersects a parametric curve with an implicit straight line.
 * The signed line coefficients and complete curve adaptor survive every root
 * evaluation, including a reversed line's residual sign.
 * @param {object} pcurve Polynomial B-spline pcurve.
 * @param {number[]} domain Retained edge range.
 * @param {object} line Normalized line origin and direction.
 * @param {object} [options={}] Retained adaptor, tolerance and interval callback.
 * @returns {number[]|null} Curve parameters, or null outside the monotone branch.
 */
export function intersectMonotonePcurveWithLine(pcurve, domain, line, options = {}) {
    if (pcurve.type !== 'bspline_curve' || pcurve.weights) {
        return null
    }
    const a = line.direction[1]
    const b = -line.direction[0]
    const c = -(a * line.origin[0] + b * line.origin[1])
    const coefficients = [a, b, c]
    const naturalSpan = pcurve.knotVector[pcurve.knotVector.length - pcurve.degree - 1] - pcurve.knotVector[pcurve.degree]
    // Below the parameter tolerance, use the fallback sample count.
    if (!(naturalSpan > 1e-9)) {
        return null
    }
    if (!options.allowNonMonotone) {
        const coordinates = pcurve.controlPoints.map((point) => a * point[0] + b * point[1] + c)
        const differences = coordinates.slice(1).map((value, index) => value - coordinates[index])
        if (!differences.every((value) => value > 0) && !differences.every((value) => value < 0)) {
            return null
        }
    }
    // The intersection solver treats each C1 interval separately, retaining the original complete adaptor and its natural bounds.
    // A knot at an end of the range divides nothing, also when it lies beside the end by a rounding error.
    const multiplicities = new Map()
    for (const knot of pcurve.knotVector) {
        multiplicities.set(knot, (multiplicities.get(knot) ?? 0) + 1)
    }
    const knots = [...multiplicities.keys()]
    const boundaries = [
        domain[0],
        ...knots.filter((knot) => knot > domain[0] + 1e-9 && knot < domain[1] - 1e-9 && multiplicities.get(knot) >= pcurve.degree),
        domain[1]
    ]
    const adaptor = options.adaptor ?? createPlanarBsplineAdaptor(pcurve, options.adaptorBounds ?? pcurve.domain)
    const intervals = []
    for (const [index, last] of boundaries.slice(1).entries()) {
        const interval = [boundaries[index], last]
        const endpoints = boundaries.length > 2 ? interval.map((parameter) => adaptor.value(parameter)) : options.endpoints
        const roots = intersectMonotoneInterval(pcurve, interval, coefficients, options, adaptor, knots.length)
        if (roots === null) {
            return null
        }
        options.onInterval?.(interval, roots.roots ?? roots, endpoints, adaptor, roots.intervals ?? [])
        intervals.push(roots.roots ?? roots)
    }
    const result = intervals.flat()
    const minimumStep = 1e-10 * (Math.abs(domain[0]) + Math.abs(domain[1]))
    return result
        .filter((parameter, index) => result.findIndex((value) => Math.abs(value - parameter) <= minimumStep) === index)
        .sort((a, b) => a - b)
}

/**
 * Finds near-zero intervals and isolated roots on one C1 interval of the stored basis.
 * @param {object} pcurve Polynomial B-spline pcurve.
 * @param {number[]} domain Interval parameter range.
 * @param {number[]} coefficients Signed implicit line coefficients.
 * @param {object} options Tolerance and adaptor bounds.
 * @param {object} adaptor Stateful curve adaptor.
 * @param {number} knotCount Compact basis knot count used by sample count.
 * @returns {{roots: number[], intervals: number[][]}|null} The solver solutions, or an unavailable null-interval branch.
 */
function intersectMonotoneInterval(pcurve, domain, coefficients, options, adaptor, knotCount) {
    const firstKnot = pcurve.knotVector[pcurve.degree]
    const lastKnot = pcurve.knotVector[pcurve.knotVector.length - pcurve.degree - 1]
    const adaptorBounds = options.adaptorBounds ?? [firstKnot, lastKnot]
    // Intersection sample count scales knot-count * degree by
    // the trimmed-to-natural parameter ratio and caps the count at 300.
    const count = Math.min(
        300,
        Math.max(
            pcurve.degree + 1,
            4,
            Math.trunc(((domain[1] - domain[0]) / (adaptorBounds[1] - adaptorBounds[0])) * (knotCount * pcurve.degree))
        )
    )
    /**
     * Evaluates implicit curve residual without constructing the unused derivative.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number} Value.
     */
    const value = (parameter) => {
        const point = adaptor.value(parameter)
        return coefficients[0] * point[0] + coefficients[1] * point[1] + coefficients[2]
    }
    /**
     * Evaluates implicit-line distance through adaptor point evaluation and its derivative independently.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {{ residual: number, derivative: number }} Value.
     */
    const evaluate = (parameter) => {
        const point = adaptor.value(parameter)
        const tangent = adaptor.derivatives(parameter, 1)[1]
        // For direction (0, 1), the implicit line coefficients are (1, -0, -U).
        // Their sign also controls bracketing at a sampled zero.
        const [a, b, c] = coefficients
        return { residual: a * point[0] + b * point[1] + c, derivative: a * tangent[0] + b * tangent[1] }
    }
    // Derive every point of the sample grid by multiplication and division, including the endpoints.
    const allRootParameters = Array.from(
        { length: count },
        (_, index) => ((count - index - 1) * domain[0] + index * domain[1]) / (count - 1)
    )
    const solutions = findLineFunctionAllRoots(
        evaluate,
        allRootParameters,
        Math.min(1e-10, (domain[1] - domain[0]) * 0.01),
        Math.max(options.intersectionTolerance ?? 1e-10, 1e-10),
        Math.max(options.coincidenceTolerance ?? 1e-10, 1e-10),
        value
    )
    if (solutions === null || (solutions.intervals.length && !options.allowIntervals)) {
        return null
    }
    return solutions
}
