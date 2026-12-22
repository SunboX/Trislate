import { ProjectedPcurveEvaluation } from '../../../bspline/projected-pcurves/iso-pcurve.mjs'
import { BsplineCurve } from '../../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'

/** Retains the bounds of detached projected B-splines while a private torus is being healed. */
export class TorusSplineBounds {
    static #PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

    /**
     * Looks up an unchanged 2D B-spline curve and its exact trimmed interval.
     * @param {object} pcurve Generated pcurve in the face's angular UV space.
     * @param {number} first First retained 2D curve parameter.
     * @param {number} last Last retained 2D curve parameter.
     * @param {object|null} storage Operation-owned geometry state, or null when inputs can be observed.
     * @param {'projected'|'placed'|null} stage Which of the two topology repair placements produced these coefficients.
     * @returns {number[][]} Independently owned per-axis extrema, including after a cache hit.
     */
    static resolve(pcurve, first, last, storage, stage) {
        // Scaled pcurves have a separate working basis. An explicit compact knot representation
        // also supplies the endpoint-side span to curve endpoint test.
        if (
            !storage ||
            pcurve.type !== 'bspline_curve' ||
            pcurve.parameterUnitScale != null ||
            pcurve.workingUnitPcurve != null ||
            pcurve.knots != null ||
            pcurve.multiplicities != null
        ) {
            return TorusSplineBounds.#fill(pcurve, first, last)
        }
        // Each source curve retains at most one original and one periodically placed box
        // during this import. The complete coordinate comparison also covers other owners.
        const slots = (storage.torusWireBounds ??= {})
        const saved = slots[stage]
        if (
            saved &&
            Object.is(first, saved.first) &&
            Object.is(last, saved.last) &&
            pcurve.degree === saved.degree &&
            pcurve.periodic === saved.periodic &&
            pcurve.parameterPeriodic === saved.parameterPeriodic &&
            TorusSplineBounds.#sameVector(pcurve.domain, saved.domain) &&
            TorusSplineBounds.#sameVector(pcurve.periodicDomain, saved.periodicDomain) &&
            TorusSplineBounds.#sameVector(pcurve.knotVector, saved.knots) &&
            TorusSplineBounds.#sameVector(pcurve.weights, saved.weights) &&
            pcurve.controlPoints.length === saved.poles.length &&
            pcurve.controlPoints.every((point, index) => TorusSplineBounds.#sameVector(point, saved.poles[index]))
        ) {
            return saved.bounds.map((range) => range.slice())
        }
        const bounds = TorusSplineBounds.#fill(pcurve, first, last)
        slots[stage] = {
            first,
            last,
            degree: pcurve.degree,
            periodic: pcurve.periodic,
            parameterPeriodic: pcurve.parameterPeriodic,
            domain: pcurve.domain?.slice(),
            periodicDomain: pcurve.periodicDomain?.slice(),
            knots: pcurve.knotVector.slice(),
            weights: pcurve.weights?.slice(),
            poles: pcurve.controlPoints.map((point) => point.slice()),
            bounds: bounds.map((range) => range.slice())
        }
        return bounds
    }

    /**
     * Compares transferred coefficient or parameter arrays, retaining the sign of zero.
     * @param {number[]|null|undefined} values Current exact coefficients.
     * @param {number[]|null|undefined} snapshot Independently retained coefficients.
     * @returns {boolean} Whether the two numeric vectors are identical.
     */
    static #sameVector(values, snapshot) {
        if (values == null || snapshot == null) {
            return values == null && snapshot == null
        }
        if (values.length !== snapshot.length || Array.isArray(values) !== Array.isArray(snapshot)) {
            return false
        }
        for (let index = 0; index < values.length; index += 1) {
            if (!Object.is(values[index], snapshot[index])) {
                return false
            }
        }
        return true
    }

    /**
     * Runs curve bounding box calculation at the C2 boundaries and both Newton extrema of each interval.
     * @param {object} pcurve Projected B-spline on the torus.
     * @param {number} first Increasing trim start in source 2D curve parameters.
     * @param {number} last Increasing trim end in source 2D curve parameters.
     * @returns {number[][]} Newly allocated U and V bounds.
     */
    static #fill(pcurve, first, last) {
        const bounds = [
            [Infinity, -Infinity],
            [Infinity, -Infinity]
        ]
        /**
         * Extends both coordinate intervals with one curve value.
         * @param {number[]} point Projected UV point.
         * @returns {void}
         */
        function add(point) {
            for (let axis = 0; axis < 2; axis += 1) {
                bounds[axis][0] = Math.min(bounds[axis][0], point[axis])
                bounds[axis][1] = Math.max(bounds[axis][1], point[axis])
            }
        }
        // Curve bounding box calculation(...,20,true) partitions at C2 breaks;
        // with a single interval it uses 19 subintervals and Newton extrema.
        const breaks = [first]
        const degree = pcurve.degree
        const unique = [...new Set(pcurve.knotVector)]
        for (const knot of unique) {
            if (knot > first && knot < last && pcurve.knotVector.filter((value) => value === knot).length > degree - 2) {
                breaks.push(knot)
            }
        }
        breaks.push(last)
        const parameters = breaks.length > 2 ? breaks : Array.from({ length: 20 }, (_, index) => first + index * ((last - first) / 19))
        for (let index = 0; index < parameters.length; index += 1) {
            // Curve bounding box calculation calls 2D curve point evaluation here. The adaptor only supplied the C2 intervals.
            add(ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameters[index], false))
            if (index + 1 === parameters.length) {
                continue
            }
            for (let axis = 0; axis < 2; axis += 1) {
                const point = TorusSplineBounds.#searchCoordinateExtremum(pcurve, parameters[index], parameters[index + 1], axis)
                if (point) {
                    add(point)
                }
            }
        }
        return bounds
    }

    /**
     * Locates a coordinate extremum with at most ten Newton steps inside the parameter interval.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @param {number} first Lower knot interval or grid boundary.
     * @param {number} last Upper knot interval or grid boundary.
     * @param {number} axis UV coordinate whose derivative is tested.
     * @returns {number[]|null} Extremal curve point or null when iteration leaves the interval.
     */
    static #searchCoordinateExtremum(curve, first, last, axis) {
        let parameter = 0.5 * (first + last)
        let outside = 0
        let point = null
        for (let index = 0; index < 10; index += 1) {
            const previous = parameter
            const derivatives = BsplineCurve.evaluateLocalDerivatives(curve, parameter, 2, { clampParameter: false })
            if (!derivatives) {
                return null
            }
            point = derivatives[0]
            const determinant = derivatives[2][axis]
            if (Math.abs(determinant) < 1e-10) {
                return point
            }
            parameter -= derivatives[1][axis] / determinant
            if (Math.abs(parameter - previous) < TorusSplineBounds.#PARAMETRIC_COINCIDENCE_TOLERANCE) {
                return point
            }
            if (parameter < first) {
                if (outside++ > 2 || previous === first) {
                    return null
                }
                parameter = first
            }
            if (parameter > last) {
                if (outside++ > 2 || previous === last) {
                    return null
                }
                parameter = last
            }
        }
        return point
    }
}
