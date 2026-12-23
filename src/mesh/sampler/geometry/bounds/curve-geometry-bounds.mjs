import { BsplineKnotInsertion, segmentNonperiodicBspline } from '../../../../brep/curves/bspline-knots.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'
import { BsplineAdaptorBoundary, resolveAdaptorCacheSpan } from '../../../../brep/surfaces/bspline/adaptors/adaptor-boundary-state.mjs'
import { BsplineSurfacePolynomial } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import {
    TransferredEdgeRange,
    resolveStepLineEdgeEndpoints,
    resolveStepNonperiodicConicRange
} from '../../../../brep/transfer/edge-ranges.mjs'
import { Hyperbola, Parabola } from '../../../../brep/surfaces/analytic/conics.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { transferParametricEdge } from '../../../../brep/transfer/parametric-edge-transfer.mjs'

/** Accumulates bounds and coordinate ranges used by surface meshing. */
export class BoundsMath {
    /**
     * Resolves a stable cache key for a STEP surface entity when available.
     *
     * @param {object|null} surfaceEntity STEP surface entity.
     * @returns {string|null} Stable surface entity key.
     * @internal
     */
    static resolveSurfaceEntityCacheKey(surfaceEntity) {
        return Number.isFinite(surfaceEntity?.id) ? `entity:${surfaceEntity.id}` : null
    }

    /**
     * Reports whether a face is represented only by STEP vertex-loop bounds.
     *
     * @param {object} face Topology face descriptor.
     * @returns {boolean} `true` when no trim edges limit the analytic surface.
     * @internal
     */
    static isVertexLoopOnlyFace(face) {
        const bounds = face?.bounds ?? []
        return (
            face?.computedNaturalBoundary === true ||
            (bounds.length > 0 && bounds.every((bound) => bound?.loopType === 'vertex' && (bound?.edges?.length ?? 0) === 0))
        )
    }

    /**
     * Expands one bounding box with a single 3D point.
     *
     * @param {number[]|null|undefined} point Candidate 3D point.
     * @param {number[]} min Bounding-box minimum updated in place.
     * @param {number[]} max Bounding-box maximum updated in place.
     * @returns {void}
     * @internal
     */
    static accumulatePoint(point, min, max) {
        if (!Array.isArray(point) || point.length < 3) {
            return
        }

        for (let axis = 0; axis < 3; axis += 1) {
            min[axis] = Math.min(min[axis], point[axis])
            max[axis] = Math.max(max[axis], point[axis])
        }
    }

    /**
     * Clones a cached bounding box to keep callers from mutating shared cache entries.
     *
     * @param {{min: number[], max: number[]}|null} boundingBox Cached bounding box.
     * @returns {{min: number[], max: number[]}|null} Independent bounding-box copy.
     * @internal
     */
    static clone(boundingBox) {
        if (!boundingBox) {
            return null
        }

        return {
            min: boundingBox.min.slice(),
            max: boundingBox.max.slice()
        }
    }

    /**
     * Clones a cached bounding box with its source marker.
     *
     * @param {{min: number[], max: number[], source?: string}|null} boundingBox Cached bounding box.
     * @returns {{min: number[], max: number[], source?: string}|null} Independent bounding-box copy.
     * @internal
     */
    static cloneWithSource(boundingBox) {
        const clone = BoundsMath.clone(boundingBox)
        if (!clone || !boundingBox?.source) {
            return clone
        }

        return {
            ...clone,
            source: boundingBox.source
        }
    }
}

/** Accumulates circular and elliptical support bounds over cylinder ranges. */
export class CylinderSupportBounds {
    /**
     * Applies cylinder bounds calculation's two latitude circle boxes.
     * Constant-V cylinder circle reconstructs orthonormal frame, translates the first circle by lower V bound, then
     * translates that circle by upper V bound-lower V bound. Direct surface evaluation changes the
     * last bits of support vertices and therefore the shape's relative mesh budget.
     * @param {object} surface Cylindrical frame and radius in the bounding coordinate unit.
     * @param {number[]} minUv Restricted adaptor's minimum U/V.
     * @param {number[]} maxUv Restricted adaptor's maximum U/V.
     * @returns {{min:number[],max:number[]}} Raw support bounds before 3D bounding box gap.
     */
    static resolveCylinderRangeSupportBounds(surface, minUv, maxUv) {
        const xAxis = CylinderSupportBounds.normalizedUnitDirection(Vector3.cross(surface.zAxis, Vector3.cross(surface.xAxis, surface.zAxis)))
        const yAxis = CylinderSupportBounds.normalizedUnitDirection(Vector3.cross(surface.zAxis, xAxis))
        const firstOrigin = surface.origin.map((value, axis) => value + minUv[1] * surface.zAxis[axis])
        const secondOrigin = firstOrigin.map((value, axis) => value + (maxUv[1] - minUv[1]) * surface.zAxis[axis])
        const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
        for (const origin of [firstOrigin, secondOrigin]) {
            CylinderSupportBounds.accumulateCircleBounds({ origin, xAxis, yAxis, radius: surface.radius }, minUv[0], maxUv[0], box)
        }
        return box
    }

    /**
     * Applies unit direction's exact-unit fast path and direct square-root normalization.
     * @param {number[]} direction Direction used by the operation.
     * @returns {number[]} Value produced by the current operation.
     */
    static normalizedUnitDirection(direction) {
        const squared = direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2]
        if (squared === 1) {
            return direction
        }
        const length = Math.sqrt(squared)
        return direction.map((value) => value / length)
    }

    /**
     * Bounds a restricted circle using analytic bounding box expansion(circle)'s per-axis extrema.
     * @param {object} circle Circle used by the operation.
     * @param {number} first First scalar in the calculation.
     * @param {number} last Last scalar in the calculation.
     * @param {{ min: number[], max: number[] }} box Box used by the operation.
     * @returns {void}
     */
    static accumulateCircleBounds(circle, first, last, box) {
        CylinderSupportBounds.#accumulateConicBounds(circle, first, last, box, false)
    }

    /**
     * Bounds a restricted ellipse using analytic bounding box expansion(ellipse)'s radius-weighted extrema.
     * @param {unknown} ellipse Ellipse used by the operation.
     * @param {unknown} first First operand in the calculation.
     * @param {unknown} last Last operand in the calculation.
     * @param {object} box Box used by the operation.
     * @returns {void}
     */
    static accumulateEllipseBounds(ellipse, first, last, box) {
        CylinderSupportBounds.#accumulateConicBounds(ellipse, first, last, box, true)
    }

    /**
     * Shares geometric bounds's interval and extrema traversal while preserving each conic's arithmetic.
     * @param {object} circle Input circle supplying `origin`, `radius`, `xAxis`.
     * @param {number} first First scalar in the calculation.
     * @param {number} last Last scalar in the calculation.
     * @param {object} box Input box supplying `min`, `max`.
     * @param {boolean} ellipse Whether to ellipse.
     * @returns {void}
     */
    static #accumulateConicBounds(circle, first, last, box, ellipse) {
        const xRadius = ellipse ? circle.majorRadius : circle.radius
        const yRadius = ellipse ? circle.minorRadius : circle.radius
        const periodLimit = FULL_TURN - BsplineKnotInsertion.knotComparisonEpsilon(FULL_TURN)
        if (last - first > periodLimit) {
            first = 0
            last = FULL_TURN
        } else {
            first -= Math.floor(first / FULL_TURN) * FULL_TURN
            if (FULL_TURN - first < Number.EPSILON) {
                first -= FULL_TURN
            }
            last -= Math.floor((last - first) / FULL_TURN) * FULL_TURN
            if (last - first < Number.EPSILON) {
                last += FULL_TURN
            }
        }
        if (last - first < periodLimit) {
            for (const parameter of [first, last]) {
                const a1 = xRadius * Trigonometry.cos(parameter)
                const a2 = yRadius * Trigonometry.sin(parameter)
                BoundsMath.accumulatePoint(
                    circle.origin.map((value, axis) => a1 * circle.xAxis[axis] + a2 * circle.yAxis[axis] + value),
                    box.min,
                    box.max
                )
            }
        }
        for (let axis = 0; axis < 3; axis++) {
            const x = circle.xAxis[axis]
            const y = circle.yAxis[axis]
            let firstExtreme =
                Math.abs(x) > 2.2250738585072014e-308
                    ? CylinderSupportBounds.#inPeriod(Trigonometry.atan(ellipse ? (yRadius * y) / (xRadius * x) : y / x), 0)
                    : Math.PI / 2
            let lastExtreme = firstExtreme <= Math.PI ? firstExtreme + Math.PI : firstExtreme - Math.PI
            let low = xRadius * Trigonometry.cos(firstExtreme) * x + yRadius * Trigonometry.sin(firstExtreme) * y + circle.origin[axis]
            let high = xRadius * Trigonometry.cos(lastExtreme) * x + yRadius * Trigonometry.sin(lastExtreme) * y + circle.origin[axis]
            if (low > high) {
                const savedValue = low
                low = high
                high = savedValue
                const savedParameter = firstExtreme
                firstExtreme = lastExtreme
                lastExtreme = savedParameter
            }
            if (last - first >= periodLimit || CylinderSupportBounds.#inPeriod(firstExtreme, first) <= last) {
                box.min[axis] = Math.min(box.min[axis], low)
            }
            if (last - first >= periodLimit || CylinderSupportBounds.#inPeriod(lastExtreme, first) <= last) {
                box.max[axis] = Math.max(box.max[axis], high)
            }
        }
    }

    /**
     * Applies periodic parameter wrapping's upward-period representative.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {number} first First scalar in the calculation.
     * @returns {number} Value.
     */
    static #inPeriod(parameter, first) {
        const period = first + FULL_TURN - first
        return Math.max(first, parameter + period * Math.ceil((first - parameter) / period))
    }
}

const FULL_TURN = Math.PI * 2

/**
 * Evaluates a trimmed spline without reducing its degree.
 * When loading local control points, the pole cursor wraps at the
 * array end for both periodic and nonperiodic inputs. A nearly coincident trim
 * can retain fewer poles than degree+1; its local evaluation still uses the
 * original degree and that same cursor rule. These are local evaluator poles,
 * never extra serialized mesh vertices or changes to the stored curve poles.
 * @param {{ type: string, degree: unknown, domain: unknown[], knotVector: unknown, controlPoints: unknown, weights: unknown }} curve Curve descriptor with the parameterization used by this operation.
 * @param {object} bounds Bounds used by the operation.
 * @returns {{ value(parameter: unknown): unknown[] }} B-spline bounds adaptor.
 */
function createBsplineBoundsAdaptor(curve, bounds) {
    const degree = curve.degree
    const state = { span: null }
    const entries = new Map()
    return {
        /**
         * Evaluates the point using the current span history.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {unknown} Value produced by the current operation.
         */
        value(parameter) {
            const boundary = BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(curve, parameter, bounds)
            const span = boundary?.span ?? resolveAdaptorCacheSpan(curve, parameter, state, degree)
            const first = span - degree
            const count = curve.controlPoints.length
            /**
             * Returns the cursor's pole index in the stored array.
             * @param {number} offset Offset used by the operation.
             * @returns {number} Value.
             */
            const poleIndex = (offset) => (first + offset) % count
            let dimension = 3
            if (curve.weights) {
                for (let offset = 1; offset <= degree; offset += 1) {
                    if (curve.weights[poleIndex(offset)] !== curve.weights[poleIndex(offset - 1)]) {
                        dimension = 4
                        break
                    }
                }
            }
            /**
             * Builds local control point loading's degree+1 local homogeneous or Cartesian poles.
             * @returns {unknown} Value produced by the current operation.
             */
            function localPoles() {
                const values = []
                for (let offset = 0; offset <= degree; offset += 1) {
                    const index = poleIndex(offset)
                    const point = curve.controlPoints[index]
                    const weight = dimension === 4 ? curve.weights[index] : 1
                    values.push(point[0] * weight, point[1] * weight, point[2] * weight)
                    if (dimension === 4) {
                        values.push(weight)
                    }
                }
                return values
            }
            if (boundary) {
                const values = localPoles()
                BsplineSurfacePolynomial.applyEvaluationAtOffset(
                    boundary.parameter, degree, BsplineSurfacePolynomial.buildCacheKnots(curve.knotVector, span, degree), dimension, values, 0
                )
                return dimension === 4 ? values.slice(0, 3).map((value) => value / values[3]) : values.slice(0, 3)
            }
            let entry = entries.get(span)
            if (!entry) {
                const spanStart = curve.knotVector[span]
                const spanLength = curve.knotVector[span + 1] - spanStart
                const values = localPoles()
                const knots = BsplineSurfacePolynomial.buildCacheKnots(curve.knotVector, span, degree)
                BsplineSurfacePolynomial.convertOwnedSpan(spanStart, degree, knots, dimension, values)
                const coefficients = []
                let coefficient = 1
                for (let order = 0; order <= degree; order += 1) {
                    for (let axis = 0; axis < dimension; axis += 1) {
                        coefficients.push(values[order * dimension + axis] * coefficient)
                    }
                    coefficient *= spanLength / (order + 1)
                }
                entry = { spanStart, spanLength, coefficients }
                entries.set(span, entry)
            }
            const values = BsplineSurfacePolynomial.evaluateCachePolynomial(
                (parameter - entry.spanStart) / entry.spanLength, degree, dimension, entry.coefficients
            )
            return dimension === 4 ? values.slice(0, 3).map((value) => value / values[3]) : values
        }
    }
}

/**
 * Applies 3D curve bounding box expansion without the separately retained 3D bounding box gap.
 * The bounding routine clips and segments the basis before bounding box expansion samples each surviving
 * knot span. Its sag enlargement is intersected with the ORIGINAL pole hull.
 * @param {object} curve Nonperiodic clamped spline with compact knots.
 * @param {number[]} range Retained increasing topology access parameter interval.
 * @param {number} tolerance Working-unit edge tolerance used by Parametric.
 * @returns {{min: number[], max: number[]}|null} Unenlarged working-coordinate bounds, or an empty span set.
 */
function resolveSegmentedBsplineBounds(curve, range, tolerance) {
    const { degree, knots, controlPoints } = curve
    const needSegment = Math.abs(knots[0] - range[0]) > tolerance * 0.01 || Math.abs(knots.at(-1) - range[1]) > tolerance * 0.01
    const segmented = needSegment
        ? segmentNonperiodicBspline(curve, Math.max(range[0], knots[0]), Math.min(range[1], knots.at(-1)))
        : curve
    const domain = [segmented.knots[0], segmented.knots.at(-1)]
    const descriptor = {
        type: 'bspline_curve', degree, domain,
        knotVector: segmented.knots.flatMap((knot, index) => Array(segmented.multiplicities[index]).fill(knot)),
        controlPoints: segmented.controlPoints,
        weights: segmented.weights ?? null
    }
    const adaptor = createBsplineBoundsAdaptor(descriptor, domain)
    const sampled = sampleBsplineBounds(segmented.knots, degree, adaptor.value)
    if (!sampled) {
        return null
    }
    const { min, max, sag } = sampled
    const poleMin = [Infinity, Infinity, Infinity]
    const poleMax = [-Infinity, -Infinity, -Infinity]
    for (const pole of controlPoints) {
        for (let axis = 0; axis < 3; axis += 1) {
        poleMin[axis] = Math.min(poleMin[axis], pole[axis])
        poleMax[axis] = Math.max(poleMax[axis], pole[axis])
    }
    }
    // Geometric bounds's fixed weakness factor is 1.5, not a fitted sampling allowance.
    return {
        min: min.map((value, axis) => Math.max(value - 1.5 * sag, poleMin[axis])),
        max: max.map((value, axis) => Math.min(value + 1.5 * sag, poleMax[axis]))
    }
}

/**
 * Samples knot spans in a single 3D bounding box following curve bounding box construction.
 * @param {number[]} knots Increasing knot or trim boundaries.
 * @param {number} degree Number of sag probes per span.
 * @param {(parameter: number) => number[]} value Curve adaptor point evaluation.
 * @returns {{min: number[], max: number[], sag: number}|null} Sample extrema and largest midpoint sag, or no spans.
 */
function sampleBsplineBounds(knots, degree, value) {
    let min = null
    let max = null
    /**
     * Adds an exact point evaluation value to the temporary bounding box expansion.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {void}
     */
    function add(point) {
        // 3D bounding box update initializes from its first point and subsequently
        // keeps each existing extremum when a comparison is unordered or tied.
        if (!min) {
            min = point.slice()
            max = point.slice()
            return
        }
        for (let axis = 0; axis < 3; axis += 1) {
            if (point[axis] < min[axis]) {
                min[axis] = point[axis]
            }
            if (point[axis] > max[axis]) {
                max[axis] = point[axis]
            }
        }
    }
    let sag = 0
    for (let knot = 0; knot < knots.length - 1; knot += 1) {
        const first = knots[knot]
        const last = knots[knot + 1]
        let previous = value(first)
        add(previous)
        // Parameter tolerance is linear tolerance*0.01, including its rounding.
        if (Math.abs(last - first) <= 1e-7 * 0.01) {
            add(value(first))
            add(value(last))
            continue
        }
        const step = (last - first) / (2 * degree)
        let parameter = first
        for (let index = 0; index < degree; index += 1) {
            parameter += step
            const mid = value(parameter)
            add(mid)
            parameter += step
            const next = value(parameter)
            add(next)
            const dx = (previous[0] + next[0]) / 2 - mid[0]
            const dy = (previous[1] + next[1]) / 2 - mid[1]
            const dz = (previous[2] + next[2]) / 2 - mid[2]
            const distance = Math.sqrt(dx * dx + dy * dy + dz * dz)
            if (distance > sag) {
                sag = distance
            }
            previous = next
        }
    }
    return min ? { min, max, sag } : null
}

/** Accumulates curve and surface bounds for curves and auxiliary support. */
export class CurveBounds {
    /**
     * Expands one bounding box with additional curve support points.
     *
     * The mesher computes global deflection from the full boundary representation shape bounds, not just edge
     * endpoints. Including analytic circular arc extrema and B-spline curve boxes keeps the JavaScript
     * estimate aligned with that shape box without introducing fixture-specific constants.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {number[]} min Bounding-box minimum updated in place.
     * @param {number[]} max Bounding-box maximum updated in place.
     * @param {{workingLengthScale?: number}} [options={}] STEP transfer length factor.
     * @returns {void}
     * @internal
     */
    static accumulateBoundsCurvePoints(edge, min, max, options = {}) {
        const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
        if (curve?.type === 'line') {
            // The importer bounds a topological line through 3D curve bounds, which evaluates the
            // trimmed curve parameters instead of inserting the STEP vertices verbatim. The evaluated
            // endpoints can differ by a few ULPs and those extrema feed the global deflection budget.
            for (const point of resolveStepLineEdgeEndpoints(edge, curve, options) ?? []) {
                BoundsMath.accumulatePoint(point, min, max)
            }
            return
        }
        if (curve?.type === 'circle') {
            CurveBounds.#accumulateCircularEdgeBounds(edge, curve, min, max)
            return
        }

        if (curve?.type === 'ellipse') {
            CurveBounds.#accumulateEllipticalEdgeBounds(edge, curve, min, max)
            return
        }

        if (curve?.type === 'hyperbola') {
            const [first, last] = resolveStepNonperiodicConicRange(edge, curve, Number(options.workingLengthScale) || 1)
            for (const point of Hyperbola.boundingPoints(curve, first, last)) {
                BoundsMath.accumulatePoint(point, min, max)
            }
            return
        }

        if (curve?.type === 'parabola') {
            const [first, last] = resolveStepNonperiodicConicRange(edge, curve, Number(options.workingLengthScale) || 1)
            for (const point of Parabola.boundingPoints(curve, first, last)) {
                BoundsMath.accumulatePoint(point, min, max)
            }
            return
        }

        if (curve?.type !== 'bspline_curve') {
            return
        }

        const boundingBox = CurveBounds.resolveBsplineEdgeBounds(edge, curve)
        if (!boundingBox) {
            for (const controlPoint of curve.controlPoints ?? []) {
                BoundsMath.accumulatePoint(controlPoint, min, max)
            }
            return
        }

        BoundsMath.accumulatePoint(boundingBox.min, min, max)
        BoundsMath.accumulatePoint(boundingBox.max, min, max)
    }

    /**
     * Expands one bounding box with the world-coordinate extrema of a trimmed circular edge.
     *
     * shape bounding box expansion delegates circular edges to the curve-box builder, which considers
     * extrema inside the retained parameter interval. Endpoint-only boxes miss half-circle shoulders
     * whose high or low point lies between the STEP vertices.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} circle Analytic circle descriptor.
     * @param {number[]} min Bounding-box minimum updated in place.
     * @param {number[]} max Bounding-box maximum updated in place.
     * @returns {void}
     * @private
     */
    static #accumulateCircularEdgeBounds(edge, circle, min, max) {
        if (!edge?.start || !edge?.end || !Number.isFinite(circle?.radius) || circle.radius <= 0) {
            return
        }

        const startAngle = CurveGeometry.findClosestParameter(circle, edge.start)
        const endAngle = CurveGeometry.findClosestParameter(circle, edge.end)
        const closed = CircularRailSampling.pointDistance(edge.start, edge.end) < 1e-9
        const sweep = closed ? Math.PI * 2 : Number.isFinite(edge.trimmedSweep) ? edge.trimmedSweep : CircularRailSampling.normalizeSweep(startAngle, endAngle)
        const candidateAngles = [startAngle, endAngle]

        for (let axis = 0; axis < 3; axis += 1) {
            const xCoefficient = circle.xAxis?.[axis] ?? 0
            const yCoefficient = circle.yAxis?.[axis] ?? 0
            if (Math.hypot(xCoefficient, yCoefficient) < 1e-12) {
                continue
            }

            const maximumAngle = Math.atan2(yCoefficient, xCoefficient)
            candidateAngles.push(maximumAngle, maximumAngle + Math.PI)
        }

        for (const angle of candidateAngles) {
            if (closed || CurveBounds.#angleWithinSweep(startAngle, sweep, angle)) {
                BoundsMath.accumulatePoint(CurveGeometry.evaluatePoint(circle, angle), min, max)
            }
        }
    }

    /**
     * Expands one bounding box with the world-coordinate extrema of a trimmed elliptical edge.
     *
     * The curve-box builder treats conics analytically, so ellipse-trimmed cylinders must contribute
     * interior major/minor extrema to the model box just like circular arcs do.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} ellipse Analytic ellipse descriptor.
     * @param {number[]} min Bounding-box minimum updated in place.
     * @param {number[]} max Bounding-box maximum updated in place.
     * @returns {void}
     * @private
     */
    static #accumulateEllipticalEdgeBounds(edge, ellipse, min, max) {
        if (
            !edge?.start ||
            !edge?.end ||
            !Number.isFinite(ellipse?.majorRadius) ||
            !Number.isFinite(ellipse?.minorRadius) ||
            ellipse.majorRadius <= 0 ||
            ellipse.minorRadius <= 0
        ) {
            return
        }

        const startAngle = CurveGeometry.findClosestParameter(ellipse, edge.start)
        const endAngle = CurveGeometry.findClosestParameter(ellipse, edge.end)
        const closed = CircularRailSampling.pointDistance(edge.start, edge.end) < 1e-9
        const sweep = closed ? Math.PI * 2 : Number.isFinite(edge.trimmedSweep) ? edge.trimmedSweep : CircularRailSampling.normalizeSweep(startAngle, endAngle)
        const candidateAngles = [startAngle, startAngle + sweep]

        for (let axis = 0; axis < 3; axis += 1) {
            const xCoefficient = ellipse.majorRadius * (ellipse.xAxis?.[axis] ?? 0)
            const yCoefficient = ellipse.minorRadius * (ellipse.yAxis?.[axis] ?? 0)
            if (Math.hypot(xCoefficient, yCoefficient) < 1e-12) {
                continue
            }

            const maximumAngle = Math.atan2(yCoefficient, xCoefficient)
            candidateAngles.push(maximumAngle, maximumAngle + Math.PI)
        }

        for (const angle of candidateAngles) {
            if (closed || CurveBounds.#angleWithinSweep(startAngle, sweep, angle)) {
                BoundsMath.accumulatePoint(CurveGeometry.evaluatePoint(ellipse, angle), min, max)
            }
        }
    }

    /**
     * Reports whether one circle parameter lies inside a signed angular sweep.
     *
     * @param {number} startAngle Sweep start angle.
     * @param {number} sweep Signed sweep length.
     * @param {number} angle Candidate angle.
     * @returns {boolean} `true` when the candidate lies inside the swept interval.
     * @private
     */
    static #angleWithinSweep(startAngle, sweep, angle) {
        const fullTurn = Math.PI * 2
        const tolerance = 1e-10
        if (Math.abs(sweep) >= fullTurn - tolerance) {
            return true
        }

        if (sweep >= 0) {
            const offset = CurveBounds.normalizePositiveAngle(angle - startAngle)
            return offset <= sweep + tolerance || Math.abs(offset - fullTurn) <= tolerance
        }

        const offset = CurveBounds.normalizePositiveAngle(startAngle - angle)
        return offset <= -sweep + tolerance || Math.abs(offset - fullTurn) <= tolerance
    }

    /**
     * Normalizes one angular offset into `[0, 2 * PI)`.
     *
     * @param {number} angle Angular offset.
     * @returns {number} Positive normalized angle.
     * @internal
     */
    static normalizePositiveAngle(angle) {
        const fullTurn = Math.PI * 2
        let normalized = angle % fullTurn
        if (normalized < 0) {
            normalized += fullTurn
        }
        return normalized
    }

    /**
     * Applies the 3D curve bounds box build for one trimmed B-spline edge without the
     * topological tolerance enlargement.
     *
     * To bound a B-spline edge, the algorithm samples each knot span, tracks the
     * midpoint sag on that span, enlarges the provisional box by `1.5 * sag`, and only then clips the
     * result against the spline poles. Taking these bounds before adding tolerance keeps the global
     * meshing deflection much closer to the shape bounding box expansion result on the remaining
     * donor rails.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object|null} [resolvedCurve=null] Optional pre-resolved B-spline curve descriptor.
     * @returns {{min: number[], max: number[]}|null} Ordered pre-tolerance curve box or `null`.
     */
    static resolveBsplineEdgeBounds(edge, resolvedCurve = null) {
        const curve = resolvedCurve ?? AnalyticGeometry.describeCurve(edge?.curve ?? null)
        if (curve?.type !== 'bspline_curve') {
            return null
        }

        const spanParameters = CurveBounds.#resolveBsplineEdgeBoundsSpanParameters(edge, curve)
        if (spanParameters.length < 2) {
            return null
        }

        const sampled = sampleBsplineBounds(spanParameters, curve.degree, (u) => BsplineCurve.evaluatePoint(curve, u))
        if (!sampled) {
            return null
        }

        const enlargedBoundingBox = {
            min: sampled.min.map((value) => value - 1.5 * sampled.sag),
            max: sampled.max.map((value) => value + 1.5 * sampled.sag)
        }
        return CurveBounds.#reduceBsplineBoundsToControlPoints(curve, enlargedBoundingBox)
    }

    /**
     * Resolves the trimmed B-spline knot breakpoints used by the curve-box builder.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} curve B-spline curve descriptor.
     * @returns {number[]} Ordered unique knot breakpoints inside the trimmed edge domain.
     * @private
     */
    static #resolveBsplineEdgeBoundsSpanParameters(edge, curve) {
        const domain = curve?.domain ?? [0, 1]
        // Edge curve adaptor bounds the retained edge interval, independently of the
        // vertex's closest geometric branch on a closed supporting spline.
        const retained = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
        const startParameter = retained?.[0] ?? CurveGeometry.findClosestParameter(curve, edge?.start ?? BsplineCurve.evaluatePoint(curve, domain[0]))
        const endParameter = retained?.[1] ?? CurveGeometry.findClosestParameter(curve, edge?.end ?? BsplineCurve.evaluatePoint(curve, domain[1]))
        const firstParameter = Math.max(Math.min(startParameter, endParameter), domain[0])
        const lastParameter = Math.min(Math.max(startParameter, endParameter), domain[1])
        const parameters = [firstParameter]

        for (const knotValue of curve.knotVector ?? []) {
            if (knotValue > firstParameter + 1e-12 && knotValue < lastParameter - 1e-12) {
                if (Math.abs(knotValue - parameters[parameters.length - 1]) > 1e-12) {
                    parameters.push(knotValue)
                }
            }
        }

        if (Math.abs(lastParameter - parameters[parameters.length - 1]) > 1e-12) {
            parameters.push(lastParameter)
        }

        return parameters
    }

    /**
     * Clips a provisional B-spline bounding box to the hull of the control points
     * before adding tolerance.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {{min: number[], max: number[]}} boundingBox Provisional enlarged box.
     * @returns {{min: number[], max: number[]}} Control-hull-clipped box.
     * @private
     */
    static #reduceBsplineBoundsToControlPoints(curve, boundingBox) {
        const controlPointMin = [Infinity, Infinity, Infinity]
        const controlPointMax = [-Infinity, -Infinity, -Infinity]

        for (const controlPoint of curve.controlPoints ?? []) {
            for (let axis = 0; axis < 3; axis += 1) {
                controlPointMin[axis] = Math.min(controlPointMin[axis], controlPoint[axis])
                controlPointMax[axis] = Math.max(controlPointMax[axis], controlPoint[axis])
            }
        }

        if (!Number.isFinite(controlPointMin[0])) {
            return {
                min: boundingBox.min.slice(),
                max: boundingBox.max.slice()
            }
        }

        const reducedBoundingBox = {
            min: boundingBox.min.map((value, axis) => Math.max(value, controlPointMin[axis])),
            max: boundingBox.max.map((value, axis) => Math.min(value, controlPointMax[axis]))
        }

        for (let axis = 0; axis < 3; axis += 1) {
            if (reducedBoundingBox.min[axis] > reducedBoundingBox.max[axis]) {
                return {
                    min: boundingBox.min.slice(),
                    max: boundingBox.max.slice()
                }
            }
        }

        return reducedBoundingBox
    }

    /**
     * Resolves one parameter chain suitable for bounding-box trim sampling.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} curve Curve descriptor.
     * @returns {number[]} Ordered unique parameters along the trimmed edge range.
     * @internal
     */
    static resolveCurveBoundingSampleParameters(edge, curve) {
        const domain = CurveGeometry.domain(curve)
        const startParameter = CurveGeometry.findClosestParameter(curve, edge?.start ?? CurveGeometry.evaluatePoint(curve, domain[0]))
        const endParameter = CurveGeometry.findClosestParameter(curve, edge?.end ?? CurveGeometry.evaluatePoint(curve, domain[1]))
        if (curve?.type === 'circle' && CircularRailSampling.pointDistance(edge?.start ?? [], edge?.end ?? []) <= 1e-7 && domain[1] > domain[0] + 1e-12) {
            const range = CircularRailSampling.resolveTransferredEdgeRange(edge, curve)
            return Array.from({ length: 5 }, (unusedValue, index) => range.startParameter + (Math.abs(range.sweep) * index) / 4)
        }

        const firstParameter = Math.max(Math.min(startParameter, endParameter), domain[0])
        const lastParameter = Math.min(Math.max(startParameter, endParameter), domain[1])
        const parameters = [firstParameter, lastParameter]

        if (curve?.type === 'bspline_curve') {
            const uniqueKnots = [
                ...new Set((curve.knotVector ?? []).filter((value) => value > firstParameter + 1e-12 && value < lastParameter - 1e-12))
            ].sort((left, right) => left - right)
            for (const knot of uniqueKnots) {
                parameters.push(knot)
            }
        } else if (curve?.type === 'circle' && lastParameter - firstParameter > 1e-12) {
            parameters.push((firstParameter + lastParameter) * 0.5)
        }

        const ordered = [...new Set(parameters.map((value) => Number(value.toFixed(15))))].sort((left, right) => left - right)
        const denseParameters = []
        for (let index = 0; index < ordered.length; index += 1) {
            denseParameters.push(ordered[index])
            if (index === 0) {
                continue
            }

            const midpoint = (ordered[index - 1] + ordered[index]) * 0.5
            if (midpoint > ordered[index - 1] + 1e-12 && midpoint < ordered[index] - 1e-12) {
                denseParameters.push(midpoint)
            }
        }

        return denseParameters.sort((left, right) => left - right)
    }
}

/**
 * Applies cone bounds calculation by bounding both constant-V circle of the cone circles.
 * @param {object} surface Cone descriptor with axial document V.
 * @param {number[]} minUv Restricted minimum pcurve UV.
 * @param {number[]} maxUv Restricted maximum pcurve UV.
 * @param {number} [workingUnitScale=1] Document lengths to transfer working lengths.
 * @param {number[]} [computedSlantDomain] Exact slant parameters when retained by the pcurve.
 * @returns {{min:number[],max:number[]}} Raw support box.
 */
export function resolveConicalRangeSupportBounds(surface, minUv, maxUv, workingUnitScale = 1, computedSlantDomain) {
    const scale = Math.max(Math.abs(Number(workingUnitScale) || 1), 1e-12)
    const cosine = Trigonometry.cos(surface.semiAngle)
    const sine = Trigonometry.sin(surface.semiAngle)
    const xAxis = CylinderSupportBounds.normalizedUnitDirection(Vector3.cross(surface.zAxis, Vector3.cross(surface.xAxis, surface.zAxis)))
    const yAxis = CylinderSupportBounds.normalizedUnitDirection(Vector3.cross(surface.zAxis, xAxis))
    const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
    for (const [index, axialV] of [minUv[1], maxUv[1]].entries()) {
        const v = computedSlantDomain?.[index] ?? axialV / cosine
        const origin = surface.origin.map((value, axis) => value + v * cosine * surface.zAxis[axis])
        const radius = surface.radius + v * sine
        // Cone bounds calculation receives the transferred cone. Its linear tolerance
        // radius is a physical working length, independent of source units.
        const workingV = computedSlantDomain ? v * scale : (axialV * scale) / cosine
        const workingRadius = surface.radius * scale + workingV * sine
        if (Math.abs(workingRadius) <= 1e-7) {
            BoundsMath.accumulatePoint(origin, box.min, box.max)
        } else {
            CylinderSupportBounds.accumulateCircleBounds(
                {
                    origin,
                    radius: Math.abs(radius),
                    xAxis: radius < 0 ? xAxis.map((value) => -value) : xAxis,
                    yAxis: radius < 0 ? yAxis.map((value) => -value) : yAxis
                },
                minUv[0],
                maxUv[0],
                box
            )
        }
    }
    return box
}

/**
 * Applies 3D curve bounds for a transferred nonperiodic clamped supporting curve.
 * The retained topology access range is established before the curve's poles are placed.
 * Original tolerance units are converted once; bounds remain unenlarged because
 * the outer shape bounding box calculation replay retains the common 3D bounding box gap independently.
 * Unsupported basis structure keeps the existing bounding implementation.
 * @param {object} edge Transferred edge occurrence with its healed tolerance.
 * @param {object} curve Source-coordinate spline descriptor.
 * @param {object} placedCurve The same curve with already placed working poles.
 * @param {number} scale Source length to working length factor.
 * @param {object} options Projection precision and transfer caches.
 * @returns {{min: number[], max: number[]}|null} Support box or unsupported basis.
 */
export function resolveClampedBsplineSupport(edge, curve, placedCurve, scale, options) {
    const tolerance = edge.healedEdgeTolerance * scale
    if (!Number.isFinite(tolerance) || tolerance < 0 || curve.periodic === true) {
        return null
    }
    if (!Array.isArray(curve.knotVector) || !Array.isArray(curve.domain)) {
        return null
    }
    const knots = []
    const multiplicities = []
    for (const knot of curve.knotVector) {
        if (knots.at(-1) === knot) {
            multiplicities[multiplicities.length - 1] += 1
        } else {
            knots.push(knot)
            multiplicities.push(1)
        }
    }
    if (
        knots[0] !== curve.domain[0] || knots.at(-1) !== curve.domain[1] ||
        multiplicities[0] !== curve.degree + 1 || multiplicities.at(-1) !== curve.degree + 1
    ) {
        return null
    }
    const transferred = transferParametricEdge(edge, { ...options, lengthUnitScale: scale }, curve)
    const range = transferred.range
    if (!range?.every(Number.isFinite) || range.length !== 2 || range[0] >= range[1]) {
        return null
    }
    // B-spline curve's constructor checks adjacent weights against smallest positive normal double.
    // Its raw cache subsequently tests actual stored weights with exact inequality.
    const rational = curve.weights?.some(
        (weight, index) => index > 0 && Math.abs(weight - curve.weights[index - 1]) > 2.2250738585072014e-308
    )
    return resolveSegmentedBsplineBounds({
        degree: curve.degree, knots, multiplicities,
        controlPoints: placedCurve.controlPoints,
        weights: rational ? curve.weights : null
    }, range, tolerance)
}
