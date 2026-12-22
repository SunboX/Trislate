import { PlanarCircleGeometry } from './circle-geometry.mjs'
import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'

/** Constructs the frame and transition ordering used by the planar classifier. */
export class PlanarClassifierGeometry {
    /**
     * Applies local boundary geometry for a regular line, circle or spline tangent.
     * Compute the principal normal using the second derivative and a squared angular test
     * when curvature is nonzero. Its singular higher-derivative branch is deferred.
     * @param {object} curve Planar curve.
     * @param {number} parameter Intersection parameter.
     * @returns {{tangent:number[],normal:number[],curvature:number}|null} Local geometry or unsupported singular tangent.
     */
    static resolvePlanarClassifierGeometry(curve, parameter) {
        let first, second
        if (curve.type === 'line') {
            first = curve.direction
            second = [0, 0]
        } else if (curve.type === 'circle') {
            const derivatives = PlanarCircleGeometry.derivatives(curve, parameter)
            first = derivatives.tangent
            second = derivatives.second
        } else {
            const derivatives = BsplineCurve.evaluateLocalDerivatives(curve, parameter, 2, { clampParameter: false })
            if (!derivatives) {
                return null
            }
            first = derivatives[1]
            second = derivatives[2]
        }
        const squaredFirst = first[0] * first[0] + first[1] * first[1]
        const squaredSecond = second[0] * second[0] + second[1] * second[1]
        const squaredTolerance = PARAMETRIC_COINCIDENCE_TOLERANCE * PARAMETRIC_COINCIDENCE_TOLERANCE
        if (!(squaredFirst > squaredTolerance)) {
            return null
        }
        const speed = Math.sqrt(squaredFirst)
        const tangent = [first[0] / speed, first[1] / speed]
        const cross = first[0] * second[1] - first[1] * second[0]
        const squaredCross = cross * cross
        let curvature = 0
        if (squaredSecond > squaredTolerance && squaredCross / squaredFirst / squaredSecond > squaredTolerance) {
            curvature = Math.sqrt(squaredCross) / squaredFirst / Math.sqrt(squaredFirst)
        }
        let normal = [tangent[1], -tangent[0]]
        if (curvature > PARAMETRIC_COINCIDENCE_TOLERANCE && Math.abs(curvature) < 1e100) {
            const dot = first[0] * second[0] + first[1] * second[1]
            const x = second[0] * squaredFirst - first[0] * dot
            const y = second[1] * squaredFirst - first[1] * dot
            const length = Math.sqrt(x * x + y * y)
            normal = [x / length, y / length]
        }
        // Lift both 2D unit directions into 3D and normalize again
        // before comparing their directions at the crossing.
        return { tangent: PlanarClassifierGeometry.normalizeDirection3d(tangent), normal: PlanarClassifierGeometry.normalizeDirection3d(normal), curvature }
    }

    /**
     * Lifts a 2D unit direction into 3D and normalizes it again.
     * @param {number[]} direction Two-dimensional direction.
     * @returns {number[]} Direction after the three-dimensional construction.
     */
    static normalizeDirection3d(direction) {
        const length = Math.sqrt(direction[0] * direction[0] + direction[1] * direction[1] + 0)
        return [direction[0] / length, direction[1] / length]
    }

    /**
     * Applies curve transition ordering for its straight reference ray.
     * Classification reads only the state before crossing, so the last transition
     * does not participate in this comparison.
     * @param {number[]} ray Normalized three-dimensional ray direction in XY.
     * @param {number} cosine Directed tangent comparison.
     * @param {object} next New normal and curvature.
     * @param {object} previous Retained first normal and curvature.
     * @returns {boolean} Whether the new boundary transition precedes the retained one.
     */
    static isPlanarTransitionBefore(ray, cosine, next, previous) {
        const first = ray[0] * next.normal[0] + ray[1] * next.normal[1] + 0
        const last = ray[0] * previous.normal[0] + ray[1] * previous.normal[1] + 0
        if (Math.abs(first) <= Number.EPSILON || Math.abs(last) <= Number.EPSILON) {
            const before = next.curvature < previous.curvature
            return cosine > 0 ? !before : before
        }
        if (first < 0) {
            return last > 0 || next.curvature > previous.curvature
        }
        return first > 0 && last > 0 && next.curvature < previous.curvature
    }
}

const PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-7 * 0.01
