import { CircularCurveParameters } from '../../../../brep/curves/curve-projection.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { LineRevolutionGeometry } from '../../../../brep/surfaces/analytic/adaptors/revolution-parameters.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'
import { PcurveCache } from './cache/pcurve.mjs'
import { PcurveBandMatrix } from './interpolation-band-matrix.mjs'
import { ProjectedPcurveFit } from './iso-pcurve.mjs'

/** Builds an isoparametric line pcurve on a revolution. */
export class LineRevolutionIsoPcurve {
    // Smallest positive normal binary64 value.
    static #DIRECTION_RESOLUTION = 2.2250738585072014e-308

    /**
     * Applies the boundary-iso continuation used after line fitting rejects a revolution meridian.
     * Select the natural boundary with the smallest combined endpoint distance.
     * Extrapolate the preceding UV pair to seed Newton refinement, then interpolate
     * a cubic through the resulting UV samples.
     * @param {object} surface Line revolution in working coordinates.
     * @param {{parameter: number, point: number[]}[]} probes Ordered 3D samples of the source curve.
     * @param {{precision?: number}} [options={}] Working transfer precision.
     * @returns {object|null} Stored interpolated meridian pcurve, or an unsupported projection.
     */
    static buildLineRevolutionIsoPcurve(surface, probes, options = {}) {
        if (surface?.basisCurve?.type !== 'line' || probes.length < 4) {
            return null
        }
        const domain = surface.basisCurve.domain ?? [-Infinity, Infinity]
        const candidates = [0, TAU].map((u) => ({
            axis: 0,
            value: u,
            domain: domain.map((v, index) => Number.isFinite(v) ? v : index === 0 ? -1000 : 1000),
            curve: {
                type: 'line',
                origin: LineRevolutionGeometry.rotateRevolutionPoint(surface, surface.basisCurve.origin, u),
                // Line rotation transforms its oriented axis, whose unit direction is normalized
                // again after multiplying by the rotation matrix.
                direction: LineRevolutionIsoPcurve.#normalize(LineRevolutionGeometry.rotateRevolutionPoint({ ...surface, origin: [0, 0, 0] }, surface.basisCurve.direction, u))
            }
        }))
        for (const v of domain.filter(Number.isFinite)) {
            const point = surface.basisCurve.origin.map((x, axis) => x + v * surface.basisCurve.direction[axis])
            const delta = point.map((x, axis) => x - surface.origin[axis])
            const height = Vector3.dot(delta, surface.zAxis)
            const origin = surface.origin.map((x, axis) => x + height * surface.zAxis[axis])
            const radial = point.map((x, axis) => x - origin[axis])
            const radius = Math.sqrt(Vector3.dot(Vector3.cross(delta, surface.zAxis), Vector3.cross(delta, surface.zAxis)))
            if (!(radius > LineRevolutionIsoPcurve.#DIRECTION_RESOLUTION)) {
                continue
            }
            const initialX = LineRevolutionIsoPcurve.#normalize(LineRevolutionIsoPcurve.#normalize(radial))
            const xAxis = LineRevolutionIsoPcurve.#normalize(Vector3.cross(Vector3.cross(surface.zAxis, initialX), surface.zAxis))
            const yAxis = LineRevolutionIsoPcurve.#normalize(Vector3.cross(surface.zAxis, xAxis))
            candidates.push({ axis: 1, value: v, domain: [0, TAU], curve: { type: 'circle', origin, xAxis, yAxis, zAxis: surface.zAxis, radius } })
        }
        let best = null
        let bestDistance = 4 * SQUARE_COINCIDENCE_TOLERANCE
        for (const candidate of candidates) {
            const endpoints = candidate.domain.map((t) => LineRevolutionIsoPcurve.#evaluate(candidate.curve, t))
            const middle = LineRevolutionIsoPcurve.#evaluate(candidate.curve, (candidate.domain[0] + candidate.domain[1]) / 2)
            if (LineRevolutionIsoPcurve.#squareDistance(endpoints[0], endpoints[1]) <= SQUARE_COINCIDENCE_TOLERANCE && LineRevolutionIsoPcurve.#squareDistance(endpoints[0], middle) <= SQUARE_COINCIDENCE_TOLERANCE) {
                continue
            }
            const occupied = [false, false]
            const projections = [probes[0].point, probes.at(-1).point].map((point) => {
                for (const [index, endpoint] of endpoints.entries()) {
                    const distance = LineRevolutionIsoPcurve.#squareDistance(point, endpoint)
                    if (distance <= SQUARE_COINCIDENCE_TOLERANCE && !occupied[index]) {
                        occupied[index] = true
                        return { parameter: candidate.domain[index], distance, endpoint: true }
                    }
                }
                const parameter = LineRevolutionIsoPcurve.#project(candidate, point)
                if (parameter === null) {
                    return null
                }
                const distance = Math.sqrt(LineRevolutionIsoPcurve.#squareDistance(point, LineRevolutionIsoPcurve.#evaluate(candidate.curve, parameter)))
                return distance <= 1e-7 ? { parameter, distance: distance * distance, endpoint: false } : null
            })
            if (!projections.every(Boolean) || Math.abs(projections[0].parameter - projections[1].parameter) < 1e-9) {
                continue
            }
            const distance = projections[0].distance + projections[1].distance
            if (bestDistance <= distance) {
                continue
            }
            bestDistance = distance
            best = { ...candidate, projections }
        }
        if (!best || best.axis !== 0) {
            return null
        }
        for (const { point } of probes.slice(1, -1)) {
            const parameter = LineRevolutionIsoPcurve.#project(best, point)
            if (parameter === null || LineRevolutionIsoPcurve.#squareDistance(point, LineRevolutionIsoPcurve.#evaluate(best.curve, parameter)) > SQUARE_COINCIDENCE_TOLERANCE) {
                return null
            }
        }
        const endpoints = best.projections.map((p) => [best.value, p.parameter])
        const isoPar2d3d = best.projections.every((p) => p.endpoint) && probes.slice(1, -1).every(({ parameter, point }) => {
            const t = endpoints[1][1] > endpoints[0][1] ? parameter : best.domain[0] + best.domain[1] - parameter
            return LineRevolutionIsoPcurve.#squareDistance(point, LineRevolutionIsoPcurve.#evaluate(best.curve, t)) <= SQUARE_COINCIDENCE_TOLERANCE
        })
        const samples = []
        let seed = endpoints[0]
        for (const [index, probe] of probes.entries()) {
            const uv = index === 0 ? endpoints[0] : index === probes.length - 1 ? endpoints[1] : isoPar2d3d
                ? [best.value, endpoints[1][1] > endpoints[0][1] ? probe.parameter : best.domain[0] + best.domain[1] - probe.parameter]
                : LineRevolutionGeometry.refineLineRevolutionParameters(surface, probe.point, seed, options)
            samples.push({ parameter: probe.parameter, uv })
            seed = index > 0 ? uv.map((x, axis) => 2 * x - samples[index - 1].uv[axis]) : uv
        }
        return PcurveInterpolation.buildInterpolatedFromSamples({ domain: [probes[0].parameter, probes.at(-1).parameter] }, samples)
    }

    /**
     * Evaluates one natural boundary line or circle.
     * @param {{ type: string, origin: unknown[], direction: unknown }} curve Curve descriptor with the parameterization used by this operation.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {unknown} Value produced by the current operation.
     */
    static #evaluate(curve, parameter) {
        return curve.type === 'circle' ? AnalyticGeometry.evaluateCirclePoint(curve, parameter)
            : curve.origin.map((x, axis) => x + parameter * curve.direction[axis])
    }

    /**
     * Projects to the natural boundary's retained parameter interval.
     * @param {object} candidate Input candidate supplying `curve`, `domain`.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {number|null} Value, or null when unavailable.
     */
    static #project(candidate, point) {
        if (candidate.curve.type === 'circle') {
            return CircularCurveParameters.projectPointParameterInRange(candidate.curve, point, ...candidate.domain)
        }
        const parameter = Vector3.dot(point.map((x, axis) => x - candidate.curve.origin[axis]), candidate.curve.direction)
        return parameter >= candidate.domain[0] && parameter <= candidate.domain[1] ? parameter : null
    }

    /**
     * Computes the squared distance between two points.
     * @param {number[]} a First sequence in the calculation.
     * @param {unknown[]} b Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squareDistance(a, b) {
        const delta = a.map((x, axis) => x - b[axis])
        return Vector3.dot(delta, delta)
    }

    /**
     * Normalizes a direction with coordinate triple arithmetic.
     * @param {number[]} vector Direction or displacement components used by the computation.
     * @returns {number[]} Value produced by the current operation.
     */
    static #normalize(vector) {
        const length = Math.sqrt(Vector3.dot(vector, vector))
        return vector.map((x) => x / length)
    }
}

const TAU = Math.PI * 2
const SQUARE_COINCIDENCE_TOLERANCE = 1e-7 * 1e-7

/** Constructs pcurve interpolation samples and solves for their poles. */
export class PcurveInterpolation {
    // Only the freshly constructed interpolation knots are eligible for factor reuse.
    static #privateInterpolationKnots = new WeakSet()

    /**
     * Solves one ordered interpolated stored pcurve from projected UV samples.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {{parameter: number, uv: number[]}[]} projectedSamples Projected UV samples.
     * @param {{normalizeParameters?: boolean, projectionEndpointSamples?: object[]}} [options={}] Interpolation arithmetic and raw endpoint-cache samples.
     * @returns {object|null} Interpolated stored pcurve analogue or `null`.
     */
    static buildInterpolatedFromSamples(curve, projectedSamples, options = {}) {
        if (projectedSamples.length < 4) {
            return null
        }

        // A B-spline has an increasing parameter domain even when the topological edge
        // traverses that curve in reverse. Projection walks can arrive in edge order, so restore curve
        // order before constructing the interpolation knots and endpoint derivative constraints.
        const orderedSamples =
            projectedSamples[0].parameter <= projectedSamples.at(-1).parameter ? projectedSamples : projectedSamples.slice().reverse()
        const interpolationSamples = orderedSamples
        const degree = 3
        const normalizedInterpolation =
            options.normalizeParameters === true
                ? PcurveInterpolation.#normalizeInterpolationSamples(interpolationSamples)
                : {
                      normalizedSamples: interpolationSamples,
                      normalizedDomain: interpolationSamples.map((sample) => sample.parameter),
                      /**
                       * Preserves a parameter already expressed in the original curve domain.
                       * @param {number} parameter Parameter on the input curve, in its own parameterization.
                       * @returns {number} Value.
                       */
                      denormalizeParameter: (parameter) => parameter
                  }
        if (!normalizedInterpolation) {
            return null
        }

        const { normalizedSamples, normalizedDomain, denormalizeParameter } = normalizedInterpolation
        const knotVector = PcurveInterpolation.buildInterpolationKnots(normalizedDomain, degree)
        const startDerivative = PcurveInterpolation.#resolveInterpolationEndpointDerivative(normalizedSamples, 0)
        const endDerivative = PcurveInterpolation.#resolveInterpolationEndpointDerivative(
            normalizedSamples,
            normalizedSamples.length - 1
        )
        PcurveInterpolation.#privateInterpolationKnots.add(knotVector)
        let controlUvs
        try {
            controlUvs = PcurveInterpolation.#interpolateUvs(normalizedSamples, degree, knotVector, startDerivative, endDerivative)
        } finally {
            PcurveInterpolation.#privateInterpolationKnots.delete(knotVector)
        }
        if (controlUvs.length === 0) {
            return null
        }
        if (typeof process !== 'undefined' && process?.env?.DEBUG_ISO_CURVE_ROOT === '1') {
            console.log('INTERPOLATED_PCURVE', JSON.stringify({ normalizedDomain, startDerivative, endDerivative, knotVector, controlUvs }))
        }

        const pcurve = {
            type: 'bspline_curve',
            degree,
            controlPoints: controlUvs.map((uv) => [uv[0], uv[1], 0]),
            // Without normalization denormalizeParameter is the identity, so a slice holds the same knots; mapping
            // through the callback would box every knot to pass it as an argument.
            knotVector: options.normalizeParameters === true ? knotVector.map(denormalizeParameter) : knotVector.slice(),
            weights: null,
            domain:
                Array.isArray(curve.domain) && curve.domain[0] <= curve.domain[1]
                    ? curve.domain.slice()
                    : [interpolationSamples[0].parameter, interpolationSamples.at(-1).parameter],
            ...(typeof process !== 'undefined' && process?.env?.DEBUG_RATIONAL_REPLAY_FACE_ID
                ? {
                      debugInterpolationSamples: projectedSamples,
                      debugNormalizedSamples: normalizedSamples,
                      debugStartDerivative: startDerivative,
                      debugEndDerivative: endDerivative,
                      debugSourceCurveControlPoints: curve.controlPoints,
                      debugProjectionCalls: projectedSamples.debugProjectionCalls,
                      debugWalkStates: projectedSamples.debugWalkStates
                  }
                : {})
        }
        // Pcurve construction retains projected endpoint probes before interpolation and
        // before any wire-period coefficient transforms. The next source edge's cache
        // must not recover these probes by evaluating the interpolated curve.
        PcurveInterpolation.#retainProjectionEndpoints(pcurve, options.projectionEndpointSamples ?? projectedSamples)
        return pcurve
    }

    /**
     * Removes coincident UV controls before interpolating a transferred pcurve.
     * Keep transfer preprocessing separate from callers interpolating other sampled
     * projection representations: their control lattices are independently owned.
     * @param {object} curve Transferred analytic curve and parameter domain.
     * @param {object[]} samples Ordered UV samples from the projection walk.
     * @param {{modelPrecision?: number}} [options={}] Working projection precision.
     * @param {{independent?: boolean}|null} [precisionWitness=null] Records whether interpolation of the projected points depends on the input tolerance.
     * @returns {object|null} Stored line, quadratic, or cubic pcurve.
     */
    static buildInterpolatedPcurve(curve, samples, options = {}, precisionWitness = null) {
        if (samples.length < 2) {
            return null
        }
        const ordered = samples[0].parameter <= samples.at(-1).parameter ? samples : samples.toReversed()
        const distinct = PcurveInterpolation.#retainDistinctProjectedPoints(ordered, options.modelPrecision ?? 1e-7, precisionWitness)
        if (distinct.length < 4) {
            const pcurve = PcurveInterpolation.#buildSmallProjectedPcurve(curve, distinct)
            PcurveInterpolation.#retainProjectionEndpoints(pcurve, samples)
            return pcurve
        }
        return PcurveInterpolation.buildInterpolatedFromSamples(curve, distinct, { projectionEndpointSamples: samples })
    }

    /**
     * Normalizes one projected interpolation lattice onto `[0, 1]` before solving the cubic pcurve.
     *
     * Solving in the unit interval reduces sensitivity to the scale of the source
     * parameters. Transform the knots back to the original domain after fitting
     * so that the curve keeps its source parameterization.
     *
     * @param {{parameter: number, uv: number[]}[]} samples Projected UV samples in source-curve parameter space.
     * @returns {{normalizedSamples: {parameter: number, uv: number[]}[], normalizedDomain: number[], denormalizeParameter: (parameter: number) => number}|null} Unit-domain interpolation payload or `null` for degenerate intervals.
     */
    static #normalizeInterpolationSamples(samples) {
        const firstParameter = samples[0]?.parameter
        const lastParameter = samples[samples.length - 1]?.parameter
        const parameterSpan = lastParameter - firstParameter

        if (!Number.isFinite(parameterSpan) || Math.abs(parameterSpan) <= 1e-18) {
            return null
        }

        return {
            normalizedSamples: samples.map((sample) => ({
                parameter: (sample.parameter - firstParameter) / parameterSpan,
                uv: sample.uv
            })),
            normalizedDomain: samples.map((sample) => (sample.parameter - firstParameter) / parameterSpan),
            /**
             * Maps a normalized interpolation parameter back to the original trim interval.
             * @param {number} parameter Parameter in the unit interval.
             * @returns {number} Parameter on the source curve.
             */
            denormalizeParameter(parameter) {
                return firstParameter + parameterSpan * parameter
            }
        }
    }

    /**
     * Builds the 2D B-spline interpolation knot vector for one non-periodic cubic pcurve.
     *
     * @param {number[]} parameters Strictly increasing interpolation parameters.
     * @param {number} degree Interpolation degree.
     * @returns {number[]} Full knot vector with multiplicities.
     */
    static buildInterpolationKnots(parameters, degree) {
        const knots = []

        for (let repeatIndex = 0; repeatIndex <= degree; repeatIndex += 1) {
            knots.push(parameters[0])
        }

        for (let parameterIndex = 1; parameterIndex < parameters.length - 1; parameterIndex += 1) {
            knots.push(parameters[parameterIndex])
        }

        for (let repeatIndex = 0; repeatIndex <= degree; repeatIndex += 1) {
            knots.push(parameters[parameters.length - 1])
        }

        return knots
    }

    /**
     * Resolves one ordered endpoint tangent for 2D B-spline interpolation.
     *
     * When a tangent is missing, differentiate the local Lagrange interpolant through
     * the first or last four projected samples at their original parameters.
     *
     * @param {{parameter: number, uv: number[]}[]} samples Projected UV samples.
     * @param {number} sampleIndex Endpoint sample index.
     * @returns {number[]} Endpoint tangent in UV space.
     */
    static #resolveInterpolationEndpointDerivative(samples, sampleIndex) {
        const degree = samples.length === 3 ? 2 : 3
        const subset = sampleIndex === 0 ? samples.slice(0, degree + 1) : samples.slice(Math.max(samples.length - degree - 1, 0))
        const parameter = samples[sampleIndex].parameter

        return PcurveInterpolation.#evaluateLagrangeDerivative(subset, parameter)
    }

    /**
     * Evaluates one endpoint derivative of the local projected-sample Lagrange interpolant.
     *
     * Use divided differences on the first or last four projected points. The
     * equivalent barycentric formula rounds differently and changes the tangent
     * rows of the cubic interpolation system.
     *
     * @param {{parameter: number, uv: number[]}[]} samples Projected UV samples.
     * @param {number} parameter Interpolation parameter.
     * @returns {number[]} Lagrange derivative in UV space.
     * @private
     */
    static #evaluateLagrangeDerivative(samples, parameter) {
        const degree = samples.length - 1
        if (degree < 1) {
            return [0, 0]
        }

        const dividedDifferences = samples.map((sample) => sample.uv.slice())
        for (let ii = degree; ii >= 0; ii -= 1) {
            for (let jj = degree; jj > degree - ii; jj -= 1) {
                dividedDifferences[jj][0] -= dividedDifferences[jj - 1][0]
                dividedDifferences[jj][1] -= dividedDifferences[jj - 1][1]
                const difference = samples[jj].parameter - samples[jj - degree - 1 + ii].parameter
                if (Math.abs(difference) <= 1e-18) {
                    return [0, 0]
                }
                const inverseDifference = 1 / difference
                dividedDifferences[jj][0] *= inverseDifference
                dividedDifferences[jj][1] *= inverseDifference
            }
        }

        const value = dividedDifferences[degree].slice()
        const derivative = [0, 0]
        for (let ii = degree; ii >= 1; ii -= 1) {
            const difference = parameter - samples[ii - 1].parameter
            derivative[0] *= difference
            derivative[0] += value[0]
            derivative[1] *= difference
            derivative[1] += value[1]
            value[0] *= difference
            value[0] += dividedDifferences[ii - 1][0]
            value[1] *= difference
            value[1] += dividedDifferences[ii - 1][1]
        }

        return derivative
    }

    /**
     * Solves the cubic interpolation system for one stored projected pcurve.
     *
     * @param {{parameter: number, uv: number[]}[]} samples Projected UV samples.
     * @param {number} degree Interpolation degree.
     * @param {number[]} knotVector Full interpolation knot vector.
     * @param {number[]} startDerivative Endpoint derivative at the first sample.
     * @param {number[]} endDerivative Endpoint derivative at the last sample.
     * @returns {number[][]} Solved control UVs.
     */
    static #interpolateUvs(samples, degree, knotVector, startDerivative, endDerivative) {
        const orderedControlUvs = PcurveInterpolation.interpolateUvsWithBandSystem(
            samples,
            degree,
            knotVector,
            startDerivative,
            endDerivative
        )
        if (orderedControlUvs.length > 0) {
            return orderedControlUvs
        }

        return PcurveInterpolation.#interpolateUvsWithDenseSystem(samples, degree, knotVector, startDerivative, endDerivative)
    }

    /**
     * Solves the non-periodic cubic interpolation system in banded form.
     *
     * Duplicate the endpoint parameters and add two poles for the endpoint tangent
     * constraints. The resulting band matrix preserves the order of the constraints
     * and limits rounding drift when the end intervals are short.
     *
     * @param {{parameter: number, uv: number[]}[]} samples Projected UV samples.
     * @param {number} degree Interpolation degree.
     * @param {number[]} knotVector Full interpolation knot vector.
     * @param {number[]} startDerivative Endpoint derivative at the first sample.
     * @param {number[]} endDerivative Endpoint derivative at the last sample.
     * @returns {number[][]} Solved control UVs or an empty list on failure.
     * @internal
     */
    static interpolateUvsWithBandSystem(
        samples,
        degree,
        knotVector,
        startDerivative,
        endDerivative
    ) {
        if (degree !== 3 || samples.length < 4) {
            return []
        }

        const rowCount = samples.length + 2
        const lowerBandWidth = degree
        const upperBandWidth = degree
        const sampleCount = samples.length
        // 2D B-spline interpolation duplicates both end parameters for the tangent rows:
        // [t0, t0, t1,..., t(n-1), t(n-1)]. Append in that order; no temporary sample slices.
        const parameters = [samples[0].parameter, samples[0].parameter]
        for (let sampleIndex = 1; sampleIndex < sampleCount; sampleIndex += 1) {
            parameters.push(samples[sampleIndex].parameter)
        }
        parameters.push(samples[sampleCount - 1].parameter)
        // Appended one by one so the list stays a packed integer array: Array(rowCount).fill(0) is holey, and
        // a holey list makes the factor-cache hash and comparison loops box every knot and parameter they read.
        const contactOrders = []
        for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
            contactOrders.push(0)
        }
        contactOrders[1] = 1
        contactOrders[rowCount - 2] = 1
        /**
         * Creates the factor.
         * @returns {number[][]|null} Factor, or null when unavailable.
         */
        const createFactor = () => {
            const matrix = PcurveBandMatrix.buildInterpolationBandMatrix(
                rowCount,
                degree,
                knotVector,
                parameters,
                contactOrders,
                lowerBandWidth,
                upperBandWidth
            )
            return matrix.length > 0 && PcurveBandMatrix.factorBandMatrix(matrix, upperBandWidth, lowerBandWidth) ? matrix : null
        }
        const canCache = PcurveInterpolation.#privateInterpolationKnots.has(knotVector)
        const bandMatrix = canCache
            ? PcurveCache.resolveInterpolationFactor(
                  degree,
                  knotVector,
                  parameters,
                  contactOrders,
                  lowerBandWidth,
                  upperBandWidth,
                  createFactor
              )
            : createFactor()
        if (!bandMatrix) {
            return []
        }

        // Right-hand sides in row order: first point, start tangent, interior
        // points, end tangent, last point. solveBandSystem copies its right-hand side,
        // so both private vectors are filled directly from the samples.
        const rightHandSideU = [samples[0].uv[0], startDerivative[0]]
        const rightHandSideV = [samples[0].uv[1], startDerivative[1]]
        for (let sampleIndex = 1; sampleIndex < sampleCount - 1; sampleIndex += 1) {
            const uv = samples[sampleIndex].uv
            rightHandSideU.push(uv[0])
            rightHandSideV.push(uv[1])
        }
        rightHandSideU.push(endDerivative[0], samples[sampleCount - 1].uv[0])
        rightHandSideV.push(endDerivative[1], samples[sampleCount - 1].uv[1])
        const controlUs = PcurveBandMatrix.solveBandSystem(bandMatrix, upperBandWidth, lowerBandWidth, rightHandSideU)
        const controlVs = PcurveBandMatrix.solveBandSystem(bandMatrix, upperBandWidth, lowerBandWidth, rightHandSideV)
        if (controlUs.length !== rowCount || controlVs.length !== rowCount) {
            return []
        }
        // Both solutions are dense copies of the right-hand sides, so an index loop
        // visits exactly the entries Array.prototype.some would visit.
        for (let controlPointIndex = 0; controlPointIndex < rowCount; controlPointIndex += 1) {
            if (!Number.isFinite(controlUs[controlPointIndex])) {
                return []
            }
        }
        for (let controlPointIndex = 0; controlPointIndex < rowCount; controlPointIndex += 1) {
            if (!Number.isFinite(controlVs[controlPointIndex])) {
                return []
            }
        }

        const controlUvs = []
        for (let controlPointIndex = 0; controlPointIndex < rowCount; controlPointIndex += 1) {
            controlUvs.push([controlUs[controlPointIndex], controlVs[controlPointIndex]])
        }
        return controlUvs
    }

    /**
     * Solves the cubic interpolation system with the earlier dense point-plus-derivative matrix.
     *
     * @param {{parameter: number, uv: number[]}[]} samples Projected UV samples.
     * @param {number} degree Interpolation degree.
     * @param {number[]} knotVector Full interpolation knot vector.
     * @param {number[]} startDerivative Endpoint derivative at the first sample.
     * @param {number[]} endDerivative Endpoint derivative at the last sample.
     * @returns {number[][]} Solved control UVs.
     * @private
     */
    static #interpolateUvsWithDenseSystem(samples, degree, knotVector, startDerivative, endDerivative) {
        const controlPointCount = samples.length + 2
        const matrix = Array.from({ length: controlPointCount }, () => Array(controlPointCount).fill(0))
        const rightHandSideU = Array(controlPointCount).fill(0)
        const rightHandSideV = Array(controlPointCount).fill(0)

        let rowIndex = 0
        PcurveBandMatrix.setInterpolationConstraint(
            matrix,
            rightHandSideU,
            rightHandSideV,
            rowIndex,
            ProjectedPcurveFit.buildBasisRow(controlPointCount, degree, knotVector, samples[0].parameter),
            samples[0].uv
        )
        rowIndex += 1

        PcurveBandMatrix.setInterpolationConstraint(
            matrix,
            rightHandSideU,
            rightHandSideV,
            rowIndex,
            ProjectedPcurveFit.buildDerivativeBasisRow(controlPointCount, degree, knotVector, samples[0].parameter),
            startDerivative
        )
        rowIndex += 1

        for (let sampleIndex = 1; sampleIndex < samples.length - 1; sampleIndex += 1) {
            PcurveBandMatrix.setInterpolationConstraint(
                matrix,
                rightHandSideU,
                rightHandSideV,
                rowIndex,
                ProjectedPcurveFit.buildBasisRow(controlPointCount, degree, knotVector, samples[sampleIndex].parameter),
                samples[sampleIndex].uv
            )
            rowIndex += 1
        }

        PcurveBandMatrix.setInterpolationConstraint(
            matrix,
            rightHandSideU,
            rightHandSideV,
            rowIndex,
            ProjectedPcurveFit.buildDerivativeBasisRow(controlPointCount, degree, knotVector, samples[samples.length - 1].parameter),
            endDerivative
        )
        rowIndex += 1

        PcurveBandMatrix.setInterpolationConstraint(
            matrix,
            rightHandSideU,
            rightHandSideV,
            rowIndex,
            ProjectedPcurveFit.buildBasisRow(controlPointCount, degree, knotVector, samples[samples.length - 1].parameter),
            samples[samples.length - 1].uv
        )

        const controlUs = ProjectedPcurveFit.solveLinearSystem(
            matrix.map((row) => row.slice()),
            rightHandSideU.slice()
        )
        const controlVs = ProjectedPcurveFit.solveLinearSystem(
            matrix.map((row) => row.slice()),
            rightHandSideV.slice()
        )
        if (controlUs.some((value) => !Number.isFinite(value)) || controlVs.some((value) => !Number.isFinite(value))) {
            return []
        }

        return controlUs.map((u, controlPointIndex) => [u, controlVs[controlPointIndex]])
    }

    /**
     * Retains the raw endpoint cache independently of coincident-point removal and interpolation.
     * @param {object[]|undefined} pcurve Curve descriptor in the owning surface’s UV coordinates.
     * @param {unknown[]} projectedSamples Projected samples used by the operation.
     * @returns {void}
     */
    static #retainProjectionEndpoints(pcurve, projectedSamples) {
        Object.defineProperty(pcurve, 'projectionEndpointUvs', {
            value: Object.freeze([Object.freeze(projectedSamples[0].uv.slice()), Object.freeze(projectedSamples.at(-1).uv.slice())])
        })
    }

    /**
     * Applies UV sample validation before 2D B-spline interpolation.
     * Treat squared distances below the smallest positive normal binary64 value
     * as zero. When the last UV repeats, keep the final source parameter.
     * @param {object[]} samples Increasing projected samples.
     * @param {number} precision Projection tolerance used if every UV sample coincides.
     * @param {{independent?: boolean}|null} [precisionWitness=null] Captures whether minimum squared distance replaced the input precision.
     * @returns {object[]} The retained interpolation controls.
     */
    static #retainDistinctProjectedPoints(samples, precision, precisionWitness = null) {
        if (precisionWitness) {
            precisionWitness.independent = false
        }
        const retained = new Array(samples.length).fill(true)
        let lastValid = 0
        let previous = samples[0].uv
        let minimumSquaredDistance = Number.MAX_VALUE
        for (let index = 1; index < samples.length; index += 1) {
            const dx = samples[index].uv[0] - previous[0]
            const dy = samples[index].uv[1] - previous[1]
            const squaredDistance = dx * dx + dy * dy
            if (squaredDistance < 2.2250738585072014e-308) {
                retained[index === samples.length - 1 ? lastValid : index] = false
            } else {
                if (precisionWitness && squaredDistance < minimumSquaredDistance) {
                    minimumSquaredDistance = squaredDistance
                }
                lastValid = index
                previous = samples[index].uv
            }
        }
        const result = samples.filter((unused, index) => retained[index])
        if (result.length >= 2) {
            // A finite separation below Number.MAX_VALUE permits reuse of the interpolation
            // independently of the tolerance used to separate fully coincident samples.
            if (precisionWitness) {
                precisionWitness.independent = minimumSquaredDistance < Number.MAX_VALUE
            }
            return result
        }
        const tolerance2d = precision / (100 * samples.length)
        return [samples[0], { ...samples.at(-1), uv: samples.at(-1).uv.map((value) => value + tolerance2d) }]
    }

    /**
     * Constructs a line through two points or a quadratic through three.
     * @param {object} curve Source curve and retained domain.
     * @param {object[]} samples Two or three increasing controls.
     * @returns {object} Unweighted interpolating B-spline.
     */
    static #buildSmallProjectedPcurve(curve, samples) {
        const degree = samples.length - 1
        const first = samples[0].parameter
        const last = samples.at(-1).parameter
        const knotVector = [...new Array(degree + 1).fill(first), ...new Array(degree + 1).fill(last)]
        const rows = samples.map((sample) => ProjectedPcurveFit.buildBasisRow(samples.length, degree, knotVector, sample.parameter))
        const coordinates = [0, 1].map((axis) =>
            ProjectedPcurveFit.solveLinearSystem(
                rows,
                samples.map((sample) => sample.uv[axis])
            )
        )
        return {
            type: 'bspline_curve',
            degree,
            controlPoints: samples.map((unused, index) => [coordinates[0][index], coordinates[1][index], 0]),
            knotVector,
            weights: null,
            domain: curve.domain?.slice() ?? [first, last]
        }
    }
}
