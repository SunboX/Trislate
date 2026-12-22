import { BsplineSeamComposition } from './missing-seam.mjs'
import { SharedBsplineWireHealing } from './shared-wire-healing.mjs'
import { BsplineWireShifts } from './wires/shifts.mjs'
import { StraightPcurve } from './projected-pcurves/straight-pcurve.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { EdgePointAccess } from '../sampling/overrides/edge-point-access.mjs'
import { registerOwnedPcurveSampler } from '../pcurves/sampler-ownership.mjs'
import { transferBsplineFaceWires } from '../../../brep/topology/wires/bspline-wire-transfer.mjs'
import { resolvePlanarBsplineBounds } from '../../../brep/planar/geometry/bspline-bounds.mjs'
import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'

/** Resolves trimmed bounds from transferred B-spline wires and pcurves. */
export class BsplinePcurveBounds {
    /**
     * Unclamped surface point evaluation options shared by every evaluation in this class. The surface
     * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
     * @type {Readonly<{clampUv: false}>}
     */
    static #UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

    static #contexts = new WeakMap()
    static #singleFaceScopes = new WeakMap()
    static #privateEndpointChains = BsplinePcurveBounds.#transferEndpointChains.bind(null)

    static {
        // UV bounding box expansion reads the healed 2D curve and its interval. These chains belong to
        // the copied wire, so topology repair can request its 3D edges only when a 2D intersection needs them.
        registerOwnedPcurveSampler(BsplinePcurveBounds.#privateEndpointChains)
    }

    /**
     * Applies UV bounding box expansion on retained, healed B-spline-face pcurves.
     * Shape transfer runs on private topology copies so bounding a shape does not
     * mutate the importer's original transfer intervals or endpoint-cache state.
     * @param {object} face Original face descriptor.
     * @param {object} surface B-spline support descriptor in source coordinates.
     * @param {object} [options={}] Transfer precision, working units, and complete face scope.
     * @returns {{uMin: number, uMax: number, vMin: number, vMax: number}|null} UV rectangle, or null when no edge
     * contributes a pcurve and the caller has to use the natural surface bounds.
     */
    static resolve(face, surface, options = {}) {
        if (!face?.bounds?.length || surface?.type !== 'bspline_surface') {
            return null
        }
        const scope = BsplinePcurveBounds.#resolveScope(face, options)
        const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
        const key = `${scale}|${options.modelPrecision}|${options.repairPrecision}|${options.workingRepairPrecision}`
        let cached = BsplinePcurveBounds.#contexts.get(scope)
        if (!cached) {
            BsplinePcurveBounds.#contexts.set(scope, (cached = new Map()))
        }
        let context = cached.get(key)
        if (!context) {
            const copies = scope.map(BsplinePcurveBounds.#cloneFace)
            context = {
                copies: new Map(scope.map((original, index) => [original, copies[index]])),
                bounds: new WeakMap(),
                settings: { ...options, lengthUnitScale: scale, edgeOwnerSamplingInputs: EdgePointAccess.buildEdgeOwnerSamplingInputs(copies) }
            }
            cached.set(key, context)
        }
        if (context.bounds.has(face)) {
            return context.bounds.get(face)
        }
        const copy = context.copies.get(face)
        if (!copy) {
            return null
        }
        const workingSurface =
            scale === 1
                ? surface
                : {
                      ...surface,
                      controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * scale)))
                  }
        const bounds = { uMin: Infinity, uMax: -Infinity, vMin: Infinity, vMax: -Infinity }
        const composedWires = BsplineSeamComposition.compose(copy, surface, context.settings, { projectionOnly: true })
        // An observer can retain and edit the underlying geometry even though the topological occurrences are copied.
        const sampleChains = StepMeshingScope.getUnobservedGeometryState(surface)
            ? BsplinePcurveBounds.#privateEndpointChains
            : BsplinePcurveBounds.#transferEndpointChains
        for (const [index, bound] of copy.bounds.entries()) {
            const wire = composedWires
                ? index === 0
                    ? { chains: composedWires.flatMap((wire) => wire.healedEdgeSampleChains.map((chain) => chain.samples)) }
                    : { chains: [] }
                : (SharedBsplineWireHealing.prepareBsplineSharedWireHealing(bound.edges, context.settings, sampleChains, { uvBoundsOnly: true }) ??
                  BsplinePcurveBounds.#transferUnsharedWire(bound, copy, surface, context.settings))
            for (const chain of wire.chains) {
                const box = BsplinePcurveBounds.#boundPcurve(chain)
                if (!box) {
                    return null
                }
                for (let axis = 0; axis < 2; axis++) {
                    BsplinePcurveBounds.#clipEdgeRange(workingSurface, box.min, box.max, axis)
                }
                bounds.uMin = Math.min(bounds.uMin, box.min[0])
                bounds.uMax = Math.max(bounds.uMax, box.max[0])
                bounds.vMin = Math.min(bounds.vMin, box.min[1])
                bounds.vMax = Math.max(bounds.vMax, box.max[1])
            }
        }
        if (!Object.values(bounds).every(Number.isFinite)) {
            return null
        }
        context.bounds.set(face, bounds)
        return { ...bounds }
    }

    /**
     * Transfers the pcurves of a wire omitted by shared healing, for example on a face with a single-edge boundary.
     *
     * Edge curve repair projects each edge and periodic wire shift correction moves the whole pcurve to the branch of its
     * predecessor. UV bounding box expansion returns early for an edge without a 2D curve, so an edge whose transfer
     * fails drops out and its neighbours still count.
     * @param {object} bound Input bound supplying `edges`, `sameSense`.
     * @param {object} face Transferred face or face occurrence being processed with `sameSense`.
     * @param {object} surface B-spline support in source coordinates.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @returns {{chains: object[][]}} Pcurve endpoint chains of the transferable edges; empty when no edge has a pcurve.
     */
    static #transferUnsharedWire(bound, face, surface, settings) {
        let chains = BsplinePcurveBounds.#transferEndpointChains(bound.edges, surface, settings)
        if (chains.length !== bound.edges.length) {
            chains = bound.edges.flatMap((edge) => BsplinePcurveBounds.#transferEndpointChains([edge], surface, settings))
            return { chains }
        }
        const reversed = (face.sameSense !== false) !== (bound.sameSense !== false)
        for (let pass = 0; pass < 2; pass += 1) {
            chains = BsplineWireShifts.fix(bound.edges, chains, surface, settings, reversed)
        }
        return { chains }
    }

    /**
     * Resolves a stable bounding scope even for a standalone face query.
     * @param {object} face Transferred face or face occurrence being processed.
     * @param {object} options Optional overrides for this operation with `pcurveBoundingFaces`.
     * @returns {unknown} Value produced by the current scope.
     */
    static #resolveScope(face, options) {
        if (options.pcurveBoundingFaces?.includes(face)) {
            return options.pcurveBoundingFaces
        }
        let scope = BsplinePcurveBounds.#singleFaceScopes.get(face)
        if (!scope) {
            BsplinePcurveBounds.#singleFaceScopes.set(face, (scope = [face]))
        }
        return scope
    }

    /**
     * Copies mutable topological occurrences while retaining immutable STEP geometry.
     * @param {object} face Transferred face or face occurrence being processed with `pcurveTransferBounds`, `bounds`.
     * @returns {object} Face.
     */
    static #cloneFace(face) {
        const edges = new Map()
        /**
         * Clones the bounds.
         * @param {unknown[]} bounds Bounds used by the operation.
         * @returns {unknown} Value produced by the current bounds.
         */
        const cloneBounds = (bounds) =>
            bounds.map((bound) => ({
                ...bound,
                edges: bound.edges.map((edge) => {
                    if (!edges.has(edge)) {
                        edges.set(edge, { ...edge })
                    }
                    return edges.get(edge)
                })
            }))
        return {
            ...face,
            bounds: cloneBounds(face.bounds ?? []),
            ...(face.pcurveTransferBounds ? { pcurveTransferBounds: cloneBounds(face.pcurveTransferBounds) } : {})
        }
    }

    /**
     * Supplies exact stored endpoints to the same shared-wire healing pipeline used by meshing.
     * @param {object[]} edges Copied oriented edge occurrences in wire order.
     * @param {object} surface B-spline support in source coordinates.
     * @param {object} settings Working units, transfer precision and shared owner data.
     * @param {{retainedPcurves?: Map<object, object>}} [options={}] Stored curves to reevaluate after a shared edge range changes.
     * @returns {{position: number[], uv: number[], parameter: number, pcurve: object}[][]} Two endpoints per edge, or an empty array if transfer failed.
     */
    static #transferEndpointChains(edges, surface, settings, options = {}) {
        return transferBsplineFaceWires({ bounds: [{ edges }] }, surface, settings, options)?.[0]?.chains ?? []
    }

    /**
     * Bounds a retained raw pcurve on its final boundary representation edge interval with zero enlargement.
     * @param {unknown[]} chain Ordered samples and parameter range for one edge occurrence.
     * @returns {{ min: number[], max: number[] }|null} Value, or null when unavailable.
     */
    static #boundPcurve(chain) {
        const pcurve = chain[0]?.pcurve
        const range = [chain[0]?.parameter, chain.at(-1)?.parameter].sort((a, b) => a - b)
        if (!range.every(Number.isFinite)) {
            return null
        }
        if (pcurve?.type === 'bspline_curve') {
            return resolvePlanarBsplineBounds(pcurve, range[0], range[1], 0)
        }
        if (pcurve?.type !== 'line') {
            return null
        }
        const points = range.map((parameter) => StraightPcurve.evaluateSurfaceCurve(pcurve, parameter))
        return {
            min: [0, 1].map((axis) => Math.min(...points.map((point) => point[axis]))),
            max: [0, 1].map((axis) => Math.max(...points.map((point) => point[axis])))
        }
    }

    /**
     * Clips one edge's rectangle only when it straddles a nonperiodic natural bound.
     * @param {object} surface Support surface descriptor for this operation with `uPeriodic`, `vPeriodic`, `uDomain`.
     * @param {number[]} minimum Minimum used by the operation.
     * @param {number[]} maximum Maximum used by the operation.
     * @param {number} axis Axis used by the operation.
     * @returns {void}
     */
    static #clipEdgeRange(surface, minimum, maximum, axis) {
        if ((axis === 0 ? surface.uPeriodic : surface.vPeriodic) || BsplinePcurveBounds.#isPeriodicAcrossEdge(surface, minimum, maximum, axis)) {
            return
        }
        const domain = axis === 0 ? surface.uDomain : surface.vDomain
        if (minimum[axis] < domain[0] && domain[0] < maximum[axis]) {
            minimum[axis] = domain[0]
        }
        if (minimum[axis] < domain[1] && domain[1] < maximum[axis]) {
            maximum[axis] = domain[1]
        }
    }

    /**
     * Applies boundary analysis' closed-surface and continuation probes before clipping an edge.
     * @param {object} surface Support surface descriptor for this operation with `uDomain`, `vDomain`.
     * @param {unknown[]} minimum Minimum used by the operation.
     * @param {unknown[]} maximum Maximum used by the operation.
     * @param {unknown} axis Axis used by the operation.
     * @returns {boolean} Whether the input meets the periodic across edge condition.
     */
    static #isPeriodicAcrossEdge(surface, minimum, maximum, axis) {
        const domain = axis === 0 ? surface.uDomain : surface.vDomain
        if (minimum[axis] >= domain[0] && maximum[axis] <= domain[1]) {
            return false
        }
        const other = axis === 0 ? surface.vDomain : surface.uDomain
        const squareTolerance = 100 * 1e-7 * 1e-7
        /**
         * Evaluates the point at the requested parameter.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @param {number} cross Cross used by the operation.
         * @returns {number[]} Value.
         */
        const point = (parameter, cross) =>
            AnalyticGeometry.evaluateSurface(surface, axis === 0 ? [parameter, cross] : [cross, parameter], BsplinePcurveBounds.#UNCLAMPED_SURFACE_VALUE).position
        /**
         * Tests whether two values are equivalent for this operation.
         * @param {number[]} a First sequence in the calculation.
         * @param {number[]} b Second sequence in the calculation.
         * @returns {boolean} Whether the operation succeeds.
         */
        const same = (a, b) => a.reduce((sum, value, index) => sum + (value - b[index]) ** 2, 0) <= squareTolerance
        for (const cross of other) {
            if (!same(point(domain[0], cross), point(domain[1], cross))) {
                return false
            }
        }
        const cross = (other[0] + other[1]) * 0.5
        const period = domain[1] - domain[0]
        if (minimum[axis] < domain[0]) {
            for (const parameter of [minimum[axis], (minimum[axis] + domain[0]) * 0.5, domain[0]]) {
                if (!same(point(parameter, cross), point(parameter + period, cross))) {
                    return false
                }
            }
        }
        if (maximum[axis] > domain[1]) {
            for (const parameter of [domain[1], (maximum[axis] + domain[1]) * 0.5, maximum[axis]]) {
                if (!same(point(parameter, cross), point(parameter - period, cross))) {
                    return false
                }
            }
        }
        return true
    }
}
