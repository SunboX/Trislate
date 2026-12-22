import { BsplineOwnerTolerance } from '../bspline/owner-tolerance.mjs'
import { NonperiodicConicPcurve } from './nonperiodic-conic-owner-pcurves.mjs'
import { TorusFacePcurveContext } from '../torus/trimmed-faces/pcurves/face-pcurve-context.mjs'
import { RevolutionWireTolerance } from '../ruled-surfaces/revolution-owner-tolerance.mjs'
import { measureSharedParameterPcurveTolerance } from './shared-parameter-validation.mjs'
import { resolveCylinderOwnerTolerance } from '../cylinder/owner-tolerance.mjs'
import { resolvePlanarOwnerTolerance } from '../planar/owner-tolerance.mjs'
import { resolveSphericalOwnerTolerance } from '../sphere/owner-tolerance.mjs'
import { resolveExtrusionOwnerTolerance } from '../extrusion/extrusion-owner-tolerance.mjs'

const ownerContexts = new WeakMap()

/**
 * Measures the actual healed pcurve of a supported topological edge owner.
 *
 * Transfer and wire healing precede same-parameter validation. Cache their immutable
 * result per face and working-unit/precision context, independently of meshing budgets.
 * @param {object} edge Owner-local edge occurrence.
 * @param {object} surface Owner support in document coordinates.
 * @param {{owningFace?: object, workingLengthScale?: number, lengthUnitScale?: number, modelPrecision?: number}} options Transfer context.
 * @returns {number|null} Owner tolerance in document coordinates, or null for unsupported transfer.
 */
export function resolveOwnerPcurveTolerance(edge, surface, options) {
    if (surface?.type === 'cone') {
        return NonperiodicConicPcurve.resolveOwnerTolerance(edge, surface, options)
    }
    if (surface?.type === 'plane') {
        return resolvePlanarOwnerTolerance(edge, surface, options)
    }
    if (surface?.type === 'surface_of_revolution') {
        return RevolutionWireTolerance.resolveRevolutionOwnerTolerance(edge, surface, options)
    }
    if (surface?.type === 'cylinder') {
        return resolveCylinderOwnerTolerance(edge, surface, options)
    }
    if (surface?.type === 'bspline_surface') {
        return BsplineOwnerTolerance.resolve(edge, surface, options)
    }
    if (surface?.type === 'sphere') {
        return resolveSphericalOwnerTolerance(edge, surface, options)
    }
    if (surface?.type === 'linear_extrusion') {
        return resolveExtrusionOwnerTolerance(edge, surface, options)
    }
    const face = options?.owningFace
    if (surface?.type !== 'torus' || !face) {
        return null
    }
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale ?? 1)
    const key = `${scale}|${options.modelPrecision ?? 'default'}`
    let contexts = ownerContexts.get(face)
    if (!contexts) {
        contexts = new Map()
        ownerContexts.set(face, contexts)
    }
    if (!contexts.has(key)) {
        contexts.set(key, TorusFacePcurveContext.buildFacePcurveContext(face, surface, { ...options, workingUnitScale: scale }))
    }
    const context = contexts.get(key)
    const entry = context?.entries.find((candidate) => candidate.edge === edge)
    if (!entry) {
        return null
    }
    const parameterScale = entry.curve.type === 'line' ? context.workingUnitScale : 1
    const tolerance = measureSharedParameterPcurveTolerance(entry.workingCurve, context.workingSurface, entry.pcurve, {
        domain: entry.domain.map((parameter) => parameter * parameterScale),
        /**
         * Evaluates UV.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
         */
        evaluateUv: (parameter) => entry.evaluateUv(parameter / parameterScale)
    })
    return tolerance === null ? null : tolerance / context.workingUnitScale
}
