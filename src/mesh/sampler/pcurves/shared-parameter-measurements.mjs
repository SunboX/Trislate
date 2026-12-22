import { BsplineEvaluationTrace } from '../../../brep/surfaces/bspline/evaluation/evaluation-trace-context.mjs'
import { StepGeometryScope } from '../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { PlainData } from '../../../runtime/plain-data.mjs'

/**
 * Retains edge validation deviations of transferred pcurves for one private import.
 *
 * The importer validates a transferred edge once and stores the tolerance on it. Here the shape tolerances, the bounding
 * box, mesh repair and the mesher prepare the same wires lazily. A measurement with its own new curve and surface
 * adaptors depends on no earlier evaluation, so equal inputs have the same result in every one of these passes.
 */
export class ParameterMeasurements {
    /** @type {WeakMap<object, import('./types.mjs').ParameterMeasurement[]>} */
    static #measurementsByCurve = new WeakMap()

    /**
     * Gets the measurements retained for one 3D curve.
     * @param {object} curve Source-unit 3D curve descriptor.
     * @param {object} surface Source-unit support, or an independent evaluator copy of it.
     * @returns {import('./types.mjs').ParameterMeasurement[]|null} Mutable list for `find` and `retain`, or null for
     * foreign or diagnosed descriptors, which can change between two passes, and while evaluations are traced, because
     * `createValidationSurfaceContext` then supplies no independent adaptor.
     */
    static of(curve, surface) {
        const state = StepMeshingScope.getUnobservedGeometryState(curve)
        if (!state || !StepMeshingScope.hasPrivateStepGeometryInput(surface)) {
            return null
        }
        const flags = BsplineEvaluationTrace.resolveTraceFlags()
        if (flags.bsplineCache || flags.curveCache || flags.isoCache || flags.replayPoint) {
            return null
        }
        let measurements = ParameterMeasurements.#measurementsByCurve.get(state)
        if (!measurements) {
            measurements = []
            ParameterMeasurements.#measurementsByCurve.set(state, measurements)
        }
        return measurements
    }

    /**
     * Finds the measurement of an equal support, pcurve, interval and scale.
     * @param {import('./types.mjs').ParameterMeasurement[]} measurements Measurements of the edge's 3D curve.
     * @param {object} surface Source-unit support, or an independent evaluator copy of it.
     * @param {object} pcurve Retained pcurve. Transferred pcurves are replaced, never edited.
     * @param {number[]} parameters Increasing adaptor interval.
     * @param {number} scale Working units per source unit.
     * @returns {import('./types.mjs').ParameterMeasurement|null} Matching record, or null.
     */
    static find(measurements, surface, pcurve, parameters, scale) {
        const support = StepGeometryScope.keySource(surface)
        for (const entry of measurements) {
            if (
                entry.support === support &&
                Object.is(entry.first, parameters[0]) &&
                Object.is(entry.last, parameters[1]) &&
                Object.is(entry.scale, scale) &&
                (entry.pcurve === pcurve || PlainData.equals(entry.pcurve, pcurve))
            ) {
                return entry
            }
        }
        return null
    }

    /**
     * Retains one completed measurement.
     * @param {import('./types.mjs').ParameterMeasurement[]} measurements Measurements of the edge's 3D curve.
     * @param {object} surface Source-unit support, or an independent evaluator copy of it.
     * @param {object} pcurve Measured pcurve.
     * @param {number[]} parameters Increasing adaptor interval.
     * @param {number} scale Working units per source unit.
     * @param {number|null} tolerance Enlarged working tolerance, or null for an invalid evaluation.
     * @returns {void}
     */
    static retain(measurements, surface, pcurve, parameters, scale, tolerance) {
        const [first, last] = parameters
        measurements.push({ support: StepGeometryScope.keySource(surface), pcurve, first, last, scale, tolerance })
    }
}
