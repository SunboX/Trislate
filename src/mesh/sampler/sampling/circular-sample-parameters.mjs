import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { CircularCurveParameters } from '../../../brep/curves/circular-point-parameter.mjs'
import { MeshingScopeTable } from '../../../brep/transfer/meshing-scope-table.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { CoordinateSnapshot } from '../geometry/coordinate-snapshot.mjs'
import { Vector3 } from '../../../brep/placement/vector3-utils.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'

/** Records and recovers the parameters of circular edge samples. */
export class CircleSampleParameters {
    static #circularSamples = new MeshingScopeTable()
    /** Circle frame members whose components must match before a stored parameter is reused. */
    static #frameKeys = Object.freeze(['origin', 'xAxis', 'yAxis', 'zAxis'])

    /**
     * Retains a circular sample's source parameter alongside its immutable coordinate snapshot.
     *
     * @param {number[]} point Evaluated circular sample.
     * @param {object} circle Source circle descriptor.
     * @param {number} parameter Source curve parameter.
     * @returns {number[]} The original point.
     */
    static retainParameter(point, circle, parameter) {
        CircleSampleParameters.#circularSamples.set(point, { circle, parameter, coordinates: point.slice() })
        return point
    }

    /**
     * Stores the immutable numeric snapshot of a freshly evaluated circular point evaluation node.
     * A copied polygon node has the same retained source parameter while its own
     * topological vertex can subsequently acquire a different parameter.
     * @param {number[]} point Fresh circular point evaluation node.
     * @param {object} circle Supporting curve.
     * @param {number} parameter Source parameter.
     * @returns {number[]} Original sample.
     */
    static retainEvaluatedParameter(point, circle, parameter) {
        CircleSampleParameters.#circularSamples.set(point, {
            circle,
            parameter,
            coordinates: [point[0], point[1], point[2]],
            shareable: true
        })
        return point
    }

    /**
     * Copies unchanged circular provenance across an endpoint or override coordinate clone.
     * @param {number[]} source Sample with a retained circular parameter.
     * @param {number[]} target Independent sample or replacement topological vertex.
     * @param {boolean} [copyWorkingPoint=true] Whether to copy the shared XYZ registration along with the curve parameter.
     * @returns {number[]} Target with the parameter of the unchanged source sample.
     */
    static copyRetainedParameter(source, target, copyWorkingPoint = true) {
        const sample = CircleSampleParameters.#circularSamples.get(source)
        if (sample && CoordinateSnapshot.matches(source, sample.coordinates)) {
            if (sample.shareable && target.length === 3 && CircleSampleParameters.#sameComponents(sample.coordinates, target)) {
                CircleSampleParameters.#circularSamples.set(target, sample)
            } else {
                CircleSampleParameters.retainParameter(target, sample.circle, sample.parameter)
            }
        }
        return copyWorkingPoint ? WorkingPoint.copy(source, target) : target
    }

    /**
     * Reads a retained circular parameter when the point and source frame are unchanged.
     *
     * @param {number[]} point Circular sample point.
     * @param {object} circle Source circle descriptor.
     * @returns {number|null} Stored parameter, or null when the sample provenance differs.
     */
    static getRetainedParameter(point, circle) {
        const sample = CircleSampleParameters.#circularSamples.get(point)
        if (!sample || !CoordinateSnapshot.matches(point, sample.coordinates)) {
            return null
        }
        // A missing descriptor compares as undefined. Branching on it first keeps the radius and the
        // frame components plain numbers instead of joining each one with undefined.
        const hasCircle = circle !== null && circle !== undefined
        if (hasCircle ? sample.circle.radius !== circle.radius : sample.circle.radius !== undefined) {
            return null
        }
        // Each sampled curve station references the same circle. Within the
        // private transfer its frame cannot change, but a malformed frame (e.g. NaN)
        // must still pass the ordinary component check once before we trust identity.
        const state = sample.circle === circle && StepMeshingScope.getUnobservedGeometryState(circle)
        if (state?.validatedCircleFrame) {
            return sample.parameter
        }
        // Compare each frame vector component-wise in the original key and axis order
        // without allocating a key list or per-key comparison closures for every sample.
        // An indexed walk of the frozen key list also avoids an array iterator per call
        // in tiers without escape analysis.
        const frameKeys = CircleSampleParameters.#frameKeys
        for (let keyIndex = 0; keyIndex < frameKeys.length; keyIndex += 1) {
            const key = frameKeys[keyIndex]
            const stored = sample.circle[key]
            if (!stored) {
                return null
            }
            const current = hasCircle ? circle[key] : undefined
            if (current === null || current === undefined) {
                for (let axis = 0; axis < stored.length; axis += 1) {
                    if (stored[axis] !== undefined) {
                        return null
                    }
                }
            } else {
                for (let axis = 0; axis < stored.length; axis += 1) {
                    if (stored[axis] !== current[axis]) {
                        return null
                    }
                }
            }
        }
        if (state) {
            state.validatedCircleFrame = true
        }
        return sample.parameter
    }

    /**
     * Tests whether every present slot of a retained snapshot is the same value as the same slot of a point.
     * This is exactly `coordinates.every((value, axis) => Object.is(value, target[axis]))`: the length is read
     * once, missing snapshot slots are skipped, +0 and -0 differ and NaN matches NaN. Writing SameValue as
     * comparisons keeps the components unboxed, where a callback and Object.is() receive heap numbers.
     * @param {number[]} coordinates Retained coordinate snapshot of the source sample.
     * @param {number[]} target Candidate coordinate clone indexed like `coordinates`.
     * @returns {boolean} Whether the clone repeats the snapshot bit for bit.
     */
    static #sameComponents(coordinates, target) {
        const length = coordinates.length
        for (let axis = 0; axis < length; axis += 1) {
            if (!(axis in coordinates)) {
                continue
            }
            const stored = coordinates[axis]
            const other = target[axis]
            // Strictly equal values differ only as +0 and -0, whose reciprocals have opposite signs;
            // unequal values are the same value only when both are NaN.
            if (stored === other) {
                if (stored === 0 && 1 / stored !== 1 / other) {
                    return false
                }
            } else if (stored === stored || other === other) {
                return false
            }
        }
        return true
    }

    /**
     * Evaluates a stored circular parameter on the cylinder's linear pcurve.
     *
     * Cylindrical curve projection(circle) constructs U as the signed frame angle plus or minus
     * the curve parameter; V is the projected circle origin. Reprojecting sampled XYZ through
     * atan2 loses that exact parameter and can reverse Delaunay decisions for cocircular cells.
     *
     * @param {object} surface Cylinder descriptor.
     * @param {number[]} point Circular sample point.
     * @param {number[]} projectedUv Ordinary projection used when circular provenance is unavailable.
     * @param {object|null} [settings=null] Working-unit settings.
     * @returns {number[]} Source-derived UVs, or the ordinary projection when provenance is unavailable.
     */
    static projectRetainedCircularSampleToCylinder(surface, point, projectedUv, settings = null) {
        const sample = CircleSampleParameters.#circularSamples.get(point)
        if (surface?.type !== 'cylinder' || !sample || !CoordinateSnapshot.matches(point, sample.coordinates)) {
            return projectedUv
        }
        const circle = sample.circle
        const cross = [
            surface.zAxis[1] * circle.zAxis[2] - surface.zAxis[2] * circle.zAxis[1],
            surface.zAxis[2] * circle.zAxis[0] - surface.zAxis[0] * circle.zAxis[2],
            surface.zAxis[0] * circle.zAxis[1] - surface.zAxis[1] * circle.zAxis[0]
        ]
        if (cross[0] * cross[0] + cross[1] * cross[1] + cross[2] * cross[2] > 1e-24) {
            return projectedUv
        }

        return CircleSampleParameters.projectCircularParameterToCylinder(surface, circle, sample.parameter, settings)
    }

    /**
     * Evaluates cylinder projection's linear pcurve for a circle parallel to the cylinder frame.
     *
     * @param {object} surface Cylinder descriptor.
     * @param {object} circle Circle descriptor.
     * @param {number} parameter Source circle parameter.
     * @param {object|null} [settings=null] Working-unit settings.
     * @returns {number[]} Linear pcurve coordinates.
     */
    static projectCircularParameterToCylinder(surface, circle, parameter, settings = null) {
        const orientation = Vector3.dot(surface.zAxis, circle.zAxis) > 0 ? 1 : -1
        const offset = CircularCurveParameters.directionAngleWithReference(surface.xAxis, circle.xAxis, surface.zAxis)
        const u = offset + orientation * parameter
        const scale = settings ? LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1) : 1
        // STEP transfers lengths before curve projection projects the circle origin. Subtracting source
        // coordinates first loses meaningful bits when close origins use inch or metre units.
        const v =
            Vector3.dot(
                circle.origin.map((value, axis) => value * scale - surface.origin[axis] * scale),
                surface.zAxis
            ) / scale
        return [u, v]
    }
}
