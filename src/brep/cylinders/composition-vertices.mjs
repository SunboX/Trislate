import { CylinderCutEvents } from './cut-events.mjs'
import { WorkingPoint } from '../../mesh/sampler/geometry/working-point.mjs'

/** Allocates and reuses working vertices while composing cylindrical wires. */
export class CylinderCompositionVertices {
    static #COINCIDENCE_TOLERANCE = 1e-7

    /**
     * Resolves the last topology replacement copy of a physical vertex without conflating points at identical UVs.
     * @param {object} node Input node supplying `replacement`.
     * @returns {unknown} Value produced by the current operation.
     */
    static replacedVertex(node) {
        while (node.replacement) {
            node = node.replacement
        }
        return node
    }

    /**
     * Reads the oriented first or last endpoint of an increasing-range 2D curve.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with `samples`, reversed.
     * @param {boolean} last Last flag in the calculation.
     * @returns {unknown} Value produced by the current operation.
     */
    static occurrenceEndpoint(chain, last) {
        const reversed = chain.reversed
        return reversed === Boolean(last) ? chain.samples[0] : chain.samples.at(-1)
    }

    /**
     * Applies squared 3D distance in component order.
     * @param {number[]} a First sequence in the calculation.
     * @param {number[]} b Second sequence in the calculation.
     * @returns {number} Value.
     */
    static squaredDistance(a, b) {
        const dx = a[0] - b[0]
        const dy = a[1] - b[1]
        const dz = a[2] - b[2]
        return dx * dx + dy * dy + dz * dz
    }

    /**
     * The coincidence test floors both resolution products at the 2D intersection tolerance.
     * @param {unknown[]} a First sequence in the calculation.
     * @param {number[]} b Second sequence in the calculation.
     * @param {number} uResolution U resolution used by the operation.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @returns {boolean} Whether the operation succeeds.
     */
    static coincideAtResolution(a, b, uResolution, tolerance) {
        return Math.abs(a[0] - b[0]) <= Math.max(1e-10, uResolution * tolerance) && Math.abs(a[1] - b[1]) <= Math.max(1e-10, tolerance)
    }

    /**
     * Allocates cut children and shared vertices once per physical source edge inside this shell assembly patch.
     * @param {object} settings Meshing settings for the current face or occurrence with `vertexToleranceById`, `edgeToleranceById`, `lengthUnitScale`.
     * @returns {object[]} Cylindrical composition registry.
     */
    static createCylindricalCompositionRegistry(settings) {
        const nodes = new Map(),
            curves = new Map(),
            scale = settings.lengthUnitScale
        const scope = settings.generatedShapeIds ?? { nextId: 0 }
        if (!scope.initialized || scope.lastVertices !== settings.vertexToleranceById) {
            for (const id of settings.vertexToleranceById.keys()) {
                scope.nextId = Math.min(scope.nextId, id)
            }
            for (const id of settings.edgeToleranceById.keys()) {
                scope.nextId = Math.min(scope.nextId, id)
            }
            scope.initialized = true
            scope.lastVertices = settings.vertexToleranceById
        }
        /**
         * Creates a shared vertex in the working coordinates used for comparison and edge discretization.
         * @param {number[]} point Point used for this evaluation or geometric test.
         * @param {number} tolerance Comparison tolerance in the same space as the tested values.
         * @returns {{ id: number, point: unknown, position: number[], tolerance: unknown }} Value.
         */
        function fresh(point, tolerance) {
            const position = WorkingPoint.retain(
                point.map((v) => v / scale),
                point,
                scale
            )
            return { id: --scope.nextId, point, position, tolerance }
        }
        return {
            fresh,
            nodes,
            /**
             * Reserves an identity below the current topology transfer’s source and generated IDs.
             * @returns {number} Value.
             */
            allocateId() {
                return --scope.nextId
            },
            /**
             * Returns a shared physical source endpoint in working units.
             * @param {unknown} id Identity used to look up or register this item.
             * @param {unknown[]} xyz XYZ used by the operation.
             * @returns {unknown} Value produced by the current operation.
             */
            original(id, xyz) {
                if (!nodes.has(id)) {
                    nodes.set(id, {
                        id,
                        point: WorkingPoint.read(xyz, scale) ?? xyz.map((v) => v * scale),
                        position: xyz,
                        tolerance: Math.max(CylinderCompositionVertices.#COINCIDENCE_TOLERANCE, (settings.vertexToleranceById.get(id) ?? 0) * scale)
                    })
                }
                return nodes.get(id)
            },
            /**
             * Shares a child for each actual source edge and physical 3D curve interval.
             * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `id`.
             * @param {unknown} sourceDomain Source domain used by the operation.
             * @param {number[]} domain Admissible parameter range for the operation.
             * @param {unknown} endpoints Endpoints used by the operation.
             * @param {unknown} cut Cut used by the operation.
             * @returns {unknown} Value produced by the current operation.
             */
            physical(edge, sourceDomain, domain, endpoints, cut) {
                let pieces = curves.get(edge.id)
                if (!pieces) {
                    curves.set(edge.id, (pieces = []))
                }
                let piece = pieces.find((p) => p.domain.every((v, i) => v === domain[i]))
                if (!piece) {
                    piece = {
                        id: cut ? --scope.nextId : edge.id,
                        sourceEdge: edge,
                        sourceDomain,
                        domain,
                        endpoints,
                        tolerance: Math.max(CylinderCompositionVertices.#COINCIDENCE_TOLERANCE, (settings.edgeToleranceById.get(edge.id) ?? 0) * scale)
                    }
                    pieces.push(piece)
                }
                return piece
            },
            /**
             * Creates two stored pcurve banks on a single physical meridian topology record.
             * @param {object} a First operand with `v`, `vertex`.
             * @param {object} b Second operand with `v`, `vertex`.
             * @param {unknown[]} patch Patch used by the operation.
             * @returns {object[]} Value.
             */
            seam(a, b, patch) {
                const domain = [a.v, b.v],
                    pcurve = { type: 'line', origin: [patch[0], 0, 0], direction: [0, 1, 0], domain }
                const physical = {
                    id: --scope.nextId,
                    seam: true,
                    domain,
                    tolerance: CylinderCompositionVertices.#COINCIDENCE_TOLERANCE,
                    endpoints: [CylinderCompositionVertices.replacedVertex(a.vertex), CylinderCompositionVertices.replacedVertex(b.vertex)]
                }
                const edge = {
                    id: physical.id,
                    physicalEdgeIdentity: physical,
                    curveMatchesEdgeOrientation: true,
                    startVertexId: physical.endpoints[0].id,
                    endVertexId: physical.endpoints[1].id
                }
                const samples = domain.map((p, i) => ({
                    pcurve,
                    parameter: p,
                    uv: CylinderCutEvents.valueOnPcurve(pcurve, p),
                    vertex: physical.endpoints[i],
                    computedVertexId: physical.endpoints[i].id,
                    position: physical.endpoints[i].position
                }))
                return { edge, physical, pcurve, domain, patch: [1, 1], reversed: false, samples }
            }
        }
    }
}
