import { TorusChordCache } from '../../chord-cache.mjs'
import { BsplineCurve } from '../../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { BsplinePcurveWalk } from '../../../bspline/projected-pcurves/projection-walk.mjs'
import { AnalyticPcurveInterpolation } from '../../../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { checkAnalyticEndpointLineSamples } from '../../../bspline/projected-pcurves/endpoints/line-check.mjs'
import { LengthUnitUtils } from '../../../../settings/length-unit-utils.mjs'
import {
    projectToroidalEndpointProbes,
    projectedLineSquareTolerance
} from '../../../bspline/projected-pcurves/endpoints/analytic-boundary-iso.mjs'
import { ProjectedPcurveEvaluation } from '../../../bspline/projected-pcurves/iso-pcurve.mjs'
import { resolvePcurveParameterBasis, trimMatchingDomainPcurve } from '../../../pcurves/shared-parameters.mjs'
import { PcurveWireOrder } from '../../../pcurves/wire-order.mjs'
import { PeriodicReplacementRange } from '../../../periodic/seam-edge-sampling.mjs'
import { WorkingPoint } from '../../../geometry/working-point.mjs'
import { PlanarGeometry } from '../../../planar/geometry-utils.mjs'
import { evaluateProjectionCurveEndpoints } from '../../../bspline/rails/rail-pcurves.mjs'
import { Trigonometry } from '../../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { Vector3 } from '../../../../../brep/placement/vector3-utils.mjs'
import { C1CurveApproximation } from '../../../pcurves/ellipse-pcurves.mjs'
import { CircularArcApproximation, TorusSeamPlacement } from '../missing-seam.mjs'
import { TorusFacePcurveContext } from './face-pcurve-context.mjs'
import { adjustPeriodicParameterRange } from '../../../../../brep/curves/curve-transfer.mjs'
import { resolvePeriodicLineCutParameters } from '../../../periodic/seam-cuts.mjs'
import { LongLists } from '../../../../../runtime/data-utils.mjs'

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

/** Aligns and samples retained torus wire pcurves. */
export class TorusPcurveWire {
    /**
     * Evaluates a stored analytic or B-spline torus pcurve at its retained curve parameter.
     * @param {{ origin: unknown[], direction: number[] }} pcurve Curve descriptor in the owning surface’s UV coordinates.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {unknown} Value produced by the current toroidal pcurve.
     */
    static evaluatePcurve(pcurve, parameter) {
        return pcurve.controlPoints ? ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter) : CircularTorusPcurve.evaluate(pcurve, parameter)
    }

    /**
     * Returns the latitude at shell assembly's U cutting line. Line intersection parameters
     * averages both representations of a closed junction. An interior crossing
     * instead uses the actual line intersection, including the pcurve's V slope.
     * @param {{domain: number[], pcurve: object}} entry Full periodic latitude.
     * @param {number} seamU Longitude of the cutting line.
     * @param {number} [shiftV=0] Raw missing seam repair translation of the stored latitude.
     * @returns {number} Intersection parameter along the cutting line.
     */
    static intersectLatitudeAtSeam(entry, seamU, shiftV = 0) {
        const [first, last] = entry.domain
        const pcurve = shiftV ? { ...entry.pcurve, origin: [entry.pcurve.origin[0], entry.pcurve.origin[1] + shiftV] } : entry.pcurve
        const ends = [first, last].map((parameter) => TorusPcurveWire.evaluatePcurve(pcurve, parameter))
        const difference = ends[0][0] - seamU
        if (Math.abs(difference - TAU * Math.round(difference / TAU)) < 1e-9) {
            return 0.5 * (ends[0][1] + ends[1][1])
        }
        let parameter = (seamU - pcurve.origin[0]) / pcurve.direction[0]
        while (parameter < first) {
            parameter += TAU
        }
        while (parameter > last) {
            parameter -= TAU
        }
        return TorusPcurveWire.evaluatePcurve(pcurve, parameter)[1]
    }

    /**
     * Translates the actual pcurve coefficients before reevaluating its retained polygon.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with pcurve, `replacementChains`.
     * @param {number[]} shift Shift used by the operation.
     * @returns {void}
     */
    static translatePcurveChain(chain, shift) {
        for (const child of chain.replacementChains ?? []) {
            TorusPcurveWire.translatePcurveChain(child, shift)
        }
        const curve = chain.pcurve
        chain.pcurve = curve.controlPoints
            ? { ...curve, controlPoints: curve.controlPoints.map((point) => [point[0] + shift[0], point[1] + shift[1], point[2] ?? 0]) }
            : { ...curve, origin: curve.origin.map((value, axis) => value + shift[axis]) }
        for (const sample of chain) {
            sample.pcurve = chain.pcurve
            sample.uv = TorusPcurveWire.evaluatePcurve(chain.pcurve, sample.parameter)
        }
    }

    /**
     * Applies periodic wire shift correction for a non-degenerate wire on a doubly periodic torus.
     * Join shifts precede the whole-wire shift derived from starts and parametric midpoints.
     * Keeping the successive coefficient translations preserves their rounding history.
     * @param {object[]} chains Pcurve polygons in topological wire order.
     * @returns {void}
     */
    static alignPeriodicPcurveWire(chains) {
        let stop = chains.length - 1
        let changed = false
        let finished = chains.length === 0
        const endpointBox = []
        for (let index = 0; !finished; index = (index + 1) % chains.length) {
            finished = index === stop
            const previousChain = chains[(index + chains.length - 1) % chains.length]
            const previous = TorusPcurveWire.#evaluateUnderlyingToroidalPcurve(previousChain.pcurve, previousChain.at(-1).parameter)
            const current = TorusPcurveWire.#evaluateUnderlyingToroidalPcurve(chains[index].pcurve, chains[index][0].parameter)
            endpointBox.push(previous)
            const shift = current.map((value, axis) =>
                Math.abs(value - previous[axis]) > TAU * 0.8 ? TAU * Math.round((previous[axis] - value) / TAU) : 0
            )
            if (
                current.some((value, axis) => Math.abs(value - previous[axis]) > TAU * 0.2 && Math.abs(value - previous[axis]) <= TAU * 0.8) &&
                stop === chains.length - 1
            ) {
                stop = index
            }
            if (shift.some((value) => value !== 0)) {
                TorusPcurveWire.translatePcurveChain(chains[index], shift)
                changed = true
            }
        }
        if (!endpointBox.length) {
            return
        }
        if (
            !changed &&
            [0, 1].every((axis) => {
                const values = endpointBox.map((uv) => uv[axis])
                return Math.abs(LongLists.minimum(values) + LongLists.maximum(values) - TAU) < TAU
            })
        ) {
            return
        }
        const points = chains.flatMap((chain) => [
            TorusPcurveWire.#evaluateUnderlyingToroidalPcurve(chain.pcurve, chain[0].parameter),
            TorusPcurveWire.#evaluateUnderlyingToroidalPcurve(chain.pcurve, (chain[0].parameter + chain.at(-1).parameter) * 0.5)
        ])
        const shift = [0, 1].map((axis) => {
            const values = points.map((point) => point[axis])
            const midpoint = (LongLists.minimum(values) + LongLists.maximum(values)) * 0.5
            // Nearest periodic offset leaves exact half-period ties unchanged.
            // Math.round((pi-midpoint)/period) incorrectly moves a zero latitude to 2*pi.
            const difference = midpoint - Math.PI
            if (Math.abs(difference) <= Math.PI) {
                return 0
            }
            return (difference > 0 ? -TAU : TAU) * Math.floor(Math.abs(difference) / TAU + 0.5)
        })
        if (shift.some((value) => value !== 0)) {
            for (const chain of chains) {
                TorusPcurveWire.translatePcurveChain(chain, shift)
            }
        }
    }

    /**
     * Repairs a wire whose missing pcurves were generated during STEP transfer.
     * Wire repair first calls periodic wire shift correction inside edge curve repair; because
     * pcurve creation sets Fixed, its subsequent notched edge repair block calls it again
     *. These coefficient translations must remain separate.
     * @param {object[]} chains Newly projected pcurve chains in topological wire order.
     * @returns {void}
     */
    static healProjectedPcurveWire(chains) {
        TorusPcurveWire.alignPeriodicPcurveWire(chains)
        TorusPcurveWire.alignPeriodicPcurveWire(chains)
    }

    /**
     * Evaluates 2D curve point evaluation during healing, before adaptor-cache meshing.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `controlPoints`, `parameterUnitScale`.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {unknown} Value produced by the current underlying toroidal pcurve.
     */
    static #evaluateUnderlyingToroidalPcurve(curve, parameter) {
        return curve.controlPoints
            ? BsplineCurve.evaluateParametricPosition(
                  resolvePcurveParameterBasis(curve), parameter * (curve.parameterUnitScale ?? 1), { clampParameter: false }
              ).slice(0, 2)
            : CircularTorusPcurve.evaluate(curve, parameter)
    }
}

/**
 * Projects the physical circular children already installed by topology replacement on this torus.
 * Wire splitting stores children in forward 3D curve order. Topology replacement composes the receiving edge
 * orientation onto each child, then ordered wire data applies its containing wire's orientation.
 * @param {object} source Oriented parent circle and its source domain.
 * @param {object} history Preceding owners' ordered cuts and working vertices.
 * @param {object} surface Toroidal support.
 * @param {object} settings Working units and projection precision.
 * @param {boolean} reverseWire Whether the containing forward-face wire is reversed.
 * @returns {object[]|null} Repaired physical occurrences in the source wire's orientation.
 */
export function projectToroidalReplacementCircles(source, history, surface, settings, reverseWire) {
    const scale = Number(settings.lengthUnitScale) || 1
    const precision =
        Number(settings.workingRepairPrecision) || (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7) * scale
    const squaredTolerance = projectedLineSquareTolerance(precision)
    const edgeReversed = source.edge.curveMatchesEdgeOrientation === false
    const vertices = edgeReversed ? [source.edge.end, source.edge.start] : [source.edge.start, source.edge.end]
    const pieces = PeriodicReplacementRange.applyCircleRangeReplacements([{ domain: source.domain, sourceDomain: source.domain, vertices }], history)
    if (!pieces.some((piece) => piece.wasCut)) {
        return null
    }

    const reverse = edgeReversed !== reverseWire
    if (reverseWire) {
        pieces.reverse()
    }
    const workingVertices = pieces.map((piece) => {
        const endpoints = piece.vertices.map((point) => WorkingPoint.read(point, scale) ?? point.map((value) => value * scale))
        return reverse ? endpoints.reverse() : endpoints
    })
    // Wire reordering measures the physical vertices before pcurve construction visits the pcurves.
    const starts = workingVertices.map((pair) => pair[0])
    const ends = workingVertices.map((pair) => pair[1])
    const order = PcurveWireOrder.resolveSpatialWireOrder(starts, ends)
    const chains = []
    let cache = []
    for (const occurrence of order) {
        const { domain, sourceDomain } = pieces[Math.abs(occurrence) - 1]
        const { first, last } = evaluateProjectionCurveEndpoints(source.curve, domain, scale)
        const points = [first, last]
        const seeds = points.map((point) => cache.find((end) => PlanarGeometry.squaredDistance3D(end.point, point) < squaredTolerance)?.uv)
        const pcurve = CircularTorusPcurve.describe(surface, source.curve, ...domain, {
            ...settings,
            modelPrecision: precision / scale,
            workingModelPrecision: precision,
            endpointProjectionSeeds: seeds,
            endpointProjectionCache: cache
        })
        if (!pcurve || pcurve.controlPoints) {
            return null
        }
        const firstDistance = cache.length ? Math.sqrt(PlanarGeometry.squaredDistance3D(cache[0].point, first)) : Infinity
        const lastDistance = cache.length ? Math.sqrt(PlanarGeometry.squaredDistance3D(cache[0].point, last)) : Infinity
        cache = points.map((point, index) => ({ point, uv: pcurve.projectionEndpointUvs[index] }))
        if (!(lastDistance < 1e-7 && firstDistance > lastDistance)) {
            cache.reverse()
        }

        const parameters = reverse !== (occurrence < 0) ? domain.toReversed() : domain
        const chain = parameters.map((parameter) => ({ parameter, uv: CircularTorusPcurve.evaluate(pcurve, parameter) }))
        Object.assign(chain, { pcurve, domain, sourceDomain, curve: source.curve, edge: source.edge })
        chains.push(chain)
    }
    TorusPcurveWire.healProjectedPcurveWire(chains)
    if (reverseWire) {
        chains.reverse()
        for (const chain of chains) {
            chain.reverse()
        }
    }
    return chains
}

/** Builds the circular U and V isoparametric curves of a torus. */
export class TorusIsoCircle {
    /**
     * Builds curve-on-surface evaluator's circle for a horizontal torus pcurve.
     * Constant-V circle of the torus constructs two orthonormal frame placements before the adaptor rotates
     * the circle by the pcurve origin. Keeping these operations preserves its frame arithmetic.
     *
     * @param {object} surface Torus placement and radii.
     * @param {number[]} pcurveOrigin Origin of the unit +U pcurve line.
     * @returns {{origin: number[], xAxis: number[], yAxis: number[], zAxis: number[], radius: number}} Circle frame.
     */
    static buildVIsoCircle(surface, pcurveOrigin) {
        let frame = TorusIsoCircle.#buildOrthonormalFrame(surface)
        const displacement = surface.minorRadius * Trigonometry.sin(pcurveOrigin[1])
        frame.origin = frame.origin.map((value, axis) => value + displacement * surface.zAxis[axis])
        let radius = surface.majorRadius + surface.minorRadius * Trigonometry.cos(pcurveOrigin[1])
        if (radius < 0) {
            frame.xAxis = frame.xAxis.map((value) => -value)
            frame.yAxis = frame.yAxis.map((value) => -value)
            radius = -radius
        }
        frame = TorusIsoCircle.#buildOrthonormalFrame(frame)
        const rotationAxis = TorusIsoCircle.#normalizeDirection(Vector3.cross(surface.xAxis, surface.yAxis))
        const matrix = TorusIsoCircle.#buildRotationMatrix(rotationAxis, pcurveOrigin[0])
        const translatedOrigin = TorusIsoCircle.#multiplyMatrix(
            matrix,
            surface.origin.map((value) => -value)
        ).map((value, axis) => value + surface.origin[axis])
        const origin = TorusIsoCircle.#multiplyMatrix(matrix, frame.origin).map((value, axis) => value + translatedOrigin[axis])
        // direction rotation multiplies the rotation matrix directly; orthonormal frame then rebuilds Z.
        const xAxis = TorusIsoCircle.#multiplyMatrix(matrix, frame.xAxis)
        const yAxis = TorusIsoCircle.#multiplyMatrix(matrix, frame.yAxis)
        return { origin, xAxis, yAxis, zAxis: TorusIsoCircle.#normalizeDirection(Vector3.cross(xAxis, yAxis)), radius }
    }

    /**
     * Builds constant-U circle of the torus and the vertical-line adaptor's subsequent circle rotation.
     * @param {object} surface Torus placement and radii.
     * @param {number[]} pcurveOrigin Origin of the unit +V pcurve line.
     * @returns {object} Minor-circle frame.
     */
    static buildUIsoCircle(surface, pcurveOrigin) {
        const radial = TorusIsoCircle.#normalizeDirection(
            surface.xAxis.map(
                (value, axis) => Trigonometry.cos(pcurveOrigin[0]) * value + Trigonometry.sin(pcurveOrigin[0]) * surface.yAxis[axis]
            )
        )
        const direction = TorusIsoCircle.#normalizeDirection(Vector3.cross(radial, surface.zAxis))
        const frame = TorusIsoCircle.#buildOrthonormalFrame({ origin: surface.origin, xAxis: radial, yAxis: Vector3.cross(direction, radial), zAxis: direction })
        frame.origin = frame.origin.map((value, axis) => value + radial[axis] * surface.majorRadius)
        const matrix = TorusIsoCircle.#buildRotationMatrix(frame.zAxis, pcurveOrigin[1])
        const translation = TorusIsoCircle.#multiplyMatrix(
            matrix,
            frame.origin.map((value) => -value)
        ).map((value, axis) => value + frame.origin[axis])
        const xAxis = TorusIsoCircle.#multiplyMatrix(matrix, frame.xAxis)
        const yAxis = TorusIsoCircle.#multiplyMatrix(matrix, frame.yAxis)
        return {
            origin: TorusIsoCircle.#multiplyMatrix(matrix, frame.origin).map((value, axis) => value + translation[axis]),
            xAxis,
            yAxis,
            zAxis: TorusIsoCircle.#normalizeDirection(Vector3.cross(xAxis, yAxis)),
            radius: surface.minorRadius
        }
    }

    /**
     * Reconstructs the right-handed frame returned by right-handed frame extraction.
     * @param {object} frame Input frame supplying `zAxis`, `xAxis`, `yAxis`.
     * @returns {{ origin: unknown, xAxis: unknown, yAxis: unknown, zAxis: unknown }} axis frame.
     */
    static #buildOrthonormalFrame(frame) {
        const direct = Vector3.dot(frame.zAxis, Vector3.cross(frame.xAxis, frame.yAxis)) > 0
        const zAxis = direct ? frame.zAxis.slice() : frame.zAxis.map((value) => -value)
        const xAxis = TorusIsoCircle.#normalizeDirection(Vector3.cross(zAxis, Vector3.cross(frame.xAxis, zAxis)))
        const yAxis = TorusIsoCircle.#normalizeDirection(Vector3.cross(zAxis, xAxis))
        return { origin: frame.origin.slice(), xAxis, yAxis, zAxis }
    }

    /**
     * Builds rotation matrix construction's normalized-axis Rodrigues matrix in arithmetic order.
     * @param {unknown} axis Axis used by the operation.
     * @param {number} angle Angle used by the operation.
     * @returns {number[][]} Rotation matrix.
     */
    static #buildRotationMatrix(axis, angle) {
        const [a, b, c] = TorusIsoCircle.#normalizeDirection(axis)
        const cosine = Trigonometry.cos(angle)
        const sine = Trigonometry.sin(angle)
        const complement = 1 - cosine
        const aa = a * a
        const bb = b * b
        const cc = c * c
        const ab = a * b
        const ac = a * c
        const bc = b * c
        return [
            [1 + complement * -(bb + cc), complement * ab - sine * c, complement * ac + sine * b],
            [complement * ab + sine * c, 1 + complement * -(aa + cc), complement * bc - sine * a],
            [complement * ac - sine * b, complement * bc + sine * a, 1 + complement * -(aa + bb)]
        ]
    }

    /**
     * Normalizes a unit direction cross-product result with its exact-unit fast path.
     * @param {number[]} vector Direction or displacement components used by the computation.
     * @returns {number[]} Direction components after normalization.
     */
    static #normalizeDirection(vector) {
        const squared = Vector3.dot(vector, vector)
        if (squared === 1) {
            return vector
        }
        const length = Math.sqrt(squared)
        return vector.map((value) => value / length)
    }

    /**
     * Multiplies a 3×3 matrix by a coordinate triple vector without regrouping products.
     * @param {number[][]} matrix Matrix used by the operation.
     * @param {unknown} vector Direction or displacement components used by the computation.
     * @returns {number[]} Value produced by the current operation.
     */
    static #multiplyMatrix(matrix, vector) {
        return matrix.map((row) => Vector3.dot(row, vector))
    }
}

/** Builds and approximates toroidal seam curves and isocurves. */
export class TorusSeamCurve {
    /**
     * Approximates the placed curve-on-surface created by shell assembly at a torus seam.
     * A parameter line at constant U traces a circle in the placed torus frame.
     * Sample that circle directly in working coordinates. Placing the poles of a unit
     * circle after fitting changes rounding at the seam and can change edge subdivision.
     * @param {object} surface Toroidal support in document coordinates.
     * @param {number} seamU Retained seam pcurve U coefficient.
     * @param {number} firstParameter First parameter of the 3D seam curve.
     * @param {number} lastParameter Last parameter of the 3D seam curve.
     * @param {object} settings Transfer units and meshing settings.
     * @param {number} [originV=0] Retained original-support pcurve V coefficient.
     * @returns {object} C1 B-spline descriptor in document coordinates.
     */
    static approximateSeamCurve(surface, seamU, firstParameter, lastParameter, settings, originV = 0) {
        return TorusSeamCurve.approximateIsoCurve(surface, [seamU, originV], 1, firstParameter, lastParameter, settings)
    }

    /**
     * Rebuilds an arbitrary translated torus isoline through boundary construction's C1 approximation.
     * @param {object} surface Toroidal support in document coordinates.
     * @param {number[]} origin Stored line-pcurve origin.
     * @param {number} varyingAxis Zero for a latitude, one for a meridian.
     * @param {number} firstParameter First retained edge parameter.
     * @param {number} lastParameter Last retained edge parameter.
     * @param {object} settings Working length units.
     * @returns {object} Placed B-spline curve descriptor.
     */
    static approximateIsoCurve(surface, origin, varyingAxis, firstParameter, lastParameter, settings) {
        const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
        const workingSurface = {
            ...surface,
            origin: surface.origin.map((value) => value * scale),
            majorRadius: surface.majorRadius * scale,
            minorRadius: surface.minorRadius * scale
        }
        const circle = (varyingAxis === 1 ? TorusIsoCircle.buildUIsoCircle : TorusIsoCircle.buildVIsoCircle)(workingSurface, origin)
        /**
         * Evaluates the circle recognized by curve-on-surface evaluator, in analytic curve evaluation arithmetic order.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @param {unknown} derivative Derivative used by the operation.
         * @returns {unknown} Value produced by the current operation.
         */
        const evaluate = (parameter, derivative) => {
            const cosine = circle.radius * Trigonometry.cos(parameter)
            const sine = circle.radius * Trigonometry.sin(parameter)
            return circle.origin.map((value, axis) =>
                derivative === 1
                    ? -sine * circle.xAxis[axis] + cosine * circle.yAxis[axis]
                    : cosine * circle.xAxis[axis] + sine * circle.yAxis[axis] + value
            )
        }
        const approximation = C1CurveApproximation.approximateC1Curve(firstParameter, lastParameter, evaluate, 1e-5)
        const workingCurve = {
            type: 'bspline_curve',
            degree: approximation.degree,
            domain: [firstParameter, lastParameter],
            knotVector: approximation.knots.flatMap((knot, index) => Array(approximation.multiplicities[index]).fill(knot)),
            controlPoints: approximation.controlPoints
        }
        return {
            ...workingCurve,
            maximumApproximationError: approximation.maximumError,
            workingUnitCurve: workingCurve,
            workingCurveScale: scale,
            controlPoints: approximation.controlPoints.map((point) => point.map((value) => value / scale))
        }
    }

    /**
     * Builds the 3D B-spline curve for a repaired torus seam.
     *
     * missing seam repair inserts the missing surface-isoline edge. 3D curve reconstruction
     * converts recognized linear isolines through curve to B-spline conversion with the exact
     * rational quasi-angular parameterization representation. The candidate must preserve the pcurve parameterization within the 1e-5
     * working-unit tolerance; otherwise piecewise polynomial approximation supplies the C1 fallback.
     *
     * @param {{origin: number[], xAxis: number[], yAxis: number[], zAxis: number[], majorRadius: number, minorRadius: number}} surface Toroidal surface descriptor.
     * @param {number} seamU Constant U parameter of the inserted seam.
     * @param {number} lowerV Lower V parameter.
     * @param {number} upperV Upper V parameter.
     * @param {boolean} [useGeneralApproximation=false] Whether the healed edge uses the general curve-on-surface approximation path.
     * @param {object} [settings={}] Meshing settings including source-to-length scale.
     * @param {number} [originV=0] Retained original-support pcurve V coefficient.
     * @returns {object|null} B-spline descriptor for the seam curve.
     * @internal
     */
    static buildMissingSeamCurve(
        surface,
        seamU,
        lowerV,
        upperV,
        useGeneralApproximation = false,
        settings = {},
        originV = 0
    ) {
        const sweep = upperV - lowerV
        if (surface?.type !== 'torus' || !Number.isFinite(lowerV) || !Number.isFinite(upperV) || sweep <= 1e-12 || sweep > Math.PI * 2 + 1e-9) {
            return null
        }

        if (useGeneralApproximation) {
            return TorusSeamCurve.approximateSeamCurve(surface, seamU, lowerV, upperV, settings, originV)
        }
        const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
        const workingSurface = {
            ...surface,
            origin: surface.origin.map((value) => value * scale),
            majorRadius: surface.majorRadius * scale,
            minorRadius: surface.minorRadius * scale
        }
        const circle = TorusIsoCircle.buildUIsoCircle(workingSurface, [seamU, 0])
        // The untrimmed torus exposes [0, 2*pi] in V while shell assembly builds the
        // new edge. The mesher clips the converted isoline to these surface bounds;
        // reparameterizing that clipped arc can then fail the correspondence check.
        const firstAngle = Math.max(lowerV + originV, 0)
        const lastAngle = Math.min(upperV + originV, Math.PI * 2)
        if (lastAngle - firstAngle < 1e-9) {
            return TorusSeamCurve.approximateSeamCurve(surface, seamU, lowerV, upperV, settings, originV)
        }
        const conversion = CircularArcApproximation.buildQuasiAngularCircularArcBspline(firstAngle, lastAngle)
        const controlPoints = conversion.controlPoints.map(([x, y]) =>
            circle.origin.map((value, axis) => circle.radius * x * circle.xAxis[axis] + circle.radius * y * circle.yAxis[axis] + value)
        )
        const candidate = {
            type: 'bspline_curve',
            degree: conversion.degree,
            domain: [lowerV, upperV],
            knotVector: Array(conversion.degree + 1)
                .fill(lowerV)
                .concat(Array(conversion.degree + 1).fill(upperV)),
            controlPoints,
            weights: conversion.weights
        }
        // Isoparametric 3D curve reconstruction accepts the converted isoline only after checking
        // all 24 parameter-corresponding samples in working units over 23 equal intervals.
        let maximumSquaredDeviation = 0
        for (let index = 0; index <= 23; index += 1) {
            const parameter = lowerV + ((upperV - lowerV) * index) / 23
            const point = BsplineCurve.evaluatePoint(candidate, parameter)
            const expected = AnalyticGeometry.evaluateSurface(workingSurface, [seamU, originV + parameter]).position
            const difference = point.map((value, axis) => value - expected[axis])
            maximumSquaredDeviation = Math.max(
                maximumSquaredDeviation,
                difference[0] * difference[0] + difference[1] * difference[1] + difference[2] * difference[2]
            )
        }
        return Math.sqrt(maximumSquaredDeviation) > 1e-5
            ? TorusSeamCurve.approximateSeamCurve(surface, seamU, lowerV, upperV, settings, originV)
            : {
                  ...candidate,
                  workingUnitCurve: candidate,
                  workingCurveScale: scale,
                  controlPoints: candidate.controlPoints.map((point) => point.map((value) => value / scale))
              }
    }
}

/** Composes transferred pcurves across the toroidal periodic seam. */
export class ComposedTorusPcurves {
    static #PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

    /**
     * Composes the two U-open wires and the two pcurves of their shared seam.
     * Uses wire segmentation, shell wire collection and wire assignment to surface patches order. Originals are read-only.
     * @param {object[]} wires Projected wires before face repair's translations.
     * @param {number} seamU Selected meridian.
     * @param {number[]} seamRange Increasing physical seam range.
     * @param {number[]} contacts Intersected V on each original wire after its raw translation.
     * @param {object} placement Signed windings, raw translations and rectangular V bounds.
     * @returns {object|null} Ordered retained occurrences, physical seam and both UV representations.
     */
    static composeToroidalPcurves(wires, seamU, seamRange, contacts, placement) {
        const trimU = adjustPeriodicParameterRange([seamU, seamU + TAU], [0, TAU])
        const [first, other] = wires.map((wire, index) => ComposedTorusPcurves.#orientWorkingWire(wire, trimU[0], contacts[index], placement.shifts[index]))
        const [firstWinding, secondWinding] = placement.openings
        const second = firstWinding === secondWinding ? ComposedTorusPcurves.#reverseOccurrences(other) : other
        const firstCut = ComposedTorusPcurves.#cutOccurrence(first, trimU[0], contacts[0])
        const secondCut = ComposedTorusPcurves.#cutOccurrence(second, trimU[0], contacts[1])
        if (firstCut < 0 || secondCut < 0) {
            return null
        }

        const highU = trimU[0] + (trimU[1] - trimU[0])
        const rightward = firstWinding > 0
        const outgoing = ComposedTorusPcurves.#makeOccurrence({ type: 'line', origin: [rightward ? highU : trimU[0], 0], direction: [0, 1] }, seamRange, contacts[0] < contacts[1])
        const incoming = ComposedTorusPcurves.#makeOccurrence({ type: 'line', origin: [rightward ? trimU[0] : highU, 0], direction: [0, 1] }, seamRange, contacts[1] < contacts[0])
        const ordered = [
            ...first.slice(0, firstCut + 1), outgoing,
            ...second.slice(secondCut + 1), ...second.slice(0, secondCut + 1), incoming,
            ...first.slice(firstCut + 1)
        ]
        TorusPcurveWire.alignPeriodicPcurveWire(ordered)
        // Pcurve reassignment removes the outgoing occurrence from the original surface
        // before 3D edge curve reconstruction reads its remaining representation. Retain both coefficients.
        const curveOrigin = incoming.pcurve.origin.slice()
        const bounds = TorusFacePcurveContext.wireBounds(ordered)
        const shift = [trimU, placement.trimV].map(([lower, upper], axis) =>
            TorusSeamPlacement.adjustTorusParameterByPeriod(0.5 * (bounds[axis][0] + bounds[axis][1]), 0.5 * (lower + upper), upper - lower)
        )
        for (const part of ordered) {
            if (shift[0] || shift[1]) {
                TorusPcurveWire.translatePcurveChain(part, shift)
            }
            if (part.meshDomain?.some((value, axis) => Math.abs(value - part.domain[axis]) > 1e-7)) {
                part.pcurve = trimMatchingDomainPcurve(part.pcurve, part.domain, part.meshDomain, 1e-7)
            }
        }
        return { ordered, seams: [outgoing, incoming].sort((a, b) => a.pcurve.origin[0] - b.pcurve.origin[0]), curveOrigin }
    }

    /**
     * Builds the two oriented endpoints of a detached pcurve occurrence on the original torus.
     * @param {{ type: string, origin: number[], direction: number[] }} pcurve Curve descriptor in the owning surface’s UV coordinates.
     * @param {number[]} domain Admissible parameter range for the operation.
     * @param {boolean} forward Whether to use the forward traversal direction.
     * @param {unknown} source Source used by the operation.
     * @param {number[]} meshDomain Mesh domain used by the operation.
     * @returns {unknown} Value produced by the current occurrence.
     */
    static #makeOccurrence(pcurve, domain, forward, source, meshDomain) {
        const endpoints = (forward ? domain : domain.toReversed()).map((parameter) => ({ parameter, uv: TorusPcurveWire.evaluatePcurve(pcurve, parameter) }))
        return Object.assign(endpoints, { pcurve, domain, source, meshDomain })
    }

    /**
     * Reverses the topology while retaining each physical curve's increasing storage range.
     * @param {unknown[]} occurrences Input occurrences supplying `toReversed`.
     * @returns {unknown} Value produced by the current operation.
     */
    static #reverseOccurrences(occurrences) {
        return occurrences.toReversed().map((part) =>
            ComposedTorusPcurves.#makeOccurrence(part.pcurve, part.domain, part[0].parameter > part.at(-1).parameter, part.source, part.meshDomain)
        )
    }

    /**
     * Splits one projected circle at the chosen meridian, then copies its physical range.
     * @param {unknown} source Source used by the operation.
     * @param {unknown[]} child Input child supplying pcurve, `curve`, `domain`.
     * @param {unknown} seamU Seam u used by the operation.
     * @param {number} contact Contact used by the operation.
     * @param {unknown} shiftV Shift v used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #splitOccurrence(source, child, seamU, contact, shiftV) {
        const pcurve = { type: child.pcurve.controlPoints ? 'bspline_curve' : 'line', ...child.pcurve }
        const isCircle = child.curve.type === 'circle'
        const domain = child.domain
        const cuts = isCircle && pcurve.direction && Math.abs(pcurve.direction[1]) < ComposedTorusPcurves.#PARAMETRIC_COINCIDENCE_TOLERANCE
            ? resolvePeriodicLineCutParameters(pcurve, domain, seamU).filter((parameter) =>
                  Math.abs(TorusPcurveWire.evaluatePcurve(pcurve, parameter)[1] + shiftV - contact) < ComposedTorusPcurves.#PARAMETRIC_COINCIDENCE_TOLERANCE
              ).sort((a, b) => a - b)
            : []
        const limits = [domain[0], ...cuts, domain[1]]
        const parts = limits.slice(1).map((last, index) => {
            const interval = cuts.length ? PeriodicReplacementRange.copyEdgeReplacementRange(...domain, limits[index], last) : domain
            // Wire assignment to surface patches copies even an uncut edge. Its upper endpoint goes through
            // Edge range copy before the mesher normalizes a periodic 3D curve.
            const meshDomain = isCircle
                ? PeriodicReplacementRange.copyRange(...interval, ...interval, TAU)
                : PeriodicReplacementRange.copyEdgeReplacementRange(...interval, ...interval)
            const occurrence = ComposedTorusPcurves.#makeOccurrence(pcurve, interval, true, source, meshDomain)
            if (shiftV) {
                TorusPcurveWire.translatePcurveChain(occurrence, [0, shiftV])
            }
            return occurrence
        })
        return child[0].parameter > child.at(-1).parameter ? ComposedTorusPcurves.#reverseOccurrences(parts) : parts
    }

    /**
     * Opens a connected wire at its first preexisting topology replacement child in forward-face traversal.
     * @param {{chains: object[], reverseWorkingWire?: boolean}} wire Retained working pcurves in the source traversal order.
     * @param {number} seamU Selected meridian in radians.
     * @param {number} contact V parameter at the meridian intersection.
     * @param {number} shiftV Raw V translation needed to place this wire in the chosen periodic chart.
     * @returns {{uv: number[]}[][]} Pcurve occurrences split at the cut, in forward-face traversal order.
     */
    static #orientWorkingWire(wire, seamU, contact, shiftV) {
        // Keep preexisting topology replacement children distinct through periodic cutting.
        // Their order determines which physical occurrence owns the cut vertex.
        const parts = wire.chains.flatMap((source) =>
            (source.replacementChains ?? [source]).flatMap((child) => ComposedTorusPcurves.#splitOccurrence(source, child, seamU, contact, shiftV))
        )
        return wire.reverseWorkingWire ? ComposedTorusPcurves.#reverseOccurrences(parts) : parts
    }

    /**
     * Finds the physical occurrence ending at the chosen cut vertex in the periodic chart.
     * @param {{uv: number[]}[][]} wire Ordered pcurve sample chains, with a directed end for each occurrence.
     * @param {number} seamU Selected meridian, modulo the torus U period.
     * @param {number} contact V parameter of the intersection.
     * @returns {number} Index of the occurrence ending at the cut, or -1 if no endpoint matches in both axes.
     */
    static #cutOccurrence(wire, seamU, contact) {
        return wire.findIndex((part) => {
            const [u, v] = part.at(-1).uv
            const difference = u - seamU
            return Math.abs(difference - TAU * Math.round(difference / TAU)) < ComposedTorusPcurves.#PARAMETRIC_COINCIDENCE_TOLERANCE && Math.abs(v - contact) < ComposedTorusPcurves.#PARAMETRIC_COINCIDENCE_TOLERANCE
        })
    }
}
