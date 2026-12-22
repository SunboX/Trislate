import { PeriodicBsplineTransfer } from '../domain/surface-periodic-transfer.mjs'
import { AnalyticGeometry } from '../../analytic/core.mjs'
import { StepGeometryScope } from '../../analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { Vector3 } from '../../../placement/vector3-utils.mjs'
import { GeometryMath } from '../../analytic/vector-utils.mjs'
import { stepIntegerArguments } from '../../../../step/argument-recovery.mjs'
import { resolveTransferredLineDirection } from '../../../transfer/line-direction.mjs'
import { transferBsplineCurvePeriodicity } from './curve-periodic-transfer.mjs'
import { buildStepQuasiUniformSurfaceKnotData, buildStepBezierSurfaceKnotData } from '../domain/step-implicit-surface-knots.mjs'

/** Reads and validates B-spline descriptors transferred from STEP. */
export class StepBsplineGeometry {
    /**
     * Expands a compact STEP knot definition into a repeated knot vector.
     *
     * @param {number[]} multiplicities Knot multiplicities.
     * @param {number[]} knots Unique knot values.
     * @returns {number[]} Expanded knot vector.
     * @internal
     */
    static expandKnotVector(multiplicities, knots) {
        const expanded = []
        multiplicities = stepIntegerArguments(multiplicities)
        if (!Array.isArray(multiplicities) || !Array.isArray(knots)) {
            return expanded
        }
        for (let knotIndex = 0; knotIndex < Math.min(multiplicities.length, knots.length); knotIndex += 1) {
            const multiplicity = Math.max(0, Number(multiplicities[knotIndex]) || 0)
            const knotValue = Number(knots[knotIndex]) || 0
            for (let repeatIndex = 0; repeatIndex < multiplicity; repeatIndex += 1) {
                expanded.push(knotValue)
            }
        }
        return expanded
    }

    /**
     * Resolves one named subtype from a STEP complex entity wrapper.
     *
     * @param {object|null} entity STEP entity or complex wrapper.
     * @param {string[]} names Accepted entity or part names.
     * @returns {object|null} Matching linked entity or complex part.
     * @internal
     */
    static resolveNamedEntityPart(entity, names) {
        if (!entity || typeof entity !== 'object') {
            return null
        }

        if (names.includes(entity.name)) {
            return entity
        }

        if (entity.type === 'complex_entity') {
            for (const part of entity.linkedArgs ?? []) {
                if (names.includes(part.name)) {
                    return part
                }
            }
        }

        return null
    }

    /**
     * Returns one linked part from a STEP complex entity.
     *
     * @param {object|null} entity STEP entity or complex wrapper.
     * @param {string} name Part name.
     * @returns {object|null} Matching linked part or `null`.
     * @internal
     */
    static getLinkedComplexPart(entity, name) {
        if (entity?.type !== 'complex_entity') {
            return null
        }

        return entity.linkedArgs?.find((part) => part.name === name) ?? null
    }

    /**
     * Constructs the clamped degree-one spline used by 3D polyline conversion and 2D polyline conversion.
     * The parameter at each source point is its zero-based position in the list, independent of chord length.
     * @param {object} entity Linked STEP polyline.
     * @param {2|3} dimension Required Cartesian point dimension for this curve owner.
     * @returns {object|null} B-spline descriptor or null when transfer cannot construct the curve.
     */
    static describeStepPolyline(entity, dimension) {
        const points = entity.linkedArgs?.[1]
        if (!Array.isArray(points) || points.length < 2) {
            return null
        }

        const controlPoints = []
        const knotVector = [0]
        for (const [index, point] of points.entries()) {
            if (point?.name !== 'CARTESIAN_POINT') {
                return null
            }
            const source = point.linkedArgs?.[1]
            const coordinates = Vector3.readStep(Array.isArray(source) ? source : [])
            if (coordinates.length !== dimension) {
                return null
            }
            controlPoints.push(coordinates)
            knotVector.push(index)
        }
        const last = points.length - 1
        knotVector.push(last)
        return { type: 'bspline_curve', degree: 1, controlPoints, knotVector, weights: null, domain: [0, last] }
    }

    /**
     * Describes a plain or complex B-spline curve definition.
     *
     * @param {object|null} curveEntity STEP curve entity.
     * @returns {object|null} B-spline curve descriptor.
     * @internal
     */
    static describeBsplineCurve(curveEntity) {
        if (curveEntity?.name === 'POLYLINE') {
            return StepBsplineGeometry.describeStepPolyline(curveEntity, 3)
        }
        const bsplinePart = StepBsplineGeometry.getLinkedComplexPart(curveEntity, 'B_SPLINE_CURVE')
        const knotPart = StepBsplineGeometry.getLinkedComplexPart(curveEntity, 'B_SPLINE_CURVE_WITH_KNOTS')
        const rationalPart = StepBsplineGeometry.getLinkedComplexPart(curveEntity, 'RATIONAL_B_SPLINE_CURVE')
        const quasiUniformPart = StepBsplineGeometry.getLinkedComplexPart(curveEntity, 'QUASI_UNIFORM_CURVE')
        const sourcePart =
            bsplinePart ??
            (curveEntity?.name === 'B_SPLINE_CURVE_WITH_KNOTS' || curveEntity?.name === 'QUASI_UNIFORM_CURVE' ? curveEntity : null)
        const sourceKnots = knotPart ?? (curveEntity?.name === 'B_SPLINE_CURVE_WITH_KNOTS' ? curveEntity : null)
        if (!sourcePart) {
            return null
        }

        const degree = Number(stepIntegerArguments(sourcePart.linkedArgs)?.[bsplinePart ? 0 : 1]) || 0
        const controlPointValues = bsplinePart ? sourcePart.linkedArgs?.[1] : sourcePart.linkedArgs?.[2]
        if (!Array.isArray(controlPointValues)) {
            return null
        }

        const controlPoints = controlPointValues.map((point) => GeometryMath.cartesianPointValue(point))
        const knotVector = sourceKnots
            ? StepBsplineGeometry.expandKnotVector(
                  bsplinePart ? sourceKnots.linkedArgs?.[0] : sourceKnots.linkedArgs?.[6],
                  bsplinePart ? sourceKnots.linkedArgs?.[1] : sourceKnots.linkedArgs?.[7]
              )
            : StepBsplineGeometry.#buildQuasiUniformKnotVector(degree, controlPoints.length, quasiUniformPart ?? sourcePart)
        if (degree <= 0 || controlPoints.length === 0 || knotVector.length === 0) {
            return null
        }

        let weights = null
        if (rationalPart) {
            const values = rationalPart.linkedArgs?.[0]
            // Pass weights unchanged during construction of both 2D and 3D
            // B-spline curves. Reject invalid weights and compare adjacent
            // differences with the smallest positive normal double. Surface
            // construction instead uses a relative spacing threshold.
            if (!Array.isArray(values) || values.length !== controlPoints.length) {
                return null
            }
            weights = new Array(values.length)
            const resolution = 2.2250738585072014e-308
            // Read every required weight, as the contiguous array constructor
            // does. Sparse linked input must not skip validation and become polynomial.
            for (let index = 0; index < values.length; index++) {
                const weight = Number(values[index])
                if (!Number.isFinite(weight) || weight <= resolution) {
                    return null
                }
                weights[index] = weight
            }
            if (!weights.some((weight, index) => index > 0 && Math.abs(weight - weights[index - 1]) > resolution)) {
                weights = null
            }
        }
        // The STEP unknown logical value is a nonzero enum value, and STEP geometry conversion tests it as
        // a boolean before checking the actual converted curve's geometric closure.
        return transferBsplineCurvePeriodicity(
            {
                type: 'bspline_curve',
                degree,
                controlPoints,
                knotVector,
                weights,
                domain: [knotVector[degree] ?? 0, knotVector[knotVector.length - degree - 1] ?? 0]
            },
            ['.T.', '.U.'].includes(bsplinePart ? sourcePart.linkedArgs?.[3] : sourcePart.linkedArgs?.[4]),
            // STEP's 2D pcurves have parameter-space coordinates, not length units.
            controlPointValues[0]?.linkedArgs?.[1]?.length === 2 ? 1 : StepGeometryScope.curveTransferScale()
        )
    }

    /**
     * Describes one plain or complex B-spline surface definition.
     *
     * @param {object|null} surfaceEntity STEP surface entity.
     * @returns {object|null} B-spline surface descriptor.
     * @internal
     */
    static describeBsplineSurface(surfaceEntity) {
        const bsplinePart = StepBsplineGeometry.getLinkedComplexPart(surfaceEntity, 'B_SPLINE_SURFACE')
        const knotPart = StepBsplineGeometry.getLinkedComplexPart(surfaceEntity, 'B_SPLINE_SURFACE_WITH_KNOTS')
        const rationalPart = StepBsplineGeometry.getLinkedComplexPart(surfaceEntity, 'RATIONAL_B_SPLINE_SURFACE')
        const quasiUniformPart = StepBsplineGeometry.getLinkedComplexPart(surfaceEntity, 'QUASI_UNIFORM_SURFACE')
        const isDirectQuasiUniform = surfaceEntity?.name === 'QUASI_UNIFORM_SURFACE'
        const isBezier = surfaceEntity?.name === 'BEZIER_SURFACE' || !!StepBsplineGeometry.getLinkedComplexPart(surfaceEntity, 'BEZIER_SURFACE')
        const sourcePart =
            bsplinePart ?? (surfaceEntity?.name === 'B_SPLINE_SURFACE_WITH_KNOTS' || isDirectQuasiUniform || isBezier ? surfaceEntity : null)
        const sourceKnots = knotPart ?? (surfaceEntity?.name === 'B_SPLINE_SURFACE_WITH_KNOTS' ? surfaceEntity : null)
        if (!sourcePart || (!sourceKnots && !quasiUniformPart && !isDirectQuasiUniform && !isBezier)) {
            return null
        }

        const integerArguments = stepIntegerArguments(sourcePart.linkedArgs)
        const uDegree = Number(integerArguments?.[bsplinePart ? 0 : 1]) || 0
        const vDegree = Number(integerArguments?.[bsplinePart ? 1 : 2]) || 0
        const controlPointRows = bsplinePart ? sourcePart.linkedArgs?.[2] : sourcePart.linkedArgs?.[3]
        const implicitUData = sourceKnots
            ? null
            : isBezier
              ? buildStepBezierSurfaceKnotData(uDegree)
              : buildStepQuasiUniformSurfaceKnotData(uDegree, controlPointRows?.length)
        const implicitVData = sourceKnots
            ? null
            : isBezier
              ? buildStepBezierSurfaceKnotData(vDegree)
              : buildStepQuasiUniformSurfaceKnotData(vDegree, controlPointRows?.[0]?.length)
        const uMultiplicities = implicitUData?.multiplicities ?? (bsplinePart ? sourceKnots?.linkedArgs?.[0] : sourceKnots?.linkedArgs?.[8])
        const vMultiplicities = implicitVData?.multiplicities ?? (bsplinePart ? sourceKnots?.linkedArgs?.[1] : sourceKnots?.linkedArgs?.[9])
        const uKnots = implicitUData?.knots ?? (bsplinePart ? sourceKnots?.linkedArgs?.[2] : sourceKnots?.linkedArgs?.[10])
        const vKnots = implicitVData?.knots ?? (bsplinePart ? sourceKnots?.linkedArgs?.[3] : sourceKnots?.linkedArgs?.[11])
        const uClosed = StepBsplineGeometry.#isStepLogicalTrue(bsplinePart ? sourcePart.linkedArgs?.[4] : sourcePart.linkedArgs?.[5])
        const vClosed = StepBsplineGeometry.#isStepLogicalTrue(bsplinePart ? sourcePart.linkedArgs?.[5] : sourcePart.linkedArgs?.[6])
        if (
            uDegree <= 0 ||
            vDegree <= 0 ||
            !Array.isArray(controlPointRows) ||
            controlPointRows.length === 0 ||
            !Array.isArray(controlPointRows[0]) ||
            !Array.isArray(uMultiplicities) ||
            !Array.isArray(vMultiplicities) ||
            !Array.isArray(uKnots) ||
            !Array.isArray(vKnots)
        ) {
            return null
        }

        const controlPoints = controlPointRows.map((row) => row.map((point) => GeometryMath.cartesianPointValue(point)))
        const uniqueUData = StepBsplineGeometry.#collectDistinctStepKnots(uMultiplicities, uKnots)
        const uniqueVData = StepBsplineGeometry.#collectDistinctStepKnots(vMultiplicities, vKnots)
        const uPeriodic = StepBsplineGeometry.#isPeriodicStepSplineAxis(
            uDegree,
            controlPoints.length,
            uniqueUData.multiplicities,
            uniqueUData.knots
        )
        const vPeriodic = StepBsplineGeometry.#isPeriodicStepSplineAxis(
            vDegree,
            controlPoints[0]?.length ?? 0,
            uniqueVData.multiplicities,
            uniqueVData.knots
        )
        // Surface control lattice validation delegates pole/multiplicity checks
        // to control point count before any evaluation. An interior multiplicity above
        // the degree is invalid even when the total knot count matches the poles.
        if (
            controlPoints.some((row) => row.length !== controlPoints[0].length) ||
            !StepBsplineGeometry.#isValidBsplineSurfaceAxis(uDegree, controlPoints.length, uniqueUData, uPeriodic) ||
            !StepBsplineGeometry.#isValidBsplineSurfaceAxis(vDegree, controlPoints[0].length, uniqueVData, vPeriodic)
        ) {
            return null
        }
        const uKnotVector = uPeriodic
            ? PeriodicBsplineTransfer.buildPeriodicBsplineKnotVector(uniqueUData.knots, uniqueUData.multiplicities, uDegree)
            : StepBsplineGeometry.expandKnotVector(uniqueUData.multiplicities, uniqueUData.knots)
        const vKnotVector = vPeriodic
            ? PeriodicBsplineTransfer.buildPeriodicBsplineKnotVector(uniqueVData.knots, uniqueVData.multiplicities, vDegree)
            : StepBsplineGeometry.expandKnotVector(uniqueVData.multiplicities, uniqueVData.knots)
        const weights = Array.isArray(rationalPart?.linkedArgs?.[0])
            ? rationalPart.linkedArgs[0].map((row) => (Array.isArray(row) ? row.map((value) => Number(value) || 1) : []))
            : null
        if (uKnotVector.length === 0 || vKnotVector.length === 0) {
            return null
        }

        const surface = {
            type: 'bspline_surface',
            sourceKind: bsplinePart ? 'complex' : 'direct',
            uDegree,
            vDegree,
            controlPoints,
            uKnots: uniqueUData.knots,
            vKnots: uniqueVData.knots,
            uMultiplicities: uniqueUData.multiplicities,
            vMultiplicities: uniqueVData.multiplicities,
            uKnotVector,
            vKnotVector,
            uClosed,
            vClosed,
            uPeriodic,
            vPeriodic,
            weights:
                weights &&
                weights.length === controlPoints.length &&
                weights.every((row, rowIndex) => row.length === controlPoints[rowIndex].length)
                    ? weights
                    : null,
            // Periodic bounds use the first and last unique knots instead of the active
            // indices of an unextended clamped vector (active knot limits).
            uDomain: uPeriodic
                ? [uniqueUData.knots[0], uniqueUData.knots.at(-1)]
                : [uKnotVector[uDegree] ?? 0, uKnotVector[uKnotVector.length - uDegree - 1] ?? 0],
            vDomain: vPeriodic
                ? [uniqueVData.knots[0], uniqueVData.knots.at(-1)]
                : [vKnotVector[vDegree] ?? 0, vKnotVector[vKnotVector.length - vDegree - 1] ?? 0]
        }

        return surfaceEntity?.faceTransfer
            ? PeriodicBsplineTransfer.convertClosedBsplineFaceSurfaceToPeriodic(surface, uniqueUData, uniqueVData, surfaceEntity.faceTransferLengthScale ?? 1)
            : surface
    }

    /**
     * Describes one linear-extrusion surface.
     *
     * @param {object|null} surfaceEntity STEP surface entity.
     * @returns {object|null} Linear extrusion descriptor.
     * @internal
     */
    static describeLinearExtrusionSurface(surfaceEntity) {
        if (surfaceEntity?.name !== 'SURFACE_OF_LINEAR_EXTRUSION') {
            return null
        }

        const basisCurve = AnalyticGeometry.describeCurve(surfaceEntity.linkedArgs?.[1])
        const extrusionVectorEntity = surfaceEntity.linkedArgs?.[2]
        const direction = GeometryMath.directionValue(extrusionVectorEntity?.linkedArgs?.[1], [0, 0, 1])
        const magnitude = Number(extrusionVectorEntity?.linkedArgs?.[2]) || 1
        const sourceVector = Vector3.scale(direction, magnitude)
        if (!basisCurve || GeometryMath.vectorLength(sourceVector) < 1e-9) {
            return null
        }

        // linear extrusion construction converts the STEP vector to unit direction; the
        // adaptor measures V as a signed length. Keep the source magnitude for rectangular STEP trim parameters.
        const extrusionVector = resolveTransferredLineDirection({ stepDirection: direction, vectorMagnitude: magnitude })

        return {
            type: 'linear_extrusion',
            basisCurve,
            extrusionVector,
            stepDirection: direction,
            vectorMagnitude: magnitude
        }
    }

    /**
     * Builds the clamped uniform knot vector implied by STEP `QUASI_UNIFORM_CURVE`.
     *
     * STEP files can encode B-spline curves as a `B_SPLINE_CURVE` plus `QUASI_UNIFORM_CURVE`
     * complex wrapper instead of carrying an explicit `B_SPLINE_CURVE_WITH_KNOTS` part. The solver expands
     * that subtype into a clamped quasi-uniform knot sequence before meshing; mirroring that keeps the
     * JavaScript evaluator on the same generic B-spline path.
     *
     * @param {number} degree B-spline degree.
     * @param {number} controlPointCount Number of control points.
     * @param {object|null} sourceEntity STEP source entity used only to prove a quasi-uniform subtype exists.
     * @returns {number[]} Expanded knot vector.
     * @private
     */
    static #buildQuasiUniformKnotVector(degree, controlPointCount, sourceEntity) {
        if (sourceEntity?.name !== 'QUASI_UNIFORM_CURVE' || degree <= 0 || controlPointCount <= degree) {
            return []
        }

        const spanCount = controlPointCount - degree
        const knotVector = []
        for (let repeatIndex = 0; repeatIndex <= degree; repeatIndex += 1) {
            knotVector.push(0)
        }
        for (let knotValue = 1; knotValue < spanCount; knotValue += 1) {
            knotVector.push(knotValue)
        }
        for (let repeatIndex = 0; repeatIndex <= degree; repeatIndex += 1) {
            knotVector.push(spanCount)
        }
        return knotVector
    }

    /**
     * Validates one surface axis using B-spline surface and control point count.
     * @param {number} degree Axis degree (maximum B-spline degree is 25).
     * @param {number} poleCount Number of poles along the axis.
     * @param {{knots: number[], multiplicities: number[]}} data Coalesced STEP knots.
     * @param {boolean} periodic Whether STEP geometry conversion constructs a periodic axis.
     * @returns {boolean} Whether the surface constructor accepts this axis.
     */
    static #isValidBsplineSurfaceAxis(degree, poleCount, { knots, multiplicities }, periodic) {
        if (!Number.isInteger(degree) || degree < 1 || degree > 25 || poleCount < 2 || knots.length < 2) {
            return false
        }
        if (knots.length !== multiplicities.length || !knots.every(Number.isFinite)) {
            return false
        }
        const last = multiplicities.length - 1
        let sum = 0
        for (let index = 0; index <= last; index++) {
            const multiplicity = multiplicities[index]
            const maximum = !periodic && (index === 0 || index === last) ? degree + 1 : degree
            if (!Number.isInteger(multiplicity) || multiplicity < 1 || multiplicity > maximum) {
                return false
            }
            if (index > 0 && !(knots[index] > knots[index - 1])) {
                return false
            }
            sum += multiplicity
        }
        if (periodic && multiplicities[0] !== multiplicities[last]) {
            return false
        }
        return poleCount === sum - (periodic ? multiplicities[0] : degree + 1)
    }

    /**
     * Reports whether a STEP logical value is known true.
     *
     * @param {unknown} value Parsed STEP logical value.
     * @returns {boolean} Whether the value represents `.T.`.
     * @private
     */
    static #isStepLogicalTrue(value) {
        return value === true || value === '.T.' || value === '.TRUE.'
    }

    /**
     * Applies STEP B-spline surface construction periodic detection for one axis.
     *
     * @param {number} degree B-spline axis degree.
     * @param {number} poleCount Control-pole count on the axis.
     * @param {number[]} multiplicities STEP knot multiplicities.
     * @param {number[]} knots STEP unique knot values.
     * @returns {boolean} Whether the transferred axis is periodic.
     * @private
     */
    static #isPeriodicStepSplineAxis(degree, poleCount, multiplicities, knots) {
        if (degree <= 0 || poleCount <= 0 || multiplicities.length === 0 || multiplicities.length !== knots.length) {
            return false
        }

        const sumMultiplicity = multiplicities.reduce((sum, multiplicity) => sum + multiplicity, 0)
        if (sumMultiplicity === poleCount + degree + 1) {
            return false
        }

        const firstMultiplicity = multiplicities[0]
        const lastMultiplicity = multiplicities[multiplicities.length - 1]
        return firstMultiplicity === lastMultiplicity && sumMultiplicity - firstMultiplicity === poleCount
    }

    /**
     * Collapses duplicate STEP knots and their multiplicities with the tolerance used by STEP geometry conversion.
     *
     * @param {number[]} multiplicities STEP knot multiplicities.
     * @param {number[]} knots STEP unique knot values.
     * @returns {{multiplicities: number[], knots: number[]}} Coalesced knot data.
     * @private
     */
    static #collectDistinctStepKnots(multiplicities, knots) {
        multiplicities = stepIntegerArguments(multiplicities)
        if (!Array.isArray(multiplicities) || !Array.isArray(knots) || multiplicities.length !== knots.length || knots.length === 0) {
            return {
                multiplicities: [],
                knots: []
            }
        }

        const uniqueMultiplicities = [Math.max(0, Number(multiplicities[0]) || 0)]
        const uniqueKnots = [Number(knots[0]) || 0]
        let lastKnot = Number(knots[0]) || 0
        for (let index = 1; index < knots.length; index += 1) {
            const knot = Number(knots[index]) || 0
            const multiplicity = Math.max(0, Number(multiplicities[index]) || 0)
            if (knot - lastKnot > Number.EPSILON * Math.abs(lastKnot)) {
                uniqueMultiplicities.push(multiplicity)
                uniqueKnots.push(knot)
                lastKnot = knot
            } else {
                uniqueMultiplicities[uniqueMultiplicities.length - 1] += multiplicity
            }
        }

        return {
            multiplicities: uniqueMultiplicities,
            knots: uniqueKnots
        }
    }
}
