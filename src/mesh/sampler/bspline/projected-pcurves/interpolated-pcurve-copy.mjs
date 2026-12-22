/**
 * Copies private pcurves from projected line construction and 2D B-spline interpolation.
 *
 * The interpolator allocates every pole, knot and domain array of its result as an ordinary array of numbers.
 * A retained fit can therefore be copied array by array. Curves from other producers may carry hidden provenance
 * on their poles and need the descriptor-preserving `PcurveCopyFactory`.
 */
export class InterpolatedPcurveCopy {
    /**
     * Retains a private line fitting or 2D B-spline interpolation result before any wire can edit its coefficients.
     * The producer owns every ordinary pole and knot. Its mutable line fitting probes are independent of the
     * frozen interpolation endpoints and must be copied for each curve on a surface.
     * @param {object} pcurve Fresh projected B-spline, line or fallback curve from PcurveApproximation.
     * @param {{bytes: number}} storage Scratch budget charged for the fit and its saved UV arrays.
     * @returns {(function(): object)|null} Independent fit factory, or null for a different producer.
     */
    static createProjectedSpline(pcurve, storage) {
        const state = pcurve.endpointLineProjectionState
        if (!state || !pcurve.projectionEndpointUvs || pcurve.workingUnitPcurve) {
            return null
        }
        // Projected line construction produces an unscaled line or degree-one
        // spline on a B-spline support. Only the interpolator publishes frozen, hidden probes.
        if (state.periodicityCorrected !== true && !InterpolatedPcurveCopy.#isFit(pcurve, 6)) {
            return null
        }
        const bytes = pcurve.type === 'line' ? 512 : InterpolatedPcurveCopy.measure(pcurve)
        storage.bytes += bytes + 1024 + state.endpointProjectionSeeds.length * 112
        const retained = InterpolatedPcurveCopy.#copyProjectedSpline(pcurve)
        return () => InterpolatedPcurveCopy.#copyProjectedSpline(retained)
    }

    /**
     * Copies the interpolator's numeric arrays and the line fitting continuation probes in their original order.
     * @param {object} pcurve Unmodified fit with hidden endpoint projection state.
     * @returns {object} Independent coefficients and mutable endpoint hints with the original property flags.
     */
    static #copyProjectedSpline(pcurve) {
        const copy = { ...pcurve, domain: pcurve.domain.slice() }
        if (pcurve.type === 'line') {
            copy.origin = pcurve.origin.slice()
            copy.direction = pcurve.direction.slice()
        } else {
            copy.controlPoints = pcurve.controlPoints.map((pole) => pole.slice())
            copy.knotVector = pcurve.knotVector.slice()
        }
        const state = pcurve.endpointLineProjectionState
        if (state.periodicityCorrected === true) {
            // StraightPcurve emits two writable endpoint UVs. The interpolator
            // keeps immutable probes on a hidden, non-configurable property.
            copy.projectionEndpointUvs = pcurve.projectionEndpointUvs.map((uv) => uv.slice())
        } else {
            Object.defineProperty(copy, 'projectionEndpointUvs', { value: pcurve.projectionEndpointUvs })
        }
        Object.defineProperty(copy, 'endpointLineProjectionState', {
            configurable: true,
            value: {
                ...state,
                probes: state.probes.map((uv) => uv?.slice() ?? null),
                endpointProjectionSeeds: state.endpointProjectionSeeds.map((uv) => uv?.slice() ?? null)
            }
        })
        return copy
    }

    /**
     * Snapshots a completed fit before its first reader can translate it.
     * @param {object} pcurve Fresh result of this import's interpolator, optionally with its working-unit twin.
     * @param {{bytes: number}} storage Scratch-budget accounting, increased by the retained numbers.
     * @returns {(function(): object)|null} Factory of independently mutable copies, or null for another representation.
     */
    static create(pcurve, storage) {
        const working = pcurve.workingUnitPcurve
        if (!InterpolatedPcurveCopy.#isFit(pcurve, working ? 8 : 6) || (working && !InterpolatedPcurveCopy.#isFit(working, 6))) {
            return null
        }
        storage.bytes += InterpolatedPcurveCopy.measure(pcurve)
        const retained = InterpolatedPcurveCopy.copy(pcurve)
        return () => InterpolatedPcurveCopy.copy(retained)
    }

    /**
     * Copies mutable coefficients and preserves immutable probes and the working curve's knot/domain aliases.
     * @param {object} pcurve Interpolated pcurve in the owning surface's UV coordinates, with `domain`, `controlPoints` and `knotVector`.
     * @returns {object} Independently mutable pcurve with the same numbers.
     */
    static copy(pcurve) {
        const copy = {
            ...pcurve,
            domain: pcurve.domain.slice(),
            controlPoints: pcurve.controlPoints.map((pole) => pole.slice()),
            knotVector: pcurve.knotVector.slice()
        }
        if (pcurve.projectionEndpointUvs) {
            Object.defineProperty(copy, 'projectionEndpointUvs', { value: pcurve.projectionEndpointUvs })
        }
        const working = pcurve.workingUnitPcurve
        if (working) {
            copy.workingUnitPcurve = InterpolatedPcurveCopy.copy(working)
            if (working.domain === pcurve.domain) {
                copy.workingUnitPcurve.domain = copy.domain
            }
            if (working.knotVector === pcurve.knotVector) {
                copy.workingUnitPcurve.knotVector = copy.knotVector
            }
            copy.parameterScaleFactor = pcurve.parameterScaleFactor.slice()
        }
        return copy
    }

    /**
     * Estimates one retained copy from its poles, flat knots and bounded adaptor, with the working-unit twin.
     * @param {object} pcurve Interpolated pcurve with `controlPoints` and `knotVector`.
     * @returns {number} Estimated bytes.
     */
    static measure(pcurve) {
        const own = 384 + pcurve.controlPoints.length * 112 + pcurve.knotVector.length * 8
        return pcurve.workingUnitPcurve ? own + InterpolatedPcurveCopy.measure(pcurve.workingUnitPcurve) : own
    }

    /**
     * Recognizes the interpolator's record: an unweighted cubic whose frozen endpoint probes are its only hidden field.
     * @param {object} pcurve Candidate fit.
     * @param {number} fields Number of enumerable fields of its representation.
     * @returns {boolean} Whether copying the numeric arrays computes the record.
     */
    static #isFit(pcurve, fields) {
        const probes = pcurve.projectionEndpointUvs
        return (
            pcurve.type === 'bspline_curve' &&
            pcurve.degree === 3 &&
            pcurve.weights === null &&
            Object.keys(pcurve).length === fields &&
            (probes === undefined ||
                (Object.isFrozen(probes) && !Object.prototype.propertyIsEnumerable.call(pcurve, 'projectionEndpointUvs')))
        )
    }
}
