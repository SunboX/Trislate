import { SphericalFaceBounds } from '../sampler/geometry/bounds/spherical-face-bounds.mjs'
import { ExtrusionParameterTransfer } from '../../brep/surfaces/analytic/adaptors/linear-extrusion-units.mjs'
import { BsplineCurveGrid } from '../../brep/surfaces/bspline/evaluation/curve-grid.mjs'
import { BsplineFaceBounds } from '../sampler/geometry/bounds/bspline-face-bounds.mjs'
import { CylinderSupportBounds } from '../sampler/geometry/bounds/cylinder-support-bounds.mjs'
import { WorkingExtrusionGeometry } from '../sampler/extrusion/working-geometry.mjs'
import { StraightPcurve } from '../sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { EdgePointAccess } from '../sampler/sampling/overrides/edge-point-access.mjs'
import { LineRevolutionGeometry } from '../../brep/surfaces/analytic/adaptors/line-revolution-parameters.mjs'
import { AnalyticGeometry } from '../../brep/surfaces/analytic/core.mjs'
import { AffineTransform } from '../../brep/placement/transforms.mjs'
import { TorusFaceBounds } from '../sampler/geometry/bounds/toroidal-face-bounds.mjs'
import { BoundsMath } from '../sampler/geometry/bounds/bounds-utils.mjs'
import { Trigonometry } from '../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { isConicalApexVertex } from '../sampler/cone/degenerate-wire.mjs'
import { createExactDataTupleKey } from '../../runtime/exact-data-key.mjs'

import { resolveNonperiodicExtrusionPcurveBounds } from '../sampler/geometry/bounds/nonperiodic-extrusion-pcurve-bounds.mjs'
import { transformDirection } from '../../brep/placement/direction-transform.mjs'
import {
    resolveCylinderWirePcurveBoundingUvs,
    resolveCylinderFacePcurveBoundingUvs
} from '../sampler/cylinder/wire-pcurve-bounds.mjs'
import { resolveTrimmedRuledAnalyticFaceBoundingUvs } from '../sampler/ruled-surfaces/ruled-analytic-face-bounding-box.mjs'
import { resolveConicalRangeSupportBounds } from '../sampler/geometry/bounds/conical-support-bounds.mjs'
import { resolveWorkingPlanarBounds } from './working-planar.mjs'
import { resolveAnalyticExtrusionPcurveBounds, resolvePeriodicBsplineExtrusionPcurveBounds } from '../sampler/geometry/bounds/analytic-extrusion-pcurve-bounds.mjs'
import { buildRevolutionWirePcurveContext } from '../sampler/bands/revolution-wire-pcurve-context.mjs'
import { resolvePlanarBsplineBounds } from '../../brep/planar/geometry/bspline-bounds.mjs'

/** Scopes cached working-space bounds for transferred support. */
export class WorkingSurfaceBounds {
    static #activeWorkingBoundsCaches = new WeakMap()

    /**
     * Shares read-only bounds while an import prepares root and document meshing settings.
     * The caller owns the topology and options for this synchronous preparation; the
     * cache is discarded before any face sampling can mutate their associated state.
     * @template T
     * @param {object} options Private preparation options.
     * @param {function(): T} callback Synchronous scope construction.
     * @returns {T} Prepared scopes.
     */
    static withBoundsCache(options, callback) {
        if (WorkingSurfaceBounds.#activeWorkingBoundsCaches.has(options)) {
            return callback()
        }
        WorkingSurfaceBounds.#activeWorkingBoundsCaches.set(options, {
            placements: new WeakMap(),
            restrictions: new WeakMap(),
            unplaced: new WeakMap()
        })
        try {
            return callback()
        } finally {
            WorkingSurfaceBounds.#activeWorkingBoundsCaches.delete(options)
        }
    }

    /**
     * Bounds supported analytic and B-spline surfaces after length transfer and occurrence placement.
     *
     * Scaling a source box after computing extrema can shift the relative deflection by one ULP.
     * Compute a separate box in working units only when all faces support bounds in that coordinate system.
     * Other surface families retain the original coordinate bounds.
     * @param {object[]} faces Topology faces.
     * @param {number} scale Source geometry to document length scale.
     * @param {number[][]} [matrix=identityMatrix4()] Placement with working translation.
     * @param {object} [options={}] Projection precision and caches.
     * @returns {{min:number[],max:number[]}|null} Working raw support box, or unsupported scope.
     */
    static resolveBounds(faces, scale, matrix = AffineTransform.identity(), options = {}) {
        const cache = WorkingSurfaceBounds.#activeWorkingBoundsCaches.get(options)
        if (!cache || !faces || typeof faces !== 'object') {
            return WorkingSurfaceBounds.#computeWorkingSurfaceBounds(faces, scale, matrix, options)
        }
        let byPlacement = cache.placements.get(faces)
        if (!byPlacement) {
            byPlacement = new Map()
            cache.placements.set(faces, byPlacement)
        }
        const key = createExactDataTupleKey(scale, matrix)
        if (key === null) {
            return WorkingSurfaceBounds.#computeWorkingSurfaceBounds(faces, scale, matrix, options)
        }
        if (!byPlacement.has(key)) {
            byPlacement.set(key, WorkingSurfaceBounds.#computeWorkingSurfaceBounds(faces, scale, matrix, options))
        }
        const value = byPlacement.get(key)
        return value ? { ...value, min: value.min.slice(), max: value.max.slice() } : null
    }

    /**
     * Retains face restrictions for one immutable set of transferred pcurve owners and working length unit.
     * The underlying surface determines the UV bounds. Retain the occurrence transform separately
     * so each placement can apply its own transformation to the same surface.
     * @param {object[]} ownerFaces All faces whose physical edge replacements can affect the restriction.
     * @param {number} scale Source-to-working length factor.
     * @param {object} options Private preparation and projection state.
     * @returns {WeakMap|null} Restrictions shared by placements in this preparation.
     */
    static #workingFaceRanges(ownerFaces, scale, options) {
        const byOwners = WorkingSurfaceBounds.#activeWorkingBoundsCaches.get(options)?.restrictions
        if (!byOwners || !Array.isArray(ownerFaces)) {
            return null
        }
        let byScale = byOwners.get(ownerFaces)
        if (!byScale) {
            byOwners.set(ownerFaces, (byScale = new Map()))
        }
        if (!byScale.has(scale)) {
            byScale.set(scale, new WeakMap())
        }
        return byScale.get(scale)
    }

    /**
     * Returns local support data that one face contributes before any occurrence placement.
     * Each occurrence applies its placement to the same evaluated surface points. The face, options
     * and length scale determine these points within one preparation. The placement loops read them
     * without modifying the cached values.
     * @template T
     * @param {object} face Transferred face, unchanged during the preparation.
     * @param {number} scale Source-to-working length factor.
     * @param {object} options Private preparation options that own the cache.
     * @param {string} kind Support algorithm whose result is requested.
     * @param {function(): T} build Pure computation of the local support data.
     * @returns {T} The retained or newly computed local support data.
     */
    static #unplacedSupport(face, scale, options, kind, build) {
        const byFace = WorkingSurfaceBounds.#activeWorkingBoundsCaches.get(options)?.unplaced
        if (!byFace || !face || typeof face !== 'object') {
            return build()
        }
        let entries = byFace.get(face)
        if (!entries) {
            byFace.set(face, (entries = new Map()))
        }
        // Scale is a finite positive number here, so its string form identifies it exactly.
        const key = kind + ':' + scale
        if (entries.has(key)) {
            return entries.get(key)
        }
        const value = build()
        entries.set(key, value)
        return value
    }

    /**
     * Computes one uncached support box for the current preparation.
     * @param {object} faces Faces used by the operation.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @param {number[][]} matrix Input matrix supplying `uniformScale`, `homogeneousRotation`.
     * @param {object} options Optional overrides for this operation with `pcurveBoundingFaces`, `edgeOwnerSamplingInputs`, `modelPrecision`.
     * @returns {{ min: number[], max: number[] }|null} Working surface bounds, or null when unavailable.
     */
    static #computeWorkingSurfaceBounds(faces, scale, matrix, options) {
        if (!Array.isArray(faces) || !Number.isFinite(scale) || scale <= 0) {
            return null
        }
        // An empty shape contributes no face bounds. Keep the empty box so auxiliary geometry
        // can still expand it without disabling bounds for other shapes.
        if (faces.length === 0) {
            return { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
        }
        // STEP 3D transformation preserves the proper rotation separately from its signed scale.
        // A general affine matrix cannot supply those rounding operations.
        const rotation = matrix.homogeneousRotation ?? matrix
        const scaledPlacement = matrix.homogeneousRotation && matrix.uniformScale !== 1
        if (scaledPlacement && (!Number.isFinite(matrix.uniformScale) || matrix.uniformScale === 0)) {
            return null
        }
        for (let first = 0; first < 3; first++) {
            for (let second = first; second < 3; second++) {
                const product = rotation[first].slice(0, 3).reduce((sum, value, axis) => sum + value * rotation[second][axis], 0)
                if (Math.abs(product - Number(first === second)) > 1e-12) {
                    return null
                }
            }
        }
        const isIdentity = matrix.every((row, i) => row.every((value, j) => value === Number(i === j)))
        const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
        const ownerFaces = options.pcurveBoundingFaces ?? faces
        const ranges = WorkingSurfaceBounds.#workingFaceRanges(ownerFaces, scale, options)
        const owners = { faces: ownerFaces, inputs: options.edgeOwnerSamplingInputs }
        let computedZeroGap = true
        for (const face of faces) {
            const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
            let apexRange
            if (surface?.type === 'cone' && !surface.vDomain && face.bounds.length &&
                face.bounds.every((bound) => bound.loopType === 'vertex' && !bound.edges.length)) {
                const settings = { ...options, lengthUnitScale: scale, modelPrecision: face.representationPrecision ?? options.modelPrecision }
                if (face.bounds.every((bound) => !isConicalApexVertex(bound, surface, settings))) {
                    // Repair removed the degenerate wires away from the cone apex.
                    // The remaining surface has an infinite V range, so set the full extent without enlarging the gap.
                    box.min.fill(-1e100)
                    box.max.fill(1e100)
                    continue
                }
                // At the cone apex the entire pcurve has one slant parameter V. Bound its constant-V circle
                // even when the transferred vertex lies slightly off the apex within tolerance.
                const slant = -(surface.radius * scale) / Trigonometry.sin(surface.semiAngle)
                const axial = slant * Trigonometry.cos(surface.semiAngle)
                apexRange = { uMin: 0, uMax: 2 * Math.PI, vMin: axial, vMax: axial, slantDomain: [slant, slant] }
            }
            // A face without wires uses its natural parameter range. An infinite nonplanar support opens every axis.
            if (face.unboundedFace && surface?.type !== 'plane') {
                box.min.fill(-1e100)
                box.max.fill(1e100)
                continue
            }
            // Scaling is supported here for planes with explicit edge curves. Other supports use the placement fallback.
            if (scaledPlacement && (surface?.type !== 'plane' || !face.bounds.some((bound) => bound.edges?.length))) {
                return null
            }
            if (surface?.type !== 'plane') {
                computedZeroGap = false
            }
            if (surface?.type === 'bspline_surface') {
                const points = WorkingSurfaceBounds.#unplacedSupport(face, scale, options, 'bspline', () =>
                    BsplineFaceBounds.resolveFaceBoundingBoxSupportPoints(face, surface, {
                        ...options,
                        workingLengthScale: scale,
                        workingGeometryOutput: true
                    })
                )
                if (!points.length) {
                    return null
                }
                for (const point of points) {
                    BoundsMath.accumulatePoint(isIdentity ? point : AffineTransform.point(point, matrix), box.min, box.max)
                }
                continue
            }
            if (surface?.type === 'plane') {
                const support = resolveWorkingPlanarBounds(face, scale, matrix, options)
                if (!support) {
                    return null
                }
                if (!support.computedZeroGap) {
                    computedZeroGap = false
                }
                BoundsMath.accumulatePoint(support.min, box.min, box.max)
                BoundsMath.accumulatePoint(support.max, box.min, box.max)
                continue
            }
            if (surface?.type === 'linear_extrusion') {
                const support = WorkingSurfaceBounds.#resolveWorkingExtrusionBounds(face, surface, scale, matrix, options)
                if (!support) {
                    return null
                }
                BoundsMath.accumulatePoint(support.min, box.min, box.max)
                BoundsMath.accumulatePoint(support.max, box.min, box.max)
                continue
            }
            if (surface?.sourceSurfaceOfRevolution || surface?.type === 'surface_of_revolution') {
                const support = WorkingSurfaceBounds.#resolveWorkingRevolutionBounds(face, surface, scale, matrix, options)
                if (!support) {
                    return null
                }
                BoundsMath.accumulatePoint(support.min, box.min, box.max)
                BoundsMath.accumulatePoint(support.max, box.min, box.max)
                continue
            }
            if (!['torus', 'sphere', 'cylinder', 'cone'].includes(surface?.type)) {
                return null
            }
            const working = {
                ...surface,
                origin: surface.origin.map((value) => value * scale),
                ...(surface.type === 'torus'
                    ? { majorRadius: surface.majorRadius * scale, minorRadius: surface.minorRadius * scale }
                    : { radius: surface.radius * scale })
            }
            let range = apexRange ?? ranges?.get(face)
            if (!range) {
                range = WorkingSurfaceBounds.#resolveWorkingAnalyticFaceRange(face, surface, working, scale, options, owners)
                if (!range) {
                    return null
                }
                ranges?.set(face, range)
            }
            let support
            if (surface.type === 'sphere') {
                support = SphericalFaceBounds.resolveSphericalRangeBoundingBox(working, range, isIdentity ? null : matrix)
            } else {
                const placed = isIdentity
                    ? working
                    : {
                          ...working,
                          origin: AffineTransform.point(working.origin, matrix),
                          xAxis: transformDirection(working.xAxis, matrix),
                          yAxis: transformDirection(working.yAxis, matrix),
                          zAxis: transformDirection(working.zAxis, matrix)
                      }
                if (surface.type === 'torus') {
                    support = TorusFaceBounds.resolveRangeBoundingBox(placed, range.uMin, range.uMax, range.vMin, range.vMax)
                } else {
                    const minimum = [range.uMin, range.vMin]
                    const maximum = [range.uMax, range.vMax]
                    support =
                        surface.type === 'cylinder'
                            ? CylinderSupportBounds.resolveCylinderRangeSupportBounds(placed, minimum, maximum)
                            : resolveConicalRangeSupportBounds(placed, minimum, maximum, 1, range.slantDomain)
                }
            }
            if (!support) {
                return null
            }
            BoundsMath.accumulatePoint(support.min, box.min, box.max)
            BoundsMath.accumulatePoint(support.max, box.min, box.max)
        }
        if (computedZeroGap) {
            box.computedZeroGap = true
        }
        return box
    }

    /**
     * Bounds the pcurves in the transferred surface parameter space, before applying the occurrence location.
     * @param {object} face Transferred face.
     * @param {object} surface Local support in source units.
     * @param {object} working Local support in working units.
     * @param {number} scale Source-to-working length factor.
     * @param {object} options Projection and healing settings.
     * @param {{faces:object[],inputs:Map|undefined}} owners Source faces and their shared edge information for this bounds pass.
     * @returns {{uMin:number,uMax:number,vMin:number,vMax:number}|null} Finite usable restriction, or unavailable.
     */
    static #resolveWorkingAnalyticFaceRange(face, surface, working, scale, options, owners) {
        if (surface.type === 'torus') {
            return TorusFaceBounds.resolveTrimmedUvRange(face, surface, { ...options, workingLengthScale: scale })
        }
        if (surface.type === 'sphere') {
            return BoundsMath.isVertexLoopOnlyFace(face)
                ? { uMin: 0, uMax: Math.PI * 2, vMin: -Math.PI / 2, vMax: Math.PI / 2 }
                : SphericalFaceBounds.resolveFacePcurveRange(face, surface, {
                      ...options,
                      workingLengthScale: scale,
                      pcurveBoundingFaces: owners.faces
                  })
        }
        if (surface.type === 'cylinder') {
            // Resolving a missing seam can change shared edges between two open periodic wires.
            // Each owner uses the replacements available at its own transfer.
            if (face.bounds.length > 1 && !owners.inputs) {
                owners.inputs = EdgePointAccess.buildEdgeOwnerSamplingInputs(owners.faces)
            }
            const periodic = resolveCylinderFacePcurveBoundingUvs(face, surface, {
                ...options,
                edgeOwnerSamplingInputs: face.bounds.length > 1 ? owners.inputs : options.edgeOwnerSamplingInputs,
                workingLengthScale: scale
            })
            const uvWires = periodic
                ? [periodic]
                : face.bounds.map((bound) =>
                      resolveCylinderWirePcurveBoundingUvs(bound, surface, {
                          ...options,
                          workingLengthScale: scale,
                          workingUvOutput: true,
                          computedFace: face,
                          computedFaceSameSense: face.sameSense
                      })
                  )
            if (uvWires.some((wire) => !wire?.length)) {
                return null
            }
            let uMin = Infinity
            let uMax = -Infinity
            let vMin = Infinity
            let vMax = -Infinity
            for (const wire of uvWires) {
                for (const [u, v] of wire) {
                    uMin = Math.min(uMin, u)
                    uMax = Math.max(uMax, u)
                    vMin = Math.min(vMin, v)
                    vMax = Math.max(vMax, v)
                }
            }
            return { uMin, uMax, vMin, vMax }
        }
        const range = resolveTrimmedRuledAnalyticFaceBoundingUvs(face, surface, { ...options, workingLengthScale: scale })
        if (!range) {
            return null
        }
        const minimum = [range.uvMin[0], range.uvMin[1] * scale]
        const maximum = [range.uvMax[0], range.uvMax[1] * scale]
        for (const bound of face.bounds.filter((bound) => bound.loopType === 'vertex')) {
            // Surface singularity detection supplies the degenerate
            // full-U pcurve at -reference radius/sin(cone half-angle). Edge-only ranges omit it.
            const apexV = -working.radius / Trigonometry.sin(surface.semiAngle)
            const axialV = apexV * Trigonometry.cos(surface.semiAngle)
            const apexOffset = -working.radius / Math.tan(surface.semiAngle)
            const apex = working.origin.map((value, axis) => value + apexOffset * working.zAxis[axis])
            const precision = Math.max(1e-7, (Number(options.repairPrecision ?? options.modelPrecision) || 0) * scale)
            if (!bound.vertex) {
                return null
            }
            const delta = apex.map((value, axis) => value - bound.vertex[axis] * scale)
            if (Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]) > precision) {
                return null
            }
            minimum[0] = Math.min(minimum[0], 0)
            maximum[0] = Math.max(maximum[0], Math.PI * 2)
            minimum[1] = Math.min(minimum[1], axialV)
            maximum[1] = Math.max(maximum[1], axialV)
        }
        return { uMin: minimum[0], uMax: maximum[0], vMin: minimum[1], vMax: maximum[1] }
    }

    /**
     * Bounds a surface of revolution on the UV grid selected by the repaired pcurves.
     * Keep their periodic branch. Extrapolation beyond the meridian domain can leave the control hull
     * even when all weights are positive.
     * @param {object} face Source revolution face.
     * @param {object} surface Revolution descriptor or recognized analytic support.
     * @param {number} scale Length transfer.
     * @param {number[][]} matrix Rigid occurrence placement.
     * @param {object} options Projection context.
     * @returns {object|null} Working grid bounds, or unsupported stored trims.
     */
    static #resolveWorkingRevolutionBounds(face, surface, scale, matrix, options) {
        const grid = WorkingSurfaceBounds.#unplacedSupport(face, scale, options, 'revolution', () =>
            WorkingSurfaceBounds.#evaluateWorkingRevolutionGrid(face, surface, scale, options)
        )
        if (!grid) {
            return null
        }
        const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
        for (const row of grid) {
            for (const point of row) {
                BoundsMath.accumulatePoint(AffineTransform.point(point, matrix), box.min, box.max)
            }
        }
        return box
    }

    /**
     * Evaluates the local surface bounds grid of a revolution face before its occurrence placement.
     * @param {object} face Source revolution face.
     * @param {object} surface Revolution descriptor or recognized analytic support.
     * @param {number} scale Length transfer.
     * @param {object} options Projection context.
     * @returns {number[][][]|null} 33 rows of rotated meridian points in U order, or null for unsupported stored trims.
     */
    static #evaluateWorkingRevolutionGrid(face, surface, scale, options) {
        if (face.bounds.length !== 1 || !face.bounds[0].edges?.length || face.bounds[0].edges.some((edge) => edge.pcurve)) {
            return null
        }
        const copy = { ...face, bounds: face.bounds.map((bound) => ({ ...bound, edges: bound.edges.map((edge) => ({ ...edge })) })) }
        const context = buildRevolutionWirePcurveContext(copy, surface, { ...options, lengthUnitScale: scale })
        if (!context) {
            return null
        }
        const source = surface.sourceSurfaceOfRevolution ?? surface
        const [first, last] = source.basisCurve.domain ?? [-Infinity, Infinity]
        const range = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] }
        for (const samples of context.aligned) {
            const pcurve = samples[0]?.pcurve
            const parameters = samples.map((sample) => sample.parameter).sort((a, b) => a - b)
            if (!parameters.every(Number.isFinite)) {
                return null
            }
            let box
            if (pcurve?.type === 'bspline_curve') {
                box = resolvePlanarBsplineBounds(pcurve, parameters[0], parameters.at(-1), 0)
            } else if (pcurve?.type === 'line') {
                const points = [parameters[0], parameters.at(-1)].map((parameter) => StraightPcurve.evaluateSurfaceCurve(pcurve, parameter))
                box = {
                    min: [0, 1].map((axis) => Math.min(...points.map((point) => point[axis]))),
                    max: [0, 1].map((axis) => Math.max(...points.map((point) => point[axis])))
                }
            }
            if (!box) {
                return null
            }
            // Clip a nonperiodic trim only when it crosses a natural bound. Keep wholly extrapolated trims.
            if (!source.basisCurve.periodic) {
                if (box.min[1] < first && first < box.max[1]) {
                    box.min[1] = first
                }
                if (box.min[1] < last && last < box.max[1]) {
                    box.max[1] = last
                }
            }
            for (let axis = 0; axis < 2; axis++) {
                range.min[axis] = Math.min(range.min[axis], box.min[axis])
                range.max[axis] = Math.max(range.max[axis], box.max[axis])
            }
        }
        const working = context.workingSurface
        const parameters = Array.from({ length: 33 }, (_, index) => range.min[1] + ((range.max[1] - range.min[1]) * index) / 32)
        const basis = working.basisCurve
        // Evaluate the meridian in a batch before rotation. Consecutive B-spline samples in the
        // same knot span share polynomial coefficients.
        const meridian =
            basis.type === 'bspline_curve'
                ? BsplineCurveGrid.evaluateBsplineCurveGridPoints(basis, parameters)
                : parameters.map((v) => {
                      if (basis.type === 'line') {
                          return basis.origin.map((value, axis) => value + v * basis.direction[axis])
                      }
                      // Combine the trigonometric terms before multiplying by the circle radius.
                      const cosine = Trigonometry.cos(v)
                      const sine = Trigonometry.sin(v)
                      return basis.origin.map((value, axis) => value + basis.radius * (cosine * basis.xAxis[axis] + sine * basis.yAxis[axis]))
                  })
        if (!meridian.length) {
            return null
        }
        const grid = []
        for (let index = 0; index < 33; index++) {
            const u = range.min[0] + ((range.max[0] - range.min[0]) * index) / 32
            grid.push(LineRevolutionGeometry.rotateRevolutionMeridian(working, meridian, u))
        }
        return grid
    }

    /**
     * Bounds a linear extrusion on a 33-by-33 grid in working units.
     * Add V times the extrusion direction to the local curve point before placing each sample.
     * @param {object} face Extrusion topology with a supported finite UV range.
     * @param {object} surface Extrusion descriptor in source units.
     * @param {number} scale Source-to-working length factor.
     * @param {number[][]} matrix Working-coordinate occurrence placement.
     * @param {object} options Transfer precision and complete owner scope.
     * @returns {{min:number[],max:number[]}|null} Raw placed grid box, or unsupported range.
     */
    static #resolveWorkingExtrusionBounds(face, surface, scale, matrix, options) {
        // Standalone finite surfaces have natural edges. Center the repaired pcurves before selecting the grid interval.
        const natural = face.sourceKind === 'geometric_set_surface' && !face.bounds.length
        const workingOptions = { ...options, workingLengthScale: scale, workingUvOutput: true }
        const working = WorkingExtrusionGeometry.buildWorkingExtrusionSurface(surface, scale)
        const uShift = natural ? ExtrusionParameterTransfer.naturalExtrusionPcurveUShift(working) : 0
        const range =
            natural && working.uDomain?.every(Number.isFinite) && working.vDomain?.every(Number.isFinite)
                ? {
                      uMin: uShift ? working.uDomain[0] + uShift : working.uDomain[0],
                      uMax: uShift ? working.uDomain[1] + uShift : working.uDomain[1],
                      vMin: working.vDomain[0],
                      vMax: working.vDomain[1]
                  }
                : (resolveAnalyticExtrusionPcurveBounds(face, surface, workingOptions) ??
                  resolvePeriodicBsplineExtrusionPcurveBounds(face, surface, workingOptions) ??
                  resolveNonperiodicExtrusionPcurveBounds(face, surface, workingOptions))
        if (!range) {
            return null
        }
        const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
        const firstV = range.vMin
        const lastV = range.vMax
        const uParameters = Array.from({ length: 33 }, (_, i) => range.uMin + ((range.uMax - range.uMin) * i) / 32)
        const basisPoints = WorkingSurfaceBounds.#evaluateExtrusionBasisGrid(working.basisCurve, uParameters)
        for (let i = 0; i < uParameters.length; i++) {
            const u = uParameters[i]
            const basisPoint = basisPoints?.[i] ?? null
            for (let j = 0; j < 33; j++) {
                const v = firstV + ((lastV - firstV) * j) / 32
                const point = basisPoint
                    ? basisPoint.map((value, axis) => value + v * working.extrusionVector[axis])
                    : AnalyticGeometry.evaluateSurface(working, [u, v]).position
                BoundsMath.accumulatePoint(AffineTransform.point(point, matrix), box.min, box.max)
            }
        }
        return box
    }

    /**
     * Evaluates an extrusion profile at the grid's U coordinates. Factor out the common radius
     * for a circle. For an ellipse, add the two scaled axis contributions to the origin in order.
     * @param {object} basis Transferred curve in working units.
     * @param {number[]} parameters U coordinates of the bounding grid.
     * @returns {number[][]|null} Basis points, or null for the scalar surface evaluator.
     */
    static #evaluateExtrusionBasisGrid(basis, parameters) {
        if (basis.type === 'bspline_curve') {
            return BsplineCurveGrid.evaluateBsplineCurveGridPoints(basis, parameters)
        }
        if (basis.type !== 'circle' && basis.type !== 'ellipse') {
            return null
        }
        return parameters.map((parameter) => {
            const cosine = Trigonometry.cos(parameter)
            const sine = Trigonometry.sin(parameter)
            if (basis.type === 'circle') {
                return basis.origin.map((value, axis) => value + basis.radius * (cosine * basis.xAxis[axis] + sine * basis.yAxis[axis]))
            }
            return basis.origin.map(
                (value, axis) => value + basis.majorRadius * cosine * basis.xAxis[axis] + basis.minorRadius * sine * basis.yAxis[axis]
            )
        })
    }
}
