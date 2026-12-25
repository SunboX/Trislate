import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { WorkingUv } from '../geometry/working-point.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { CylinderClassifierFace } from '../ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { createUvNodeRegistry } from '../triangulation/mutable-triangle-edge-index.mjs'
import { MeshingFailure } from '../triangulation/frontier.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/edge-ranges.mjs'
import { PcurveApproximation } from '../bspline/projected-pcurves/approximation.mjs'
import { CylinderStoredPcurve, CylinderEndpointPcurve } from './edge-pcurves.mjs'
import { EllipseCylinderPcurve } from '../pcurves/ellipse-pcurves.mjs'
import { ValidatedCylinderFace } from './validated-face.mjs'
import { resolveFaceRepairSettings } from '../wires/shape-tolerances.mjs'
import { CylinderWirePcurveContext, resolveCylinderPcurveDomain } from './wire-pcurve-context.mjs'
import { AnalyticPcurveInterpolation } from '../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { PeriodicSeam } from '../periodic/missing-seam.mjs'
import { CylinderSplineCuts } from './periodic-spline-cuts.mjs'
import { StepEdgeParameters } from '../../../brep/transfer/edge-parameter.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { trimMatchingDomainPcurve } from '../pcurves/shared-parameters.mjs'
import { resolvePlanarBsplineBounds } from '../../../brep/planar/geometry/bspline-bounds.mjs'
import { NumericOrder, LongLists } from '../../../runtime/data-utils.mjs'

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

/**
 * Initializes generated seam representations before shifting the forward working wire.
 *
 * Missing pcurve construction stores the generated curve and a copy translated by one
 * U period. Periodic wire shift correction then transforms those stored coefficients in wire
 * order. Projecting both seam occurrences independently loses the copy's rounding history.
 *
 * @param {object[]} edges Source-order topological edge occurrences.
 * @param {object[][]} chains Parameterized generated and stored pcurve samples.
 * @param {boolean} reverseWorkingWire Whether the forward face reverses this wire.
 * @param {number} [shiftPasses=1] Number of periodic wire shift correction calls after pcurve creation.
 * @returns {object[][]} Shifted chains restored to source occurrence order and direction.
 */
export function replayGeneratedCylinderWirePcurves(edges, chains, reverseWorkingWire, shiftPasses = 1) {
    const copies = chains.map((chain) => chain.map((sample) => ({ ...sample, uv: WorkingUv.clone(sample.uv) })))
    return replayOwnedGeneratedCylinderWirePcurves(edges, copies, reverseWorkingWire, shiftPasses)
}

/**
 * Applies the same topology repair operations to freshly evaluated wire samples. The
 * caller owns each chain, sample and UV. Translation replaces borrowed pcurve
 * coefficients before modifying them.
 * @param {object[]} edges Source-order edge occurrences.
 * @param {object[][]} result Exclusively owned pcurve samples.
 * @param {boolean} reverseWorkingWire Whether the forward face reverses the wire.
 * @param {number} [shiftPasses=1] Number of periodic wire shift correction passes.
 * @returns {object[][]} Shifted chains in source order.
 */
export function replayOwnedGeneratedCylinderWirePcurves(edges, result, reverseWorkingWire, shiftPasses = 1) {
    for (const [index, samples] of result.entries()) {
        const edge = edges[index]
        if (isGeneratedChain(samples) && PlanarGeometry.pointsEqual(edge.start, edge.end)) {
            // A polygon ring omits the closing point and can retain ascending curve samples
            // on a reversed occurrence. The retained parameter order is authoritative.
            const direction = edge.curveMatchesEdgeOrientation === false ? -1 : 1
            samples.sort((first, last) => direction * (first.parameter - last.parameter))
        }
    }
    const occurrences = new Map()
    edges.forEach((edge, index) => {
        const identity = edge.id ?? edge
        if (!occurrences.has(identity)) {
            occurrences.set(identity, [])
        }
        occurrences.get(identity).push(index)
    })
    for (const indexes of occurrences.values()) {
        if (indexes.length < 2) {
            continue
        }
        const forwardIndex = indexes.find((index) => (edges[index].curveMatchesEdgeOrientation !== false) !== reverseWorkingWire)
        const original = result[forwardIndex]?.[0]?.pcurve
        if (!original || !isGeneratedChain(result[forwardIndex])) {
            continue
        }
        for (const index of indexes) {
            if ((edges[index].curveMatchesEdgeOrientation !== false) !== reverseWorkingWire || !isGeneratedChain(result[index])) {
                continue
            }
            for (const sample of result[index]) {
                sample.pcurve = original
                sample.uv =
                    original.type === 'line'
                        ? StraightPcurve.evaluateSurfaceCurve(original, sample.parameter)
                        : BsplineCurve.evaluatePoint(original, sample.parameter).slice(0, 2)
            }
            CylinderBoundaryPcurves.translateOrderedPcurveChain(result[index], Math.PI * 2)
        }
    }
    const working = reverseWorkingWire
        ? result
              .slice()
              .reverse()
              .map((chain) => chain.slice().reverse())
        : result
    let shifted = working
    // A retained pcurve replaces its samples' UV arrays when translated. The
    // fallback for inconsistent pcurves instead mutates UVs in place, so it
    // needs the copying form between passes to discard stale provenance.
    const hasStablePcurves = shifted.every((chain) => {
        const curve = chain[0]?.pcurve
        return (
            chain.length === 0 || (Boolean(curve) && chain.every((sample) => sample.pcurve === curve && Number.isFinite(sample.parameter)))
        )
    })
    // Owned passes repair the same chains, and their translated curves escape only after the last pass.
    const alignment = { ownedPcurves: hasStablePcurves && shiftPasses > 1 ? new Map() : null }
    for (let pass = 0; pass < shiftPasses; pass += 1) {
        shifted = hasStablePcurves
            ? CylinderBoundaryPcurves.alignOwnedCircularCylinderPcurvePeriods(shifted, 0, alignment)
            : CylinderBoundaryPcurves.alignCircularCylinderPcurvePeriods(shifted)
    }
    return reverseWorkingWire ? shifted.reverse().map((chain) => chain.reverse()) : shifted
}

/**
 * Identifies the immutable generated source representation accepted by pcurve construction line fitting.
 * @param {object[]|undefined} samples Parameterized pcurve chain.
 * @returns {boolean} Whether all samples use the same accepted generated curve.
 */
function isGeneratedChain(samples) {
    const pcurve = samples?.[0]?.pcurve
    return (
        Boolean(pcurve?.endpointLineProjectionState) &&
        samples.every((sample) => sample.pcurve === pcurve && Number.isFinite(sample.parameter))
    )
}

/**
 * Creates the cylinder frontier registry in mesh node insertion's scaled UV basis.
 * Parameter tolerance calculation uses the face tolerance, surface resolution,
 * and parameter span before mesh generation registers any frontier point.
 * @param {object} surface Cylindrical support surface in document coordinates.
 * @param {number[][]} classifierUvs Classifier wire samples.
 * @param {object} settings Meshing settings.
 * @param {object} [scale] Already computed range and tolerances for this face.
 * @returns {{register: function(number[]): number}} Registry accepting document-space UVs.
 */
export function createOrderedCylinderNodeRegistry(
    surface,
    classifierUvs,
    settings = {},
    scale = CylinderClassifierFace.buildCylinderRangeScale(classifierUvs, surface, settings)
) {
    // A finite zero-width UV range has no two-dimensional mesh domain. The solver
    // rejects that face while retaining the other faces of the transferred shape.
    if (scale.rangeU[0] === scale.rangeU[1] || scale.computedVRange === 0 ||
        (Number.isFinite(scale.deltaU) && scale.deltaU <= 0) || (Number.isFinite(scale.deltaV) && scale.deltaV <= 0)) {
        throw new MeshingFailure('Degenerate cylindrical parameter range')
    }
    // STEP face transfer constructs the analytic face with linear tolerance.
    // A supplied face tolerance is already expressed in the working length unit.
    const faceTolerance = Number(settings?.faceTolerance) > 0 ? Number(settings.faceTolerance) : 1e-7
    const radius = surface.radius * scale.sourceScaleV
    const resolutionRatio = radius > 1e-7 ? faceTolerance / (2 * radius) : 0
    const resolutionU = resolutionRatio <= 1 ? 2 * Math.asin(resolutionRatio) : 2 * Math.PI
    const toleranceU = Math.max(Math.min(1e-5, resolutionU * 1.1), 1e-7 * (scale.rangeU[1] - scale.rangeU[0]))
    const toleranceV = Math.max(Math.min(1e-5, faceTolerance * 1.1), 1e-7 * scale.computedVRange)
    const registry = createUvNodeRegistry(toleranceU / scale.deltaU, toleranceV / scale.deltaV, {
        // Node insertion multiplies the unscaled tolerance before range division.
        cellSizeU: (14 * toleranceU) / scale.deltaU,
        cellSizeV: (14 * toleranceV) / scale.deltaV
    })
    return {
        /**
         * Registers one pcurve point after the range transformation.
         * @param {number[]} uv Point in the support surface’s UV parameter space.
         * @returns {number} Value.
         */
        register(uv) {
            const working = WorkingUv.read(uv, [1, scale.sourceScaleV]) ?? [uv[0], uv[1] * scale.sourceScaleV]
            return registry.register([
                (working[0] - scale.domainBoundsU[0]) / scale.deltaU,
                (working[1] - scale.domainBoundsV[0]) / scale.deltaV
            ])
        }
    }
}

/**
 * Bounds the physical pcurve pieces left by missing-seam repair on a cylinder.
 * Planar B-spline bounds calculation segments each retained interval before it
 * unions poles. Inserting the seam knot can tighten the V hull of an ellipse
 * projection, so bounding its original unsplit poles overstates the face box.
 * @param {object} face Complete cylindrical face and wire orientations.
 * @param {object} surface Cylinder in document units.
 * @param {object} options Working-unit projection and shared owner settings.
 * @returns {number[][]|null} Working UV support corners, or no periodic repair.
 */
export function resolveCylinderFacePcurveBoundingUvs(face, surface, options = {}) {
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const settings = { ...options, lengthUnitScale: scale }
    const seam = PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, surface, Math.PI * 2, { ...settings, includeSingleClosedRail: true })
    if (!Number.isFinite(seam)) {
        return null
    }
    const context = CylinderWirePcurveContext.buildContext(face, surface, {
        ...settings,
        replaySharedEdgeReplacements: true,
        samplePolygons: false
    })
    if (!context) {
        return null
    }
    const points = []
    for (const entry of context.entries) {
        const curve = entry.pcurve
        const limits = NumericOrder.ascending(entry.domain)
        const cuts = CylinderSplineCuts.resolvePeriodicPcurveCutParameters(curve, limits, seam)
        // UV bounding box expansion bounds the final edge intervals on this face.
        // A later owner can split this stored pcurve without reprojecting it.
        const owners = settings.edgeOwnerSamplingInputs?.get(entry.edge.id)
        const shared = curve.type === 'bspline_curve' && owners?.some((owner) => owner.faceId !== face.id)
            ? CylinderSplineCuts.resolvePeriodicCylinderOwnerCuts(entry.edge, limits, settings)
            : []
        const parameters = [
            limits[0],
            ...cuts,
            ...shared.map((cut) => cut.parameter).filter((parameter) => !cuts.some((value) => Math.abs(value - parameter) <= 1e-9)),
            limits[1]
        ].sort((first, last) => first - last)
        for (let index = 1; index < parameters.length; index += 1) {
            const interval = parameters.slice(index - 1, index + 1)
            if (curve.type === 'line') {
                points.push(...interval.map((parameter) => StraightPcurve.evaluateSurfaceCurve(curve, parameter)))
            } else {
                const segmented = trimMatchingDomainPcurve(curve, interval, interval)
                points.push(...segmented.controlPoints.map((point) => point.slice(0, 2)))
            }
        }
    }
    if (!points.length) {
        return null
    }
    // Missing seam repair and shell assembly retain one complete U period. Its V
    // support comes from the actual copied curve pieces, including their poles.
    return [
        [seam, LongLists.minimum(points.map((point) => point[1]))],
        [seam + Math.PI * 2, LongLists.maximum(points.map((point) => point[1]))]
    ]
}

/**
 * Bounds the stored pcurves of every wire of a cylindrical face.
 *
 * The periodic branch of a pcurve depends on the wires before it, so the curves of the face are resolved together. One pass
 * serves all wires, however many holes the face has.
 * @param {object} face Cylindrical face with its oriented wires.
 * @param {object} surface Cylindrical support surface in document coordinates.
 * @param {object} [options={}] Transfer precision, length factor and optional workingUvOutput.
 * @returns {(number[][]|null)[]} Bounding points of each wire in face order, with null for an unsupported wire.
 */
export function resolveCylinderFaceWireBoundingUvs(face, surface, options = {}) {
    const settings = { ...options, computedFace: face, computedFaceSameSense: face.sameSense }
    let curves
    return face.bounds.map((bound) =>
        resolveCylinderWirePcurveBoundingUvs(bound, surface, settings, (create) => (curves ??= [create()])[0])
    )
}

/**
 * Bounds complete stored pcurve pole hulls after periodic alignment of the continuous wire.
 *
 * Periodic wire shift correction translates each whole pcurve before UV bounding box expansion
 * unions its poles. Canonical endpoint projection or a union of independently generated
 * pcurve branches can otherwise include the complementary side of the cylinder. Retaining
 * every translated pole also preserves curves which cover a complete period or overshoot.
 * UV bounding box expansion applies this to analytic and spline edges alike; neither the
 * wire edge count nor the sequence of curve types changes that support-box contract.
 * @param {object} bound Connected topological wire.
 * @param {object} surface Cylindrical support surface in document coordinates.
 * @param {object} [options={}] Transfer precision, length factor and optional workingUvOutput.
 * @param {(create: () => Map<object, object[]>|undefined) => Map<object, object[]>|undefined} [share] Returns the pcurves of the face by
 *     edge. By default it creates them for this wire alone. A caller with several wires can create them once.
 * @returns {number[][]|null} Translated pcurve pole and endpoint UVs, or null for unsupported wires.
 */
export function resolveCylinderWirePcurveBoundingUvs(bound, surface, options = {}, share = (create) => create()) {
    if (surface?.type !== 'cylinder' || !(bound?.edges?.length > 0)) {
        return null
    }
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const face = options.computedFace
    const base = { ...options, lengthUnitScale: scale }
    // UV bounding box expansion obtains the final pcurve lookup. When the
    // transfer is not private, reconstruct that wire with the same repair precision.
    const settings =
        face?.wireOrientationHealed && options.repairPrecision == null && options.workingRepairPrecision == null
            ? resolveFaceRepairSettings(face, base)
            : base
    const curves = share(() => {
        const retained = face && ValidatedCylinderFace.readValidatedWire(face, surface, settings, bound)
        const entries = retained
            ? face.bounds.flatMap(({ edges }) => edges.map((edge) => ({ edge, ...retained.get(edge) })))
            : CylinderWirePcurveContext.buildContext(face ?? { sameSense: options.computedFaceSameSense, bounds: [bound] }, surface, {
                  ...settings,
                  samplePolygons: false
              })?.entries
        return entries && LongLists.group(entries, (entry) => entry.edge)
    })
    const entries = curves && [...new Set(bound.edges)].flatMap((edge) => curves.get(edge) ?? [])
    if (entries) {
        // Boundary analysis bounds the stored curves after topology repair has projected the
        // complete forward wire. Its endpoint cache selects the periodic branch
        // of a later seam-coincident line; independent projection loses that state.
        const points = []
        for (const entry of entries) {
            const domain = NumericOrder.ascending(entry.domain)
            const bounds =
                entry.pcurve.type === 'line'
                    ? {
                          min: StraightPcurve.evaluateSurfaceCurve(entry.pcurve, domain[0]),
                          max: StraightPcurve.evaluateSurfaceCurve(entry.pcurve, domain[1])
                      }
                    : resolvePlanarBsplineBounds(entry.pcurve, ...domain, 0)
            if (!bounds) {
                return null
            }
            const factor = options.workingUvOutput ? 1 : 1 / scale
            points.push([bounds.min[0], bounds.min[1] * factor], [bounds.max[0], bounds.max[1] * factor])
        }
        return points
    }
    const chains = []
    for (const edge of bound.edges) {
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        let domain = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
        let pcurve
        if (curve?.type === 'bspline_curve') {
            if (!domain) {
                const parameters = [edge.start, edge.end]
                    .map((point) => StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, settings))
                    .sort((first, last) => first - last)
                // STEP topology transfer restores the full interval for a closed edge
                // whose two vertices project to the same supporting parameter.
                domain = parameters.every(Number.isFinite) && parameters[1] > parameters[0] ? parameters : curve.domain
            }
            domain ??= curve.domain
            // Pcurve construction projects the topology access edge interval, independently
            // of the larger supporting 3D spline domain.
            pcurve = PcurveApproximation.build({ ...curve, domain }, surface, settings)
        } else if (curve?.type === 'ellipse') {
            // UV bounding box expansion unions the stored projected ellipse's pole
            // hull just as it does a projected B-spline edge. Keep transfer-unit
            // projection before surface support evaluation and occurrence placement.
            pcurve = EllipseCylinderPcurve.buildProjectedEdgePcurve(edge, curve, surface, settings)
            domain = pcurve?.domain
        } else if (curve?.type === 'circle' || curve?.type === 'line') {
            const lineDomain = curve.type === 'line' ? resolveCylinderPcurveDomain(edge, curve, settings) : null
            if (!domain && curve.type === 'circle') {
                const range = CircularRailSampling.resolveTransferredEdgeRange(edge, curve, settings)
                domain = [range.startParameter, range.endParameter].sort((first, last) => first - last)
            }
            if (lineDomain) {
                domain = lineDomain.domain
            }
            const retained = domain && CylinderStoredPcurve.buildStoredCylinderPcurve(edge, surface, settings, domain)
            pcurve = retained
                ? {
                      ...retained,
                      ...(retained.type === 'line'
                          ? { origin: [retained.origin[0], retained.origin[1] / scale, 0],
                              direction: [retained.direction[0], retained.direction[1] / scale, 0] }
                          : { controlPoints: retained.controlPoints.map(([u, v]) => [u, v / scale, 0]) }),
                      ...(options.workingUvOutput ? { workingUnitPcurve: retained, parameterScaleFactor: [1, scale] } : {})
                  }
                : (CylinderEndpointPcurve.buildOrderedPcurve(curve, surface, domain, {
                      ...settings,
                      ...(lineDomain ? { workingCurveDomain: lineDomain.workingCurveDomain } : {})
                  }) ??
                  AnalyticPcurveInterpolation.buildInterpolatedCylindricalPcurve({ ...curve, domain }, surface, {
                      ...settings,
                      ...(lineDomain ? { workingCurveDomain: lineDomain.workingCurveDomain } : {})
                  }))
            if (pcurve && curve.type === 'line') {
                domain = retained?.edgeDomain ?? lineDomain.workingCurveDomain
            }
        }
        if (!pcurve || !domain || domain.some((parameter) => !Number.isFinite(parameter))) {
            return null
        }
        const samples = [domain[0], 0.5 * (domain[0] + domain[1]), domain[1]].map((parameter) => ({
            parameter,
            pcurve,
            uv: options.workingUvOutput
                ? ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
                : pcurve.type === 'line'
                  ? StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)
                  : BsplineCurve.evaluatePoint(pcurve, parameter).slice(0, 2)
        }))
        chains.push(edge.curveMatchesEdgeOrientation === false ? samples.reverse() : samples)
    }
    // Topology repair visits the forward working face, composing the face and wire
    // orientations before translating complete pcurves. New pcurves cause both
    // Edge curve repair and Perform to call periodic wire shift correction on that same working wire.
    const reversed = (options.computedFaceSameSense !== false) !== (bound.sameSense !== false)
    let aligned = reversed ? chains.toReversed().map((chain) => chain.toReversed()) : chains
    const passes = bound.edges.some((edge) => !edge.pcurve) ? 2 : 1
    for (let pass = 0; pass < passes; pass += 1) {
        aligned = CylinderBoundaryPcurves.alignCircularCylinderPcurvePeriods(aligned)
    }
    const points = []
    for (const samples of aligned) {
        const pcurve = samples[0].pcurve
        points.push(
            ...samples.map((sample) =>
                options.workingUvOutput
                    ? (WorkingUv.read(sample.uv, [1, scale]) ?? [sample.uv[0], sample.uv[1] * scale])
                    : sample.uv
            )
        )
        if (pcurve.type === 'line') {
            continue
        }
        const working = options.workingUvOutput && pcurve.workingUnitPcurve
        const bounded = working || pcurve
        const parameters = samples.map((sample) => sample.parameter)
        // UV bounding box expansion delegates the retained pcurve interval to
        // 2D curve bounding box, which segments before taking its pole hull.
        const bounds = resolvePlanarBsplineBounds(bounded, Math.min(...parameters), Math.max(...parameters), 0)
        if (!bounds) {
            return null
        }
        const factor = options.workingUvOutput && !working ? scale : 1
        points.push([bounds.min[0], bounds.min[1] * factor], [bounds.max[0], bounds.max[1] * factor])
    }
    return points
}
