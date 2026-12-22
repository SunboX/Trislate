import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { InterpolatedPcurveCopy } from '../bspline/projected-pcurves/interpolated-pcurve-copy.mjs'
import { PcurveInterpolation } from '../bspline/projected-pcurves/pcurve-interpolation.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../periodic/analytic-edge-domain.mjs'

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
