import { MeshingScopeTable } from '../../../brep/transfer/meshing-scope-table.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { CoordinateSnapshot } from '../geometry/coordinate-snapshot.mjs'

/** Retains transferred ellipse parameters on sampled points. */
export class EllipseSampleParameters {
    // Sample provenance has the same lifetime as the corresponding WorkingPoint record.
    static #ellipseSamples = new MeshingScopeTable()

    /**
     * Retains the original analytic ellipse parameter on an unchanged sampled point.
     * Edge discretization evaluates each stored pcurve at the 3D polygon's parameter;
     * recovering it from XYZ changes low bits even when that XYZ is bit-exact.
     * @param {number[]} point Sampled point.
     * @param {object} ellipse Source ellipse descriptor.
     * @param {number} parameter Original curve parameter.
     * @returns {number[]} Original sampled point.
     */
    static retainParameter(point, ellipse, parameter) {
        EllipseSampleParameters.#ellipseSamples.set(point, { ellipse, parameter, coordinates: point.slice() })
        return point
    }

    /**
     * Reads a retained parameter only for the unchanged point and ellipse frame.
     * @param {number[]} point Sampled point.
     * @param {object} ellipse Requested ellipse descriptor.
     * @returns {number|null} Exact retained parameter, or null when unavailable.
     */
    static getRetainedParameter(point, ellipse) {
        const sample = EllipseSampleParameters.#ellipseSamples.get(point)
        if (!sample || !CoordinateSnapshot.matches(point, sample.coordinates)) {
            return null
        }
        for (const key of ['majorRadius', 'minorRadius']) {
            if (sample.ellipse[key] !== ellipse?.[key]) {
                return null
            }
        }
        for (const key of ['origin', 'xAxis', 'yAxis', 'zAxis']) {
            if (!sample.ellipse[key]?.every((value, axis) => value === ellipse?.[key]?.[axis])) {
                return null
            }
        }
        return sample.parameter
    }

    /**
     * Preserves ellipse parameters when an immutable edge sample changes ownership.
     * @param {number[]} source Original sampled point.
     * @param {number[]} target Coordinate clone.
     * @param {boolean} [copyWorkingPoint=true] Whether to copy the shared XYZ registration along with the curve parameter.
     * @returns {number[]} Coordinate clone with valid provenance when unchanged.
     */
    static copyRetainedParameter(source, target, copyWorkingPoint = true) {
        const sample = EllipseSampleParameters.#ellipseSamples.get(source)
        if (sample && CoordinateSnapshot.matches(source, sample.coordinates)) {
            EllipseSampleParameters.retainParameter(target, sample.ellipse, sample.parameter)
        }
        return copyWorkingPoint ? WorkingPoint.copy(source, target) : target
    }
}
