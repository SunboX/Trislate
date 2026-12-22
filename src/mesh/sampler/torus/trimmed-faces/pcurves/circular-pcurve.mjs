import { TorusChordCache } from '../../chord-cache.mjs'
import { BsplineCurve } from '../../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { BsplinePcurveWalk } from '../../../bspline/projected-pcurves/projection-walk.mjs'
import { AnalyticPcurveInterpolation } from '../../../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { checkAnalyticEndpointLineSamples } from '../../../bspline/projected-pcurves/endpoints/analytic-endpoint-line-check.mjs'
import { LengthUnitUtils } from '../../../../settings/length-unit-utils.mjs'
import { projectToroidalEndpointProbes } from '../../../bspline/projected-pcurves/endpoints/toroidal-endpoint-probes.mjs'

/** Describes and evaluates circular curves on toroidal support. */
export class CircularTorusPcurve {
    static #CONTROL_POINT_COUNT = 23

    /**
     * Constructs the line fitting chord and retains only exact pure equivalences.
     * Read-only STEP geometry supplies complete operation-owned cache tokens; foreign
     * geometry and unsafe option hooks keep their ordinary calculation order.
     * @param {object} surface Toroidal support in document units.
     * @param {object} circle Source circle in document units.
     * @param {number} firstParameter Increasing 3D curve interval start.
     * @param {number} lastParameter Increasing 3D curve interval end.
     * @param {object} [settings={}] Working units, precision and endpoint continuation.
     * @returns {object|null} Chord or ordinary curved approximation.
     */
    static describe(surface, circle, firstParameter, lastParameter, settings = {}) {
        if (surface?.type !== 'torus' || circle?.type !== 'circle' || !(lastParameter - firstParameter > 1e-9)) {
            return null
        }
        const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
        const working = CircularTorusPcurve.#prepareToroidalContext(surface, circle, settings, scale)
        /**
         * Builds only line fitting; its curved fallback retains the complete original options.
         * @returns {object} Value.
         */
        const generate = () =>
            CircularTorusPcurve.#buildCircularToroidalChord(working.surface, working.circle, firstParameter, lastParameter, working.settings)
        const options = CircularTorusPcurve.#chordOptions(working.settings)
        const result = options
            ? TorusChordCache.resolveChord(circle, surface, firstParameter, lastParameter, scale, options, generate)
            : generate()
        if (result.pcurve) {
            return result.pcurve
        }
        return AnalyticPcurveInterpolation.buildInterpolatedToroidalPcurve(
            { ...working.circle, domain: [firstParameter, lastParameter] },
            working.surface,
            {
                ...working.settings,
                lengthUnitScale: 1
            }
        )
    }

    /**
     * Evaluates a retained circle parameter on its line pcurve.
     * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates with `controlPoints`, `origin`, `direction`.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number[]} New `[u, v]` point of the pcurve at `parameter`.
     */
    static evaluate(pcurve, parameter) {
        if (pcurve.controlPoints) {
            return BsplineCurve.evaluatePoint(pcurve, parameter).slice(0, 2)
        }
        // Generic projected straight curves may carry a third padding coordinate.
        // 2D line exposes only XY; retaining padding can introduce NaN into
        // Wire ordering's endpoint distance and scramble the classifier.
        // The literal performs the same reads and `origin + parameter * direction` per axis, U first,
        // as a map over the two axes. An optimized map returns holey double storage, and torus range
        // replay reads these UVs through the polygon classifiers, where each holey load boxes a number.
        return [pcurve.origin[0] + parameter * pcurve.direction[0], pcurve.origin[1] + parameter * pcurve.direction[1]]
    }

    /**
     * Preserves the original geometry-copy and option-spread order, including foreign accessors.
     * @param {object} surface Support surface descriptor for this operation with `origin`, `majorRadius`, `minorRadius`.
     * @param {object} circle Input circle supplying `origin`, `radius`.
     * @param {object} settings Meshing settings for the current face or occurrence with `workingModelPrecision`, `modelPrecision`.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {{ surface: unknown, circle: unknown, settings: unknown }} Toroidal context.
     */
    static #prepareToroidalContext(surface, circle, settings, scale) {
        if (scale === 1) {
            return { surface, circle, settings }
        }
        return {
            surface: {
                ...surface,
                origin: surface.origin.map((v) => v * scale),
                majorRadius: surface.majorRadius * scale,
                minorRadius: surface.minorRadius * scale
            },
            circle: { ...circle, origin: circle.origin.map((v) => v * scale), radius: circle.radius * scale },
            settings: { ...settings, modelPrecision: Number(settings.workingModelPrecision) || Number(settings.modelPrecision) * scale }
        }
    }

    /**
     * Reads only the line fitting operands without executing caller accessors or coercion hooks.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @returns {{}|null} Value, or null when unavailable.
     */
    static #chordOptions(settings) {
        if (!settings || ![Object.prototype, null].includes(Object.getPrototypeOf(settings))) {
            return null
        }
        const values = {}
        for (const key of ['modelPrecision', 'endpointProjectionSeeds', 'endpointProjectionCache', 'debugNewton']) {
            const descriptor = Object.getOwnPropertyDescriptor(settings, key)
            if (!descriptor) {
                if (key in settings) {
                    return null
                }
                values[key] = undefined
            } else {
                if (!('value' in descriptor)) {
                    return null
                }
                values[key] = descriptor.value
            }
        }
        if (values.modelPrecision != null && !['number', 'string'].includes(typeof values.modelPrecision)) {
            return null
        }
        if (values.debugNewton === true) {
            return null
        }
        return values
    }

    /**
     * Checks line fitting's repaired circular chord, independently of its later approximation.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {unknown} circle Circle used by the operation.
     * @param {number} firstParameter First parameter used by the operation.
     * @param {number} lastParameter Last parameter used by the operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `modelPrecision`.
     * @returns {object} Circular toroidal chord.
     */
    static #buildCircularToroidalChord(surface, circle, firstParameter, lastParameter, settings) {
        const step = (lastParameter - firstParameter) / (CircularTorusPcurve.#CONTROL_POINT_COUNT - 1)
        const parameters = [firstParameter, firstParameter + step, firstParameter + (CircularTorusPcurve.#CONTROL_POINT_COUNT - 2) * step, lastParameter]
        const { probes, savedIndex, savedUv: saved } = projectToroidalEndpointProbes(circle, surface, parameters, settings)
        // Seeded surface projection returns canonical analytic torus coordinates
        // even after an endpoint-cache hit. Line fitting alone applies the saved endpoint's window.
        // Centering a second period at the cached UV introduces an extra rounded translation.
        const canonical = TorusChordCache.isCollectingProbes() ? probes.map((uv) => uv.slice()) : null
        for (let axis = 0; axis < 2; axis += 1) {
            BsplinePcurveWalk.unwrapEndpointProbes(probes, axis, TAU, savedIndex, saved?.[axis] ?? 0)
        }
        if (canonical) {
            const expected = probes.map((uv) => uv.slice())
            const scratch = canonical.map((uv) => uv.slice())
            // Analytic projection from the previous UV returns point projection.
            // Only line fitting's last accepted hint enters periodic repair. Compare the
            // exact repaired endpoints consumed by the chord and retained cache;
            // overwritten hints and unexported interior probes need not be identical.
            TorusChordCache.recordHintCheck(
                (lastIndex, hint) => {
                    if (lastIndex >= canonical.length) {
                        return false
                    }
                    for (let index = 0; index < 4; index++) {
                        scratch[index][0] = canonical[index][0]
                        scratch[index][1] = canonical[index][1]
                    }
                    const probeIndex = lastIndex
                    for (let axis = 0; axis < 2; axis++) {
                        BsplinePcurveWalk.unwrapEndpointProbes(scratch, axis, TAU, probeIndex, hint?.[axis] ?? 0)
                    }
                    for (const index of [0, 3]) {
                        for (let axis = 0; axis < 2; axis++) {
                            if (!Object.is(scratch[index][axis], expected[index][axis])) {
                                return false
                            }
                        }
                    }
                    return true
                },
                3 * (32 + 4 * 32 + 4 * 2 * 8) + 128
            )
        }
        const delta = probes[3].map((value, axis) => value - probes[0][axis])
        const length = Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1])
        const parameterSpan = lastParameter - firstParameter
        // The normal-line check distinguishes a true linear projection from a chord
        // through endpoint UVs. Use the unnormalized source-parameter slope during this check.
        const samples = Array.from({ length: CircularTorusPcurve.#CONTROL_POINT_COUNT }, (unused, index) => {
            const parameter = index === CircularTorusPcurve.#CONTROL_POINT_COUNT - 1 ? lastParameter : firstParameter + index * step
            return { parameter, point: AnalyticGeometry.evaluateCirclePoint(circle, parameter) }
        })
        if (
            !checkAnalyticEndpointLineSamples(surface, probes[0], probes[3], samples, {
                modelPrecision: Number(settings?.modelPrecision) || 1e-7
            }).accepted
        ) {
            return { pcurve: null }
        }
        const direction = delta.map((value) => value / length)
        // line fitting accepts a straight UV chord even when it is not parameterized by
        // UV arc length. Its final branch preserves the original 3D parameter span
        // in a degree-one B-spline instead of normalizing it into 2D line.
        const pcurve =
            Math.abs(length - parameterSpan) <= 1e-9
                ? {
                      origin: probes[0].map((value, axis) => value - firstParameter * direction[axis]),
                      direction
                  }
                : {
                      type: 'bspline_curve',
                      degree: 1,
                      controlPoints: [probes[0], probes[3]].map((uv) => [...uv, 0]),
                      knotVector: [firstParameter, firstParameter, lastParameter, lastParameter],
                      weights: null,
                      domain: [firstParameter, lastParameter]
                  }
        // Pcurve construction's next source edge sees the independent line fitting probes,
        // before normalized direction/origin arithmetic or later wire translations.
        Object.defineProperty(pcurve, 'projectionEndpointUvs', {
            value: Object.freeze([Object.freeze(probes[0].slice()), Object.freeze(probes[3].slice())])
        })
        return { pcurve }
    }
}

const TAU = Math.PI * 2
