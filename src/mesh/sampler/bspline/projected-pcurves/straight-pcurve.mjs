import { WorkingUv } from '../../geometry/working-uv.mjs'

/** Builds and evaluates straight pcurves in the parameter frame. */
export class StraightPcurve {
    /**
     * Builds the straight pcurve representation selected by line fitting.
     *
     * Use a 2D line when the parameter span matches the UV chord length within
     * parameter tolerance. Other accepted chords use a degree-one B-spline over
     * the original parameter range. Extrusions can have different U and V scales.
     * The raw endpoint projections remain available for the next edge's projection cache;
     * evaluating a normalized line at its endpoint need not reproduce those exact probes.
     *
     * @param {number[]} firstUv First projected endpoint in source UV units.
     * @param {number[]} lastUv Last projected endpoint in source UV units.
     * @param {number} firstParameter First curve parameter.
     * @param {number} lastParameter Last curve parameter.
     * @param {number[]} [uvScale=[1, 1]] Working units per source UV unit.
     * @returns {object} Line or straight B-spline pcurve descriptor.
     */
    static buildOrderedPcurve(firstUv, lastUv, firstParameter, lastParameter, uvScale = [1, 1]) {
        const first = WorkingUv.read(firstUv, uvScale) ?? firstUv.map((value, axis) => value * uvScale[axis])
        const last = WorkingUv.read(lastUv, uvScale) ?? lastUv.map((value, axis) => value * uvScale[axis])
        if (!StraightPcurve.#isDensePair(first) || !StraightPcurve.#isDensePair(last) || !Array.isArray(uvScale)) {
            return StraightPcurve.#buildGeneralPcurve(firstUv, lastUv, first, last, firstParameter, lastParameter, uvScale)
        }
        // A dense two-entry working pair makes every map and spread of the general builder an
        // indexed read, and an array scale has the Array#some and #slice the builder calls. Each coordinate below is the same binary64 expression in the same operand
        // order; only the temporary arrays and the conditional spread object are gone.
        const deltaU = last[0] - first[0]
        const deltaV = last[1] - first[1]
        const length = Math.sqrt(deltaU * deltaU + deltaV * deltaV)
        if (length > 0 && Math.abs(length - (lastParameter - firstParameter)) <= 1e-9) {
            const directionU = deltaU / length
            const directionV = deltaV / length
            // Normalize the divided chord again to obtain the stored unit direction.
            const magnitude = Math.sqrt(directionU * directionU + directionV * directionV)
            const line = {
                type: 'line',
                origin: [(first[0] - firstParameter * directionU) / uvScale[0], (first[1] - firstParameter * directionV) / uvScale[1], 0],
                direction: [directionU / magnitude / uvScale[0], directionV / magnitude / uvScale[1], 0],
                domain: [firstParameter, lastParameter],
                projectionEndpointUvs: [WorkingUv.clone(firstUv), WorkingUv.clone(lastUv)]
            }
            if (StraightPcurve.#hasNonUnitScale(uvScale)) {
                line.workingUnitPcurve = {
                    type: 'line',
                    origin: [first[0] - firstParameter * directionU, first[1] - firstParameter * directionV, 0],
                    direction: [directionU / magnitude, directionV / magnitude, 0],
                    domain: [firstParameter, lastParameter]
                }
                line.parameterScaleFactor = uvScale.slice()
            }
            return line
        }
        const spline = {
            type: 'bspline_curve',
            degree: 1,
            controlPoints: [
                [firstUv[0], firstUv[1], 0],
                [lastUv[0], lastUv[1], 0]
            ],
            knotVector: [firstParameter, firstParameter, lastParameter, lastParameter],
            weights: null,
            domain: [firstParameter, lastParameter],
            projectionEndpointUvs: [WorkingUv.clone(firstUv), WorkingUv.clone(lastUv)]
        }
        if (StraightPcurve.#hasNonUnitScale(uvScale)) {
            spline.workingUnitPcurve = {
                type: 'bspline_curve',
                degree: 1,
                controlPoints: [
                    [first[0], first[1], 0],
                    [last[0], last[1], 0]
                ],
                knotVector: [firstParameter, firstParameter, lastParameter, lastParameter],
                weights: null,
                domain: [firstParameter, lastParameter]
            }
            spline.parameterScaleFactor = uvScale.slice()
        }
        return spline
    }

    /**
     * Reports whether a working UV is an array whose map and spread read exactly indexes 0 and 1.
     * @param {unknown} value Working UV produced by `WorkingUv.read()` or the scaled copy.
     * @returns {boolean} Whether `value` is an array of length two without holes.
     */
    static #isDensePair(value) {
        return Array.isArray(value) && value.length === 2 && 0 in value && 1 in value
    }

    /**
     * Applies `uvScale.some((value) => value !== 1)` without a callback: holes are skipped.
     * @param {number[]} uvScale Working units per source UV unit on each axis.
     * @returns {boolean} Whether any present entry differs from 1.
     */
    static #hasNonUnitScale(uvScale) {
        const length = uvScale.length
        for (let index = 0; index < length; index += 1) {
            if (index in uvScale && uvScale[index] !== 1) {
                return true
            }
        }
        return false
    }

    /**
     * Reference builder for working UVs that are not dense pairs; it keeps the original
     * element-wise maps and spreads so longer or sparse inputs produce the same descriptor.
     * @param {number[]} firstUv First projected endpoint in source UV units.
     * @param {number[]} lastUv Last projected endpoint in source UV units.
     * @param {number[]} first First endpoint in UV units.
     * @param {number[]} last Last endpoint in UV units.
     * @param {number} firstParameter First curve parameter.
     * @param {number} lastParameter Last curve parameter.
     * @param {number[]} uvScale Working units per source UV unit on each axis.
     * @returns {object} Line or straight B-spline pcurve descriptor.
     */
    static #buildGeneralPcurve(firstUv, lastUv, first, last, firstParameter, lastParameter, uvScale) {
        const delta = [last[0] - first[0], last[1] - first[1]]
        const length = Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1])
        if (length > 0 && Math.abs(length - (lastParameter - firstParameter)) <= 1e-9) {
            const direction = delta.map((value) => value / length)
            const origin = first.map((value, axis) => (value - firstParameter * direction[axis]) / uvScale[axis])
            // Normalize the divided chord again to obtain the stored unit direction.
            const magnitude = Math.sqrt(direction[0] * direction[0] + direction[1] * direction[1])
            const workingPcurve = {
                type: 'line',
                origin: [...first.map((value, axis) => value - firstParameter * direction[axis]), 0],
                direction: [...direction.map((value) => value / magnitude), 0],
                domain: [firstParameter, lastParameter]
            }
            return {
                type: 'line',
                origin: [...origin, 0],
                direction: [...direction.map((value, axis) => value / magnitude / uvScale[axis]), 0],
                domain: [firstParameter, lastParameter],
                projectionEndpointUvs: [WorkingUv.clone(firstUv), WorkingUv.clone(lastUv)],
                ...(uvScale.some((value) => value !== 1) ? { workingUnitPcurve: workingPcurve, parameterScaleFactor: uvScale.slice() } : {})
            }
        }
        return {
            type: 'bspline_curve',
            degree: 1,
            controlPoints: [firstUv, lastUv].map((uv) => [uv[0], uv[1], 0]),
            knotVector: [firstParameter, firstParameter, lastParameter, lastParameter],
            weights: null,
            domain: [firstParameter, lastParameter],
            projectionEndpointUvs: [WorkingUv.clone(firstUv), WorkingUv.clone(lastUv)],
            ...(uvScale.some((value) => value !== 1)
                ? {
                      workingUnitPcurve: {
                          type: 'bspline_curve',
                          degree: 1,
                          controlPoints: [first, last].map((uv) => [...uv, 0]),
                          knotVector: [firstParameter, firstParameter, lastParameter, lastParameter],
                          weights: null,
                          domain: [firstParameter, lastParameter]
                      },
                      parameterScaleFactor: uvScale.slice()
                  }
                : {})
        }
    }

    /**
     * Evaluates a stored line without polynomial interpolation or endpoint clamping.
     * @param {object} pcurve Line descriptor.
     * @param {number} parameter Source curve parameter.
     * @param {boolean} [retainWorkingUv=true] Retain transferred units for downstream mesh or projection ownership.
     * @returns {number[]} Face-local UV coordinates.
     */
    static evaluateSurfaceCurve(pcurve, parameter, retainWorkingUv = true) {
        if (pcurve.workingUnitPcurve && pcurve.parameterScaleFactor) {
            // The solver evaluates the stored pcurve in transferred units before exposing source UVs.
            // Dividing its coefficients first changes endpoint ownership and Delaunay ties.
            const working = pcurve.workingUnitPcurve
            const u = working.origin[0] + parameter * working.direction[0]
            const v = working.origin[1] + parameter * working.direction[1]
            const scale = pcurve.parameterScaleFactor
            if (retainWorkingUv === false) {
                return [u / scale[0], v / scale[1]]
            }
            return WorkingUv.create(u / scale[0], v / scale[1], u, v, scale[0], scale[1])
        }
        return [pcurve.origin[0] + parameter * pcurve.direction[0], pcurve.origin[1] + parameter * pcurve.direction[1]]
    }

    /**
     * Reads one coordinate for a bounds query without retaining a disposable UV point.
     * Wire bounds require only one coordinate of the evaluated pcurve.
     * Keep working-coefficient evaluation and the final division in the same order.
     * @param {object} pcurve Retained straight pcurve.
     * @param {number} parameter Curve parameter.
     * @param {0|1} axis Requested UV coordinate.
     * @returns {number} Document coordinate, identical to the full point evaluator.
     */
    static evaluatePcurveCoordinate(pcurve, parameter, axis) {
        if (pcurve.workingUnitPcurve && pcurve.parameterScaleFactor) {
            const working = pcurve.workingUnitPcurve
            return (working.origin[axis] + parameter * working.direction[axis]) / pcurve.parameterScaleFactor[axis]
        }
        return pcurve.origin[axis] + parameter * pcurve.direction[axis]
    }
}
