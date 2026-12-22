import { hasDiagnosticFlag } from '../../../../../runtime/diagnostic-environment.mjs'
import { generatedWirePcurveCopies, PcurveCopyFactory } from '../pcurve-copy-factory.mjs'
import { InterpolationFactorInputs } from './interpolation-factor-inputs.mjs'
import { BsplineEvaluationTrace } from '../../../../../brep/surfaces/bspline/evaluation/evaluation-trace-context.mjs'
import { EndpointCacheDependencies } from '../endpoints/cache-dependencies.mjs'
import { StepGeometryScope } from '../../../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../../../brep/transfer/private-step-meshing-scope.mjs'
import { createExactDataTupleKey } from '../../../../../runtime/exact-data-key.mjs'
import { PcurveRetentionCache } from './pcurve-retention.mjs'
import { PcurveGeometryKeys } from './pcurve-geometry-keys.mjs'
import { LengthUnitUtils } from '../../../../settings/length-unit-utils.mjs'
import { hasCallbackSetting } from '../../../sampling/callback-settings.mjs'

/** Manages operation-scoped storage for pcurve projections, fits, and transferred shapes. */
export class PcurveCache {
    static #activeCache = null
    static #suppliedPcurveChecks = null
    static #tracePreparedTransfers = false
    static #activeGeometryKeys = null
    static #ownedGeneratedPcurves = null
    static #ownedCylinderWitnesses = null
    static #collectingOwnedCylinder = 0
    static #ownedRecords = null
    static #cylinderInput = null
    static #endpointRecords = null
    static #ownedEndpointGenerated = null
    static #ownedEndpointWitnesses = null
    static #collectingOwnedEndpoint = 0
    static #cylinderProbeToleranceRanges = new WeakMap()
    static #nextEndpointToken = 0
    static #nextOwnedToken = 0

    /**
     * Retains the two parameters written by edge projection on a supplied curve-on-surface.
     * Its ordered 3D curve endpoints, 2D curve seed interval, working scale and projection precision determine
     * the result. Independent occurrences can share the numbers without sharing mutable pcurves.
     * @param {object} curve Source 3D curve.
     * @param {object} surface Owner support in the same source frame.
     * @param {object} pcurve Transferred 2D curve before trimming.
     * @param {number[]} rawDomain Oriented pcurve seeds.
     * @param {number[]} curveDomain Oriented 3D curve limits.
     * @param {number} scale Conversion into working units.
     * @param {number} precision Projection precision in working units.
     * @param {function(): number[]} project Uncached projection.
     * @param {object|null} [check=null] Active trial for the newly segmented supplied curve.
     * @returns {number[]} Independent projected trim limits.
     */
    static resolveStoredPcurveRange(curve, surface, pcurve, rawDomain, curveDomain, scale, precision, project, check = null) {
        if (!PcurveCache.#activeCache || PcurveCache.#tracePreparedTransfers || !curve || typeof curve !== 'object' || !surface || typeof surface !== 'object') {
            return project()
        }
        const curveToken = StepMeshingScope.hasPrivateStepGeometryInput(curve) ? PcurveCache.#activeGeometryKeys.resolve(curve) : curve
        const surfaceToken = StepMeshingScope.hasPrivateStepGeometryInput(surface) ? PcurveCache.#activeGeometryKeys.resolve(surface, true) : surface
        const pcurveToken = StepMeshingScope.hasPrivateStepGeometryInput(pcurve) ? PcurveCache.#activeGeometryKeys.resolve(pcurve) : pcurve
        const tuple = createExactDataTupleKey(curveToken, surfaceToken, pcurveToken, rawDomain, curveDomain, scale, precision)
        if (tuple === null) {
            return project()
        }
        const key = 'supplied-pcurve-range:' + tuple
        let record = PcurveCache.#activeCache.get(key)
        if (!record) {
            const limits = project()
            if (limits === rawDomain) {
                return limits
            }
            record = { limits: limits.slice(), checked: null }
            PcurveCache.#activeCache.set(key, record, key.length * 2 + 224)
        }
        const trial = check && PcurveCache.#suppliedPcurveChecks?.get(check)
        if (trial?.curve === curve && trial.surface === surface && StepMeshingScope.isPrivateStepGeometryInputActive(trial.input)) {
            trial.range = record
        }
        return record.limits.slice()
    }

    /**
     * Starts the private pcurve validation trial on one face-local representation.
     * The temporary edge and its projected trim must belong to the same synchronous STEP transfer.
     * @param {object} curve Transferred 3D curve.
     * @param {object} surface Transferred B-spline support.
     * @returns {object|null} Single-use trial handle.
     */
    static createSuppliedPcurveCheck(curve, surface) {
        if (!PcurveCache.#activeCache || PcurveCache.#tracePreparedTransfers || !StepMeshingScope.hasPrivateStepGeometryInput(surface)) {
            return null
        }
        const input = StepMeshingScope.capturePrivateStepGeometryInput(curve)
        if (!input) {
            return null
        }
        const check = {}
        PcurveCache.#suppliedPcurveChecks ??= new WeakMap()
        PcurveCache.#suppliedPcurveChecks.set(check, { input, curve, surface, range: null })
        return check
    }

    /**
     * Measures the supplied pcurve after aligning its trim with the 3D curve. The range record
     * identifies the exact source geometry and ordered trims. Validation also needs the 3D
     * adaptor bounds and working scale. Each replacement measures its own curve.
     * @param {object|null} check Fresh trial handle from the supplied pcurve producer.
     * @param {object} curve 3D curve of the temporary edge.
     * @param {object} surface Owner surface of the temporary edge.
     * @param {number[]} domain Adaptor bounds in edge validation order.
     * @param {number} scale Source to working length factor.
     * @param {function(): (number|null)} measure Independent 23-station evaluation.
     * @returns {number|null} Enlarged maximum deviation.
     */
    static measureTransferredStoredPcurve(check, curve, surface, domain, scale, measure) {
        const trial = check && PcurveCache.#suppliedPcurveChecks?.get(check)
        if (!trial) {
            return measure()
        }
        PcurveCache.#suppliedPcurveChecks.delete(check)
        if (!trial.range || trial.curve !== curve || trial.surface !== surface || !StepMeshingScope.isPrivateStepGeometryInputActive(trial.input)) {
            return measure()
        }
        if (!Array.isArray(domain) || domain.length !== 2) {
            return measure()
        }
        const [first, last] = domain
        const saved = trial.range.checked
        if (saved && Object.is(saved.first, first) && Object.is(saved.last, last) && Object.is(saved.scale, scale)) {
            return saved.tolerance
        }
        const tolerance = measure()
        trial.range.checked = { first, last, scale, tolerance }
        return tolerance
    }

    /**
     * Retains edge projection endpoint parameters for equivalent copies of a STEP representation.
     * One mesh operation owns both the working geometry and target arrays. All numerical inputs,
     * including the full pcurve and signed working axes, participate in the exact key.
     * @param {object} source Transferred source descriptor proving private STEP ownership.
     * @param {object} curve Working pcurve after STEP length and angle conversion.
     * @param {object} surface Working ruled surface.
     * @param {number[][]} targets Evaluated 3D curve endpoints in working units.
     * @param {number} precision Endpoint projection tolerance.
     * @param {function(): (object|null)[]} project Independent endpoint projections.
     * @returns {(object|null)[]} Fresh projections for the caller.
     */
    static resolveRuledPcurveProjections(source, curve, surface, targets, precision, project) {
        if (!PcurveCache.#activeCache || !StepMeshingScope.hasPrivateStepGeometryInput(source)) {
            return project()
        }
        const { curveCache, isoCache } = BsplineEvaluationTrace.resolveTraceFlags()
        if (curveCache || isoCache || (typeof process !== 'undefined' && process.env?.DEBUG_ISO_CURVE_ROOT === '1')) {
            return project()
        }
        const frame = [surface.type, surface.origin, surface.xAxis, surface.yAxis, surface.zAxis, surface.radius, surface.semiAngle]
        const tuple = createExactDataTupleKey(curve, frame, targets, precision)
        if (tuple === null) {
            return project()
        }
        const key = 'ruled-endpoints:' + tuple
        const previous = PcurveCache.#activeCache.get(key)
        if (previous) {
            return PcurveCache.#copyRuledProjections(previous)
        }
        const projections = project()
        PcurveCache.#activeCache.set(key, PcurveCache.#copyRuledProjections(projections), key.length * 2 + 128 + projections.length * 192)
        return projections
    }

    /**
     * Reuses the band matrix factored by B-spline interpolation for another right-hand side.
     * The caller owns the knot, parameter, and contact-order arrays for this synchronous
     * operation. Contact-order length is the matrix row count. The solve does not mutate
     * the retained factor; each curve still receives independent control points.
     *
     * @param {number} degree B-spline degree.
     * @param {number[]} knotVector Private flat knot vector.
     * @param {number[]} parameters Private interpolation parameters.
     * @param {number[]} contactOrders Private interpolation derivative orders.
     * @param {number} lowerBandWidth Lower matrix bandwidth.
     * @param {number} upperBandWidth Upper matrix bandwidth.
     * @param {function(): number[][]|null} create Builds and factors the matrix on a miss.
     * @returns {number[][]|null} Read-only factored band matrix, or null on failure.
     */
    static resolveInterpolationFactor(
        degree,
        knotVector,
        parameters,
        contactOrders,
        lowerBandWidth,
        upperBandWidth,
        create
    ) {
        if (!PcurveCache.#activeCache) {
            return create()
        }
        const arrays = [[degree, lowerBandWidth, upperBandWidth], knotVector, parameters, contactOrders]
        const key = InterpolationFactorInputs.hash(arrays)
        if (key === null) {
            return create()
        }
        const bucket = PcurveCache.#activeCache.get(key)
        if (bucket) {
            for (const entry of bucket.entries) {
                if (InterpolationFactorInputs.matches(entry.inputs, arrays)) {
                    return entry.factor
                }
            }
        }
        const factor = create()
        if (factor) {
            const inputs = arrays.map((array) => array.slice())
            const bytes =
                128 +
                inputs.reduce((total, array) => total + 64 + array.length * 8, 0) +
                factor.length * (64 + (lowerBandWidth + upperBandWidth + 1) * 8)
            const next = { entries: [...(bucket?.entries ?? []), { inputs, factor }], bytes: (bucket?.bytes ?? key.length * 2 + 64) + bytes }
            PcurveCache.#activeCache.set(key, next, next.bytes)
        }
        return factor
    }

    /**
     * Retains pure generated pcurves during one synchronous topology/meshing operation.
     * Shared edge geometry retains its generated curve on a surface across bounding,
     * tolerance checking and meshing. JS descriptor reconstruction must not repeat
     * that same projection merely because those consumers request independent objects.
     * Scopes never survive an await or a completed import.
     * @template T
     * @param {function(): T} operation Synchronous mesh operation.
     * @returns {T} Operation result.
     */
    static withScope(operation) {
        if (PcurveCache.#activeCache) {
            return operation()
        }
        PcurveCache.#activeCache = new PcurveRetentionCache()
        PcurveCache.#tracePreparedTransfers = PcurveCache.#hasProjectionTracing()
        PcurveCache.#activeGeometryKeys = new PcurveGeometryKeys(PcurveCache.#activeCache)
        PcurveCache.#ownedGeneratedPcurves = new WeakSet()
        PcurveCache.#ownedCylinderWitnesses = new WeakMap()
        PcurveCache.#collectingOwnedCylinder = 0
        PcurveCache.#ownedRecords = new WeakMap()
        PcurveCache.#cylinderInput = StepMeshingScope.activePrivateInput
        PcurveCache.#endpointRecords = new WeakMap()
        PcurveCache.#ownedEndpointGenerated = new WeakSet()
        PcurveCache.#ownedEndpointWitnesses = new WeakMap()
        PcurveCache.#collectingOwnedEndpoint = 0
        PcurveCache.#nextEndpointToken = 0
        PcurveCache.#nextOwnedToken = 0
        try {
            return operation()
        } finally {
            PcurveCache.#activeCache = null
            PcurveCache.#suppliedPcurveChecks = null
            PcurveCache.#activeGeometryKeys = null
            PcurveCache.#ownedGeneratedPcurves = null
            PcurveCache.#ownedCylinderWitnesses = null
            PcurveCache.#collectingOwnedCylinder = 0
            PcurveCache.#ownedRecords = null
            PcurveCache.#cylinderInput = null
            PcurveCache.#endpointRecords = null
            PcurveCache.#ownedEndpointGenerated = null
            PcurveCache.#ownedEndpointWitnesses = null
            PcurveCache.#collectingOwnedEndpoint = 0
        }
    }

    /**
     * Reuses the per-span speed decision within one geometry operation.
     * The curve, working scale and trimmed bounds fully determine this result; no
     * surface, projection hint, owner or meshing parameter participates.
     * @param {object} curve Source B-spline descriptor.
     * @param {number[]} domain Increasing working parameter range.
     * @param {number} scale Working length factor.
     * @param {function(): boolean} evaluate Uncached speed measurement.
     * @returns {boolean} Uneven-parameterization decision.
     */
    static resolveUnevenParameterization(curve, domain, scale, evaluate) {
        if (!PcurveCache.#activeCache) {
            return evaluate()
        }
        const curveToken = PcurveCache.#activeGeometryKeys.resolve(curve)
        const tuple = createExactDataTupleKey(curveToken, domain, scale)
        if (tuple === null) {
            return evaluate()
        }
        const key = 'uneven-projection:' + tuple
        const cached = PcurveCache.#activeCache.get(key)
        if (cached !== undefined) {
            return cached
        }
        const result = evaluate()
        PcurveCache.#activeCache.set(key, result, key.length * 2 + 128)
        return result
    }

    /**
     * Reuses B-spline projections for identical inputs, including the owner's ordered endpoint hints.
     * @param {object} curve Source curve descriptor.
     * @param {object} surface B-spline support descriptor.
     * @param {object} options Projection options.
     * @param {function(): object|null} generate Ordinary uncached projection.
     * @param {unknown} [extraInputs=null] Complete additional inputs for another pcurve construction path.
     * @param {object} [keyOptions=options] Effective projection dependencies when extraInputs carries resolved precision/units.
     * @param {boolean} [endpointDependencies=false] Observe line fitting reads for the instrumented B-spline projector only.
     * @param {import('./types.mjs').PcurveSnapshot|null} [snapshot=null] Producer's copy plan, or null for general descriptors.
     * @returns {object|null} Independently owned pcurve, including hidden endpoint state.
     */
    static resolveBsplinePcurve(
        curve,
        surface,
        options,
        generate,
        extraInputs = null,
        keyOptions = options,
        endpointDependencies = false,
        snapshot = null
    ) {
        if (surface?.type !== 'bspline_surface') {
            return generate()
        }
        return PcurveCache.resolvePcurve(curve, surface, options, generate, extraInputs, keyOptions, endpointDependencies, snapshot)
    }

    /**
     * Retains a pure projection without sharing its owner's evaluator or mutable state.
     * Include all construction inputs, including working domains, in the lookup.
     * @param {object} curve Complete source geometry and parameter interval.
     * @param {object} surface Complete support geometry and location.
     * @param {object} options Projection precision, units, direction and endpoint continuation.
     * @param {function(): object|null} generate Uncached pure construction.
     * @param {unknown} extraInputs Construction identity and all additional inputs.
     * @param {object} [keyOptions=options] Complete effective projection options; original options still govern diagnostic bypass.
     * @param {boolean} [endpointDependencies=false] Enable exact effective-hint reuse for the instrumented line fitting construction.
     * @param {import('./types.mjs').PcurveSnapshot|null} [snapshot=null] Producer's copy plan, or null for general descriptors.
     * @returns {object|null} Independently owned generated pcurve.
     */
    static resolvePcurve(
        curve,
        surface,
        options,
        generate,
        extraInputs,
        keyOptions = options,
        endpointDependencies = false,
        snapshot = null
    ) {
        if (!PcurveCache.#activeCache || !options || typeof options !== 'object') {
            return generate()
        }
        if (options.debugNewton === true) {
            return generate()
        }
        if (hasCallbackSetting(options)) {
            return generate()
        }
        if (
            typeof process !== 'undefined' &&
            (process.env.DEBUG_RATIONAL_REPLAY_FACE_ID ||
                process.env.DEBUG_PROJECTED_PCURVE_EDGE_ID ||
                process.env.DEBUG_PROJECTED_ANALYTIC_PCURVE_EDGE_ID ||
                process.env.DEBUG_BSPLINE_CACHE ||
                process.env.DEBUG_EXTREMA ||
                process.env.DEBUG_CURVE_CACHE_COEFFICIENTS ||
                process.env.DEBUG_ISO_CACHE ||
                process.env.DEBUG_ISO_CURVE_ROOT)
        ) {
            return generate()
        }
        const curveToken = PcurveCache.#activeGeometryKeys.resolve(curve)
        const surfaceToken = PcurveCache.#activeGeometryKeys.resolve(surface, true)
        const key = PcurveCache.#projectionKey(curveToken, surfaceToken, keyOptions, extraInputs)
        if (key === null) {
            return generate()
        }
        const cached = PcurveCache.#activeCache.get(key)
        if (cached !== undefined) {
            return cached()
        }
        const equivalentInputs = endpointDependencies ? PcurveCache.#projectionKey(curveToken, surfaceToken, keyOptions, extraInputs, true) : null
        const dependencyKey = equivalentInputs === null ? null : 'endpoint-dependencies:' + equivalentInputs
        const equivalent = dependencyKey ? PcurveCache.#activeCache.get(dependencyKey) : null
        if (equivalent && EndpointCacheDependencies.matchesCacheReads(equivalent.reads, options.endpointProjectionCache, options.endpointProjectionSeeds)) {
            PcurveCache.#activeCache.set(key, equivalent.copy, key.length * 2 + equivalent.copyBytes)
            return equivalent.copy()
        }
        const observed = endpointDependencies ? EndpointCacheDependencies.collectCacheReads(generate) : { pcurve: generate(), reads: null }
        const pcurve = observed.pcurve
        if (pcurve) {
            // The solver retains its curve on a surface throughout the edge's lifetime.
            // Bound JS scratch by keys, coefficients and copy plans, rather than a
            // curve count that discards small retained curves unnecessarily.
            const storage = { bytes: key.length * 2 + 128 }
            const copy = snapshot?.(pcurve, storage) ?? PcurveCopyFactory.create(pcurve, storage)
            // The unobserved wire-transfer pass evaluates these coefficients without editing
            // them before retaining the owner's curve on a surface. Hand off this exact snapshot.
            options[generatedWirePcurveCopies]?.set(pcurve, copy)
            PcurveCache.#activeCache.set(key, copy, storage.bytes)
            if (dependencyKey && observed.reads?.length) {
                // Replay each observed ordered lookup before borrowing this result.
                // A matching cache entry and an identical explicit seed give the
                // same hint; a different UV or an earlier match must reconstruct.
                // Count the retained copy plan again so either LRU entry can outlive
                // the other without escaping the operation's storage allowance.
                const copyBytes = storage.bytes - key.length * 2
                PcurveCache.#activeCache.set(
                    dependencyKey,
                    { copy, reads: observed.reads, copyBytes },
                    dependencyKey.length * 2 + copyBytes + observed.reads.length * 256
                )
            }
        }
        return pcurve
    }

    /**
     * A diagnostic observer can change coefficients without changing descriptor identity.
     * Standalone evaluations have no private input and keep their own descriptor lifetime.
     * @returns {boolean} Whether both cylinder caches still own unchanged projection inputs.
     */
    static #ownsCylinderInput() {
        const input = StepMeshingScope.activePrivateInput
        return input === PcurveCache.#cylinderInput && (input === null || StepMeshingScope.hasUnobservedMeshingInput())
    }

    /**
     * Retains interpolated cylinder pcurves across topology and meshing for the same read-only
     * STEP curve and surface. Only private interpolations with every projection input in
     * the key can be shared. Stateful projections and diagnostics bypass this cache.
     *
     * @param {object} curve Operation-owned source B-spline descriptor.
     * @param {object} surface Operation-owned source cylinder descriptor.
     * @param {number} scale Working-unit factor.
     * @param {number[]} domain Projected parameter interval.
     * @param {object} options Projection precision and endpoint continuation.
     * @param {function(): object|null} generate Ordered projection operation.
     * @param {{tracing: boolean, hasCallback: boolean, hasStableToleranceInputs?: boolean, hasPrivateEndpointCache?: boolean}|null} [policy=null] Context-local diagnostics policy.
     * @returns {object|null} A pcurve with independently mutable adaptor objects.
     */
    static resolveOwnedCylinderPcurve(curve, surface, scale, domain, options, generate, policy = null) {
        const owner = StepGeometryScope.descriptorOwner(curve)
        if (
            !PcurveCache.#activeCache ||
            !PcurveCache.#ownedRecords ||
            !PcurveCache.#ownsCylinderInput() ||
            !owner ||
            owner !== StepGeometryScope.descriptorOwner(surface) ||
            options.replaySharedEdgeReplacements === true ||
            options.surfaceProjectionResult ||
            (policy ? policy.hasCallback : hasCallbackSetting(options))
        ) {
            return generate()
        }

        if (policy ? policy.tracing : PcurveCache.#hasProjectionTracing()) {
            return generate()
        }
        // These inputs change the walk or have mutable output/continuation
        // semantics. They remain supported by the original uncached operation.
        for (const value of [
            options.workingCurveDomain,
            options.endpointProjectionUvs,
            options.computedProjectionEndpointTolerances,
            options.projectionEndpointSamples,
            options.startDerivative,
            options.endDerivative,
            options.workingParameterRange,
            options.coneSlantV,
            options.endpointProjectionRecompute,
            options.forceProjectedCurveOnSurface,
            options.normalizeParameters,
            options.maxPrecision,
            options.previousProjectionGap
        ]) {
            if (value !== undefined && value !== null) {
                return generate()
            }
        }
        if (
            options.workingCurveAlreadyTransferred !== true ||
            !Array.isArray(domain) ||
            domain.length !== 2 ||
            typeof domain[0] !== 'number' ||
            typeof domain[1] !== 'number'
        ) {
            return generate()
        }
        const seeds = options.endpointProjectionSeeds
        if (!Array.isArray(seeds) || seeds.length !== 2) {
            return generate()
        }
        for (const seed of seeds) {
            if (
                seed !== null &&
                seed !== undefined &&
                (!Array.isArray(seed) || seed.length !== 2 || typeof seed[0] !== 'number' || typeof seed[1] !== 'number')
            ) {
                return generate()
            }
        }
        const scalar = [
            scale,
            domain[0],
            domain[1],
            options.lengthUnitScale,
            options.modelPrecision,
            options.repairPrecision,
            options.workingModelPrecision,
            options.reverseProjectionWalk === true,
            seeds[0] === null ? 0 : seeds[0] === undefined ? 1 : 2,
            seeds[0]?.[0],
            seeds[0]?.[1],
            seeds[1] === null ? 0 : seeds[1] === undefined ? 1 : 2,
            seeds[1]?.[0],
            seeds[1]?.[1]
        ]
        if (!PcurveCache.#appendOwnedCylinderProjectionCache(scalar, options.endpointProjectionCache, policy)) {
            return generate()
        }
        if (scalar.some((value) => value !== undefined && value !== null && !['number', 'boolean'].includes(typeof value))) {
            return generate()
        }

        let surfaces = PcurveCache.#ownedRecords.get(curve)
        if (!surfaces) {
            surfaces = new WeakMap()
            PcurveCache.#ownedRecords.set(curve, surfaces)
        }
        let variants = surfaces.get(surface)
        if (!variants) {
            variants = []
            surfaces.set(surface, variants)
        }
        for (const record of variants) {
            // Object.is preserves arithmetic distinctions including signed zero.
            if (record.scalar.length === scalar.length && scalar.every((value, index) => Object.is(value, record.scalar[index]))) {
                const copy = PcurveCache.#activeCache.get(record.key)
                if (copy !== undefined) {
                    return copy()
                }
            }
        }

        // A chord rejected at a regular sample still fails at any tolerance below
        // the observed distance. After rejection the cylinder projection and UV
        // interpolation no longer depend on that tolerance. The producer excludes
        // fully coincident UV controls.
        let tolerance = null
        let projectionTolerance = null
        if (policy?.hasStableToleranceInputs === true) {
            // Only the context producer's literal option copies have stable data
            // properties. Foreign getters keep the original uncached read sequence.
            const transferScale = LengthUnitUtils.workingUnitScale(Number(options.lengthUnitScale) || 1)
            tolerance = (Number(options.repairPrecision ?? options.modelPrecision) || 1e-7) * transferScale
            tolerance = Number(tolerance) || 1e-7
            projectionTolerance = tolerance
            if (tolerance * tolerance > 1) {
                tolerance = 1e-7
            }
        }
        if (Number.isFinite(tolerance) && tolerance > 0) {
            for (const record of variants) {
                if (
                    record.witness &&
                    tolerance < record.witness.normalLineDistance &&
                    PcurveCache.#matchesCylinderCacheTolerance(record.witness, tolerance, options.endpointProjectionCache, projectionTolerance) &&
                    record.scalar.length === scalar.length &&
                    scalar.every((value, index) => index === 4 || index === 5 || Object.is(value, record.scalar[index]))
                ) {
                    const copy = PcurveCache.#activeCache.get(record.key)
                    if (copy !== undefined) {
                        return copy()
                    }
                }
            }
        }

        let result
        PcurveCache.#collectingOwnedCylinder++
        try {
            result = generate()
        } finally {
            PcurveCache.#collectingOwnedCylinder--
        }
        if (result && PcurveCache.#ownedGeneratedPcurves?.has(result)) {
            const key = 'owned-cylinder-variant:' + ++PcurveCache.#nextOwnedToken
            const storage = { bytes: key.length * 2 + 1152 }
            const copy = PcurveCache.#createOwnedCylinderPcurveCopy(result, storage)
            if (copy) {
                const record = { scalar, key, witness: PcurveCache.#ownedCylinderWitnesses?.get(result) ?? null }
                /**
                 * Releases resources owned by this object.
                 * @returns {void}
                 */
                const dispose = () => {
                    const index = variants.indexOf(record)
                    if (index >= 0) {
                        variants.splice(index, 1)
                    }
                    if (variants.length === 0) {
                        surfaces.delete(surface)
                    }
                }
                if (PcurveCache.#activeCache.set(key, copy, storage.bytes, dispose)) {
                    surfaces.set(surface, variants)
                    variants.push(record)
                    return copy()
                }
            }
        }
        return result
    }

    /**
     * Marks only the private result constructed by the interpolator while the
     * operation-local retention path is active; other projection paths are never shared.
     * @param {object} pcurve Freshly generated cylinder pcurve.
     * @param {object|null} [check=null] Rejected normal-line check, supplied only for precision-independent interpolation.
     * @returns {object} The original pcurve.
     */
    static markOwnedGeneratedCylinderPcurve(pcurve, check = null) {
        if (PcurveCache.#collectingOwnedCylinder > 0) {
            PcurveCache.#ownedGeneratedPcurves?.add(pcurve)
            if (check?.accepted === false && check.isRegular === true && Number.isFinite(check.maximumNormalLineDistance)) {
                PcurveCache.#ownedCylinderWitnesses?.set(pcurve, { normalLineDistance: check.maximumNormalLineDistance, cacheRange: PcurveCache.#cylinderProbeToleranceRanges.get(check) })
            }
        }
        return pcurve
    }

    /**
     * Retains the straight pcurve of one STEP curve on a cylinder. Wire checking and meshing
     * can use the same projection of the transferred geometry. Only privately constructed
     * results can be shared, and the comparison includes all numeric inputs, endpoint
     * continuation and signed zeros.
     *
     * @param {object} curve Read-only STEP line or circle descriptor.
     * @param {object} surface Read-only STEP cylinder descriptor.
     * @param {number} scale Working-unit factor applied by the caller.
     * @param {number[]} domain Working parameter interval.
     * @param {object} options Projection units, tolerances and endpoint seeds.
     * @param {function(): object|null} generate Ordered line fitting projection.
     * @param {{tracing: boolean, hasCallback: boolean, hasStableToleranceInputs?: boolean, hasPrivateEndpointCache?: boolean, sourceGeometry?: boolean}|null} [policy=null] Ownership of the projection inputs and whether geometry still uses document units.
     * @returns {object|null} Generated pcurve with separate mutable adaptors.
     */
    static resolveOwnedCylinderEndpointPcurve(curve, surface, scale, domain, options, generate, policy = null) {
        const owner = StepGeometryScope.descriptorOwner(curve)
        if (
            !PcurveCache.#activeCache ||
            !PcurveCache.#endpointRecords ||
            !PcurveCache.#ownsCylinderInput() ||
            !owner ||
            owner !== StepGeometryScope.descriptorOwner(surface) ||
            (policy?.sourceGeometry !== true && options.workingCurveAlreadyTransferred !== true) ||
            options.replaySharedEdgeReplacements === true ||
            options.surfaceProjectionResult ||
            (policy ? policy.hasCallback : hasCallbackSetting(options))
        ) {
            return generate()
        }
        if (policy ? policy.tracing : PcurveCache.#hasProjectionTracing()) {
            return generate()
        }
        if (!Array.isArray(domain) || domain.length !== 2 || typeof domain[0] !== 'number' || typeof domain[1] !== 'number') {
            return generate()
        }
        const workingDomain = options.workingCurveDomain
        if (
            workingDomain != null &&
            (!Array.isArray(workingDomain) ||
                workingDomain.length !== 2 ||
                typeof workingDomain[0] !== 'number' ||
                typeof workingDomain[1] !== 'number')
        ) {
            return generate()
        }
        const seeds = options.endpointProjectionSeeds
        if (!Array.isArray(seeds) || seeds.length !== 2) {
            return generate()
        }
        for (const seed of seeds) {
            if (seed != null && (!Array.isArray(seed) || seed.length !== 2 || typeof seed[0] !== 'number' || typeof seed[1] !== 'number')) {
                return generate()
            }
        }
        const values = [
            scale,
            ...domain,
            options.lengthUnitScale,
            options.modelPrecision,
            options.repairPrecision,
            workingDomain === undefined ? 0 : workingDomain === null ? 1 : 2,
            workingDomain?.[0],
            workingDomain?.[1],
            seeds[0] === undefined ? 0 : seeds[0] === null ? 1 : 2,
            seeds[0]?.[0],
            seeds[0]?.[1],
            seeds[1] === undefined ? 0 : seeds[1] === null ? 1 : 2,
            seeds[1]?.[0],
            seeds[1]?.[1],
            // Wire validation starts with document-space geometry. Wire transfer starts with
            // a working-space copy of the same STEP descriptors. Their rounding can differ.
            policy?.sourceGeometry === true ? 1 : 0,
            options.workingCurveAlreadyTransferred === true ? 1 : 0
        ]
        if (!PcurveCache.#appendOwnedCylinderProjectionCache(values, options.endpointProjectionCache, policy)) {
            return generate()
        }
        if (values.some((value) => value != null && typeof value !== 'number')) {
            return generate()
        }

        let surfaces = PcurveCache.#endpointRecords.get(curve)
        if (!surfaces) {
            surfaces = new WeakMap()
            PcurveCache.#endpointRecords.set(curve, surfaces)
        }
        let records = surfaces.get(surface)
        if (!records) {
            records = []
            surfaces.set(surface, records)
        }
        for (const record of records) {
            if (record.values.length === values.length && values.every((value, index) => Object.is(value, record.values[index]))) {
                const copy = PcurveCache.#activeCache.get(record.key)
                if (copy !== undefined) {
                    return copy()
                }
            }
        }

        // Geometry and endpoint seeds determine the projections and the periodic branch.
        // The regular chord test uses the working tolerance only to check distances to
        // surface normals. Only a complete, accepted set of regular probes can establish
        // acceptance at another tolerance.
        let tolerance = null
        if (policy?.hasStableToleranceInputs === true) {
            // Only the context producer's literal option copies have stable data
            // properties. Foreign getters keep the original uncached read sequence.
            const transferScale = LengthUnitUtils.workingUnitScale(Number(options.lengthUnitScale) || 1)
            tolerance = (Number(options.repairPrecision ?? options.modelPrecision) || 1e-7) * transferScale
            tolerance = Number(tolerance) || 1e-7
            if (tolerance * tolerance > 1) {
                tolerance = 1e-7
            }
        }
        if (Number.isFinite(tolerance) && tolerance > 0) {
            for (const record of records) {
                if (
                    record.witness &&
                    tolerance >= record.witness.normalLineDistance &&
                    PcurveCache.#matchesCylinderCacheTolerance(record.witness, tolerance, options.endpointProjectionCache) &&
                    record.values.length === values.length &&
                    values.every((value, index) => index === 4 || index === 5 || Object.is(value, record.values[index]))
                ) {
                    const copy = PcurveCache.#activeCache.get(record.key)
                    if (copy !== undefined) {
                        return copy()
                    }
                }
            }
        }

        let pcurve
        PcurveCache.#collectingOwnedEndpoint++
        try {
            pcurve = generate()
        } finally {
            PcurveCache.#collectingOwnedEndpoint--
        }
        if (!pcurve || !PcurveCache.#ownedEndpointGenerated?.has(pcurve)) {
            return pcurve
        }
        const nested = pcurve.workingUnitPcurve
        const state = pcurve.endpointLineProjectionState
        if (
            !nested ||
            !['line', 'bspline_curve'].includes(nested.type) ||
            nested.type !== pcurve.type ||
            !state ||
            !Array.isArray(state.probes) ||
            state.probes.length !== 4
        ) {
            return pcurve
        }

        // The line fitting producer creates the coefficient and probe arrays privately.
        // Sampling reads them without mutation, including their hidden working-UV
        // provenance. Each caller receives independent mutable adaptor objects.
        /**
         * Creates independent mutable adaptors around privately retained arrays.
         * @returns {unknown} Value produced by the current operation.
         */
        const copy = () => ({ ...pcurve, workingUnitPcurve: { ...nested }, endpointLineProjectionState: { ...state } })
        const key = 'owned-cylinder-endpoint:' + ++PcurveCache.#nextEndpointToken
        const record = { values, key, witness: PcurveCache.#ownedEndpointWitnesses?.get(pcurve) ?? null }
        /**
         * Removes the corresponding curve/surface variant on LRU eviction.
         * @returns {void}
         */
        const dispose = () => {
            const index = records.indexOf(record)
            if (index >= 0) {
                records.splice(index, 1)
            }
            if (records.length === 0) {
                surfaces.delete(surface)
            }
        }
        // One line or degree-one spline and four probes have bounded private arrays;
        // include ample space for objects, retained provenance and LRU bookkeeping.
        if (PcurveCache.#activeCache.set(key, copy, 8192 + values.length * 32, dispose)) {
            surfaces.set(surface, records)
            records.push(record)
            return copy()
        }
        return pcurve
    }

    /**
     * Reports diagnostic observers before surface projection can omit unused numerical work.
     * @returns {boolean} Whether the input meets the pcurve projection tracing condition.
     */
    static isProjectionTracing() {
        return PcurveCache.#activeCache ? PcurveCache.#tracePreparedTransfers : PcurveCache.#hasProjectionTracing()
    }

    /**
     * Marks a fresh chord fit while the owner is retaining projections.
     * @param {object} pcurve Freshly constructed endpoint pcurve.
     * @param {object|null} [check=null] Accepted complete normal-line lattice.
     * @returns {object} The original pcurve.
     */
    static markOwnedCylinderEndpointPcurve(pcurve, check = null) {
        if (PcurveCache.#collectingOwnedEndpoint > 0) {
            PcurveCache.#ownedEndpointGenerated?.add(pcurve)
            if (check?.accepted === true && check.isRegular === true && Number.isFinite(check.maximumNormalLineDistance)) {
                PcurveCache.#ownedEndpointWitnesses?.set(pcurve, { normalLineDistance: check.maximumNormalLineDistance, cacheRange: PcurveCache.#cylinderProbeToleranceRanges.get(check) })
            }
        }
        return pcurve
    }

    /**
     * Retains the observed cutoff interval only while an owned cylinder projection can use it.
     * @param {{ accepted: boolean, isRegular: boolean, maximumNormalLineDistance: number, maximumPointDeviation: number }} check Check used by the operation.
     * @param {unknown} range Parameter interval used by the evaluation.
     * @returns {void}
     */
    static recordOwnedCylinderProbeToleranceRange(check, range) {
        if (PcurveCache.#collectingOwnedCylinder || PcurveCache.#collectingOwnedEndpoint) {
            PcurveCache.#cylinderProbeToleranceRanges.set(check, range)
        }
    }

    /**
     * Original topology repair representations share the operation's bounded storage while projection diagnostics are inactive.
     * @returns {PcurveRetentionCache|null} Current transfer cache, or null outside its scope or while tracing.
     */
    static getPreparedTransferStorage() {
        return PcurveCache.#tracePreparedTransfers ? null : PcurveCache.#activeCache
    }

    /**
     * Copies the point retained by each independent projection.
     * @param {({point: number[]}|null)[]} projections Ordered endpoint projections, with null for failed projections.
     * @returns {({point: number[]}|null)[]} Copies with independent coordinate arrays and the same null entries.
     */
    static #copyRuledProjections(projections) {
        return projections.map((result) => result && { ...result, point: result.point.slice() })
    }

    /**
     * Encodes every descriptor field and all inputs read by the B-spline projection walk and line gate.
     * @param {unknown} curveToken Curve token used by the operation.
     * @param {unknown} surfaceToken Surface token used by the operation.
     * @param {object} options Optional overrides for this operation with `lengthUnitScale`, `modelPrecision`, `workingModelPrecision`.
     * @param {unknown} extraInputs Extra inputs used by the operation.
     * @param {boolean} [omitEndpointCache=false] Whether to omit endpoint cache.
     * @returns {string|null} Value, or null when unavailable.
     */
    static #projectionKey(curveToken, surfaceToken, options, extraInputs, omitEndpointCache = false) {
        return createExactDataTupleKey(
            curveToken,
            surfaceToken,
            options.lengthUnitScale,
            options.modelPrecision,
            options.workingModelPrecision,
            options.repairPrecision,
            // The replay walks test reverse === true, and line fitting starts with no
            // endpoint hints/cache when these options are nullish. Encode those
            // actual defaults alike; nonempty continuation data remains exact.
            options.reverseProjectionWalk ?? false,
            options.endpointProjectionSeeds ?? EMPTY_ENDPOINT_SEEDS,
            omitEndpointCache ? EMPTY_PROJECTION_CACHE : (options.endpointProjectionCache ?? EMPTY_PROJECTION_CACHE),
            options.maxPrecision,
            options.previousProjectionGap,
            extraInputs
        )
    }

    /**
     * Creates separate mutable adaptor descriptors around private, read-only
     * interpolation coefficients. The producer creates these arrays locally and
     * downstream sampling only reads them; arbitrary caller curves never enter here.
     * Hidden working-UV provenance belongs to the retained arrays and stays intact.
     * @param {object} root Marked output of the cylindrical interpolator.
     * @param {{bytes: number}} storage Scratch-budget accounting.
     * @returns {(function(): object)|null} Independent adaptor factory, or null if the producer changes its representation.
     */
    static #createOwnedCylinderPcurveCopy(root, storage) {
        const nested = root?.workingUnitPcurve
        if (
            !PcurveCache.#ownedGeneratedPcurves?.has(root) ||
            nested?.type !== 'bspline_curve' ||
            nested.weights !== null ||
            !Array.isArray(root.controlPoints) ||
            !Array.isArray(nested.controlPoints) ||
            !Array.isArray(root.knotVector) ||
            !Array.isArray(nested.knotVector)
        ) {
            return null
        }
        // The producer owns two spline pole arrays, two knot arrays and a fixed
        // number of endpoint/scale arrays. These allowances include the factory,
        // descriptors, WeakMap provenance and the LRU bookkeeping.
        storage.bytes +=
            8192 + 512 * (root.controlPoints.length + nested.controlPoints.length) + 32 * (root.knotVector.length + nested.knotVector.length)
        const nestedDescriptors = Object.getOwnPropertyDescriptors(nested)
        const nestedPrototype = Object.getPrototypeOf(nested)
        return () => ({ ...root, workingUnitPcurve: Object.create(nestedPrototype, nestedDescriptors) })
    }

    /**
     * Detects environment-driven projection diagnostics for an uncached caller.
     * @returns {boolean} Whether tracing is active.
     */
    static #hasProjectionTracing() {
        return hasDiagnosticFlag('TRACE_CAD_')
    }

    /**
     * Includes every ordered 3D curve/UV cache value from the private wire projector in the variant key.
     * @param {number[]} values Values used by the operation.
     * @param {object} cache Cache used by the operation.
     * @param {{ tracing: boolean, hasCallback: boolean, hasStableToleranceInputs?: boolean, hasPrivateEndpointCache?: boolean }|null} policy Input policy supplying `hasPrivateEndpointCache`.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #appendOwnedCylinderProjectionCache(values, cache, policy) {
        if (cache == null || (policy?.hasPrivateEndpointCache && cache.length === 0)) {
            return true
        }
        if (!policy?.hasPrivateEndpointCache) {
            return false
        }
        for (const entry of cache) {
            values.push(...entry.point, ...entry.uv)
        }
        return true
    }

    /**
     * Checks both the normalized chord tolerance and the original projection precision.
     * @param {object} witness Input witness supplying `cacheRange`.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @param {object} cache Cache used by the operation.
     * @param {number} [projectionTolerance] Projection tolerance used by the operation.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #matchesCylinderCacheTolerance(witness, tolerance, cache, projectionTolerance = tolerance) {
        const range = witness.cacheRange
        if (!range) {
            return !cache?.length
        }
        const squared = tolerance * tolerance
        if (!(squared > range.exclusiveMinimum && squared <= range.inclusiveMaximum)) {
            return false
        }
        const projectionSquared = projectionTolerance * projectionTolerance
        return !range.approximation ||
            (projectionSquared > range.approximation.exclusiveMinimum && projectionSquared <= range.approximation.inclusiveMaximum)
    }
}
const EMPTY_ENDPOINT_SEEDS = Object.freeze([null, null])
const EMPTY_PROJECTION_CACHE = Object.freeze([])
