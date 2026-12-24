import { adjustPeriodicParameterRange } from '../../../../brep/curves/curve-transfer.mjs'
import { C1CurveApproximation } from '../../pcurves/ellipse-pcurves.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { PcurveBandMatrix } from '../../bspline/projected-pcurves/interpolation-band-matrix.mjs'
import { TorusPcurveWire } from './pcurves/periodic-pcurve-wire.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { AnalyticCurveTessellation } from '../../ruled-surfaces/boundaries/analytic-curve-tessellation.mjs'
import { PeriodicReplacementRange } from '../../periodic/seam-edge-sampling.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { RuledEdgeSampling } from '../../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { CircularOwnerSplits } from '../../pcurves/owner-pcurves.mjs'
import { EdgeSamplingSettings } from '../../sampling/edge-settings.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { ProjectedCurveOnSurface } from '../../bspline/projected-pcurves/approximation.mjs'

/** Resolves toroidal wire placement across a missing periodic seam. */
export class TorusSeamPlacement {
    static #PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

    /**
     * Returns nearest periodic offset's translation, preserving its exact half-period tie.
     * @param {number} value Input value to evaluate or validate.
     * @param {number} target Target used by the operation.
     * @param {number} period Period in the current parameter space.
     * @returns {number} Value.
     */
    static adjustTorusParameterByPeriod(value, target, period) {
        const difference = value - target
        if (Math.abs(difference) <= 0.5 * period) {
            return 0
        }
        return (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
    }

    /**
     * Returns wire validation's signed U opening from oriented pcurve endpoint displacements.
     * @param {{ bound: object, chains: object[] }} wire Wire with edge occurrences in traversal order with `chains`, `reverseWorkingWire`.
     * @returns {number} Value.
     */
    static torusWireUOpening(wire) {
        let displacement = 0
        for (const chain of wire.chains.flatMap((parent) => parent.replacementChains ?? [parent])) {
            displacement += chain.at(-1).uv[0] - chain[0].uv[0]
        }
        // Wire validation accepts a winding within one tenth of a complete period.
        if (Math.abs(Math.abs(displacement) - TAU) >= 0.1 * TAU) {
            return 0
        }
        return Math.sign(displacement) * (wire.reverseWorkingWire ? -1 : 1)
    }

    /**
     * Places the second U-open wire against the first as missing seam repair does.
     * The face's forward working orientation and the original bound order select the material side.
     * @param {object[]} wires Two projected working wires in topology order.
     * @param {number[][]} vBounds Individual stored pcurve extrema before any translation.
     * @returns {object|null} Raw translations and the rectangular support's V interval.
     */
    static resolveTorusWirePlacement(wires, vBounds) {
        const openings = wires.map(TorusSeamPlacement.torusWireUOpening)
        if (openings.length !== 2 || openings.some((opening) => !opening)) {
            return null
        }
        const [first, second] = vBounds
        const shift = TorusSeamPlacement.adjustTorusParameterByPeriod(
            0.5 * (second[0] + second[1]),
            0.5 * (first[0] + first[1] + openings[0] * (TAU + TorusSeamPlacement.#PARAMETRIC_COINCIDENCE_TOLERANCE)),
            TAU
        )
        // Seam repair takes the union of the measured boxes before translating the 2D curve coefficients.
        const minimum = Math.min(first[0], second[0] + shift)
        const maximum = Math.max(first[1], second[1] + shift)
        const origin = maximum - minimum <= TAU ? 0.5 * (minimum + maximum - TAU) : 0
        const canonical = origin - TAU * Math.floor(origin / TAU)
        const trimV = adjustPeriodicParameterRange([canonical, canonical + TAU], [0, TAU])
        return { openings, shifts: [0, shift], minimum, maximum, trimV }
    }
}

const TAU = Math.PI * 2

/** Builds and evaluates rational circular arc approximations. */
export class CircularArcApproximation {
    static #CIRCULAR_APPROXIMATION_CACHE_LIMIT = 128
    static #circularApproximationCache = []

    /**
     * Converts a circular arc to the exact quasi-angular parameterization rational B-spline.
     *
     * The interpolator evaluates one cubic half-angle polynomial pair at Schoenberg parameters, squares
     * those values into homogeneous degree-six circle samples, and solves the B-spline
     * interpolation system. The returned control points are on the unit circle's local XY plane; callers can
     * apply any circle radius and placement without changing the weights or parameterization.
     *
     * @param {number} firstParameter First circular angle.
     * @param {number} lastParameter Last circular angle.
     * @returns {{degree: number, knots: number[], multiplicities: number[], controlPoints: number[][], weights: number[]}} Rational B-spline descriptor.
     */
    static buildQuasiAngularCircularArcBspline(firstParameter, lastParameter) {
        const sweep = lastParameter - firstParameter
        if (!Number.isFinite(sweep) || sweep <= 0 || sweep > Math.PI * 2 + 1e-12) {
            throw new RangeError('Quasi-angular circular conversion requires a positive sweep no greater than one period')
        }

        const alpha = sweep * 0.5
        const beta = (lastParameter + firstParameter) * 0.5
        const gamma = alpha * 0.5
        let quadraticCoefficient = -1 / (gamma * gamma)
        if (gamma < Math.PI * 0.5) {
            quadraticCoefficient = gamma < 1e-7 ? -6 / 15 : quadraticCoefficient + gamma / (3 * (Trigonometry.tan(gamma) - gamma))
        }
        const cubicCoefficient = 1 / 3 + quadraticCoefficient
        // Rational sine and cosine construction interpolates homogeneous
        // samples at B-spline curve evaluation's Schoenberg stations. Symbolic power-to-Bezier conversion
        // is algebraically equivalent but loses the coefficient rounding history.
        const degree = 6
        const knots = Array(degree + 1)
            .fill(-alpha)
            .concat(Array(degree + 1).fill(alpha))
        const parameters = Array.from({ length: degree + 1 }, (unused, index) => {
            let sum = 0
            for (let offset = 1; offset <= degree; offset += 1) {
                sum += knots[index + offset]
            }
            return sum * (1 / degree)
        })
        const homogeneous = parameters.map((parameter) => {
            const halfParameter = parameter * 0.5
            // Polynomial value evaluation performs every multiply/add, including
            // zero coefficients, when evaluating V=t+q*t^3 and U=1+p*t^2.
            let numerator = cubicCoefficient
            numerator = numerator * halfParameter + 0
            numerator = numerator * halfParameter + 1
            numerator = numerator * halfParameter + 0
            let denominator = 0
            denominator = denominator * halfParameter + quadraticCoefficient
            denominator = denominator * halfParameter + 0
            denominator = denominator * halfParameter + 1
            return [
                denominator * denominator - numerator * numerator,
                2 * denominator * numerator,
                denominator * denominator + numerator * numerator
            ]
        })
        const matrix = PcurveBandMatrix.buildInterpolationBandMatrix(
            degree + 1,
            degree,
            knots,
            parameters,
            Array(degree + 1).fill(0),
            degree,
            degree
        )
        if (!matrix.length || !PcurveBandMatrix.factorBandMatrix(matrix, degree, degree)) {
            throw new RangeError('Quasi-angular homogeneous interpolation failed')
        }
        const coordinates = [0, 1, 2].map((axis) =>
            PcurveBandMatrix.solveBandSystem(
                matrix,
                degree,
                degree,
                homogeneous.map((point) => point[axis])
            )
        )
        const weights = coordinates[2]
        const cosine = Trigonometry.cos(beta)
        const sine = Trigonometry.sin(beta)
        const controlPoints = weights.map((weight, index) => {
            const inverse = 1 / weight
            const x = coordinates[0][index] * inverse
            const y = coordinates[1][index] * inverse
            return [cosine * x - sine * y, sine * x + cosine * y]
        })

        return {
            degree: 6,
            knots: [firstParameter, lastParameter],
            multiplicities: [7, 7],
            controlPoints,
            weights
        }
    }

    /**
     * Approximates a placed-radius circular arc with the C1 Jacobi projection.
     *
     * This planar wrapper retains unit-circle poles for existing surface adaptors. Callers
     * that need placement-identical coefficients can pass their 3D evaluator to approximateC1Curve.
     * Degree selection uses polynomial evaluation's analytic Jacobi residual bound in physical length units.
     *
     * @param {number} firstParameter First angular parameter.
     * @param {number} lastParameter Last angular parameter.
     * @param {number} radius Physical circle radius for the absolute error bound.
     * @param {number} [tolerance=1e-5] Absolute approximation tolerance.
     * @returns {{degree: number, controlPoints: number[][], maximumError: number}} Unit-circle Bezier approximation.
     */
    static approximateCircularArcAsC1Bezier(firstParameter, lastParameter, radius, tolerance = 1e-5) {
        const sweep = lastParameter - firstParameter
        if (!Number.isFinite(sweep) || Math.abs(sweep) <= 1e-12) {
            return {
                degree: 1,
                controlPoints: [
                    [Trigonometry.cos(firstParameter), Trigonometry.sin(firstParameter)],
                    [Trigonometry.cos(lastParameter), Trigonometry.sin(lastParameter)]
                ],
                maximumError: 0
            }
        }
        const absoluteRadius = Math.max(Math.abs(Number(radius) || 0), 1e-12)
        const absoluteTolerance = Math.max(Math.abs(Number(tolerance) || 0), 1e-12)
        const cached = CircularArcApproximation.#getCachedCircularApproximation(firstParameter, lastParameter, absoluteRadius, absoluteTolerance)
        if (cached) {
            return cached
        }
        /**
         * Evaluates the physical circle before polynomial approximation.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @param {unknown} derivative Derivative used by the operation.
         * @returns {number[]} Value.
         */
        const evaluate = (parameter, derivative) => {
            const cosine = absoluteRadius * Trigonometry.cos(parameter)
            const sine = absoluteRadius * Trigonometry.sin(parameter)
            return derivative === 1 ? [-sine, cosine] : [cosine, sine]
        }
        const scaledFit = C1CurveApproximation.approximateC1Curve(
            Math.min(firstParameter, lastParameter),
            Math.max(firstParameter, lastParameter),
            evaluate,
            absoluteTolerance
        )
        const controlPoints = scaledFit.controlPoints.map((point) => point.map((value) => value / absoluteRadius))
        if (sweep < 0) {
            controlPoints.reverse()
        }
        const approximation = { degree: scaledFit.degree, controlPoints, maximumError: scaledFit.maximumError }
        return CircularArcApproximation.#storeCircularApproximation(firstParameter, lastParameter, absoluteRadius, absoluteTolerance, approximation)
    }

    /**
     * Evaluates one point on a C1 circular-arc approximation.
     *
     * @param {{controlPoints: number[][]}} approximation Circular approximation descriptor.
     * @param {number} angle Source circular parameter to evaluate.
     * @param {number} firstParameter Approximation-domain start angle.
     * @param {number} lastParameter Approximation-domain end angle.
     * @returns {number[]} Approximated unit-circle coordinates.
     */
    static evaluateApproximationPoint(approximation, angle, firstParameter, lastParameter) {
        const span = lastParameter - firstParameter
        if (!Array.isArray(approximation?.controlPoints) || approximation.controlPoints.length < 2 || Math.abs(span) <= 1e-12) {
            return [Math.cos(angle), Math.sin(angle)]
        }

        const parameter = Math.max(0, Math.min(1, (angle - firstParameter) / span))
        return CircularArcApproximation.#evaluateBezierPoint(approximation.controlPoints, parameter, CircularArcApproximation.#createBezierEvaluationWorkspace(approximation.controlPoints)).slice()
    }

    /**
     * Creates a reusable evaluator for a C1 circular-arc approximation.
     *
     * Derivatives are returned with respect to the source angular parameter, matching the curve
     * adaptor contract consumed by the tangential-deflection walker.
     *
     * @param {{controlPoints: number[][]}} approximation Circular approximation descriptor.
     * @param {number} firstParameter Approximation-domain start angle.
     * @param {number} lastParameter Approximation-domain end angle.
     * @returns {{evaluatePoint: (angle: number) => number[], evaluateDerivativeState: (angle: number) => {point: number[], tangent: number[], secondDerivative: number[]}}} Reusable planar evaluator.
     */
    static createApproximationEvaluation(approximation, firstParameter, lastParameter) {
        const controlPoints = approximation?.controlPoints ?? []
        const span = lastParameter - firstParameter
        const firstDerivativeControlPoints = CircularArcApproximation.#buildBezierDerivativeControlPoints(controlPoints)
        const secondDerivativeControlPoints = CircularArcApproximation.#buildBezierDerivativeControlPoints(firstDerivativeControlPoints)
        const pointWorkspace = CircularArcApproximation.#createBezierEvaluationWorkspace(controlPoints)
        const firstDerivativeWorkspace = CircularArcApproximation.#createBezierEvaluationWorkspace(firstDerivativeControlPoints)
        const secondDerivativeWorkspace = CircularArcApproximation.#createBezierEvaluationWorkspace(secondDerivativeControlPoints)

        /**
         * Converts one source angle into the normalized Bezier domain.
         *
         * @param {number} angle Source circular parameter.
         * @returns {number} Clamped normalized Bezier parameter.
         */
        const resolveParameter = (angle) => Math.max(0, Math.min(1, (angle - firstParameter) / span))

        /**
         * Evaluates one point on the reusable approximation.
         *
         * @param {number} angle Source circular parameter.
         * @returns {number[]} Unit-circle approximation point.
         */
        const evaluatePoint = (angle) => CircularArcApproximation.#evaluateBezierPoint(controlPoints, resolveParameter(angle), pointWorkspace).slice()

        /**
         * Evaluates point and derivatives on the reusable approximation.
         *
         * @param {number} angle Source circular parameter.
         * @returns {{point: number[], tangent: number[], secondDerivative: number[]}} Point and angular derivatives.
         */
        const evaluateDerivativeState = (angle) => {
            const parameter = resolveParameter(angle)
            return {
                point: CircularArcApproximation.#evaluateBezierPoint(controlPoints, parameter, pointWorkspace).slice(),
                tangent: CircularArcApproximation.#evaluateBezierPoint(firstDerivativeControlPoints, parameter, firstDerivativeWorkspace).map((value) => value / span),
                secondDerivative: CircularArcApproximation.#evaluateBezierPoint(secondDerivativeControlPoints, parameter, secondDerivativeWorkspace).map(
                    (value) => value / span ** 2
                )
            }
        }

        return {
            evaluatePoint,
            evaluateDerivativeState
        }
    }

    /**
     * Builds the control polygon of one Bezier derivative.
     *
     * @param {number[][]} controlPoints Source Bezier control points.
     * @returns {number[][]} First-derivative control points in normalized parameter space.
     * @private
     */
    static #buildBezierDerivativeControlPoints(controlPoints) {
        const degree = Math.max((controlPoints?.length ?? 0) - 1, 0)
        if (degree === 0) {
            return [[0, 0]]
        }
        return controlPoints
            .slice(0, -1)
            .map((point, index) => [degree * (controlPoints[index + 1][0] - point[0]), degree * (controlPoints[index + 1][1] - point[1])])
    }

    /**
     * Returns an owned clone of one exact circular approximation cache entry.
     *
     * @param {number} firstParameter First angular parameter.
     * @param {number} lastParameter Last angular parameter.
     * @param {number} absoluteRadius Normalized absolute circle radius.
     * @param {number} absoluteTolerance Normalized absolute error tolerance.
     * @returns {{degree: number, controlPoints: number[][], maximumError: number}|null} Owned approximation or null.
     * @private
     */
    static #getCachedCircularApproximation(firstParameter, lastParameter, absoluteRadius, absoluteTolerance) {
        for (const entry of CircularArcApproximation.#circularApproximationCache) {
            if (
                Object.is(entry.firstParameter, firstParameter) &&
                Object.is(entry.lastParameter, lastParameter) &&
                Object.is(entry.absoluteRadius, absoluteRadius) &&
                Object.is(entry.absoluteTolerance, absoluteTolerance)
            ) {
                return CircularArcApproximation.#cloneCircularApproximation(entry.approximation)
            }
        }
        return null
    }

    /**
     * Stores one exact circular approximation while keeping caller ownership separate.
     *
     * @param {number} firstParameter First angular parameter.
     * @param {number} lastParameter Last angular parameter.
     * @param {number} absoluteRadius Normalized absolute circle radius.
     * @param {number} absoluteTolerance Normalized absolute error tolerance.
     * @param {{degree: number, controlPoints: number[][], maximumError: number}} approximation Approximation to retain.
     * @returns {{degree: number, controlPoints: number[][], maximumError: number}} Original caller-owned approximation.
     * @private
     */
    static #storeCircularApproximation(firstParameter, lastParameter, absoluteRadius, absoluteTolerance, approximation) {
        if (CircularArcApproximation.#circularApproximationCache.length >= CircularArcApproximation.#CIRCULAR_APPROXIMATION_CACHE_LIMIT) {
            CircularArcApproximation.#circularApproximationCache.shift()
        }
        CircularArcApproximation.#circularApproximationCache.push({
            firstParameter,
            lastParameter,
            absoluteRadius,
            absoluteTolerance,
            approximation: CircularArcApproximation.#cloneCircularApproximation(approximation)
        })
        return approximation
    }

    /**
     * Clones one circular approximation so cached control points cannot be mutated by a caller.
     *
     * @param {{degree: number, controlPoints: number[][], maximumError: number}} approximation Source approximation.
     * @returns {{degree: number, controlPoints: number[][], maximumError: number}} Owned clone.
     * @private
     */
    static #cloneCircularApproximation(approximation) {
        return {
            degree: approximation.degree,
            controlPoints: approximation.controlPoints.map((point) => point.slice()),
            maximumError: approximation.maximumError
        }
    }

    /**
     * Creates one reusable de Casteljau workspace for an error scan.
     *
     * @param {number[][]} controlPoints Planar Bezier control points.
     * @returns {number[][]} Mutable evaluation workspace.
     * @private
     */
    static #createBezierEvaluationWorkspace(controlPoints) {
        return Array.from({ length: controlPoints.length }, () => [0, 0])
    }

    /**
     * Evaluates a planar Bezier curve with de Casteljau interpolation.
     *
     * @param {number[][]} controlPoints Planar Bezier control points.
     * @param {number} parameter Normalized parameter.
     * @param {number[][]} work Reusable de Casteljau workspace.
     * @returns {number[]} Evaluated point.
     * @private
     */
    static #evaluateBezierPoint(controlPoints, parameter, work) {
        for (let index = 0; index < controlPoints.length; index += 1) {
            work[index][0] = controlPoints[index][0]
            work[index][1] = controlPoints[index][1]
        }
        for (let level = 1; level < controlPoints.length; level += 1) {
            for (let index = 0; index < controlPoints.length - level; index += 1) {
                work[index][0] = work[index][0] * (1 - parameter) + work[index + 1][0] * parameter
                work[index][1] = work[index][1] * (1 - parameter) + work[index + 1][1] * parameter
            }
        }
        return work[0]
    }
}

const PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

/**
 * Selects the U cut used by missing seam repair for a full latitude and companion wire.
 * Seam repair prefers a shared endpoint U; otherwise it keeps the endpoint nearest zero in the
 * centered analytic period. Endpoint traversal order resolves exact ties.
 * @param {{bound: object, chains: object[]}[]} wires Projected wires after periodic wire shift correction, before missing seam repair.
 * @returns {object|null} Selected seam and source endpoint, or null for a different trim structure.
 */
export function selectToroidalMissingSeam(wires) {
    if (wires?.length !== 2) {
        return null
    }
    const fullWireIndex = wires.findIndex(({ chains }) => chains.length === 1 && isFullLatitude(chains[0]))
    if (fullWireIndex < 0) {
        return null
    }
    const companionWireIndex = 1 - fullWireIndex
    const full = wires[fullWireIndex].chains
    const opening = TorusSeamPlacement.torusWireUOpening(wires[0])
    const reverseSecond = opening !== 0 && opening === TorusSeamPlacement.torusWireUOpening(wires[1])
    const endpoints = wires.map((wire, wireIndex) => {
        const reversed = Boolean(wire.reverseWorkingWire) !== (wireIndex === 1 && reverseSecond)
        const entries = wire.chains.flatMap((chain) => chain.replacementChains ?? [chain]).map((chain, chainIndex) => ({
            wireIndex,
            chainIndex,
            endpoint: reversed ? chain[0] : chain.at(-1),
            start: reversed ? chain.at(-1) : chain[0]
        }))
        return reversed ? entries.toReversed() : entries
    })
    let found = 0
    let selected = null
    let selectedU = 0
    for (const entry of endpoints.flat()) {
        const endpoint = entry.endpoint
        const u = endpoint.uv[0] + adjustByPeriod(endpoint.uv[0], 0)
        if (found === 2 && Math.abs(u) > Math.abs(selectedU)) {
            continue
        }
        if (!found || (found === 1 && Math.abs(u) < Math.abs(selectedU))) {
            found = 1
            selectedU = u
            selected = { ...entry, endpoint }
        }
        if (entry.wireIndex !== 0) {
            continue
        }
        for (const { start } of endpoints[1]) {
            const otherU = start.uv[0] + adjustByPeriod(start.uv[0], u)
            if (Math.abs(otherU - u) < PARAMETRIC_COINCIDENCE_TOLERANCE && (found !== 2 || Math.abs(u) < Math.abs(selectedU))) {
                found = 2
                selectedU = u
                selected = { ...entry, endpoint }
            }
        }
    }
    if (!selected) {
        return null
    }
    const seamU = selectedU < 0 || selectedU > TAU ? selectedU + adjustByPeriod(selectedU, Math.PI) : selectedU
    return {
        seamU,
        foundCommonU: found === 2,
        sourceWireIndex: selected.wireIndex,
        sourceChainIndex: selected.chainIndex,
        sourceParameter: selected.endpoint.parameter,
        fullWireIndex,
        companionWireIndex,
        rawFullRailUmax: Math.max(full[0][0].uv[0], full[0].at(-1).uv[0])
    }
}

/**
 * Reports whether one closed circle spans the complete constant-V latitude.
 * @param {object} chain Ordered samples and parameter range for one edge occurrence with pcurve, `domain`, `curve`.
 * @returns {boolean} Whether the input meets the full latitude condition.
 */
function isFullLatitude(chain) {
    if (chain?.curve?.type !== 'circle' || chain.pcurve?.controlPoints) {
        return false
    }
    const edge = chain.edge
    const closed = edge?.startVertexId === edge?.endVertexId || edge?.start?.every((value, axis) => value === edge.end[axis])
    const span = Math.abs(chain.domain?.[1] - chain.domain?.[0])
    return closed && Math.abs(span - TAU) < PARAMETRIC_COINCIDENCE_TOLERANCE && Math.abs(chain.pcurve.direction[1]) < PARAMETRIC_COINCIDENCE_TOLERANCE
}

/**
 * Returns nearest periodic offset's translation, including its exact half-period tie.
 * @param {number} value Input value to evaluate or validate.
 * @param {number} target Target used by the operation.
 * @returns {number} Value.
 */
function adjustByPeriod(value, target) {
    const difference = value - target
    if (Math.abs(difference) <= Math.PI) {
        return 0
    }
    return (difference > 0 ? -TAU : TAU) * Math.floor(Math.abs(difference) / TAU + 0.5)
}

/**
 * Places the assembled latitude wire on both the original and the trimmed surfaces.
 * Periodic wire shift correction sees the inserted seam occurrences as well as both original rails.
 * Periodic range normalization then uses the rectangular patch's subtracted bounds independently on each axis.
 * @param {object[]} wires Projected latitude wires, mutated to their final retained pcurves.
 * @param {object} selection Missing-seam selection before patch placement.
 * @param {number[]} vBounds Rectangular trimmed support's V bounds.
 * @returns {{shiftV: number, placedSeamRangeU: number[], computedSurfaceBounds: object}} Retained seam coordinates and rectangular support.
 */
export function placeToroidalLatitudePatch(wires, selection, vBounds) {
    const full = wires[selection.fullWireIndex].chains[0]
    const other = wires[selection.companionWireIndex].chains[0]
    // Rectangular surface trimming normalizes both endpoints
    // with parameter tolerance, retaining a near-closing cut just below zero.
    const [firstU, lastU] = adjustPeriodicParameterRange([selection.seamU, selection.seamU + TAU], [0, TAU])
    const ascending = full.at(-1).uv[0] > full[0].uv[0]
    const outgoing = buildSeam(ascending ? lastU : firstU, full.at(-1).uv[1], other[0].uv[1])
    const incoming = buildSeam(ascending ? firstU : lastU, other.at(-1).uv[1], full[0].uv[1])
    const composed = [full, outgoing, other, incoming]
    TorusPcurveWire.alignPeriodicPcurveWire(composed)
    const bounds = [
        [Infinity, -Infinity],
        [Infinity, -Infinity]
    ]
    for (const chain of composed) {
        for (const sample of chain) {
            for (let axis = 0; axis < 2; axis += 1) {
                bounds[axis][0] = Math.min(bounds[axis][0], sample.uv[axis])
                bounds[axis][1] = Math.max(bounds[axis][1], sample.uv[axis])
            }
        }
    }
    const patch = [[firstU, lastU], vBounds]
    const shift = patch.map(([first, last], axis) => {
        const midpoint = 0.5 * (bounds[axis][0] + bounds[axis][1])
        const difference = midpoint - 0.5 * (first + last)
        const period = last - first
        return Math.abs(difference) <= 0.5 * period
            ? 0
            : (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
    })
    for (const chain of composed) {
        TorusPcurveWire.translatePcurveChain(chain, shift)
    }
    const seamUs = [outgoing.pcurve.origin[0], incoming.pcurve.origin[0]].sort((a, b) => a - b)
    return {
        shiftV: outgoing.pcurve.origin[1],
        placedSeamRangeU: seamUs,
        computedSurfaceBounds: { rangeU: [firstU, lastU], rangeV: vBounds.slice() }
    }
}

/**
 * Builds an oriented occurrence of a straight missing seam without allocating mesh nodes.
 * @param {number} u U coordinate in the surface parameter space.
 * @param {unknown} firstV First v used by the operation.
 * @param {unknown} lastV Last v used by the operation.
 * @returns {{ parameter: unknown, uv: unknown[] }[]} Seam.
 */
function buildSeam(u, firstV, lastV) {
    const pcurve = { origin: [u, 0], direction: [0, 1] }
    const chain = [firstV, lastV].map((parameter) => ({ parameter, uv: TorusPcurveWire.evaluatePcurve(pcurve, parameter) }))
    chain.pcurve = pcurve
    return chain
}

/**
 * Moves an already transferred circle parameter to the period containing the target.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @param {number} target Target used by the operation.
 * @returns {number} Value.
 */
function alignParameter(parameter, target) {
    return parameter + TAU * Math.round((target - parameter) / TAU)
}

/**
 * Reads the shell assembly cut vertex created on the original support, before periodic placement.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @param {unknown} source Source used by the operation.
 * @param {object} shared Input shared supplying `seamVertices`.
 * @returns {unknown} Value produced by the current operation.
 */
function physicalEndpoint(parameter, source, shared) {
    for (const [cut, point] of shared?.seamVertices ?? []) {
        if (Math.abs(alignParameter(parameter, cut) - cut) < PARAMETRIC_COINCIDENCE_TOLERANCE) {
            return point
        }
    }
    const { edge, curve, domain } = source
    const forward = edge.curveMatchesEdgeOrientation !== false
    if (Math.abs(alignParameter(parameter, domain[0]) - domain[0]) < PARAMETRIC_COINCIDENCE_TOLERANCE) {
        return forward ? edge.start : edge.end
    }
    if (Math.abs(alignParameter(parameter, domain[1]) - domain[1]) < PARAMETRIC_COINCIDENCE_TOLERANCE) {
        return forward ? edge.end : edge.start
    }
    return AnalyticGeometry.evaluateCirclePoint(curve, parameter)
}

/**
 * Expands later owner splits inside a toroidal circle occurrence after wire assignment to surface patches.
 * Each child copies the parent's placed pcurve and retains its own increasing 3D curve range.
 * @param {object[]} part Source endpoints, placed pcurve and the parent's physical domain.
 * @param {object} settings Curve budget and unit scale.
 * @param {object|null} shared All earlier and later owner cut vertices for this circle.
 * @returns {object[][]} Individual polygons, before the source occurrence orientation is applied.
 */
export function sampleSplitToroidalCircle(part, settings, shared) {
    const { source, pcurve, meshDomain } = part
    const [first, last] = meshDomain
    const midpoint = 0.5 * (first + last)
    const interior = (shared?.cuts ?? [])
        .map((cut) => alignParameter(cut, midpoint))
        .filter((cut) => cut > first + PARAMETRIC_COINCIDENCE_TOLERANCE && cut < last - PARAMETRIC_COINCIDENCE_TOLERANCE)
        .sort((a, b) => a - b)
    const limits = [first, ...interior, last]
    const pcurves = []
    const polygons = limits.slice(1).map((end, index) => {
        const start = limits[index]
        const copied = interior.length ? PeriodicReplacementRange.copyPeriodicPcurveRange(pcurve, meshDomain, [start, end], TAU) : { domain: meshDomain, pcurve }
        const [from, to] = copied.domain
        const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(source.curve.radius, to - from, settings)
        const startPoint = physicalEndpoint(start, source, shared)
        const endPoint = physicalEndpoint(end, source, shared)
        const points = AnalyticCurveTessellation.sampleCircleWithCount(
            source.curve,
            WorkingPoint.copy(startPoint, startPoint.slice()),
            count,
            false,
            WorkingPoint.copy(endPoint, endPoint.slice()),
            to - from,
            count,
            from,
            to,
            Number(settings.lengthUnitScale) || 1
        )
        pcurves.push(copied.pcurve)
        const step = (to - from) / count
        let next = from
        return points.map((position, index) => {
            const parameter = index === count ? to : next
            next += step
            return { position, parameter }
        })
    })
    // The other face can ask for more points on each part.
    return CircularOwnerSplits.refinePhysicalCirclePolygons(source.edge, source.curve, settings, polygons).map((polygon, index) =>
        polygon.map((sample) => ({ ...sample, uv: TorusPcurveWire.evaluatePcurve(pcurves[index], sample.parameter) }))
    )
}

/** Builds retained edge polygons and seam samples for torus faces. */
export class TorusEdgePolygons {
    /**
     * Discretizes one trim edge from its curve and edge deflection limits.
     *
     * curve tessellation setup uses half the edge deflections and at least four
     * points for a circle. Circular arc sampling divides the
     * oriented parameter interval uniformly; positions must therefore be evaluated on
     * this edge's actual circle, independently of its size and placement.
     *
     * @param {object} edge Topological trim edge.
     * @param {object|null} surface Hosting surface descriptor.
     * @param {object|null} settings Meshing settings.
     * @returns {number[][]} Edge points in topological orientation.
     */
    static resolveCornerEdgePoints(edge, surface = null, settings = null) {
        if (!(settings?.linearDeflection > 0) || !(settings?.angularDeflection > 0)) {
            return []
        }
        const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
        const edgeSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        if (curve?.type === 'bspline_curve') {
            return TorusEdgePolygons.#resolveCornerBsplineEdgeSamples(edge, curve, surface, edgeSettings).map((sample) => sample.position)
        }
        if (curve?.type !== 'circle') {
            return RuledEdgeSampling.sampleEdgePoints(edge, surface, edgeSettings)
        }

        const range = CircularRailSampling.resolveTransferredEdgeRange(edge, curve, edgeSettings)
        if (!range) {
            return []
        }
        const sweep = Number.isFinite(edge.trimmedSweep) ? edge.trimmedSweep : range.sweep
        const segmentCount = CircularRailSampling.resolveCurveLevelCircleSegmentCount(curve.radius, sweep, edgeSettings)
        // Retain both endpoints projected in transferred working coordinates. Letting
        // the sampler reproject the last XYZ in source units changes the uniform step.
        return AnalyticCurveTessellation.sampleCircleWithCount(
            curve,
            edge.start,
            segmentCount,
            false,
            edge.end,
            sweep,
            segmentCount,
            range.startParameter,
            range.endParameter
        )
    }

    /**
     * Resolves one shared toroidal trim-edge point chain from the live ordered replay path.
     *
     * Neighboring faces reuse the torus-owned retained frontier exactly; exporting the live replay
     * positions lets shared-edge overrides stay aligned with the same circle/curve-on-surface walk as
     * the torus sampler itself.
     *
     * @param {object} edge Toroidal corner edge descriptor.
     * @param {object|null} surface Hosting toroidal surface descriptor.
     * @param {{linearDeflection?: number, angularDeflection?: number, edgeOwnerSamplingInputs?: Map<number, {faceId: number, edge: object, surface: object}[]>}|null} settings Meshing settings.
     * @returns {number[][]} Ordered shared-edge point chain.
     */
    static resolveCornerSharedEdgePoints(edge, surface = null, settings = null) {
        // Curve tessellation publishes the original 3D polygon to every owner. Rebuilding it
        // on an ideal torus iso curve discards its retained parameters and changes Delaunay ties.
        return TorusEdgePolygons.resolveCornerEdgePoints(edge, surface, settings)
    }

    /**
     * Resolves the ordered toroidal B-spline trim-edge replay from the face-local pcurve walk.
     *
     * Toroidal corner traces keep this shared edge on a non-uniform retained parameter chain and
     * reuse the stored face-local pcurve UVs directly. The mirrored corner misses parity when that
     * chain is approximated by evenly divided parameters and then projected back onto the torus.
     *
     * @param {object} edge Toroidal B-spline trim edge descriptor.
     * @param {object} curve Toroidal B-spline curve descriptor.
     * @param {object} surface Hosting toroidal surface descriptor.
     * @param {{linearDeflection?: number, angularDeflection?: number, edgeOwnerSamplingInputs?: Map<number, {faceId: number, edge: object, surface: object}[]>}|null} settings Meshing settings.
     * @returns {{position: number[], uv: number[]}[]} Ordered ordered edge samples.
     * @private
     */
    static #resolveCornerBsplineEdgeSamples(edge, curve, surface, settings = null) {
        const evaluation = ProjectedCurveOnSurface.buildEvaluation(curve, surface, settings ?? {})
        if (typeof evaluation?.evaluateUv !== 'function') {
            return []
        }

        const [startParameter, endParameter] = curve?.domain?.slice?.() ?? [0, 1]
        let parameters = TangentialDeflection.resolveBsplineParameters(curve, startParameter, endParameter, settings ?? {})
        parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, curve, surface, settings ?? {}, {
            evaluation
        })

        for (const owner of settings?.edgeOwnerSamplingInputs?.get(edge.id) ?? []) {
            const ownerSurface = owner?.surface ?? AnalyticGeometry.describeSurface(owner?.edge?.surface?.entity ?? null)
            if (!ownerSurface) {
                continue
            }

            const ownerEvaluation = ProjectedCurveOnSurface.buildEvaluation(curve, ownerSurface, settings ?? {})
            parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(
                parameters,
                curve,
                ownerSurface,
                settings ?? {},
                ownerEvaluation ? { evaluation: ownerEvaluation } : {}
            )
        }

        return TorusEdgePolygons.#orientCornerBsplineEdgeSamples(
            edge,
            curve,
            parameters.map((parameter) => ({
                position: CurveGeometry.evaluatePoint(curve, parameter),
                uv: evaluation.evaluateUv(parameter)
            }))
        )
    }

    /**
     * Orients one toroidal B-spline replay chain into the current topological edge direction.
     *
     * The torus replay walks the stored curve parameters, but the sampled boundary loop and the
     * shared-edge override map both consume edge-local samples in the classifier-wire direction. Some
     * mirrored toroidal trims traverse the same retained parameter chain opposite the curve domain,
     * so the replay samples need one last orientation pass before they are reused on neighboring faces.
     *
     * @param {object} edge Toroidal B-spline trim edge descriptor.
     * @param {object} curve Toroidal B-spline curve descriptor.
     * @param {{position: number[], uv: number[]}[]} curveOrderedSamples Ordered samples in ascending curve-parameter order.
     * @returns {{position: number[], uv: number[]}[]} Samples oriented to the current topological edge.
     * @private
     */
    static #orientCornerBsplineEdgeSamples(edge, curve, curveOrderedSamples) {
        if ((curveOrderedSamples?.length ?? 0) < 2) {
            return []
        }

        const [startParameter, endParameter] = curve?.domain?.slice?.() ?? [0, 1]
        const startPoint = CurveGeometry.evaluatePoint(curve, startParameter)
        const endPoint = CurveGeometry.evaluatePoint(curve, endParameter)
        const sameOrientationCost = CircularRailSampling.pointDistance(startPoint, edge.start) + CircularRailSampling.pointDistance(endPoint, edge.end)
        const reversedOrientationCost = CircularRailSampling.pointDistance(startPoint, edge.end) + CircularRailSampling.pointDistance(endPoint, edge.start)
        const orderedSamples = sameOrientationCost <= reversedOrientationCost ? curveOrderedSamples : curveOrderedSamples.slice().reverse()

        return orderedSamples.map((sample, index) => ({
            position: index === 0 ? edge.start : index === orderedSamples.length - 1 ? edge.end : sample.position,
            uv: sample.uv
        }))
    }
}
