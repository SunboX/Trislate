import { WorkingPoint } from '../geometry/working-point.mjs'
import { CoordinateSnapshot } from '../geometry/coordinate-snapshot.mjs'

/** Records and recovers parameters retained for B-spline edge nodes. */
export class BsplineSampleParameters {
    static #retainedParameters = new WeakMap()

    /**
     * Keeps an authoritative source parameter with a sampled B-spline point.
     * Source curve entity identity distinguishes shared curves without matching labels or geometry.
     * @param {number[]} point Source-coordinate point.
     * @param {object} curve Source STEP curve entity.
     * @param {number} parameter Retained curve parameter.
     * @param {number|null} [initialNodeCount=null] Frozen 3D discretization count before pcurve refinement.
     * @returns {number[]} Original point.
     */
    static retainParameter(point, curve, parameter, initialNodeCount = null) {
        if (Array.isArray(point) && curve && Number.isFinite(parameter)) {
            let curves = BsplineSampleParameters.#retainedParameters.get(point)
            if (!curves) {
                BsplineSampleParameters.#retainedParameters.set(point, (curves = new Map()))
            }
            curves.set(curve, { parameter, coordinates: point.slice(), initialNodeCount: initialNodeCount ?? curves.get(curve)?.initialNodeCount ?? null })
        }
        return point
    }

    /**
     * Reads a retained parameter only while its source curve and coordinate snapshot still match.
     * @param {number[]} point Sampled point.
     * @param {object} curve Source STEP curve entity.
     * @returns {number|null} Authoritative parameter, or null when provenance is unavailable.
     */
    static getRetainedParameter(point, curve) {
        const retained = BsplineSampleParameters.#retainedParameters.get(point)?.get(curve)
        return retained && CoordinateSnapshot.matches(point, retained.coordinates) ? retained.parameter : null
    }

    /**
     * Preserves known parameter ownership when a sampler clones a point or restores its topological vertex.
     * @param {number[]} source Original sampled point.
     * @param {number[]} target Copied point, possibly using the exact topological endpoint coordinates.
     * @returns {number[]} Target point.
     */
    static copyRetainedParameter(source, target) {
        WorkingPoint.copy(source, target)
        const curves = BsplineSampleParameters.#retainedParameters.get(source)
        if (!curves) {
            return target
        }
        // A topological vertex may be an endpoint of several distinct source curves.
        // Visit them in insertion order; reading each record at its turn matches entry iteration.
        for (const curve of curves.keys()) {
            const retained = curves.get(curve)
            if (CoordinateSnapshot.matches(source, retained.coordinates)) {
                BsplineSampleParameters.retainParameter(target, curve, retained.parameter, retained.initialNodeCount)
            }
        }
        return target
    }

    /**
     * Publishes point provenance as a serializable edge-polygon parameter array.
     * WeakMap state stays local to one runtime, whereas override arrays cross the mesh worker boundary.
     * @param {object} edge Source edge descriptor.
     * @param {number[][]} points Retained polygon points in edge traversal order.
     * @returns {number[]|null} Retained parameters, or null when any point lacks authoritative provenance.
     */
    static buildRetainedBsplineOverrideParameters(edge, points) {
        if (!['B_SPLINE_CURVE_WITH_KNOTS', 'LINE'].includes(edge?.curveType) || !Array.isArray(points)) {
            return null
        }
        const parameters = points.map((point) => BsplineSampleParameters.getRetainedParameter(point, edge.curve))
        return parameters.every(Number.isFinite) ? parameters : null
    }

    /**
     * Reads the original curve tessellation node count retained by a sampled point.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @returns {number} Retained B-spline initial node count.
     */
    static getRetainedInitialNodeCount(point, curve) {
        const retained = BsplineSampleParameters.#retainedParameters.get(point)?.get(curve)
        return retained && CoordinateSnapshot.matches(point, retained.coordinates) ? retained.initialNodeCount : null
    }
}
