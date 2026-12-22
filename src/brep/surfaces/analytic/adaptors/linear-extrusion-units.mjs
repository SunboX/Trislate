import { Vector3 } from '../../../placement/vector3-utils.mjs'
import { reverseBsplineCurve } from '../../../curves/reversed-bspline-curve.mjs'
import { adjustPeriodicParameterRange } from '../../../curves/periodic-parameter-range.mjs'
import { resolveTransferredLineDirection } from '../../../transfer/line-direction.mjs'

/** Relates linear extrusion profiles and pcurves to transferred trim parameters. */
export class ExtrusionParameterTransfer {
    /**
     * Converts the STEP parameter rectangle to the coordinates of our unit-direction extrusion adaptor.
     * ISO 10303-42 defines S(u,v) = C(u) + v * extrusion_axis, including the VECTOR's length.
     * A line's parameter scales its basis vector; for a parabola the STEP ordinate is 2 * focal_dist * u.
     * Circle and ellipse parameters are measured in the representation's declared plane-angle unit.
     * @param {object} basis Source-coordinate extrusion descriptor.
     * @param {object} entity Linked STEP rectangular trim.
     * @returns {object} Local parameter bounds and canonical basis curve.
     */
    static describeRectangularExtrusionTrim(basis, entity) {
        const trim = ExtrusionParameterTransfer.#describeRectangularExtrusionInUnits(basis, entity, entity.extrusionLengthRatio ?? 1)
        const transfer = entity.extrusionWorkingTransfer
        if (!transfer) {
            return trim
        }

        // Linear extrusion construction transfers the original poles and vector using
        // one representation unit context length factor. An intervening representation-unit product
        // rounds the poles before B-spline curve evaluation builds its coefficients and can change triangulation.
        const working = ExtrusionParameterTransfer.#describeRectangularExtrusionInUnits(basis, entity, transfer.profileScale)
        working.extrusionVector = resolveTransferredLineDirection({
            stepDirection: working.stepDirection ?? basis.stepDirection,
            vectorMagnitude: basis.vectorMagnitude,
            direction: working.extrusionVector ?? basis.extrusionVector
        }, transfer.profileScale)
        return { ...trim, workingRectangularTrim: { documentScale: transfer.documentScale, geometry: working } }
    }

    /**
     * Converts the dimensional parts of an extrusion profile without changing knots, weights or directions.
     * @param {object} curve A transferred curve descriptor.
     * @param {number} scale Target units per source unit.
     * @returns {object} Rescaled profile.
     */
    static scaleExtrusionProfile(curve, scale) {
        return {
            ...curve,
            ...(curve.controlPoints ? { controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) } : {}),
            ...(curve.origin ? { origin: curve.origin.map((value) => value * scale) } : {}),
            ...(Number.isFinite(curve.radius) ? { radius: curve.radius * scale } : {}),
            ...(Number.isFinite(curve.majorRadius) ? { majorRadius: curve.majorRadius * scale } : {}),
            ...(Number.isFinite(curve.minorRadius) ? { minorRadius: curve.minorRadius * scale } : {}),
            ...(Number.isFinite(curve.focalLength) ? { focalLength: curve.focalLength * scale } : {})
        }
    }

    /**
     * Centers the four natural pcurves of a finite extrusion through periodic wire shift correction.
     * The two constant-U sides reach the endpoints of the full wire's U hull.
     * @param {object} surface Finite transferred extrusion surface.
     * @returns {number} Translation applied to the pcurves, in U units.
     */
    static naturalExtrusionPcurveUShift(surface) {
        const basis = ExtrusionParameterTransfer.#periodicExtrusionProfileDomain(surface.basisCurve)
        if (!basis || !surface.uDomain) {
            return 0
        }
        const [lower, upper] = surface.uDomain
        const period = basis[1] - basis[0]
        const difference = 0.5 * (lower + upper) - 0.5 * (basis[0] + basis[1])
        if (Math.abs(difference) <= 0.5 * period) {
            return 0
        }
        if (period < 1e-100) {
            return difference
        }
        return (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
    }

    /**
     * Applies the owning representation's dimensional factor to the raw basis and parameter limits.
     * @param {object} basis Unscaled STEP linear extrusion.
     * @param {object} entity STEP rectangular trim and angle context.
     * @param {number} lengthRatio Coordinate units per owning representation unit.
     * @returns {object} The profile, sweep and parameter domains in that coordinate system.
     */
    static #describeRectangularExtrusionInUnits(basis, entity, lengthRatio) {
        const curve = basis.basisCurve
        let uScale = 1
        let basisCurve = curve
        if (curve.type === 'line') {
            uScale = curve.vectorMagnitude * lengthRatio
            basisCurve = { ...curve, direction: resolveTransferredLineDirection(curve, lengthRatio) }
        } else if (curve.type === 'circle' || curve.type === 'ellipse') {
            uScale = entity.planeAngleUnitScale ?? 1
        } else if (curve.type === 'parabola') {
            uScale = 2 * curve.focalLength * lengthRatio
        }
        const vectorMagnitude = basis.vectorMagnitude * lengthRatio
        const u1 = entity.linkedArgs[2] * uScale
        const u2 = entity.linkedArgs[3] * uScale
        const v1 = entity.linkedArgs[4] * vectorMagnitude
        const v2 = entity.linkedArgs[5] * vectorMagnitude
        const profile = ExtrusionParameterTransfer.#trimExtrusionProfile(basisCurve, u1, u2, entity.linkedArgs[6])
        const forwardV = entity.linkedArgs[7] !== '.F.' && entity.linkedArgs[7] !== false
        const reverseV = (v1 < v2) !== forwardV
        const vDomain = [Math.min(v1, v2), Math.max(v1, v2)]
        return {
            basisCurve: lengthRatio === 1 ? profile.curve : ExtrusionParameterTransfer.scaleExtrusionProfile(profile.curve, lengthRatio),
            vectorMagnitude,
            uDomain: profile.domain,
            vDomain: reverseV ? [-vDomain[1], -vDomain[0]] : vDomain,
            ...(reverseV
                ? { extrusionVector: basis.extrusionVector.map((value) => -value), stepDirection: basis.stepDirection.map((value) => -value) }
                : {})
        }
    }

    /**
     * Sets the finite U interval on the extrusion profile. Adjust the periodic
     * parameter before reversing the basis curve.
     * @param {object} curve Transferred swept curve.
     * @param {number} first First U limit in adaptor units.
     * @param {number} last Last U limit in adaptor units.
     * @param {string|boolean} sense STEP U sense.
     * @returns {{curve:object,domain:number[]}} Supporting profile and finite U interval.
     */
    static #trimExtrusionProfile(curve, first, last, sense) {
        const periodic = ExtrusionParameterTransfer.#periodicExtrusionProfileDomain(curve)
        const precision = Math.min(Math.abs(last - first) / 2, 1e-9) // Parameter tolerance
        const domain = periodic
            ? adjustPeriodicParameterRange([first, last], periodic, precision)
            : [Math.min(first, last), Math.max(first, last)]
        const forward = sense !== '.F.' && sense !== false
        const reverse = periodic ? !forward : (first < last) !== forward
        if (!reverse) {
            return { curve, domain }
        }

        if (curve.type === 'line') {
            const direction = curve.direction.map((value) => -value)
            const stepDirection = curve.stepDirection?.map((value) => -value)
            return { curve: { ...curve, direction, stepDirection }, domain: [-domain[1], -domain[0]] }
        }
        if (curve.type === 'bspline_curve') {
            const firstKnot = curve.knotVector[curve.degree]
            const lastKnot = curve.knotVector[curve.knotVector.length - curve.degree - 1]
            const sum = firstKnot + lastKnot
            const reversedCurve = reverseBsplineCurve(curve)
            if (curve.domain && (curve.domain[0] !== firstKnot || curve.domain[1] !== lastKnot)) {
                // Trimmed curve reversal keeps the limits of its own interval on the reversed basis.
                reversedCurve.domain = [sum - curve.domain[1], sum - curve.domain[0]]
            }
            const reversed = [sum - domain[1], sum - domain[0]]
            return {
                curve: reversedCurve,
                domain: periodic
                    ? adjustPeriodicParameterRange(reversed, reversedCurve.domain, Math.min((reversed[1] - reversed[0]) / 2, 1e-9))
                    : reversed
            }
        }

        // Reconstruct both in-plane axes when reversing a conic.
        const zAxis = curve.zAxis.map((value) => -value)
        const xAxis = ExtrusionParameterTransfer.#unitVector(Vector3.cross(zAxis, Vector3.cross(curve.xAxis, zAxis)))
        const yAxis = ExtrusionParameterTransfer.#unitVector(Vector3.cross(zAxis, xAxis))
        const angular = curve.type === 'circle' || curve.type === 'ellipse'
        const period = 2 * Math.PI
        /**
         * Each conic supplies its own reversed curve parameter mapping.
         * @param {[number, number]} interval First and last values before reflecting about the parameter origin.
         * @returns {[number, number]} Reversed parameter interval with reflected endpoints.
         */
        const reverseInterval = ([first, last]) => angular ? [period - last, period - first] : [-last, -first]
        const reversedCurve = { ...curve, xAxis, yAxis, zAxis, ...(curve.domain ? { domain: reverseInterval(curve.domain) } : {}) }
        const reversed = reverseInterval(domain)
        return {
            curve: reversedCurve,
            domain: periodic
                ? adjustPeriodicParameterRange(reversed, reversedCurve.domain ?? [0, period], Math.min((reversed[1] - reversed[0]) / 2, 1e-9))
                : reversed
        }
    }

    /**
     * Normalizes a cross product using the 3D vector norm.
     * @param {number[]} vector Nonzero direction coordinates.
     * @returns {number[]} Unit direction.
     */
    static #unitVector(vector) {
        const length = Math.sqrt(vector[0] * vector[0] + vector[1] * vector[1] + vector[2] * vector[2])
        return vector.map((value) => value / length)
    }

    /**
     * Returns the periodic basis interval exposed by linear extrusion.
     * A trimmed conic remains periodic only when its trimmed length covers a whole period.
     * @param {object} curve Swept curve descriptor.
     * @returns {number[]|null} Natural U interval of the periodic support.
     */
    static #periodicExtrusionProfileDomain(curve) {
        if (curve.periodic || curve.parameterPeriodic) {
            return curve.domain
        }
        if (curve.type !== 'circle' && curve.type !== 'ellipse') {
            return null
        }
        const period = 2 * Math.PI
        const domain = curve.domain ?? [0, period]
        return Math.abs(domain[1] - domain[0] - period) <= 1e-9 ? domain : null
    }
}
