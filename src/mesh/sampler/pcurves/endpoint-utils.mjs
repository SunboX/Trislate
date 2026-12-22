/** Shared sample cloning and stored B-spline pcurve endpoint lookup. */
import { cloneCurvePolygonPoint } from '../sampling/curve-polygon-point.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'

/** Resolves endpoint control targets, wire junction ownership, and B-spline domains. */
export class PcurveEndpoints {
    /**
     * Clones one boundary sample while preserving source-pcurve evaluation metadata.
     *
     * @param {{position: number[], uv: number[], parameter?: number, pcurve?: object, averagedPcurveJunction?: boolean}} sample Boundary sample.
     * @returns {{position: number[], uv: number[], parameter?: number, pcurve?: object, averagedPcurveJunction?: boolean}} Cloned sample.
     * @internal
     */
    static cloneBoundaryChainSample(sample) {
        return {
            position: Array.isArray(sample?.position) ? cloneCurvePolygonPoint(sample.position) : sample?.position,
            uv: Array.isArray(sample?.uv) ? WorkingUv.clone(sample.uv) : sample?.uv,
            ...(Number.isFinite(sample?.parameter) ? { parameter: sample.parameter } : {}),
            ...(sample?.pcurve ? { pcurve: sample.pcurve } : {}),
            ...(sample?.averagedPcurveJunction === true ? { averagedPcurveJunction: true } : {})
        }
    }

    /**
     * Resolves the B-spline endpoint pole affected by one pcurve endpoint update.
     *
     * @param {object} pcurve Stored or generated pcurve descriptor.
     * @param {number} endpointParameter Parameter at the moved endpoint.
     * @returns {{curve: object, controlIndex: number}|null} B-spline curve and control-point index.
     * @internal
     */
    static resolveEndpointControlTarget(pcurve, endpointParameter) {
        if (pcurve?.type === 'segmented_bspline_curve') {
            const segment = PcurveEndpoints.#resolvePcurveEndpointSegment(pcurve, endpointParameter)
            return segment ? PcurveEndpoints.resolveEndpointControlTarget(segment.pcurve, endpointParameter) : null
        }

        if (pcurve?.type !== 'bspline_curve' || !Array.isArray(pcurve.controlPoints) || pcurve.controlPoints.length < 2) {
            return null
        }

        const domain = PcurveEndpoints.resolveBsplineDomain(pcurve)
        if (!domain) {
            return null
        }

        const controlIndex =
            Math.abs(endpointParameter - domain[0]) <= Math.abs(endpointParameter - domain[1]) ? 0 : pcurve.controlPoints.length - 1
        return { curve: pcurve, controlIndex }
    }

    /**
     * Resolves one B-spline pcurve's valid parameter domain.
     *
     * @param {object} curve B-spline pcurve descriptor.
     * @returns {number[]|null} Ordered parameter domain.
     * @internal
     */
    static resolveBsplineDomain(curve) {
        const degree = Math.max(1, Math.min(Number(curve?.degree) || 1, (curve?.controlPoints?.length ?? 1) - 1))
        const domain = Array.isArray(curve?.domain)
            ? curve.domain
            : Array.isArray(curve?.knotVector)
              ? [curve.knotVector[degree], curve.knotVector[curve.knotVector.length - degree - 1]]
              : null
        if (!Array.isArray(domain) || domain.length < 2 || !Number.isFinite(domain[0]) || !Number.isFinite(domain[1])) {
            return null
        }

        return domain[0] <= domain[1] ? [domain[0], domain[1]] : [domain[1], domain[0]]
    }

    /**
     * Finds the B-spline segment that owns one segmented-pcurve endpoint.
     *
     * @param {{segments?: {startParameter: number, endParameter: number, pcurve: object}[]}} pcurve Segmented pcurve descriptor.
     * @param {number} endpointParameter Endpoint parameter.
     * @returns {{startParameter: number, endParameter: number, pcurve: object}|null} Matching segment.
     * @private
     */
    static #resolvePcurveEndpointSegment(pcurve, endpointParameter) {
        let bestSegment = null
        let bestDistance = Infinity
        for (const segment of pcurve?.segments ?? []) {
            const distance = Math.min(
                Math.abs(endpointParameter - (Number(segment?.startParameter) || 0)),
                Math.abs(endpointParameter - (Number(segment?.endParameter) || 0))
            )
            if (distance < bestDistance) {
                bestDistance = distance
                bestSegment = segment
            }
        }

        if (!bestSegment) {
            return null
        }

        const domain = pcurve.domain ?? [bestSegment.startParameter, bestSegment.endParameter]
        const span = Math.max(Math.abs((Number(domain?.[1]) || endpointParameter) - (Number(domain?.[0]) || endpointParameter)), 1)
        return bestDistance <= Math.max(span * 1e-9, 1e-12) ? bestSegment : null
    }
}
