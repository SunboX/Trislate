import { CylinderWirePcurveContext } from '../cylinder/wire-pcurve-context.mjs'
import { SphericalPoleSeam } from './patches/boundaries/pole-seam-anchor.mjs'
import { SphericalWirePcurves } from './patches/wire-pcurves.mjs'
import { StoredPcurveOwner } from '../bspline/rails/stored-pcurve-owner.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { CylinderSplineCuts } from '../cylinder/periodic-spline-cuts.mjs'
import { AnalyticPcurveProjection } from '../pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { measureSharedParameterPcurveTolerance } from '../pcurves/shared-parameter-validation.mjs'
import { describeProjectionLine } from '../sampling/projected-line-samples.mjs'
import { resolveFaceRepairSettings } from '../wires/face-topology-repair-precision.mjs'
import { NumericOrder } from '../../../runtime/numeric-order.mjs'

const analyticTolerances = new WeakMap()
const contexts = new WeakMap()

/**
 * Measures stored spherical pcurves over each retained circular or shell assembly interval.
 * Edge validation's 23 weighted samples depend on the retained interval: an accurate
 * full-period interpolation can have a much larger deviation on a shortened edge.
 * @param {object} edge Circular or B-spline topological occurrence.
 * @param {object} surface Spherical support in source coordinates.
 * @param {object} options Working-unit and owning face context.
 * @returns {number|null} Tolerance in source units, or an unsupported context.
 */
export function resolveSphericalOwnerTolerance(edge, surface, options) {
    const face = options.owningFace
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    if (!face) {
        return null
    }
    if (curve?.type === 'line' || curve?.type === 'circle') {
        return resolveSphericalAnalyticOwnerTolerance(edge, surface, options)
    }
    if (curve?.type !== 'bspline_curve') {
        return null
    }
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const key = `${scale}|${options.modelPrecision}|${options.repairPrecision}`
    let cache = contexts.get(face)
    if (!cache) {
        cache = new Map()
        contexts.set(face, cache)
    }
    if (!cache.has(key)) {
        cache.set(key, CylinderWirePcurveContext.buildContext(face, surface, options))
    }
    const context = cache.get(key)
    if (!context) {
        return null
    }
    const openWires = face.bounds.map((bound) => {
        const entries = context.entries.filter((entry) => bound.edges.includes(entry.edge))
        const winding = entries.reduce((sum, entry) => sum + entry.samples.at(-1).uv[0] - entry.samples[0].uv[0], 0)
        return { entries, winding }
    }).filter((wire) => Math.abs(Math.abs(wire.winding) - 2 * Math.PI) < 0.2 * Math.PI)
    const seam = openWires.length === 1 ? SphericalPoleSeam.resolvePoleSeamAnchor(openWires[0].entries.at(-1).samples.at(-1).uv[0]) : null
    let tolerance = 0
    const entries = context.entries.filter((entry) => entry.edge === edge)
    if (!entries.length) {
        return null
    }
    for (const entry of entries) {
        const cuts = seam === null ? [] : CylinderSplineCuts.resolvePeriodicPcurveCutParameters(entry.pcurve, entry.domain, seam)
        const parameters = [entry.domain[0], ...NumericOrder.ascending(cuts), entry.domain[1]]
        for (let index = 1; index < parameters.length; index += 1) {
            const measured = measureSharedParameterPcurveTolerance(entry.workingCurve, context.workingSurface, entry.pcurve, {
                domain: [parameters[index - 1], parameters[index]]
            })
            if (measured === null) {
                return null
            }
            tolerance = Math.max(tolerance, measured)
        }
    }
    return tolerance / scale
}

/**
 * Retains one face's validated analytic edge tolerances for each working scale and projection precision.
 * @param {object} edge Oriented line or circle occurrence.
 * @param {object} surface Spherical support in document coordinates.
 * @param {object} options Transfer and owning face settings.
 * @returns {number|null} Stored same-parameter deviation in document units.
 */
function resolveSphericalAnalyticOwnerTolerance(edge, surface, options) {
    const face = options.owningFace
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const settings = resolveFaceRepairSettings(face, { ...options, lengthUnitScale: scale })
    const key = `${scale}|${settings.modelPrecision}|${settings.repairPrecision}`
    let cache = analyticTolerances.get(face)
    if (!cache) {
        analyticTolerances.set(face, (cache = new Map()))
    }
    if (!cache.has(key)) {
        cache.set(key, measureSphericalAnalyticWireTolerances(face, surface, settings, scale))
    }
    const tolerances = cache.get(key)
    if (tolerances.has(edge)) {
        return tolerances.get(edge)
    }
    for (const [member, tolerance] of tolerances) {
        if (StoredPcurveOwner.orientedEdgeOccurrencesMatch(member, edge)) {
            return tolerance
        }
    }
    return null
}

/**
 * Validates the retained pcurves after the forward wire has passed through its shared edge repair projector.
 * line fitting can select a different chord or interpolant when the preceding curve's endpoints are available.
 * @param {object} face Transferred face and wires.
 * @param {object} surface Spherical support in document units.
 * @param {object} settings Face-local projection settings.
 * @param {number} scale Working units per document unit.
 * @returns {Map<object,number>} Maximum deviations of supported analytic occurrences.
 */
function measureSphericalAnalyticWireTolerances(face, surface, settings, scale) {
    const tolerances = new Map()
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    const projection = { ...settings, sphericalProjectionContext: { endpoints: [], evaluators: new WeakMap() } }
    for (const bound of face.bounds) {
        const chains = SphericalWirePcurves.buildWirePcurves(face, bound, surface, projection)
        if (!chains) {
            continue
        }
        for (const [index, chain] of chains.entries()) {
            const member = bound.edges[index]
            const curve = AnalyticGeometry.describeCurve(member.curve)
            if (curve.type !== 'line' && curve.type !== 'circle') {
                continue
            }
            const isLine = curve.type === 'line'
            const workingCurve = isLine ? describeProjectionLine(member, settings).curve : AnalyticPcurveProjection.buildWorkingAnalyticCurve(curve, scale)
            const evaluateUv = chain[0].projectedUvEvaluator
            const first = Math.min(chain[0].parameter, chain.at(-1).parameter)
            const last = Math.max(chain[0].parameter, chain.at(-1).parameter)
            const parameterScale = isLine ? scale : 1
            const tolerance = measureSharedParameterPcurveTolerance(workingCurve, workingSurface, evaluateUv.surfacePcurve, {
                domain: [first * parameterScale, last * parameterScale],
                evaluateUv: isLine ? (parameter) => evaluateUv(parameter / scale) : evaluateUv
            })
            if (tolerance !== null) {
                tolerances.set(member, tolerance / scale)
            }
        }
    }
    return tolerances
}
