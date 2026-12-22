import { PcurveWireOrder } from '../../../pcurves/wire-order.mjs'
import { CircularTorusPcurve } from './circular-pcurve.mjs'
import { PeriodicReplacementRange } from '../../../periodic/replacement-range.mjs'
import { WorkingPoint } from '../../../geometry/working-point.mjs'
import { TorusPcurveWire } from './periodic-pcurve-wire.mjs'
import { PlanarGeometry } from '../../../planar/geometry-utils.mjs'
import { projectedLineSquareTolerance } from '../../../bspline/projected-pcurves/endpoints/toroidal-endpoint-probes.mjs'
import { evaluateProjectionCurveEndpoints } from '../../../bspline/rails/projection-curve-endpoints.mjs'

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
