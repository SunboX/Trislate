import { BsplineSurfaceResolution } from '../grids/surface-resolution.mjs'
import { InverseTrigonometry } from '../../../../brep/surfaces/analytic/numeric/inverse-trigonometry.mjs'
import { BsplineEvaluationTrace } from '../../../../brep/surfaces/bspline/evaluation/evaluation-trace-context.mjs'
import { PlacementTransform } from '../../../../brep/placement/placement-transform.mjs'
import { CachedSurfaceEvaluation } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { StepMeshingScope } from '../../../../brep/transfer/private-step-meshing-scope.mjs'
import { BsplineSurfacePolynomial } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineSurfaceBasisCache } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-basis-cache.mjs'
import { LineRevolutionGeometry } from '../../../../brep/surfaces/analytic/adaptors/line-revolution-parameters.mjs'
import { BsplineCurveProjection } from '../../../../brep/surfaces/bspline/projection/curve-projection.mjs'
import { resolveTransferredLineDirection } from '../../../../brep/transfer/line-direction.mjs'

/** Builds working UV ranges and scale factors for B-spline mesh refinement. */
export class BsplineRangeScale {
    /**
     * Unclamped surface point evaluation options shared by every evaluation in this class. The surface
     * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
     * @type {Readonly<{clampUv: false}>}
     */
    static #UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

    /**
     * Builds the ordered face-basis scale used by the default range splitter.
     *
     * NURBS deflection control triangulates in a face-basis coordinate system whose axes are
     * scaled by sampled 3D surface lengths, not in raw UV. Reproducing that affine basis keeps the
     * constrained Delaunay connectivity aligned with the control-node walk.
     *
     * @param {object} surface Hosting B-spline surface descriptor.
     * @param {number[][]} boundaryUvs Ordered UV coordinates used to compute the face-basis range.
     * @param {{lengthUnitScale?: number, supportTransform?: number[][], workingSurfaceTransform?: number[][]}} [settings={}] Meshing settings carrying unit scale and face transforms.
     * @returns {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number, gridStepU: number, gridStepV: number}|null} Range scale or `null`.
     * @internal
     */
    static buildSurfaceRangeScale(surface, boundaryUvs, settings = {}) {
        const rangeU = BsplineRangeScale.resolveSurfaceRange(surface, boundaryUvs, 0, settings.rangeAdaptorBounds?.[0])
        const rangeV = BsplineRangeScale.resolveSurfaceRange(surface, boundaryUvs, 1, settings.rangeAdaptorBounds?.[1])
        const diffU = rangeU[1] - rangeU[0]
        const diffV = rangeV[1] - rangeV[0]
        if (!Number.isFinite(diffU) || !Number.isFinite(diffV) || diffU <= 0 || diffV <= 0) {
            return null
        }

        const lengthU = BsplineRangeScale.computeSurfaceAxisLength(surface, rangeU, rangeV, 0, settings)
        const lengthV = BsplineRangeScale.computeSurfaceAxisLength(surface, rangeU, rangeV, 1, settings)
        if (!Number.isFinite(lengthU) || !Number.isFinite(lengthV) || lengthU <= 0 || lengthV <= 0) {
            return null
        }

        const lengthUnitScale = Math.max(Number(settings?.lengthUnitScale) || 1, 1e-12)
        // STEP transfer scales the surface poles before the mesher initializes
        // its B-spline patch cache. Preserve the exact binary factor because
        // a one-ULP change can alter both the evaluated point and a Delaunay tie.
        const workingUnitScale = lengthUnitScale
        const effectiveSupportSurface = BsplineRangeScale.#buildWorkingRangeSurface(surface, workingUnitScale)
        const debugRangeSegments = globalThis.process?.env?.DEBUG_RANGE_SEGMENTS === '1' ? [] : null
        const rangeOptions = {
            ...settings,
            supportTransform:
                settings?.workingSurfaceTransform ??
                BsplineRangeScale.buildWorkingRangeTransform(settings?.supportTransform, workingUnitScale),
            ...(debugRangeSegments ? { debugSegments: debugRangeSegments } : {})
        }
        // The same support in the same frame repeats the coordinate path already measured above
        // whenever its position depends only on UV. See #repeatsRangePointPath.
        const reuseLengths =
            effectiveSupportSurface === surface &&
            workingUnitScale === 1 &&
            !debugRangeSegments &&
            !settings.debugSegments &&
            BsplineRangeScale.#matchingDomainPointTransform(settings.supportTransform, rangeOptions.supportTransform) &&
            BsplineRangeScale.#repeatsRangePointPath(surface, rangeU, rangeV)
        const gridLengthU = reuseLengths
            ? lengthU
            : BsplineRangeScale.computeSurfaceAxisLength(effectiveSupportSurface, rangeU, rangeV, 0, rangeOptions)
        const gridLengthV = reuseLengths
            ? lengthV
            : BsplineRangeScale.computeSurfaceAxisLength(effectiveSupportSurface, rangeU, rangeV, 1, rangeOptions)
        const faceTolerance = Number(settings.faceTolerance) > 0 ? Number(settings.faceTolerance) : 1e-7
        const tolerances = BsplineRangeScale.#resolveRangeTolerances(effectiveSupportSurface, [rangeU, rangeV], faceTolerance)
        return {
            rangeU,
            rangeV,
            deltaU: diffU / lengthU,
            deltaV: diffV / lengthV,
            // Parameter scale calculation substitutes one when a sampled
            // length is below the corresponding parametric tolerance. In particular,
            // small anisotropic supports must not amplify that axis in Delaunay space.
            gridStepU: diffU / (gridLengthU < tolerances[0] ? 1 : gridLengthU),
            gridStepV: diffV / (gridLengthV < tolerances[1] ? 1 : gridLengthV),
            gridLengthU,
            gridLengthV,
            computedTolerances: tolerances,
            workingUnitScale,
            circleCellCounts: BsplineRangeScale.resolveCircleCellCounts(
                surface,
                lengthU,
                lengthV,
                boundaryUvs.length,
                settings
            ),
            ...(debugRangeSegments ? { rangeSegments: debugRangeSegments } : {})
        }
    }

    /**
     * Converts a source-unit occurrence transform to the transferred working coordinates.
     *
     * STEP transfer scales the local B-spline poles and the shape placement translation by the same
     * length factor. The rotation remains dimensionless and is applied after the scaled surface cache
     * evaluation, matching transformed surface point evaluation.
     *
     * @param {number[][]|null|undefined} transform Source-unit geometry-to-occurrence transform.
     * @param {number} workingUnitScale Source-to-coordinate scale.
     * @returns {number[][]|null} Working affine transform or `null` without a valid transform.
     * @internal
     */
    static buildWorkingRangeTransform(transform, workingUnitScale) {
        if (!BsplineRangeScale.#isTransformMatrix(transform)) {
            return null
        }

        const workingTransform = transform.map((row) => row.slice())
        workingTransform[0][3] *= workingUnitScale
        workingTransform[1][3] *= workingUnitScale
        workingTransform[2][3] *= workingUnitScale
        // 3D transformation applies its orthogonal matrix before multiplying by the separate scale.
        if (transform.homogeneousRotation) {
            workingTransform.uniformScale = transform.uniformScale
            workingTransform.homogeneousRotation = transform.homogeneousRotation.map((row) => row.slice())
        }
        return workingTransform
    }

    /**
     * Applies grid cell count for B-spline face-basis circle filtering.
     *
     * @param {object} surface Hosting surface descriptor.
     * @param {number} lengthU Range-splitter U length.
     * @param {number} lengthV Range-splitter V length.
     * @param {number} vertexCount Number of initial frontier vertices.
     * @param {{linearDeflection?: number}} settings Meshing settings.
     * @returns {number[]|null} Circle cell counts `[u, v]`, or `null` when unsupported.
     * @internal
     */
    static resolveCircleCellCounts(surface, lengthU, lengthV, vertexCount, settings = {}) {
        if (surface?.type !== 'bspline_surface') {
            return null
        }

        const deflection = Math.max(Number(settings?.linearDeflection) || 0, 1e-9)
        let errFactorU = deflection * 10
        let errFactorV = deflection * 10
        const uDegree = Number(surface?.uDegree) || 0
        const vDegree = Number(surface?.vDegree) || 0
        // Count distinct knots in U and V. Using the
        // expanded knot vectors here overstates the circle-cell resolution by every multiplicity and
        // changes which near-cocircular triangles reach the shot-circle inspector.
        const uKnotCount = BsplineRangeScale.#countUniqueSurfaceKnots(surface?.uKnotVector)
        const vKnotCount = BsplineRangeScale.#countUniqueSurfaceKnots(surface?.vKnotVector)
        if (uDegree > 2) {
            errFactorU /= uDegree * uKnotCount
        }
        if (vDegree > 2) {
            errFactorV /= vDegree * vKnotCount
        }

        let countU = BsplineRangeScale.#cellCountFromLength(lengthU, errFactorU)
        let countV = BsplineRangeScale.#cellCountFromLength(lengthV, errFactorV)
        const vertexDrivenCount = BsplineRangeScale.#cellCountFromLength(Math.max(Number(vertexCount) || 0, 2), 1)
        if (uDegree < 2) {
            countU = vertexDrivenCount
        }
        if (vDegree < 2) {
            countV = vertexDrivenCount
        }

        return [Math.max(countU, 2), Math.max(countV, 2)]
    }

    /**
     * Resolves the clamped ordered UV range used by the default range splitter on one axis.
     *
     * @param {object} surface Hosting B-spline surface descriptor.
     * @param {number[][]} boundaryUvs Ordered polygon boundary UV coordinates.
     * @param {0|1} axis UV axis index.
     * @param {number[]|null} [adaptorDomain=null] Bounds of the face adaptor on this axis.
     * @returns {number[]} Inclusive axis range.
     * @internal
     */
    static resolveSurfaceRange(surface, boundaryUvs, axis, adaptorDomain = null) {
        // One pass over the finite axis values. Pairwise Math.min/Math.max equal the spread calls,
        // including signed zeros, without materializing the value list.
        let finiteCount = 0
        let discreteMin = Number.POSITIVE_INFINITY
        let discreteMax = Number.NEGATIVE_INFINITY
        for (const uv of boundaryUvs) {
            const value = uv[axis]
            if (Number.isFinite(value)) {
                finiteCount += 1
                discreteMin = Math.min(discreteMin, value)
                discreteMax = Math.max(discreteMax, value)
            }
        }
        const sourceDomain =
            surface?.type === 'sphere'
                ? axis === 0
                    ? (surface.uDomain ?? [0, Math.PI * 2])
                    : (surface.vDomain ?? [-Math.PI / 2, Math.PI / 2])
                : surface?.type === 'surface_of_revolution'
                  ? axis === 0
                      ? [0, Math.PI * 2]
                      : surface.basisCurve?.domain
                  : axis === 0
                    ? // Face construction maps the extrusion rectangle to its basis. The
                      // splitter intersects the boundary UVs with that basis curve's natural range.
                      ((surface?.type === 'linear_extrusion' ? surface.basisCurve?.domain : null) ?? surface?.uDomain)
                    : surface?.vDomain
        const domain = adaptorDomain ?? sourceDomain
        if (finiteCount === 0) {
            return Array.isArray(domain) ? domain.slice(0, 2) : [0, 1]
        }

        if (!Array.isArray(domain) || domain.length < 2) {
            return [discreteMin, discreteMax]
        }

        const domainMin = domain[0]
        const domainMax = domain[1]
        let rangeMin = discreteMin
        let rangeMax = discreteMax
        if (rangeMin < domainMin || rangeMax > domainMax) {
            if (BsplineRangeScale.#isRangeAxisPeriodic(surface, axis)) {
                const domainSpan = domainMax - domainMin
                // Parameter range update compares the two spans strictly,
                // including immediately adjacent doubles on analytic periodic supports.
                if (rangeMax - rangeMin > domainSpan) {
                    rangeMax = rangeMin + domainSpan
                }
            } else if (rangeMin < domainMax && rangeMax > domainMin) {
                rangeMin = Math.max(domainMin, rangeMin)
                rangeMax = Math.min(domainMax, rangeMax)
            }
        }

        return [rangeMin, rangeMax]
    }

    /**
     * Estimates the 3D surface length used to scale one UV axis into the face basis.
     *
     * @param {object} surface Hosting B-spline surface descriptor.
     * @param {number[]} rangeU Inclusive U range.
     * @param {number[]} rangeV Inclusive V range.
     * @param {0|1} axis UV axis index.
     * @param {{supportTransform?: number[][], debugSegments?: object[]}} [options={}] Surface-evaluation and optional diagnostic options.
     * @returns {number} Approximated 3D axis length.
     * @internal
     */
    static computeSurfaceAxisLength(surface, rangeU, rangeV, axis, options = {}) {
        // The placement is fixed for the whole walk; resolve it once instead of revalidating it per point.
        const transform = BsplineRangeScale.#isTransformMatrix(options?.supportTransform) ? options.supportTransform : null
        if (axis === 0) {
            const step = 0.05 * (rangeU[1] - rangeU[0])
            const middleV = (rangeV[0] + rangeV[1]) / 2
            let first = BsplineRangeScale.#evaluateRangeSurfacePoint(surface, [rangeU[0], rangeV[0]], transform)
            let second = BsplineRangeScale.#evaluateRangeSurfacePoint(surface, [rangeU[0], middleV], transform)
            let third = BsplineRangeScale.#evaluateRangeSurfacePoint(surface, [rangeU[0], rangeV[1]], transform)
            let length = 0

            for (let index = 1, currentU = rangeU[0] + step; index <= 20; index += 1, currentU += step) {
                const nextFirst = BsplineRangeScale.#evaluateRangeSurfacePoint(surface, [currentU, rangeV[0]], transform)
                const nextSecond = BsplineRangeScale.#evaluateRangeSurfacePoint(surface, [currentU, middleV], transform)
                const nextThird = BsplineRangeScale.#evaluateRangeSurfacePoint(surface, [currentU, rangeV[1]], transform)
                const firstDistance = BsplineRangeScale.#rangePointDistance(first, nextFirst)
                const secondDistance = BsplineRangeScale.#rangePointDistance(second, nextSecond)
                const thirdDistance = BsplineRangeScale.#rangePointDistance(third, nextThird)
                // Same left-to-right rail sum as the splitter's accumulated length.
                length += firstDistance + secondDistance + thirdDistance
                if (Array.isArray(options.debugSegments)) {
                    BsplineRangeScale.#appendRangeSegmentDiagnostics(
                        options.debugSegments,
                        0,
                        index,
                        [first, second, third],
                        [nextFirst, nextSecond, nextThird],
                        [firstDistance, secondDistance, thirdDistance]
                    )
                }
                first = nextFirst
                second = nextSecond
                third = nextThird
            }

            return length / 3
        }

        const step = 0.05 * (rangeV[1] - rangeV[0])
        const middleU = (rangeU[0] + rangeU[1]) / 2
        let first = BsplineRangeScale.#evaluateRangeSurfacePoint(surface, [rangeU[0], rangeV[0]], transform)
        let second = BsplineRangeScale.#evaluateRangeSurfacePoint(surface, [middleU, rangeV[0]], transform)
        let third = BsplineRangeScale.#evaluateRangeSurfacePoint(surface, [rangeU[1], rangeV[0]], transform)
        let length = 0

        for (let index = 1, currentV = rangeV[0] + step; index <= 20; index += 1, currentV += step) {
            const nextFirst = BsplineRangeScale.#evaluateRangeSurfacePoint(surface, [rangeU[0], currentV], transform)
            const nextSecond = BsplineRangeScale.#evaluateRangeSurfacePoint(surface, [middleU, currentV], transform)
            const nextThird = BsplineRangeScale.#evaluateRangeSurfacePoint(surface, [rangeU[1], currentV], transform)
            const firstDistance = BsplineRangeScale.#rangePointDistance(first, nextFirst)
            const secondDistance = BsplineRangeScale.#rangePointDistance(second, nextSecond)
            const thirdDistance = BsplineRangeScale.#rangePointDistance(third, nextThird)
            length += firstDistance + secondDistance + thirdDistance
            if (Array.isArray(options.debugSegments)) {
                BsplineRangeScale.#appendRangeSegmentDiagnostics(
                    options.debugSegments,
                    1,
                    index,
                    [first, second, third],
                    [nextFirst, nextSecond, nextThird],
                    [firstDistance, secondDistance, thirdDistance]
                )
            }
            first = nextFirst
            second = nextSecond
            third = nextThird
        }

        return length / 3
    }

    /**
     * Maps one raw UV coordinate into the ordered face-basis coordinate system.
     *
     * @param {number[]} uv Raw UV coordinate.
     * @param {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number}} rangeScale Ordered face-basis scale.
     * @returns {number[]} Face-basis coordinate.
     * @internal
     */
    static scaleUvToFaceBasis(uv, rangeScale) {
        return [(uv[0] - rangeScale.rangeU[0]) / rangeScale.deltaU, (uv[1] - rangeScale.rangeV[0]) / rangeScale.deltaV]
    }

    /**
     * Maps one raw UV coordinate into the source-unit face-basis predicate system.
     *
     * @param {number[]} uv Raw UV coordinate.
     * @param {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number, gridStepU?: number, gridStepV?: number}} rangeScale Ordered face-basis scale.
     * @returns {number[]} Source-unit face-basis coordinate.
     * @internal
     */
    static scaleUvToOrderedFaceBasis(uv, rangeScale) {
        const deltaU = Number.isFinite(Number(rangeScale?.gridStepU)) ? rangeScale.gridStepU : rangeScale.deltaU
        const deltaV = Number.isFinite(Number(rangeScale?.gridStepV)) ? rangeScale.gridStepV : rangeScale.deltaV
        return [(uv[0] - rangeScale.rangeU[0]) / deltaU, (uv[1] - rangeScale.rangeV[0]) / deltaV]
    }

    /**
     * Maps a face coordinate in working units back into raw UV space.
     *
     * @param {number[]} uv Source-unit face-basis coordinate.
     * @param {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number, gridStepU?: number, gridStepV?: number}} rangeScale Ordered face-basis scale.
     * @returns {number[]} Raw UV coordinate.
     */
    static unscaleUvFromOrderedFaceBasis(uv, rangeScale) {
        const deltaU = Number.isFinite(Number(rangeScale?.gridStepU)) ? rangeScale.gridStepU : rangeScale.deltaU
        const deltaV = Number.isFinite(Number(rangeScale?.gridStepV)) ? rangeScale.gridStepV : rangeScale.deltaV
        return [uv[0] * deltaU + rangeScale.rangeU[0], uv[1] * deltaV + rangeScale.rangeV[0]]
    }

    /**
     * Maps one ordered face-basis coordinate back into raw UV space.
     *
     * @param {number[]} uv Face-basis coordinate.
     * @param {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number}} rangeScale Ordered face-basis scale.
     * @returns {number[]} Raw UV coordinate.
     * @internal
     */
    static unscaleUvFromFaceBasis(uv, rangeScale) {
        return [uv[0] * rangeScale.deltaU + rangeScale.rangeU[0], uv[1] * rangeScale.deltaV + rangeScale.rangeV[0]]
    }

    /**
     * Tests whether B-spline curve evaluation's fresh span contains the first rail parameter. The
     * previous span can be valid only inside its half-open bracket (or an exterior
     * end extension), since rounded subtraction is monotone. In this case either
     * path picks the same initial index, so the complete repeated point evaluation traversal and
     * its final adaptor state are independent of prior span history.
     * @param {number[]} knots Flat knots.
     * @param {number} degree Polynomial degree.
     * @param {number} parameter First parameter of the range grid.
     * @returns {boolean} Whether any incoming cache history chooses the same span.
     */
    static #hasUnambiguousInitialSpan(knots, degree, parameter) {
        const span = BsplineSurfacePolynomial.locateCacheSpan(knots, degree, parameter)
        return (
            span !== null &&
            (parameter >= knots[span] || span === degree) &&
            (parameter < knots[span + 1] || span === knots.length - degree - 2)
        )
    }

    /**
     * Compares the 3D transformation operands actually used to locate a range point. A
     * separate homogeneous rotation and scale changes the arithmetic order.
     * @param {number[][]|null} source Source placement.
     * @param {number[][]|null} working Working placement.
     * @returns {boolean} Whether both calls perform identical floating-point operations.
     */
    static #matchingDomainPointTransform(source, working) {
        if (source === working) {
            return true
        }
        if (!BsplineRangeScale.#isTransformMatrix(source)) {
            return !BsplineRangeScale.#isTransformMatrix(working)
        }
        if (
            !BsplineRangeScale.#isTransformMatrix(working) ||
            Boolean(source.homogeneousRotation) !== Boolean(working.homogeneousRotation)
        ) {
            return false
        }
        if (source.homogeneousRotation && !Object.is(source.uniformScale, working.uniformScale)) {
            return false
        }
        const sourceRotation = source.homogeneousRotation || source
        const workingRotation = working.homogeneousRotation || working
        for (let axis = 0; axis < 3; axis++) {
            if (!Object.is(source[axis][3], working[axis][3])) {
                return false
            }
            for (let column = 0; column < 3; column++) {
                if (!Object.is(sourceRotation[axis][column], workingRotation[axis][column])) {
                    return false
                }
            }
        }
        return true
    }

    /**
     * Applies parameter tolerance calculation using the working surface adaptor.
     * An extrusion's U resolution comes from its basis curve and V is a physical length.
     * @param {object} surface Working-coordinate surface descriptor.
     * @param {number[][]} ranges Trimmed U and V ranges.
     * @param {number} tolerance Stored face tolerance in working units.
     * @returns {number[]} Raw U and V tolerances used by the range splitter and mesh vertex index.
     */
    static #resolveRangeTolerances(surface, ranges, tolerance) {
        if (surface.type === 'bspline_surface') {
            return BsplineSurfaceResolution.resolveRangeTolerances(surface, ranges, tolerance)
        }
        if (surface.type !== 'plane' && surface.type !== 'linear_extrusion') {
            return [0, 0]
        }
        const curve = surface.type === 'linear_extrusion' ? surface.basisCurve : null
        let uResolution = tolerance
        if (curve) {
            if (curve.type === 'bspline_curve') {
                uResolution = BsplineCurveProjection.resolveCurveParameterResolution(curve, tolerance)
            } else if (curve.type === 'circle') {
                uResolution =
                    curve.radius > tolerance / 2 ? 2 * InverseTrigonometry.asin(tolerance / (2 * curve.radius)) : 2 * Math.PI
            } else if (curve.type === 'ellipse') {
                uResolution = tolerance / curve.majorRadius
            } else if (curve.type !== 'line') {
                uResolution = tolerance * 0.01 // Use the default parameter resolution for other curve types.
            }
        }
        return [uResolution, tolerance].map((resolution, axis) =>
            Math.max(Math.min(1e-5, 1.1 * resolution), 1e-7 * (ranges[axis][1] - ranges[axis][0]))
        )
    }

    /**
     * Builds the transferred surface evaluated by the range splitter.
     *
     * STEP transfer scales B-spline poles before surface parameter subdivision samples surface
     * lengths. Re-evaluating the scaled control net preserves the floating-point operation order that
     * would be lost by multiplying an already accumulated source-unit length.
     *
     * @param {object} surface Source-unit surface descriptor.
     * @param {number} workingUnitScale Source-to-coordinate scale.
     * @returns {object} Surface descriptor in working coordinates.
     * @private
     */
    static #buildWorkingRangeSurface(surface, workingUnitScale) {
        if (surface?.type === 'linear_extrusion') {
            return {
                ...surface,
                basisCurve: BsplineRangeScale.#scaleWorkingRangeCurve(surface.basisCurve, workingUnitScale),
                extrusionVector:
                    surface.extrusionWorkingScale && workingUnitScale === 1
                        ? surface.extrusionVector
                        : resolveTransferredLineDirection(
                              {
                                  stepDirection: surface.stepDirection,
                                  vectorMagnitude: surface.vectorMagnitude,
                                  direction: surface.extrusionVector
                              },
                              workingUnitScale
                          )
            }
        }
        if (!surface || workingUnitScale === 1) {
            return surface
        }

        if (surface.type === 'surface_of_revolution') {
            return {
                ...surface,
                origin: BsplineRangeScale.#scaleWorkingPoint(surface.origin, workingUnitScale),
                basisCurve: BsplineRangeScale.#scaleWorkingRangeCurve(surface.basisCurve, workingUnitScale)
            }
        }

        if (surface.type !== 'bspline_surface' || !Array.isArray(surface.controlPoints)) {
            return surface
        }

        return StepMeshingScope.recordWorkingSurface(surface, {
            ...surface,
            controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((component) => component * workingUnitScale)))
        })
    }

    /**
     * Scales the length-bearing fields of one basis curve into working coordinates.
     *
     * @param {object|null} curve Analytic basis-curve descriptor.
     * @param {number} workingUnitScale Source-to-scale.
     * @returns {object|null} Scaled curve descriptor.
     * @private
     */
    static #scaleWorkingRangeCurve(curve, workingUnitScale) {
        if (!curve) {
            return curve
        }

        const scaled = {
            ...curve,
            ...(Array.isArray(curve.origin)
                ? { origin: BsplineRangeScale.#scaleWorkingPoint(curve.origin, workingUnitScale) }
                : {}),
            ...(Number.isFinite(Number(curve.radius)) ? { radius: Number(curve.radius) * workingUnitScale } : {}),
            ...(Number.isFinite(Number(curve.majorRadius)) ? { majorRadius: Number(curve.majorRadius) * workingUnitScale } : {}),
            ...(Number.isFinite(Number(curve.minorRadius)) ? { minorRadius: Number(curve.minorRadius) * workingUnitScale } : {})
        }
        if (Array.isArray(curve.controlPoints)) {
            scaled.controlPoints = curve.controlPoints.map((point) => BsplineRangeScale.#scaleWorkingPoint(point, workingUnitScale))
        }
        return scaled
    }

    /**
     * Scales one point into working coordinates.
     *
     * @param {number[]} point Source-coordinate point.
     * @param {number} workingUnitScale Source-to-scale.
     * @returns {number[]} Scaled point.
     * @private
     */
    static #scaleWorkingPoint(point, workingUnitScale) {
        return point.map((component) => component * workingUnitScale)
    }

    /**
     * Counts the distinct knots reported by a B-spline surface adaptor.
     *
     * @param {number[]|null|undefined} knotVector Expanded knot vector with multiplicities.
     * @returns {number} Positive unique-knot count.
     * @private
     */
    static #countUniqueSurfaceKnots(knotVector) {
        return Math.max(new Set((knotVector ?? []).filter(Number.isFinite)).size, 1)
    }

    /**
     * Computes the `ceil(pow(2, log10(value)))` bucket count.
     *
     * @param {number} value Positive count input.
     * @param {number} divisor Positive divisor input.
     * @returns {number} Ordered cell count.
     * @private
     */
    static #cellCountFromLength(value, divisor) {
        const ratio = Math.max(Number(value) || 0, 1e-12) / Math.max(Number(divisor) || 0, 1e-12)
        return Math.ceil(Math.pow(2, Math.log10(ratio)))
    }

    /**
     * Reports whether one surface parameter axis is periodic when the parser exposes that flag.
     *
     * @param {object} surface Hosting surface descriptor.
     * @param {0|1} axis UV axis index.
     * @returns {boolean} Whether the axis is known periodic.
     * @private
     */
    static #isRangeAxisPeriodic(surface, axis) {
        if (surface?.type === 'sphere') {
            return axis === 0
        }
        if (surface?.type === 'surface_of_revolution') {
            return axis === 0 || ['circle', 'ellipse'].includes(surface.basisCurve?.type) || surface.basisCurve?.periodic === true
        }
        if (
            axis === 0 &&
            surface?.type === 'linear_extrusion' &&
            (surface?.basisCurve?.type === 'circle' || surface?.basisCurve?.type === 'ellipse' || surface?.basisCurve?.periodic === true)
        ) {
            // Linear extrusion inherits U periodicity from its analytic or periodic
            // B-spline basis. A geometrically closed nonperiodic B-spline stays nonperiodic.
            return true
        }

        // Every range-rail point asks this twice. Read the parser's flag spellings directly, in the
        // same order and with the same short circuit as a key-list scan, without a list or callback.
        if (axis === 0) {
            return (
                surface?.uPeriodic === true || surface?.isUPeriodic === true || surface?.periodicU === true || surface?.uIsPeriodic === true
            )
        }
        return surface?.vPeriodic === true || surface?.isVPeriodic === true || surface?.periodicV === true || surface?.vIsPeriodic === true
    }

    /**
     * Appends the three sampled rails from one range-splitter step to a debug collector.
     *
     * @param {object[]|null|undefined} segments Optional diagnostic collector.
     * @param {0|1} axis Sampled UV axis.
     * @param {number} step One-based sample step.
     * @param {number[][]} starts Previous 3D rail points.
     * @param {number[][]} ends Current 3D rail points.
     * @param {number[]} distances Per-rail 3D distances.
     * @returns {void}
     * @private
     */
    static #appendRangeSegmentDiagnostics(segments, axis, step, starts, ends, distances) {
        if (!Array.isArray(segments)) {
            return
        }

        for (let rail = 0; rail < 3; rail += 1) {
            segments.push({
                axis,
                index: (step - 1) * 3 + rail,
                start: starts[rail].slice(),
                end: ends[rail].slice(),
                distance: distances[rail]
            })
        }
    }

    /**
     * Computes 3D distance by summing squared coordinate differences in axis order.
     *
     * @param {number[]} first First point.
     * @param {number[]} second Second point.
     * @returns {number} Euclidean point distance.
     * @private
     */
    static #rangePointDistance(first, second) {
        const dx = first[0] - second[0]
        const dy = first[1] - second[1]
        const dz = first[2] - second[2]
        return Math.sqrt(dx * dx + dy * dy + dz * dz)
    }

    /**
     * Evaluates a point using the same arithmetic as range subdivision.
     *
     * @param {object} surface Analytic surface descriptor.
     * @param {number[]} uv Surface parameter.
     * @param {number[][]|null} transform Validated placement applied after point evaluation, or null for the surface frame.
     * @returns {number[]} Evaluated 3D point.
     * @private
     */
    static #evaluateRangeSurfacePoint(surface, uv, transform) {
        const surfaceUv = BsplineRangeScale.#normalizeRangeSurfaceUv(surface, uv)
        let point = null
        if (surface?.type === 'linear_extrusion' && surface?.basisCurve?.type === 'bspline_curve') {
            const curvePoint = BsplineCurve.evaluateAdaptorPoint(surface.basisCurve, surfaceUv[0])
            point = curvePoint.map((component, axis) => component + surfaceUv[1] * surface.extrusionVector[axis])
        }
        if (surface?.type === 'surface_of_revolution' && surface?.basisCurve?.type === 'bspline_curve') {
            // Surface parameter subdivision advances its parameter by repeated addition.
            // Evaluate the basis curve beyond its endpoint
            // when that final addition overshoots; clamping changes the UV metric.
            const curvePoint = BsplineCurve.evaluateAdaptorPoint(surface.basisCurve, surfaceUv[1])
            point = LineRevolutionGeometry.rotateRevolutionPoint(surface, curvePoint, surfaceUv[0])
        }
        if (surface?.type === 'bspline_surface') {
            const cachedPoint = CachedSurfaceEvaluation.evaluateCachedPoint(surface, surfaceUv, BsplineRangeScale.#UNCLAMPED_SURFACE_VALUE)
            if (cachedPoint) {
                point = cachedPoint
            }
        }

        if (!point) {
            point = AnalyticGeometry.evaluateSurfacePosition(surface, surfaceUv, BsplineRangeScale.#UNCLAMPED_SURFACE_VALUE)
        }

        return transform ? PlacementTransform.transformPlacedPoint(point, transform) : point
    }

    /**
     * Normalizes periodic samples produced by range-splitter stepping.
     *
     * @param {object} surface Analytic surface descriptor.
     * @param {number[]} uv Surface parameter.
     * @returns {number[]} Surface parameter suitable for point evaluation replay.
     * @private
     */
    static #normalizeRangeSurfaceUv(surface, uv) {
        if (surface?.type !== 'bspline_surface') {
            return uv
        }

        return [
            BsplineRangeScale.#normalizeRangeSurfaceAxisParameter(surface, Number(uv[0]), 0),
            BsplineRangeScale.#normalizeRangeSurfaceAxisParameter(surface, Number(uv[1]), 1)
        ]
    }

    /**
     * Normalizes one B-spline axis for surface evaluation during range subdivision.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number} value Axis parameter.
     * @param {0|1} axis UV axis index.
     * @returns {number} Ordered axis parameter.
     * @private
     */
    static #normalizeRangeSurfaceAxisParameter(surface, value, axis) {
        const domain = axis === 0 ? surface?.uDomain : surface?.vDomain
        if (!Array.isArray(domain) || domain.length < 2 || !Number.isFinite(value)) {
            return value
        }

        const min = domain[0]
        const max = domain[1]
        const span = max - min
        if (!Number.isFinite(span) || span <= 0) {
            return value
        }

        if (BsplineRangeScale.#isRangeAxisPeriodic(surface, axis)) {
            // The span cache retains the upper image of a tiny negative seam
            // parameter. Modulo wrapping can round that image to the lower endpoint,
            // changing point evaluation's active span and the sampled range metric by one ULP.
            return BsplineSurfaceBasisCache.normalizePeriodicParameter(value, domain)
        }

        // Periodic surface parameter wrapping checks periodicity, not geometric closure.
        // For a nonperiodic surface, extrapolate the last polynomial beyond its knot domain.
        return value
    }

    /**
     * Tests whether repeating the range subdivision walk yields identical surface points.
     *
     * #evaluateRangeSurfacePoint passes the UV of a plane, cylinder, sphere or torus unchanged to
     * AnalyticSurfacePosition, whose closed-form evaluators read only the descriptor and the UV
     * for planes, cylinders, spheres and tori. For a read-only nonperiodic B-spline,
     * the patch cache visits the same spans unless the initial UV lies on a cache boundary.
     * @param {object} surface Support whose axis lengths were just measured, in the unchanged working frame.
     * @param {number[]} rangeU Inclusive U range of both walks.
     * @param {number[]} rangeV Inclusive V range of both walks.
     * @returns {boolean} Whether the lengths equal the measured lengths bit for bit.
     */
    static #repeatsRangePointPath(surface, rangeU, rangeV) {
        const type = surface?.type
        if (type === 'plane' || type === 'cylinder' || type === 'sphere' || type === 'torus') {
            return true
        }
        return (
            type === 'bspline_surface' &&
            !BsplineRangeScale.#isRangeAxisPeriodic(surface, 0) &&
            !BsplineRangeScale.#isRangeAxisPeriodic(surface, 1) &&
            !BsplineEvaluationTrace.resolveTraceFlags().bsplineCache &&
            StepMeshingScope.hasPrivateStepGeometryInput(surface) &&
            BsplineRangeScale.#hasUnambiguousInitialSpan(surface.uKnotVector, surface.uDegree, rangeU[0]) &&
            BsplineRangeScale.#hasUnambiguousInitialSpan(surface.vKnotVector, surface.vDegree, rangeV[0])
        )
    }

    /**
     * Reports whether a value is a 4x4 transform matrix.
     *
     * @param {unknown} matrix Candidate matrix.
     * @returns {boolean} Whether the matrix can transform 3D points.
     * @private
     */
    static #isTransformMatrix(matrix) {
        return Array.isArray(matrix) && matrix.length >= 3 && matrix.every((row) => Array.isArray(row) && row.length >= 4)
    }
}
