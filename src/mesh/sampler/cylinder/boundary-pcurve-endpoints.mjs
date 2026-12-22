import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'

/** Aligns cylinder pcurve endpoints and translates them through periodic charts. */
export class CylinderBoundaryPcurves {
    /** Working-unit point read once by WorkingUv.fromWorkingPoint, which copies both ordinates. */
    static #workingUv = [0, 0]

    /**
     * Applies periodic wire shift correction for one periodic coordinate of connected pcurves.
     *
     * Both axial lines and coaxial circles project to 2D line. STEP transfer shifts
     * an entire pcurve by a period before mesh repair joins its endpoints. Copying an
     * endpoint before this operation can connect opposite sides of a semicircular wire.
     *
     * @param {{position: number[], uv: number[]}[][]} chains Connected chains in topological order.
     * @param {number|number[]} [axis=0] Periodic coordinate, or both coordinates for a torus.
     * @param {{period?: number, center?: number}} [options={}] Natural periodic range for other closed supports.
     * @returns {{position: number[], uv: number[]}[][]} Copied chains on the periodic branch.
     */
    static alignCircularCylinderPcurvePeriods(chains, axis = 0, options = {}) {
        const result = chains.map((samples) => samples.map((sample) => ({ ...sample, uv: WorkingUv.clone(sample.uv) })))
        return CylinderBoundaryPcurves.alignOwnedCircularCylinderPcurvePeriods(result, axis, options)
    }

    /**
     * Repairs exclusively owned chains through consecutive periodic wire shift correction passes.
     * Wire repair reads the retained endpoints and midpoint box, then
     * replaces translated pcurves on its working wire. Callers own every sample and
     * UV array; borrowed coefficients remain unchanged because translation copies
     * the curve. Use the copying wrapper when the input belongs to another owner.
     *
     * A curve translated earlier in the same repair is held only by the samples of
     * the chain it was created for. A later translation of that chain may therefore
     * reuse its private pole arrays; see translateOrderedPcurveChain. Callers that run
     * consecutive periodic wire shift correction passes over the same chains can share `ownedPcurves`
     * across those passes when no intermediate curve escapes between them.
     * @param {object[][]} result Privately owned chains, samples and UV arrays.
     * @param {number|number[]} [axis=0] Periodic coordinate, or both coordinates for a torus.
     * @param {{period?:number,center?:number,retainWorkingUvs?:boolean,ownedPcurves?:Map<object, object[]>|null}} [options={}] Period,
     * natural center, working-UV ownership and the translation records of the caller's repair scope. Without records, the scope is this call.
     * @returns {object[][]} The same chains after coefficient and endpoint repair.
     */
    static alignOwnedCircularCylinderPcurvePeriods(result, axis = 0, options = {}) {
        if (result.length === 0 || result.some((samples) => samples.length < 2)) {
            return result
        }
        // Curves created by translations of this repair, created on the first translation. A junction
        // translation followed by the box translation of the same chain copies the source coefficients once.
        let ownedPcurves = options.ownedPcurves ?? null
        const period = options.period ?? Math.PI * 2
        const center = options.center ?? Math.PI
        const lower = center - 0.5 * period
        const upper = center + 0.5 * period
        const retainWorkingUvs = options.retainWorkingUvs !== false
        const axes = Array.isArray(axis) ? axis : [axis]
        const junctionMin = [Infinity, Infinity]
        const junctionMax = [-Infinity, -Infinity]
        const lastIndex = result.length - 1
        let stop = lastIndex
        let joined = false
        for (let index = 0; ; index = (index + 1) % result.length) {
            const previous = result[index === 0 ? lastIndex : index - 1]
            const current = result[index]
            const end = index === stop
            const previousUv = previous[previous.length - 1].uv
            const currentUv = current[0].uv
            for (let axisIndex = 0; axisIndex < axes.length; axisIndex += 1) {
                const coordinate = axes[axisIndex]
                const previousEnd = previousUv[coordinate]
                junctionMin[coordinate] = Math.min(junctionMin[coordinate], previousEnd)
                junctionMax[coordinate] = Math.max(junctionMax[coordinate], previousEnd)
                const difference = currentUv[coordinate] - previousEnd
                if (Math.abs(difference) > period - 0.2 * period) {
                    const shift = (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
                    ownedPcurves ??= new Map()
                    CylinderBoundaryPcurves.translateOrderedPcurveChain(current, shift, coordinate, retainWorkingUvs, ownedPcurves)
                    joined = true
                } else if (Math.abs(difference) > 0.2 * period && stop === lastIndex) {
                    // Periodic wire shift correction revisits the wire up to the first incomplete join.
                    stop = index
                }
            }
            if (end) {
                break
            }
        }
        // Periodic wire shift correction first boxes just the previous edge ends, before any junction
        // translation. A continuous wire already in the natural range keeps its
        // coefficients, even when its first/midpoint box would select another turn.
        if (!joined && axes.every((coordinate) => Math.abs(junctionMin[coordinate] + junctionMax[coordinate] - lower - upper) < period)) {
            return result
        }
        for (let axisIndex = 0; axisIndex < axes.length; axisIndex += 1) {
            const coordinate = axes[axisIndex]
            let minimum = Infinity
            let maximum = -Infinity
            for (let chainIndex = 0; chainIndex < result.length; chainIndex += 1) {
                const samples = result[chainIndex]
                const first = samples[0]
                const last = samples[samples.length - 1]
                const parameter = 0.5 * (first.parameter + last.parameter)
                const midpoint =
                    first.pcurve && Number.isFinite(parameter)
                        ? first.pcurve.type === 'line'
                            ? StraightPcurve.evaluatePcurveCoordinate(first.pcurve, parameter, coordinate)
                            : ProjectedPcurveEvaluation.evaluateParameters(first.pcurve, parameter, false)[coordinate]
                        : (first.uv[coordinate] + last.uv[coordinate]) / 2
                minimum = Math.min(minimum, first.uv[coordinate], midpoint)
                maximum = Math.max(maximum, first.uv[coordinate], midpoint)
            }
            const difference = 0.5 * (minimum + maximum) - center
            if (Math.abs(difference) > period / 2) {
                const shift = (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
                ownedPcurves ??= new Map()
                for (let chainIndex = 0; chainIndex < result.length; chainIndex += 1) {
                    CylinderBoundaryPcurves.translateOrderedPcurveChain(
                        result[chainIndex],
                        shift,
                        coordinate,
                        retainWorkingUvs,
                        ownedPcurves
                    )
                }
            }
        }
        return result
    }

    /**
     * Translates a stored pcurve before evaluating its retained tessellation parameters.
     *
     * Periodic wire shift correction transforms 2D curve coefficients before meshing samples it.
     * Adding and removing a period on already evaluated UVs loses significant bits and can change
     * the Delaunay diagonal of a cocircular cell even when the final pcurve origin is unchanged.
     *
     * Every translation returns a new curve object with new pole containers, so span caches keyed by
     * the previous curve or pole array are never consulted for the translated coefficients. When the
     * source was created by an earlier translation recorded in `ownedPcurves`, and every sample that
     * received it belongs to this chain, nothing else can observe its private pole arrays: each
     * `pole[axis] += shift` is then applied in place. That is the same binary64 addition the copying
     * path applies to `pole.slice()`, and this call replaces the source on all of its holders.
     * @param {object[]} samples Parameterized pcurve samples in topological order.
     * @param {number} shift Angular translation in the selected periodic coordinate.
     * @param {number} [axis=0] Periodic coordinate index.
     * @param {boolean} [retainWorkingUvs=true] Preserve working-unit samples for subsequent projection or meshing.
     * @param {Map<object, object[]>|null} [ownedPcurves=null] Curves created by earlier translations of the caller's repair scope,
     * each mapped to the samples it was assigned to. The new curve is recorded here. Null copies every coefficient.
     * @returns {void}
     */
    static translateOrderedPcurveChain(samples, shift, axis = 0, retainWorkingUvs = true, ownedPcurves = null) {
        const source = samples[0]?.pcurve
        if (!source || !CylinderBoundaryPcurves.#sharesParameterizedPcurve(samples, source)) {
            for (let index = 0; index < samples.length; index += 1) {
                samples[index].uv[axis] += shift
            }
            return
        }
        const holders = ownedPcurves?.get(source)
        const reuse = holders !== undefined && holders.every((holder) => samples.includes(holder))
        const pcurve =
            source.type === 'line'
                ? {
                      ...source,
                      origin: source.origin.map((value, coordinate) => (coordinate === axis ? value + shift : value)),
                      ...(source.workingUnitPcurve
                          ? {
                                workingUnitPcurve: {
                                    ...source.workingUnitPcurve,
                                    origin: source.workingUnitPcurve.origin.map((value, coordinate) =>
                                        coordinate === axis ? value + shift : value
                                    )
                                }
                            }
                          : {})
                  }
                : {
                      ...source,
                      controlPoints: CylinderBoundaryPcurves.#translatePoles(source.controlPoints, axis, shift, reuse),
                      ...(source.workingUnitPcurve
                          ? {
                                workingUnitPcurve: {
                                    ...source.workingUnitPcurve,
                                    controlPoints: CylinderBoundaryPcurves.#translatePoles(
                                        source.workingUnitPcurve.controlPoints,
                                        axis,
                                        shift * source.parameterScaleFactor[axis],
                                        reuse
                                    )
                                }
                            }
                          : {})
                  }
        if (source.deferredMatchingDomain) {
            const deferred = source.deferredMatchingDomain
            const delta = shift * (source.parameterScaleFactor?.[axis] ?? 1)
            pcurve.deferredMatchingDomain = {
                ...deferred,
                curve: {
                    ...deferred.curve,
                    controlPoints: CylinderBoundaryPcurves.#translatePoles(deferred.curve.controlPoints, axis, delta, reuse)
                }
            }
        }
        if (ownedPcurves) {
            // The source's pole arrays now belong to the new curve; never translate them in place again.
            ownedPcurves.delete(source)
            ownedPcurves.set(pcurve, samples.slice())
        }
        for (let index = 0; index < samples.length; index += 1) {
            const sample = samples[index]
            sample.pcurve = pcurve
            if (pcurve.type === 'line') {
                sample.uv = StraightPcurve.evaluateSurfaceCurve(pcurve, sample.parameter, retainWorkingUvs)
            } else if (pcurve.workingUnitPcurve && pcurve.parameterScaleFactor) {
                const working = pcurve.workingUnitPcurve
                const point = Array.isArray(working.domain)
                    ? CylinderBoundaryPcurves.#writeAdaptorUv(working, sample.parameter, CylinderBoundaryPcurves.#workingUv)
                    : BsplineCurve.evaluateAdaptorPoint(working, sample.parameter, working.domain)
                sample.uv = WorkingUv.fromWorkingPoint(point, pcurve.parameterScaleFactor, retainWorkingUvs)
            } else {
                sample.uv = Array.isArray(pcurve.domain)
                    ? CylinderBoundaryPcurves.#writeAdaptorUv(pcurve, sample.parameter, [0, 0])
                    : BsplineCurve.evaluateAdaptorPoint(pcurve, sample.parameter, pcurve.domain).slice(0, 2)
            }
        }
    }

    /**
     * Evaluates 2D curve point evaluation over the curve's own array domain into two coordinates.
     * BsplineCurve.writeAdaptorUv is the in-place twin of evaluateAdaptorPoint for an array
     * domain, so `out` receives exactly `evaluateAdaptorPoint(curve, parameter, curve.domain).slice(0, 2)`
     * without the intermediate point.
     * @param {object} curve Stored B-spline pcurve or its working-unit twin, whose `domain` is an array.
     * @param {number} parameter Curve parameter of the retained sample.
     * @param {number[]} out Two-coordinate destination, returned as the result.
     * @returns {number[]} The evaluated UV in `out`.
     */
    static #writeAdaptorUv(curve, parameter, out) {
        BsplineCurve.writeAdaptorUv(curve, parameter, curve.domain, null, out, 0)
        return out
    }

    /**
     * Tests whether every present sample carries `source` and a finite curve parameter. This is exactly
     * `samples.every((sample) => sample.pcurve === source && Number.isFinite(sample.parameter))`: the
     * length is read once and holes are skipped, without a callback and its context per translation.
     * @param {object[]} samples Parameterized pcurve samples of one chain.
     * @param {object} source Pcurve held by the first sample.
     * @returns {boolean} Whether the chain can be translated in coefficient space.
     */
    static #sharesParameterizedPcurve(samples, source) {
        const length = samples.length
        for (let index = 0; index < length; index += 1) {
            if (index in samples) {
                const sample = samples[index]
                if (sample.pcurve !== source || !Number.isFinite(sample.parameter)) {
                    return false
                }
            }
        }
        return true
    }

    /**
     * Copies the poles for one 2D geometry translation. A shift acts on a single ordinate in
     * coefficient space before evaluation, including when consecutive shifts cancel.
     * A reused polygon was created by an earlier translation of the same exclusively held chain:
     * its poles are translated in place, with the same addition, inside a new outer array.
     * @param {number[][]} poles Source control polygon in document or working coordinates.
     * @param {number} axis Periodic U or V ordinate.
     * @param {number} shift Signed displacement expressed in the polygon's own units.
     * @param {boolean} [reuse=false] Whether the pole arrays are private to the curve being replaced.
     * @returns {number[][]} Independently owned poles with the original dimensions.
     */
    static #translatePoles(poles, axis, shift, reuse = false) {
        const translatesAxis = Number.isInteger(axis) && axis >= 0
        return poles.map((pole) => {
            const translated = reuse ? pole : pole.slice()
            if (translatesAxis && axis < translated.length && axis in translated) {
                translated[axis] += shift
            }
            return translated
        })
    }

    /**
     * Evaluates cylinder projection's constant-U line pcurve at a retained 3D edge sample.
     *
     * The projector normalizes the projected line origin into [0, 2pi), then evaluates its axial
     * coordinate from the curve parameter. Circle pcurves must be joined to this same branch
     * before wire ordering compares the two curves' endpoints.
     *
     * @param {object} surface Cylindrical surface descriptor.
     * @param {object} curve Line descriptor.
     * @param {number[]} position Retained edge sample.
     * @param {number[]} projectedUv Fallback surface projection.
     * @param {object|null} [settings=null] Working-unit settings.
     * @returns {number[]} Line pcurve UV or the fallback for unsupported curves.
     */
    static projectLineSampleToCylinder(surface, curve, position, projectedUv, settings = null) {
        if (surface?.type !== 'cylinder' || curve?.type !== 'line') {
            return projectedUv
        }
        const magnitude = Math.sqrt(curve.direction.reduce((sum, value) => sum + value * value, 0))
        if (!(magnitude > 0)) {
            return projectedUv
        }
        const direction = curve.direction.map((value) => value / magnitude)
        if (!CylinderBoundaryPcurves.#areParallelDirections(direction, surface.zAxis)) {
            return projectedUv
        }
        const originUv = AnalyticGeometry.projectToSurface(surface, curve.origin)
        const scale = settings ? LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1) : 1
        const originV = curve.origin.reduce(
            (sum, value, axis) => sum + (value * scale - surface.origin[axis] * scale) * surface.zAxis[axis],
            0
        )
        const parameter = position.reduce((sum, value, axis) => sum + (value * scale - curve.origin[axis] * scale) * direction[axis], 0)
        const axialDirection = direction.reduce((sum, value, axis) => sum + value * surface.zAxis[axis], 0)
        return [
            originUv[0] < 0 ? originUv[0] + Math.PI * 2 : originUv[0],
            (originV + (axialDirection > 0 ? parameter : -parameter)) / scale
        ]
    }

    /**
     * Checks cylinder projection's angular tolerance parallel-direction gate.
     *
     * @param {number[]} first First unit direction.
     * @param {number[]} second Second unit direction.
     * @returns {boolean} Whether analytic cylinder projection is supported.
     * @private
     */
    static #areParallelDirections(first, second) {
        const cross = [
            first[1] * second[2] - first[2] * second[1],
            first[2] * second[0] - first[0] * second[2],
            first[0] * second[1] - first[1] * second[0]
        ]
        return cross[0] * cross[0] + cross[1] * cross[1] + cross[2] * cross[2] <= 1e-24
    }
}
