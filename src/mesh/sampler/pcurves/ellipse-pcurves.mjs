import { StepMeshingScope } from '../../../brep/transfer/step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { InterpolatedPcurveCopy } from '../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { PcurveInterpolation } from '../bspline/projected-pcurves/pcurve-interpolation.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../periodic/wire-domain.mjs'
import { CylinderProjectionRecords, CylinderStoredPcurve, CylinderEndpointPcurve } from '../cylinder/edge-pcurves.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { ConeEndpointPcurve } from '../cone/wire-pcurves.mjs'
import { WorkingUv } from '../geometry/working-point.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { BsplinePcurveWalk } from '../bspline/projected-pcurves/projection-walk.mjs'
import { AnalyticPcurveProjection } from './projected-analytic-curve-on-bspline-surface.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { resolveCylinderBoundaryIsoEndpointUvs } from '../bspline/projected-pcurves/endpoints/analytic-boundary-iso.mjs'
import { PcurveBandMatrix } from '../bspline/projected-pcurves/interpolation-band-matrix.mjs'
import { POSITIVE_GAUSS_NODES, JACOBI_PROJECTION_WEIGHTS, C1_POWER_BASIS, JACOBI_UNIFORM_NORMS } from './c1-jacobi-coefficients.mjs'

/** Prepares and retains source ellipse transfer information for later pcurve evaluation. */
export class EllipsePcurveTransfer {
    /**
     * Fits the completed sampled curve projection lattice in working units. Each occurrence
     * has already run line fitting, repaired its endpoints and made all its projected stations continuous.
     * 2D B-spline interpolation depends only on these ordered parameters and UVs. Unit conversion to
     * the owner's document coordinates follows the fit and is still performed separately.
     * @param {{parameter: number, uv: number[]}[]} samples Private, increasing ellipse projection stations with at least four entries.
     * @param {boolean} tracing Whether pcurve construction is recording the fit and its input stations.
     * @returns {object|null} Independently mutable working B-spline, or null when the interpolation fails.
     */
    static fitProjectedSamples(samples, tracing) {
        const first = samples[0]
        const last = samples.at(-1)
        const storage = !tracing && StepMeshingScope.hasUnobservedMeshingInput() ? PcurveCache.getPreparedTransferStorage() : null
        const env = storage && globalThis.process?.env
        if (!storage || env?.DEBUG_ISO_CURVE_ROOT === '1' || env?.DEBUG_RATIONAL_REPLAY_FACE_ID) {
            return PcurveInterpolation.buildInterpolatedFromSamples({ domain: [first.parameter, last.parameter] }, samples)
        }
        // This inexpensive bucket only selects a candidate. Compare every binary64 station, including
        // signed zeros, before borrowing coefficients. A collision replaces the prior candidate.
        const middle = samples[samples.length >>> 1]
        const bucket = first.parameter + last.parameter + first.uv[0] + first.uv[1] + middle.uv[0] + middle.uv[1] + last.uv[0] + last.uv[1]
        const key = 'ellipse-fit:' + bucket
        const previous = storage.get(key)
        if (previous && EllipsePcurveTransfer.#matchesStations(previous.stations, samples)) {
            return InterpolatedPcurveCopy.copy(previous.curve)
        }
        const curve = PcurveInterpolation.buildInterpolatedFromSamples({ domain: [first.parameter, last.parameter] }, samples)
        if (curve) {
            const stations = new Float64Array(3 * samples.length)
            for (let index = 0; index < samples.length; index += 1) {
                const { parameter, uv } = samples[index]
                stations[3 * index] = parameter
                stations[3 * index + 1] = uv[0]
                stations[3 * index + 2] = uv[1]
            }
            const bytes = 256 + stations.byteLength + InterpolatedPcurveCopy.measure(curve)
            storage.set(key, { stations, curve: InterpolatedPcurveCopy.copy(curve) }, bytes)
        }
        return curve
    }

    /**
     * Checks every input to the working-space cubic interpolator in original evaluation order.
     * @param {Float64Array} retained Alternating parameter, U and V in the cache's private snapshot.
     * @param {{parameter: number, uv: number[]}[]} samples Current projected stations.
     * @returns {boolean} Whether both fits receive identical values, including the signs of zeros.
     */
    static #matchesStations(retained, samples) {
        if (retained.length !== samples.length * 3) {
            return false
        }
        for (let index = 0; index < samples.length; index += 1) {
            const { parameter, uv } = samples[index]
            const offset = index * 3
            if (!Object.is(parameter, retained[offset]) || !Object.is(uv[0], retained[offset + 1]) || !Object.is(uv[1], retained[offset + 2])) {
                return false
            }
        }
        return true
    }

    /**
     * Requests line fitting's continuation evidence for an original generated ellipse on a private, synchronous STEP transfer.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with pcurve, `composedCylinderPcurve`.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @returns {{ input: unknown, sameContinuation: boolean }|null} Original ellipse transfer, or null when unavailable.
     */
    static prepareOriginal(edge, curve) {
        const input = StepMeshingScope.capturePrivateStepGeometryInput(curve)
        return input && !edge.pcurve && !edge.composedCylinderPcurve && PcurveCache.getPreparedTransferStorage()
            ? { input, sameContinuation: false }
            : null
    }

    /**
     * Missing pcurve construction attaches the fresh 2D curve to its located edge. The predecessor
     * owns this original curve and reads its endpoint probes; wire validation receives private copies.
     * @param {{ endpointUvs?: (number[]|null)[]|null, endpointSeedSources?: (object|null)[], edge?: object|null, surface?: object|null, reverse?: boolean, preparing?: boolean }} state Working state shared by this operation.
     * @param {{ input: unknown, sameContinuation: boolean }|null} transfer Input transfer supplying `input`, `sameContinuation`.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `curve`.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `majorRadius`, `minorRadius`, `origin`.
     * @param {object} surface Support surface descriptor for this operation with `radius`, `origin`, `xAxis`.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`, `workingLengthScale`, `repairPrecision`.
     * @param {(number[]|null)[]} seeds Seeds used by the operation.
     * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates with `workingUnitPcurve`, `degree`, `weights`.
     * @returns {void} Updates the supplied state.
     */
    static retainOriginal(state, transfer, edge, curve, surface, settings, seeds, pcurve) {
        if (!transfer || !StepMeshingScope.isPrivateStepGeometryInputActive(transfer.input)) {
            return
        }
        const storage = PcurveCache.getPreparedTransferStorage()
        if (!storage) {
            return
        }
        if (!transfer.sameContinuation || pcurve?.type !== 'bspline_curve' || pcurve.degree !== 3 || pcurve.weights !== null) {
            // A new projection can select a different predecessor before this same occurrence is read again.
            if (storage.get(state)) {
                storage.set(state, null, 64)
            }
            return
        }
        const record = {
            input: transfer.input,
            pcurve,
            sourceEdge: edge.curve,
            curve: StepGeometryScope.keySource(curve),
            surface: StepGeometryScope.keySource(surface),
            ellipse: [curve.majorRadius, curve.minorRadius, ...curve.origin, ...curve.xAxis, ...curve.yAxis],
            cylinder: [surface.radius, ...surface.origin, ...surface.xAxis, ...surface.yAxis, ...surface.zAxis],
            scale: settings.lengthUnitScale,
            workingScale: settings.workingLengthScale,
            precision: settings.repairPrecision ?? settings.modelPrecision,
            alreadyTransferred: settings.workingCurveAlreadyTransferred,
            workingDomain: settings.workingCurveDomain?.slice(),
            seeds: seeds.map((uv) => uv && uv.slice())
        }
        const bytes = 768 + InterpolatedPcurveCopy.measure(pcurve)
        storage.set(state, record, bytes)
    }

    /**
     * Wire validation calls edge pcurve on the original physical occurrence.
     * Topology replacement can publish a new curve, working interval or placement before a subsequent read.
     * @param {object} state Working state shared by this operation.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with pcurve, `composedCylinderPcurve`, `curve`.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `majorRadius`, `minorRadius`, `origin`.
     * @param {object} surface Support surface descriptor for this operation with `radius`, `origin`, `xAxis`.
     * @param {object} settings Meshing settings for the current face or occurrence with `endpointProjectionCache`, `storedPcurveProjectionCache`, `lengthUnitScale`.
     * @param {unknown[]} seeds Seeds used by the operation.
     * @returns {unknown} Value produced by the current original ellipse transfer.
     */
    static readOriginal(state, edge, curve, surface, settings, seeds) {
        if (curve.type !== 'ellipse' || surface.type !== 'cylinder' || edge.pcurve || edge.composedCylinderPcurve ||
            settings.endpointProjectionCache?.length || settings.storedPcurveProjectionCache) {
            return null
        }

        const record = PcurveCache.getPreparedTransferStorage()?.get(state)
        if (!record || !StepMeshingScope.isPrivateStepGeometryInputActive(record.input) || record.sourceEdge !== edge.curve ||
            record.curve !== StepGeometryScope.keySource(curve) || record.surface !== StepGeometryScope.keySource(surface) ||
            !Object.is(record.scale, settings.lengthUnitScale) || !Object.is(record.workingScale, settings.workingLengthScale) ||
            !Object.is(record.precision, settings.repairPrecision ?? settings.modelPrecision) ||
            record.alreadyTransferred !== settings.workingCurveAlreadyTransferred ||
            !EllipsePcurveTransfer.#samePair(record.workingDomain, settings.workingCurveDomain) ||
            !record.seeds.every((uv, index) => EllipsePcurveTransfer.#samePair(uv, seeds?.[index]))) {
            return null
        }

        const { ellipse, cylinder } = record
        if (!Object.is(curve.majorRadius, ellipse[0]) || !Object.is(curve.minorRadius, ellipse[1]) ||
            !EllipsePcurveTransfer.#sameTriple(curve.origin, ellipse, 2) || !EllipsePcurveTransfer.#sameTriple(curve.xAxis, ellipse, 5) || !EllipsePcurveTransfer.#sameTriple(curve.yAxis, ellipse, 8) ||
            !Object.is(surface.radius, cylinder[0]) || !EllipsePcurveTransfer.#sameTriple(surface.origin, cylinder, 1) || !EllipsePcurveTransfer.#sameTriple(surface.xAxis, cylinder, 4) ||
            !EllipsePcurveTransfer.#sameTriple(surface.yAxis, cylinder, 7) || !EllipsePcurveTransfer.#sameTriple(surface.zAxis, cylinder, 10) ||
            !EllipsePcurveTransfer.#samePair(record.pcurve.domain, resolvePeriodicAnalyticEdgeDomain(edge, curve, settings))) {
            return null
        }

        const env = globalThis.process?.env
        if (env?.TRACE_CAD_PROJECTED_ELLIPSE === '1' || env?.DEBUG_ISO_CURVE_ROOT === '1' || env?.DEBUG_RATIONAL_REPLAY_FACE_ID) {
            return null
        }
        return InterpolatedPcurveCopy.copy(record.pcurve)
    }

    /**
     * Compares optional parameter intervals and UVs, preserving their original binary64 signs.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {number[]|null} second Second sequence in the calculation.
     * @returns {boolean} Whether the input meets the pair condition.
     */
    static #samePair(first, second) {
        if (!first || !second) {
            return !first && !second
        }
        return first.length === 2 && second.length === 2 && Object.is(first[0], second[0]) && Object.is(first[1], second[1])
    }

    /**
     * Compares the current XYZ placement with its three recorded coordinates.
     * @param {number[]} vector Direction or displacement components used by the computation.
     * @param {unknown[]} source Source used by the operation.
     * @param {number} offset Offset used by the operation.
     * @returns {boolean} Whether the input meets the triple condition.
     */
    static #sameTriple(vector, source, offset) {
        return Object.is(vector[0], source[offset]) && Object.is(vector[1], source[offset + 1]) && Object.is(vector[2], source[offset + 2])
    }
}

/** Keeps the ellipse pcurves projected on cylinders during one private mesh operation. */
export class EllipseProjections {
    static #supports = new WeakMap()
    // Ellipse radii, origin, X and Y, then cylinder radius, origin, X, Y and Z of the pair being looked up.
    static #pair = new Float64Array(24)

    /**
     * Captures the inputs of one projection and finds the earlier projections over the same curve interval.
     * @param {object} ellipse Converted ellipse, or a working copy of it.
     * @param {object} surface Converted cylinder, an independent evaluator view of it, or a working copy.
     * @param {number} first Increasing interval start.
     * @param {number} last Increasing interval end.
     * @param {object} settings Projection settings of this visit.
     * @returns {import('./types.mjs').EllipseProjectionQuery|null} Query, or null when a diagnostic can observe the projection.
     */
    static find(ellipse, surface, first, last, settings) {
        const storage = StepMeshingScope.hasUnobservedMeshingInput() ? PcurveCache.getPreparedTransferStorage() : null
        if (!storage) {
            return null
        }
        const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
        const trim = settings.workingCurveDomain ?? null
        const intervals = EllipseProjections.#resolveIntervals(ellipse, surface, storage)
        let interval = null
        for (let index = 0; index < intervals.length; index += 1) {
            const candidate = intervals[index]
            if (
                Object.is(candidate.first, first) &&
                Object.is(candidate.last, last) &&
                candidate.scale === scale &&
                (trim
                    ? candidate.trim !== null && Object.is(candidate.trim[0], trim[0]) && Object.is(candidate.trim[1], trim[1])
                    : candidate.trim === null)
            ) {
                interval = candidate
                break
            }
        }
        const precision = (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7) * scale
        return { first, last, scale, trim, precision, settings, storage, intervals, interval }
    }

    /**
     * Copies the pcurve of an earlier projection that resolved its endpoint lookups and its chord test alike.
     * @param {import('./types.mjs').EllipseProjectionQuery} query Inputs of the current visit.
     * @param {{ input: unknown, sameContinuation: boolean }|null} transfer Receives line fitting's continuation evidence when requested.
     * @returns {object|null} Independently mutable pcurve, or null when this projection is new.
     */
    static repeat(query, transfer) {
        const pcurve = query.interval?.records.find(query.precision, query.settings, query.storage, transfer)
        return pcurve ? InterpolatedPcurveCopy.copy(pcurve) : null
    }

    /**
     * Retains a completed fit. Its caller keeps the original coefficients and may translate them.
     * @param {import('./types.mjs').EllipseProjectionQuery} query Inputs of this projection.
     * @param {import('../cylinder/types.mjs').CylinderProbeLattice} lattice Probes captured by the cylinder projector.
     * @param {{recompute: boolean, endpoints: number[][], endpointSeeds: (number[]|null)[], normalLineCheck: object}} projection
     *     Rejected endpoint chord of this visit.
     * @param {object} pcurve Fresh interpolated pcurve.
     * @returns {void}
     */
    static retain(query, lattice, projection, pcurve) {
        const { first, last, scale, trim, precision, storage } = query
        let records = query.interval?.records
        if (!records) {
            records = new CylinderProjectionRecords(lattice, scale)
            query.intervals.push({ first, last, scale, trim: trim ? trim.slice() : null, records })
        }
        const bytes = 768 + InterpolatedPcurveCopy.measure(pcurve)
        // The ellipse lattice goes to the interpolator as projected, without pcurve construction's precision-dependent cleanup.
        records.retain(projection, precision, null, InterpolatedPcurveCopy.copy(pcurve), bytes, storage)
    }

    /**
     * Finds the projected intervals of one geometric pair. Converted descriptors are read-only during the import, so
     * their identity finds the list again. Wire contexts scale both geometries into new objects on every visit. Those,
     * and converted duplicates, are matched by the numbers that analytic curve evaluation and analytic surface evaluation evaluate.
     * @param {object} ellipse Ellipse of the current projection.
     * @param {object} surface Cylinder of the current projection.
     * @param {import('../bspline/projected-pcurves/cache/pcurve-retention.mjs').PcurveRetentionCache} storage Bounded storage of the mesh operation.
     * @returns {import('./types.mjs').EllipseProjectionInterval[]} Shared list of this pair.
     */
    static #resolveIntervals(ellipse, surface, storage) {
        const owner = StepMeshingScope.getUnobservedGeometryState(ellipse)
        // Independent geometry evaluation views evaluate separately but project on the same converted cylindrical surface.
        const support = owner && StepMeshingScope.getUnobservedGeometryState(StepGeometryScope.keySource(surface))
        let supports = support ? EllipseProjections.#supports.get(owner) : null
        const known = supports?.get(support)
        if (known) {
            return known
        }
        const pair = EllipseProjections.#pair
        pair[0] = ellipse.majorRadius
        pair[1] = ellipse.minorRadius
        pair[11] = surface.radius
        for (let axis = 0; axis < 3; axis += 1) {
            pair[2 + axis] = ellipse.origin[axis]
            pair[5 + axis] = ellipse.xAxis[axis]
            pair[8 + axis] = ellipse.yAxis[axis]
            pair[12 + axis] = surface.origin[axis]
            pair[15 + axis] = surface.xAxis[axis]
            pair[18 + axis] = surface.yAxis[axis]
            pair[21 + axis] = surface.zAxis[axis]
        }
        // The weighted sum only selects a candidate. A collision starts a new list for the current pair. Distinct
        // weights keep mirrored and patterned placements apart, whose plain coordinate sums agree.
        let bucket = 0
        for (let index = 0; index < pair.length; index += 1) {
            bucket = bucket * 1.0625 + pair[index]
        }
        const key = 'ellipse-cylinder:' + bucket
        let entry = storage.get(key)
        if (!entry || !EllipseProjections.#isPair(entry.pair)) {
            entry = { pair: pair.slice(), intervals: [] }
            storage.set(key, entry, 512)
        }
        if (support) {
            if (!supports) {
                supports = new WeakMap()
                EllipseProjections.#supports.set(owner, supports)
            }
            supports.set(support, entry.intervals)
        }
        return entry.intervals
    }

    /**
     * Compares retained geometry with the pair being looked up, keeping signed zeros distinct.
     * @param {Float64Array} retained Numbers of an earlier pair.
     * @returns {boolean} Whether both pairs evaluate identically.
     */
    static #isPair(retained) {
        const pair = EllipseProjections.#pair
        for (let index = 0; index < pair.length; index += 1) {
            if (!Object.is(retained[index], pair[index])) {
                return false
            }
        }
        return true
    }
}

/** Constructs and evaluates an ellipse pcurve projected to a cylinder. */
export class EllipseCylinderPcurve {
    // Projection sample count seeds analytic curves with 23 points.
    static #PROJECTION_POINT_COUNT = 23

    /**
     * Builds the generated pcurve over one topological ellipse edge's increasing curve range.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} ellipse Ellipse curve descriptor.
     * @param {object} surface Cylindrical or conical support surface.
     * @param {object} [settings={}] Working-unit settings.
     * @param {object|null} [preparedTransfer=null] Original edge transfer requesting a continuation witness.
     * @returns {object|null} Generated B-spline pcurve descriptor.
     */
    static buildProjectedEdgePcurve(edge, ellipse, surface, settings = {}, preparedTransfer = null) {
        if (edge?.curveType !== 'ELLIPSE' || ellipse?.type !== 'ellipse' || !['cylinder', 'cone'].includes(surface?.type)) {
            return null
        }

        const domain = resolvePeriodicAnalyticEdgeDomain(edge, ellipse, settings)
        // Topology replacement retains this occurrence's already placed 2D curve while another owner's
        // child endpoints can change the projection walk. Edge discretization reads the former.
        const transferred = CylinderStoredPcurve.readComposedPcurve(edge, surface, settings, domain)
        if (transferred) {
            // Shape traversal reads the already placed curve on a surface of this occurrence.
            // Preserve that owner when exposing its ellipse adaptor to wire meshing.
            const scale = Number(settings.lengthUnitScale) || 1
            return { ...CylinderStoredPcurve.exposePcurve(transferred, scale, domain, edge.composedCylinderPcurve), domain }
        }
        return EllipseCylinderPcurve.buildProjectedPcurve(ellipse, surface, domain[0], domain[1], settings, preparedTransfer)
    }

    /**
     * Interpolates an ellipse's periodic analytic pcurve using surface projection and band arithmetic.
     * 2D B-spline interpolation obtains endpoint tangents through Lagrange interpolation and factors
     * B-spline curve evaluation's band matrix. Its parameter lattice divides the interval once before multiplication.
     * @param {object} ellipse Analytic ellipse in document coordinates.
     * @param {object} surface Supporting cylinder or cone in document coordinates.
     * @param {number} startParameter Increasing interval start.
     * @param {number} endParameter Increasing interval end.
     * @param {object} [settings={}] Working-unit settings.
     * @param {object|null} [preparedTransfer=null] Receives the result of the original line fitting continuation check.
     * @returns {object|null} Stored B-spline pcurve, or null for an unsupported projection.
     */
    static buildProjectedPcurve(ellipse, surface, startParameter, endParameter, settings = {}, preparedTransfer = null) {
        if (
            !['cylinder', 'cone'].includes(surface?.type) ||
            ellipse?.type !== 'ellipse' ||
            !Number.isFinite(startParameter) ||
            !Number.isFinite(endParameter) ||
            endParameter - startParameter <= 1e-12
        ) {
            return null
        }
        // Curve projection onto a surface generates its 3D curve lattice once for line fitting and interpolation.
        // Only the current import's immutable converted geometry can share these point evaluations.
        const trace = globalThis.process?.env?.TRACE_CAD_PROJECTED_ELLIPSE === '1' ? {} : null
        let cylinderProjection = null
        const owner = StepGeometryScope.descriptorOwner(ellipse)
        const sharesOwner = owner && owner === StepGeometryScope.descriptorOwner(surface) && surface.type === 'cylinder'
        const query =
            surface.type === 'cylinder' && !trace
                ? EllipseProjections.find(ellipse, surface, startParameter, endParameter, settings)
                : null
        const repeated = query && EllipseProjections.repeat(query, preparedTransfer)
        if (repeated) {
            return repeated
        }
        // The lattice captured below is only read by the cylinder projector and the boundary-iso test
        // in this call, before any other projection starts. It can borrow line fitting's retained points.
        const retained = sharesOwner || query ? { readOnlySamples: true, capturesLattice: query !== null } : null
        if (retained && preparedTransfer) {
            retained.preparedTransfer = preparedTransfer
        }
        if (surface.type === 'cone') {
            const line = ConeEndpointPcurve.buildOrderedPcurve(ellipse, surface, settings, [startParameter, endParameter])
            if (line) {
                return line
            }
        } else {
            // Pcurve construction tests line fitting for every source curve, including an
            // ellipse whose projected chord is within transfer precision.
            cylinderProjection = CylinderEndpointPcurve.preparePcurve(ellipse, surface, [startParameter, endParameter], settings, retained, trace)
            if (cylinderProjection?.pcurve) {
                return cylinderProjection.pcurve
            }
        }
        const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
        const workingEllipse =
            scale === 1
                ? ellipse
                : {
                      ...ellipse,
                      origin: ellipse.origin.map((value) => value * scale),
                      majorRadius: ellipse.majorRadius * scale,
                      minorRadius: ellipse.minorRadius * scale
                  }
        const workingSurface =
            scale === 1 ? surface : { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const prepared = CylinderEndpointPcurve.readPreparedCylinderSamples(
            retained?.samples ? retained : null,
            ellipse,
            scale,
            EllipseCylinderPcurve.#PROJECTION_POINT_COUNT,
            startParameter,
            endParameter,
            false
        )
        const step = (endParameter - startParameter) / (EllipseCylinderPcurve.#PROJECTION_POINT_COUNT - 1)
        const samples = []
        const endpointSeeds = cylinderProjection?.endpointSeeds ?? settings.endpointProjectionSeeds
        const firstEndpointSeed = endpointSeeds?.[0]
        for (let index = 0; index < EllipseCylinderPcurve.#PROJECTION_POINT_COUNT; index += 1) {
            const parameter =
                index === 0 ? startParameter : index === EllipseCylinderPcurve.#PROJECTION_POINT_COUNT - 1 ? endParameter : startParameter + index * step
            const project = surface.type === 'cone' ? ConeEndpointPcurve.projectConeParameters : CylinderEndpointPcurve.projectCylinderParameters
            const uv = project(workingSurface, prepared ? prepared[index].point : AnalyticGeometry.evaluateEllipsePoint(workingEllipse, parameter))
            if (EllipseCylinderPcurve.#hasNonFiniteCoordinate(uv)) {
                return null
            }
            samples.push({ parameter, uv })
        }
        // line fitting probes the two endpoints and their adjacent stations first. When
        // periodic repair does not request recomputation, the projection walk reuses its
        // endpoint values, including the cached upper representative of a seam.
        if (cylinderProjection) {
            if (!cylinderProjection.recompute) {
                const endpoints = cylinderProjection.endpoints.map((uv) => WorkingUv.read(uv, [1, scale]) ?? [uv[0], uv[1] * scale])
                samples[0].uv = endpoints[0]
                samples.at(-1).uv = endpoints[1]
            }
        } else {
            const probes = [samples[0], samples[1], samples.at(-2), samples.at(-1)].map(({ uv }) => uv.slice())
            const savedIndex = endpointSeeds?.[1] ? 3 : firstEndpointSeed ? 0 : -1
            const savedSeed = endpointSeeds?.[savedIndex === 3 ? 1 : 0]
            const recompute = BsplinePcurveWalk.unwrapEndpointProbes(probes, 0, Math.PI * 2, savedIndex, savedSeed?.[0] ?? 0)
            if (trace) {
                // The continuity walk below can mutate the two endpoint UVs. Trace the repaired line fitting values.
                trace.probes = probes.map((uv) => uv.slice())
                trace.recompute = recompute
            }
            if (!recompute) {
                samples[0].uv = probes[0]
                samples.at(-1).uv = probes[3]
            }
        }
        // Pcurve fitting gives boundary-iso projection precedence over line fitting's
        // repaired/cached probes, even when only one endpoint lies on that iso.
        const boundaryPoints = prepared
            ? [prepared[0].point, prepared.at(-1).point]
            : [startParameter, endParameter].map((parameter) => AnalyticGeometry.evaluateEllipsePoint(workingEllipse, parameter))
        const boundaryIsoUvs = resolveCylinderBoundaryIsoEndpointUvs(workingSurface, boundaryPoints)
        if (boundaryIsoUvs[0]) {
            samples[0].uv = boundaryIsoUvs[0]
        }
        if (boundaryIsoUvs[1]) {
            samples.at(-1).uv = boundaryIsoUvs[1]
        }
        const isFromCache = Array.isArray(firstEndpointSeed) && !boundaryIsoUvs[0]
        for (let index = 0; index < samples.length; index += 1) {
            const uv = samples[index].uv
            if (index === 0 && !isFromCache) {
                // The projection walk normalizes an uncached first endpoint before the
                // continuity walk. Line fitting can have placed it in an adjacent interval;
                // shifting the entire fitted curve afterward loses different low bits.
                while (uv[0] < 0) {
                    uv[0] += Math.PI * 2
                }
                while (uv[0] > Math.PI * 2) {
                    uv[0] -= Math.PI * 2
                }
            }
            if (index === 0 && isFromCache) {
                // The projection walk retains the cached endpoint's whole periodic interval
                // before making its projected sample array continuous. Translating fitted
                // poles afterward does not retain the interpolation arithmetic.
                const period = Math.PI * 2
                let first = 0
                let last = period
                while (first > firstEndpointSeed[0]) {
                    first -= period
                    last -= period
                }
                while (last < firstEndpointSeed[0]) {
                    first += period
                    last += period
                }
                const storedPeriod = last - first
                const difference = uv[0] - 0.5 * (first + last)
                if (Math.abs(difference) > 0.5 * storedPeriod) {
                    uv[0] += (difference > 0 ? -storedPeriod : storedPeriod) * Math.floor(Math.abs(difference) / storedPeriod + 0.5)
                }
            }
            if (index > 0) {
                const previous = samples[index - 1].uv[0]
                if (Math.abs(uv[0] - previous) > Math.PI) {
                    uv[0] = AnalyticPcurveProjection.computedInPeriod(uv[0], previous - Math.PI, previous + Math.PI)
                }
            }
        }
        // Sampled curve projection recenters its projected
        // point array before interpolation, rather than translating the resulting poles.
        // Folding from the identities visits U in sample order and yields the same extrema as one variadic
        // Math.min/Math.max call, including NaN propagation and the ordering of signed zeros.
        let minimumU = Infinity
        let maximumU = -Infinity
        for (let index = 0; index < samples.length; index += 1) {
            const u = samples[index].uv[0]
            minimumU = Math.min(minimumU, u)
            maximumU = Math.max(maximumU, u)
        }
        const middle = 0.5 * (minimumU + maximumU)
        const shift = isFromCache ? 0 : middle > Math.PI * 2 ? -Math.PI * 2 : middle < 0 ? Math.PI * 2 : 0
        if (shift !== 0) {
            for (const { uv } of samples) {
                uv[0] += shift
            }
        }
        const workingPcurve = EllipsePcurveTransfer.fitProjectedSamples(samples, trace !== null)
        if (trace) {
            console.error('PROJECTED_ELLIPSE_INPUT', JSON.stringify({ workingEllipse, samples, ...trace, firstEndpointSeed, workingPcurve }))
        }
        const uvScale = surface.type === 'cone' ? scale / Trigonometry.cos(surface.semiAngle) : scale
        if (!workingPcurve) {
            return null
        }
        const pcurve =
            uvScale === 1
                ? workingPcurve
                : {
                      ...workingPcurve,
                      controlPoints: workingPcurve.controlPoints.map((pole) => [pole[0], pole[1] / uvScale, 0]),
                      workingUnitPcurve: workingPcurve,
                      parameterScaleFactor: [1, uvScale]
                  }
        if (query && retained.lattice) {
            EllipseProjections.retain(query, retained.lattice, cylinderProjection, pcurve)
        }
        return pcurve
    }

    /**
     * Checks a freshly projected UV for a coordinate that is not a finite number.
     * The cylinder and cone projectors return dense array literals, so visiting every index
     * matches Array.prototype.some over the same pair without allocating a predicate per sample.
     * @param {number[]} uv Dense projected UV pair in working coordinates.
     * @returns {boolean} True when at least one coordinate is NaN, infinite or not a number.
     */
    static #hasNonFiniteCoordinate(uv) {
        for (let axis = 0; axis < uv.length; axis += 1) {
            if (!Number.isFinite(uv[axis])) {
                return true
            }
        }
        return false
    }

    /**
     * Evaluates a stored ellipse pcurve at its authoritative retained source parameter.
     * @param {object} pcurve Generated B-spline pcurve.
     * @param {number} parameter Original ellipse parameter.
     * @returns {number[]|null} Document UV preserving exact working coordinates.
     */
    static evaluateProjectedPcurve(pcurve, parameter) {
        if (!['bspline_curve', 'line'].includes(pcurve?.type) || !Number.isFinite(parameter)) {
            return null
        }
        return ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
    }
}

/** Fits C1 polynomial segments and converts them to a pcurve representation. */
export class C1CurveApproximation {
    /**
     * Approximates one smooth interval using the C1 Jacobi projection and polynomial conversion.
     *
     * Single-interval approximation fixes endpoint values and derivatives, projects the residual using
     * Polynomial evaluation's Gauss weights, and reduces its degree by the Jacobi error bound. The conversion to
     * poles follows polynomial to control point conversion, including Schoenberg parameter arithmetic.
     * The returned error lets a caller decide whether the interval needs subdivision.
     *
     * @param {number} firstParameter Lower source parameter.
     * @param {number} lastParameter Upper source parameter.
     * @param {(parameter: number, derivative: number) => number[]} evaluate Evaluator for position and tangent in working coordinates.
     * @param {number} [tolerance=1e-5] Absolute vector error tolerance.
     * @param {number} [maximumDegree=14] Maximum degree, from three through fourteen.
     * @returns {{degree: number, controlPoints: number[][], knots: number[], multiplicities: number[], maximumError: number}} Single-span approximation.
     */
    static approximateC1Curve(firstParameter, lastParameter, evaluate, tolerance = 1e-5, maximumDegree = 14) {
        const polynomial = C1CurveApproximation.approximateC1Polynomial(firstParameter, lastParameter, evaluate, tolerance, maximumDegree)
        return {
            degree: polynomial.degree,
            controlPoints: C1CurveApproximation.#convertPowerPolynomialToPoles(polynomial.powerCoefficients, firstParameter, lastParameter),
            knots: [firstParameter, lastParameter],
            multiplicities: [polynomial.degree + 1, polynomial.degree + 1],
            maximumError: polynomial.maximumError
        }
    }

    /**
     * Builds single-interval approximation's C1 polynomial before B-spline conversion.
     * A tolerance array represents independent one-dimensional subspaces, as used
     * by pcurve parameter alignment; a scalar retains the single vector-subspace norm.
     * @param {number} firstParameter Lower source parameter.
     * @param {number} lastParameter Upper source parameter.
     * @param {(parameter: number, derivative: number) => number[]} evaluate position and tangent evaluation.
     * @param {number|number[]} tolerance Vector tolerance or independent component tolerances.
     * @param {number} [maximumDegree=14] Degree limit.
     * @param {number} [minimumDegree=0] Minimum retained degree after interval cutting.
     * @returns {object} Jacobi coefficients, power coefficients, degree and error bounds.
     */
    static approximateC1Polynomial(firstParameter, lastParameter, evaluate, tolerance, maximumDegree = 14, minimumDegree = 0) {
        if (!Number.isFinite(firstParameter) || !Number.isFinite(lastParameter) || !(lastParameter > firstParameter)) {
            throw new RangeError('C1 approximation requires a finite increasing parameter interval')
        }
        const tolerances = Array.isArray(tolerance) ? tolerance : [tolerance]
        if (tolerances.some((value) => !(value > 0) || !Number.isFinite(value)) ||
            !Number.isInteger(maximumDegree) || maximumDegree < 3 || maximumDegree > 14) {
            throw new RangeError('C1 approximation requires a positive tolerance and a maximum degree from three through fourteen')
        }

        // Jacobi polynomial parameter selection(C1, maximumDegree, 1) uses a 30-point rule and nine extra terms.
        const workDegree = maximumDegree + 9
        const halfSpan = (lastParameter - firstParameter) / 2
        const midpoint = (lastParameter + firstParameter) / 2
        const firstDerivative = evaluate(firstParameter, 1).map((value) => value * halfSpan)
        const firstPoint = evaluate(firstParameter, 0)
        const lastDerivative = evaluate(lastParameter, 1).map((value) => value * halfSpan)
        const lastPoint = evaluate(lastParameter, 0)
        const dimension = firstPoint.length
        if (Array.isArray(tolerance) && tolerance.length !== dimension) {
            throw new RangeError('Independent C1 tolerances must match the evaluator dimension')
        }
        const hermite = firstPoint.map((value, axis) => C1CurveApproximation.#solveC1HermiteSystem([
            value, firstDerivative[axis], lastPoint[axis], lastDerivative[axis]
        ]))

        // Preserve the adaptor call order: the solver evaluates all positive Gauss points before negatives.
        const positivePoints = POSITIVE_GAUSS_NODES.map((parameter) => evaluate(halfSpan * parameter + midpoint, 0))
        const sums = []
        const differences = []
        for (let index = 0; index < POSITIVE_GAUSS_NODES.length; index += 1) {
            const parameter = POSITIVE_GAUSS_NODES[index]
            const negativePoint = evaluate(-halfSpan * parameter + midpoint, 0)
            const positiveHermite = hermite.map((coefficients) => C1CurveApproximation.#evaluatePowerPolynomial(coefficients, parameter))
            const negativeHermite = hermite.map((coefficients) => C1CurveApproximation.#evaluatePowerPolynomial(coefficients, -parameter))
            sums.push(positivePoints[index].map((value, axis) => value + negativePoint[axis] - positiveHermite[axis] - negativeHermite[axis]))
            differences.push(
                positivePoints[index].map((value, axis) => value - negativePoint[axis] - positiveHermite[axis] + negativeHermite[axis])
            )
        }
        const jacobi = Array.from({ length: workDegree + 1 }, (unused, index) => hermite.map((coefficients) => coefficients[index] ?? 0))
        for (let parity = 0; parity < 2; parity += 1) {
            const values = parity === 0 ? sums : differences
            for (let coefficient = parity; coefficient <= workDegree - 4; coefficient += 2) {
                for (let axis = 0; axis < dimension; axis += 1) {
                    let value = 0
                    for (let index = 0; index < POSITIVE_GAUSS_NODES.length; index += 1) {
                        value += JACOBI_PROJECTION_WEIGHTS[coefficient * 15 + index] * values[index][axis]
                    }
                    jacobi[coefficient + 4][axis] = value
                }
            }
        }
        const reducedDegree = Array.isArray(tolerance)
            ? Math.max(...tolerance.map((value, axis) => C1CurveApproximation.#reduceC1JacobiDegree(jacobi.map((row) => [row[axis]]), maximumDegree, value)))
            : C1CurveApproximation.#reduceC1JacobiDegree(jacobi, maximumDegree, tolerance)
        const degree = Math.max(minimumDegree, reducedDegree)
        const powerCoefficients = C1CurveApproximation.#convertC1JacobiToPower(jacobi, degree)
        const maximumErrors = Array.isArray(tolerance)
            ? tolerance.map((unused, axis) => C1CurveApproximation.#resolveC1JacobiMaximumError(jacobi.map((row) => [row[axis]]), reducedDegree))
            : [C1CurveApproximation.#resolveC1JacobiMaximumError(jacobi, reducedDegree)]
        return {
            degree,
            jacobiCoefficients: jacobi,
            powerCoefficients,
            maximumErrors,
            maximumError: Math.max(...maximumErrors)
        }
    }

    /**
     * Solves Hermite interpolation's endpoint system with scaled-pivot LU arithmetic.
     * @param {number[]} values Endpoint value, derivative, value, derivative.
     * @returns {number[]} Ascending cubic coefficients on [-1, 1].
     * @private
     */
    static #solveC1HermiteSystem(values) {
        const matrix = [[1, -1, 1, -1], [0, 1, -2, 3], [1, 1, 1, 1], [0, 1, 2, 3]]
        const scales = matrix.map((row) => 1 / Math.max(...row.map(Math.abs)))
        const pivots = []
        for (let column = 0; column < 4; column += 1) {
            for (let row = 0; row < column; row += 1) {
                let value = matrix[row][column]
                for (let index = 0; index < row; index += 1) {
                    value -= matrix[row][index] * matrix[index][column]
                }
                matrix[row][column] = value
            }
            let largest = 0
            let pivot = 0
            for (let row = column; row < 4; row += 1) {
                let value = matrix[row][column]
                for (let index = 0; index < column; index += 1) {
                    value -= matrix[row][index] * matrix[index][column]
                }
                matrix[row][column] = value
                const scaled = scales[row] * Math.abs(value)
                // LU decomposition intentionally selects the last equal pivot.
                if (scaled < largest) {
                    continue
                }
                largest = scaled
                pivot = row
            }
            if (column !== pivot) {
                const row = matrix[pivot]
                matrix[pivot] = matrix[column]
                matrix[column] = row
                scales[pivot] = scales[column]
            }
            pivots[column] = pivot
            if (column !== 3) {
                const reciprocal = 1 / matrix[column][column]
                for (let row = column + 1; row < 4; row += 1) {
                    matrix[row][column] *= reciprocal
                }
            }
        }
        const solution = values.slice()
        let firstNonzero = -1
        for (let row = 0; row < 4; row += 1) {
            let value = solution[pivots[row]]
            solution[pivots[row]] = solution[row]
            if (firstNonzero >= 0) {
                for (let column = firstNonzero; column < row; column += 1) {
                    value -= matrix[row][column] * solution[column]
                }
            } else if (value !== 0) {
                firstNonzero = row
            }
            solution[row] = value
        }
        for (let row = 3; row >= 0; row -= 1) {
            let value = solution[row]
            for (let column = row + 1; column < 4; column += 1) {
                value -= matrix[row][column] * solution[column]
            }
            solution[row] = value / matrix[row][row]
        }
        return solution
    }

    /**
     * Evaluates ascending power coefficients with polynomial evaluation's Horner order.
     * @param {number[]} coefficients Coefficients used by the operation.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number|undefined} Value produced by the current power polynomial.
     */
    static #evaluatePowerPolynomial(coefficients, parameter) {
        let value = coefficients.at(-1)
        for (let index = coefficients.length - 2; index >= 0; index -= 1) {
            value = value * parameter + coefficients[index]
        }
        return value
    }

    /**
     * Selects the degree with Jacobi polynomial degree reduction's component error bounds.
     * @param {number[][]} coefficients Coefficients used by the operation.
     * @param {number} maximumDegree Maximum degree used by the operation.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @returns {number} Value.
     */
    static #reduceC1JacobiDegree(coefficients, maximumDegree, tolerance) {
        const errors = Array(coefficients[0].length).fill(0)
        for (let degree = coefficients.length - 1; degree >= 4; degree -= 1) {
            for (let axis = 0; axis < errors.length; axis += 1) {
                errors[axis] += Math.abs(coefficients[degree][axis]) * JACOBI_UNIFORM_NORMS[degree - 4]
            }
            if (C1CurveApproximation.#resolveEuclideanNorm(errors) > tolerance && degree <= maximumDegree) {
                return degree
            }
        }
        for (let degree = 3; degree >= 1; degree -= 1) {
            let magnitude = 0
            for (const value of coefficients[degree]) {
                magnitude += Math.abs(value)
            }
            if (magnitude > 1e-9) {
                return degree
            }
        }
        return 0
    }

    /**
     * Recomputes the reported bound in ascending coefficient order after degree reduction.
     * @param {number[][]} coefficients Coefficients used by the operation.
     * @param {number} degree Degree used by the operation.
     * @returns {number} C1 jacobi maximum error.
     */
    static #resolveC1JacobiMaximumError(coefficients, degree) {
        const errors = Array(coefficients[0].length).fill(0)
        for (let axis = 0; axis < errors.length; axis += 1) {
            for (let index = Math.max(4, degree + 1); index < coefficients.length; index += 1) {
                errors[axis] += Math.abs(coefficients[index][axis]) * JACOBI_UNIFORM_NORMS[index - 4]
            }
        }
        return C1CurveApproximation.#resolveEuclideanNorm(errors)
    }

    /**
     * Evaluates Euclidean norm without a hypot rescaling step.
     * @param {unknown} values Values used by the operation.
     * @returns {number} Euclidean norm.
     */
    static #resolveEuclideanNorm(values) {
        let squared = 0
        for (const value of values) {
            squared += value * value
        }
        return Math.sqrt(squared)
    }

    /**
     * Converts the constrained Jacobi basis with polynomial evaluation's separate even and odd matrices.
     * @param {number[][]} coefficients Coefficients used by the operation.
     * @param {number} degree Degree used by the operation.
     * @returns {unknown[][]} C1 jacobi to power.
     */
    static #convertC1JacobiToPower(coefficients, degree) {
        const dimension = coefficients[0].length
        const power = Array.from({ length: degree + 1 }, () => Array(dimension).fill(0))
        for (let parity = 0; parity < 2; parity += 1) {
            const halfDegree = Math.floor((degree - parity) / 2)
            for (let row = 0; row <= halfDegree; row += 1) {
                const offset = parity * 496 + row * 31 - (row + 1) * row / 2
                for (let axis = 0; axis < dimension; axis += 1) {
                    let value = 0
                    for (let column = row; column <= halfDegree; column += 1) {
                        value += C1_POWER_BASIS[offset + column] * coefficients[2 * column + parity][axis]
                    }
                    power[2 * row + parity][axis] = value
                }
            }
        }
        return power
    }

    /**
     * Converts the polynomial through B-spline curve evaluation's Schoenberg interpolation rather than a basis identity.
     * @param {number[]} coefficients Coefficients used by the operation.
     * @param {number} firstParameter First parameter used by the operation.
     * @param {number} lastParameter Last parameter used by the operation.
     * @returns {unknown} Value produced by the current power polynomial to poles.
     */
    static #convertPowerPolynomialToPoles(coefficients, firstParameter, lastParameter) {
        const degree = coefficients.length - 1
        if (degree === 0) {
            return [coefficients[0].slice()]
        }
        const dimension = coefficients[0].length
        const flatKnots = Array(degree + 1).fill(firstParameter).concat(Array(degree + 1).fill(lastParameter))
        const parameters = coefficients.map((unused, index) => {
            let value = 0
            for (let offset = 1; offset <= degree; offset += 1) {
                value += flatKnots[index + offset]
            }
            return value * (1 / degree)
        })
        const points = parameters.map((parameter) => {
            let normalized = parameter - firstParameter
            normalized /= lastParameter - firstParameter
            normalized = (1 - normalized) * -1 + normalized
            return Array.from({ length: dimension }, (unused, axis) => {
                return C1CurveApproximation.#evaluatePowerPolynomial(coefficients.map((row) => row[axis]), normalized)
            })
        })
        const matrix = PcurveBandMatrix.buildInterpolationBandMatrix(
            degree + 1, degree, flatKnots, parameters, Array(degree + 1).fill(0), degree, degree
        )
        PcurveBandMatrix.factorBandMatrix(matrix, degree, degree)
        const axes = Array.from({ length: dimension }, (unused, axis) => {
            return PcurveBandMatrix.solveBandSystem(matrix, degree, degree, points.map((point) => point[axis]))
        })
        return points.map((unused, index) => axes.map((axis) => axis[index]))
    }
}
