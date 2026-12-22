import { StraightPcurve } from '../../bspline/projected-pcurves/straight-pcurve.mjs'
import { SphericalCircleOwnerCuts } from '../../sphere/patches/boundaries/circle-owner-cuts.mjs'
import { SphericalWirePcurves } from '../../sphere/patches/wire-pcurves.mjs'
import { SphericalWireHealing } from '../../sphere/patches/wire-healing.mjs'
import { EdgePointAccess } from '../../sampling/overrides/edge-point-access.mjs'
import { SphericalCircleProjection } from '../../sphere/patches/boundaries/projected-circle-pcurves.mjs'
import { resolvePlanarBsplineBounds } from '../../../../brep/planar/geometry/bspline-bounds.mjs'
import { wireArea } from '../../planar/loops/wire-area.mjs'
import { resolveSphericalRangeSupportBounds } from './spherical-support-bounds.mjs'
import { resolveFaceRepairSettings } from '../../wires/face-topology-repair-precision.mjs'

/** Resolves pcurve ranges and enclosing boxes for spherical faces. */
export class SphericalFaceBounds {
    static #LINEAR_COINCIDENCE_TOLERANCE = 1e-7

    /**
     * Bounds retained spherical pcurves and their inserted pole/seam edges before mesh endpoint healing.
     *
     * UV bounding box expansion bounds each transferred edge's stored pcurve and physical range
     * after wire repair has placed the pcurves in their continuous period.
     * Boundary vertex projection loses both the cubic overshoot and that period.
     * @param {object} face Topology face.
     * @param {object} surface Spherical support.
     * @param {object} [options={}] STEP transfer scale, precision and complete edge-owner scope.
     * @returns {object|null} Stored UV rectangle, or null when transfer needs unsupported curves or multiple open wires.
     */
    static resolveFacePcurveRange(face, surface, options = {}) {
        if (surface?.type !== 'sphere' || !face?.bounds?.length) {
            return null
        }
        const points = []
        const scale = Number(options.workingLengthScale) || 1
        const settings = resolveFaceRepairSettings(face, {
            ...options,
            lengthUnitScale: scale,
            repairPrecision: options.repairPrecision ?? SphericalFaceBounds.#LINEAR_COINCIDENCE_TOLERANCE / scale,
            sphericalProjectionContext: { endpoints: [], evaluators: new WeakMap() }
        })
        for (const bound of face.bounds) {
            const chains = SphericalWirePcurves.buildWirePcurves(face, bound, surface, settings)
            if (!chains) {
                return null
            }
            // Wire validation detects a missing seam within ten percent
            // of a complete support period in either parameter direction.
            const periods = [Math.PI * 2, Math.PI]
            const displacement = [0, 1].map((axis) => chains.reduce((sum, chain) => sum + chain.at(-1).uv[axis] - chain[0].uv[axis], 0))
            const open = periods.map((period, axis) => Math.abs(Math.abs(displacement[axis]) - period) < 0.1 * period)
            if (open.some(Boolean)) {
                // Missing seam repair's single spherical wire branch adds the pole edge
                // at latitude +π/2 or −π/2, then connects its endpoints by two meridians.
                // UV bounding box expansion bounds those retained edges together with the trim.
                if (face.bounds.length !== 1 || !open[0] || open[1]) {
                    return null
                }
                const physical = SphericalFaceBounds.#resolveTransferredSphericalBounds(face, bound, settings)
                if (physical) {
                    return physical
                }
                const reverse = (face.sameSense !== false) !== (bound.sameSense !== false)
                const pole = (Math.sign(displacement[0]) * (reverse ? -1 : 1) * Math.PI) / 2
                points.push([0, pole], [Math.PI * 2, pole])
            }
            const analyticEdges = chains.map((chain, index) => ({
                pcurve: { ...chain[0].projectedUvEvaluator.surfacePcurve, evaluateUv: chain[0].projectedUvEvaluator },
                first: Math.min(chain[0].parameter, chain.at(-1).parameter),
                last: Math.max(chain[0].parameter, chain.at(-1).parameter),
                reversed: bound.edges[index].curveMatchesEdgeOrientation === false
            }))
            // The sign of the wire area determines whether an outer boundary is needed.
            // A negative isolated wire on a closed sphere removes a hole; its added
            // natural outer wire spans the complete sphere, independently of the trim.
            const hasPole = chains.some((chain) =>
                chain.some((sample) => SphericalCircleProjection.isSphericalSingularPoint(surface, sample.position, SphericalFaceBounds.#LINEAR_COINCIDENCE_TOLERANCE / scale))
            )
            const ids = bound.edges.map((edge) => edge.id)
            const hasSeam = ids.some((id, index) => id && ids.indexOf(id) !== index)
            if (
                face.bounds.length === 1 &&
                !open[0] &&
                !hasPole &&
                !hasSeam &&
                wireArea({ face: { ...face, bounds: [bound] }, analyticEdges }) < 0
            ) {
                return { uMin: 0, uMax: Math.PI * 2, vMin: -Math.PI / 2, vMax: Math.PI / 2 }
            }
            const hulls = []
            const reverse = (face.sameSense !== false) !== (bound.sameSense !== false)
            const wire = reverse ? chains.toReversed().map((chain) => chain.toReversed()) : chains
            for (const [index, chain] of wire.entries()) {
                const first = wire[(index + wire.length - 1) % wire.length].at(-1)
                const last = chain[0]
                if (hasPole && SphericalWireHealing.shouldInsertDegeneratedEdge(surface, first, last, settings)) {
                    // Degenerate edge repair stores a 2D line with the UV chord's
                    // length as its last parameter. UV bounding box expansion evaluates that line at its range
                    // ends; normalized-direction arithmetic can extend beyond either trim pole hull.
                    const du = last.uv[0] - first.uv[0]
                    const dv = last.uv[1] - first.uv[1]
                    const length = Math.sqrt(du * du + dv * dv)
                    hulls.push([first.uv, [first.uv[0] + (du / length) * length, first.uv[1] + (dv / length) * length]])
                }
                const pcurve = chain[0].projectedUvEvaluator.surfacePcurve
                if (pcurve?.type === 'line') {
                    hulls.push(chain[0].parameter > chain.at(-1).parameter ? [chain.at(-1).uv, chain[0].uv] : [chain[0].uv, chain.at(-1).uv])
                } else {
                    hulls.push(pcurve?.controlPoints)
                }
            }
            for (const hull of hulls) {
                if (!hull?.length) {
                    return null
                }
                SphericalFaceBounds.#addSphericalPcurveBounds(points, SphericalFaceBounds.#boundUvPoints(hull))
            }
        }
        return SphericalFaceBounds.#sphericalUvRange(points)
    }

    /**
     * Bounds a spherical UV rectangle, including its boundary isocurves and Cartesian extrema.
     * This is sphere bounds calculation's restricted support contract, with placement before bounding.
     * @param {object} surface Spherical support.
     * @param {object} range Stored UV bounds.
     * @param {number[][]|null} [matrix=null] Optional support placement.
     * @returns {{min: number[], max: number[]}} Raw support box without topological tolerance.
     */
    static resolveSphericalRangeBoundingBox(surface, range, matrix = null) {
        return resolveSphericalRangeSupportBounds(surface, range, matrix)
    }

    /**
     * Bounds the constructed pole wire and the final curve on a surface of each physical circle.
     * Topology replacement can split an edge before or after this face projects its wire. Its copied
     * 2D curve and edge interval must both survive into planar B-spline bounds calculation.
     * @param {object} face Single-wire sphere requiring a U seam.
     * @param {object} bound Original trim wire.
     * @param {object} settings Transfer precision, scale and owning topology.
     * @returns {object|null} Complete physical UV bounds when the circle transfer is available.
     */
    static #resolveTransferredSphericalBounds(face, bound, settings) {
        if (!bound.edges.every((edge) => edge.curveType === 'CIRCLE')) {
            return null
        }
        const owners = settings.edgeOwnerSamplingInputs ?? EdgePointAccess.buildEdgeOwnerSamplingInputs(settings.pcurveBoundingFaces ?? [face])
        const owner = owners.get(bound.edges[0].id)?.find((candidate) => candidate.faceId === face.id)
        const transfer = owner && SphericalCircleOwnerCuts.resolveOwnerTransfer(owner, { ...settings, edgeOwnerSamplingInputs: owners })
        if (!transfer) {
            return null
        }
        const points = transfer.seamRange.map((u) => [u, transfer.pole])
        for (const { pieces } of transfer.edges.values()) {
            for (const { pcurve, domain } of pieces) {
                const box = pcurve.type === 'line'
                    ? SphericalFaceBounds.#boundUvPoints(domain.map((parameter) => StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)))
                    : resolvePlanarBsplineBounds(pcurve, domain[0], domain[1], 0)
                if (!box) {
                    return null
                }
                SphericalFaceBounds.#addSphericalPcurveBounds(points, box)
            }
        }
        return SphericalFaceBounds.#sphericalUvRange(points)
    }

    /**
     * UV bounding box expansion clips each edge box at either straddled nonperiodic V boundary.
     * @param {number[][]} points Points used by the operation.
     * @param {{min: number[], max: number[]}} bounds Mutable edge UV box whose latitude limits are clipped to the spherical domain.
     * @returns {void} Appends the two clamped bound corners to the supplied list.
     */
    static #addSphericalPcurveBounds(points, { min, max }) {
        if (min[1] < -Math.PI / 2 && max[1] > -Math.PI / 2) {
            min[1] = -Math.PI / 2
        }
        if (min[1] < Math.PI / 2 && max[1] > Math.PI / 2) {
            max[1] = Math.PI / 2
        }
        points.push(min, max)
    }

    /**
     * Reads the ordered union of the wire bounds as a face surface adaptor UV rectangle.
     * @param {number[][]} points Points used by the operation.
     * @returns {{ uMin: unknown, uMax: unknown, vMin: unknown, vMax: unknown }} Value.
     */
    static #sphericalUvRange(points) {
        const { min, max } = SphericalFaceBounds.#boundUvPoints(points)
        return { uMin: min[0], uMax: max[0], vMin: min[1], vMax: max[1] }
    }

    /**
     * 2D bounding box initializes from its first pole and retains the current signed zero on an equal extremum.
     * @param {number[][]} points Points used by the operation.
     * @returns {{ min: unknown, max: unknown }} Value.
     */
    static #boundUvPoints(points) {
        const min = points[0].slice(0, 2)
        const max = min.slice()
        for (const point of points) {
            for (let axis = 0; axis < 2; axis++) {
                if (point[axis] < min[axis]) {
                    min[axis] = point[axis]
                }
                if (point[axis] > max[axis]) {
                    max[axis] = point[axis]
                }
            }
        }
        return { min, max }
    }
}
