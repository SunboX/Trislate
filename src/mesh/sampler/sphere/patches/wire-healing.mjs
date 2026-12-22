import { InverseTrigonometry } from '../../../../brep/surfaces/analytic/numeric/inverse-trigonometry.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'

import { EdgeSampleChainUtils } from '../../sampling/edge-sample-chain-utils.mjs'
import { buildSurfaceFrontierChains } from '../../triangulation/surface-frontier-allocation.mjs'

/** Heals spherical wires and restores required degenerate pole edges. */
export class SphericalWireHealing {
    static #MIN_NORMAL_DOUBLE = 2.2250738585072014e-308
    static #LINEAR_COINCIDENCE_TOLERANCE = 1e-7
    static #UV_COINCIDENCE_TOLERANCE = 1e-9

    /**
     * Builds physical spherical wire edges before the mesh model healer joins their endpoints.
     *
     * Degenerate edge repair inserts a two-point pcurve between distinct pole branches.
     * Wire ordering then orders all physical edges, including that degenerate edge;
     * Mesh boundary repair copies neighboring sampled endpoint UVs only after this stage.
     * @param {object[][]} chains Source-oriented circular pcurve sample chains.
     * @param {object} face Face and bound orientation.
     * @param {object} surface Spherical support.
     * @param {object} settings Working precision and unit scale.
     * @returns {object[][]} Ordered, healed physical edge sample chains.
     */
    static healWire(chains, face, surface, settings) {
        const reverse = (face.sameSense !== false) !== (face.bounds[0].sameSense !== false)
        const oriented = reverse
            ? chains
                  .slice()
                  .reverse()
                  .map((chain) => chain.slice().reverse())
            : chains
        const physical = SphericalWireHealing.insertDegeneratedEdges(oriented, surface, settings)
        const healed = EdgeSampleChainUtils.healOrderedWire(EdgeSampleChainUtils.orderConnectedWire(physical))
        const sourceEdgeByChain = new Map(oriented.map((chain, index) => [
            chain, face.bounds[0].edges[reverse ? chains.length - 1 - index : index]
        ]))
        const result = healed.map((chain) => chain.samples)
        Object.defineProperty(result, 'computedFrontierChains', {
            value: buildSurfaceFrontierChains(physical, healed, sourceEdgeByChain)
        })
        return result
    }

    /**
     * Inserts pole branches into an already oriented physical wire before seam detection.
     * @param {unknown[][]} chains Ordered edge sample chains for the current wire.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @returns {unknown} Value produced by the current operation.
     */
    static insertDegeneratedEdges(chains, surface, settings) {
        return chains.flatMap((chain, index) => {
            const previous = chains[(index + chains.length - 1) % chains.length].at(-1)
            const first = chain[0]
            // Insert the degenerate edge immediately
            // before the current edge. At the closing junction this changes the wire's
            // first stored edge and therefore every frontier node/link allocation ID.
            return SphericalWireHealing.shouldInsertDegeneratedEdge(surface, previous, first, settings) ? [[previous, first], chain] : [chain]
        })
    }

    /**
     * Applies the spherical missing-degenerate-edge branch of wire degeneracy check.
     *
     * The pole proximity checks use the transferred repair precision and vertex tolerance.
     * Degeneracy test checks the surface images of both UV endpoints and
     * their midpoint, then compares their parameter span using the adaptor's unit resolution.
     * Its factor 10 and final precision-resolution guard come directly from wire degeneracy check.
     * @param {object} surface Spherical support.
     * @param {object} first Previous physical edge's endpoint sample.
     * @param {object} second Next physical edge's endpoint sample.
     * @param {object} settings Working precision and unit scale.
     * @returns {boolean} Whether wire repair inserts a physical pole bridge.
     */
    static shouldInsertDegeneratedEdge(surface, first, second, settings) {
        if (surface?.type !== 'sphere' || !first?.position || !second?.position) {
            return false
        }
        const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
        const precision = (Number(settings?.repairPrecision) || SphericalWireHealing.#LINEAR_COINCIDENCE_TOLERANCE / scale) * scale
        // STEP-created vertices retain linear tolerance in the transferred document unit.
        const vertexTolerance = SphericalWireHealing.#LINEAR_COINCIDENCE_TOLERANCE
        const gapPrecision = Math.max(precision, vertexTolerance)
        const singularPrecision = precision < vertexTolerance ? 2 * vertexTolerance : precision
        if (SphericalWireHealing.#distance(first.position, second.position) * scale > gapPrecision) {
            return false
        }
        const poles = [-1, 1].map((sign) => surface.origin.map((value, axis) => value + sign * surface.radius * surface.zAxis[axis]))
        if (!poles.some((pole) => SphericalWireHealing.#distance(second.position, pole) * scale <= singularPrecision)) {
            return false
        }
        const middleUv = first.uv.map((value, axis) => 0.5 * (value + second.uv[axis]))
        const points = [first.uv, second.uv, middleUv].map((uv) => AnalyticGeometry.evaluateSurface(surface, uv).position)
        let max3d = Math.max(SphericalWireHealing.#distance(points[0], points[1]), SphericalWireHealing.#distance(points[2], points[0]), SphericalWireHealing.#distance(points[2], points[1])) * scale
        if (max3d > singularPrecision) {
            return false
        }
        const radius = surface.radius * scale
        const unitResolution = SphericalWireHealing.#resolution(radius, 1)
        if (unitResolution < SphericalWireHealing.#UV_COINCIDENCE_TOLERANCE) {
            return false
        }
        const du = Math.abs(first.uv[0] - second.uv[0]) / unitResolution
        const dv = Math.abs(first.uv[1] - second.uv[1]) / unitResolution
        max3d *= 10
        if (!(du * du + dv * dv > max3d * max3d)) {
            return false
        }
        const dx = first.uv[0] - second.uv[0],
            dy = first.uv[1] - second.uv[1]
        return Math.sqrt(dx * dx + dy * dy) > SphericalWireHealing.#resolution(radius, precision) + SphericalWireHealing.#MIN_NORMAL_DOUBLE
    }

    /**
     * Applies the spherical surface evaluator U/V resolution conversion.
     * @param {number} radius Radius used by the operation.
     * @param {number} precision Threshold in the current coordinate space.
     * @returns {number} Value.
     */
    static #resolution(radius, precision) {
        const ratio = radius > SphericalWireHealing.#LINEAR_COINCIDENCE_TOLERANCE ? precision / (2 * radius) : 0
        return ratio <= 1 ? 2 * InverseTrigonometry.asin(ratio) : Math.PI * 2
    }

    /**
     * Computes 3D distance in component order.
     * @param {number[]} a First sequence in the calculation.
     * @param {number[]} b Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #distance(a, b) {
        const dx = a[0] - b[0],
            dy = a[1] - b[1],
            dz = a[2] - b[2]
        return Math.sqrt(dx * dx + dy * dy + dz * dz)
    }
}
