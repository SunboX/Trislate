import { GeometricSetExtrusionFace } from './extrusion-faces.mjs'
import { GeometricSetBsplineFace } from './bspline-faces.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'

import { sampleGeometricSetPlanarFace } from './planar-faces.mjs'
import { sampleGeometricSetConicalFace } from './conical-faces.mjs'

/**
 * Samples finite surfaces with natural bounds, including STEP `GEOMETRIC_SET` items.
 *
 * Geometrically bounded surface representations can contain directly-owned surfaces without B-Rep
 * face loops. Those items are already finite when they are B-spline surfaces or rectangular-trimmed
 * extrusion surfaces, so sampling their whole parameter domain restores the renderable geometry.
 *
 * @param {object} face Geometric-set or healed natural-boundary face descriptor.
 * @param {object|null} surface Described surface.
 * @param {{linearDeflection?: number, angularDeflection?: number}} settings Meshing settings.
 * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sampled face geometry.
 */
export function sampleGeometricSetSurfaceFace(face, surface, settings) {
    if (
        (face?.sourceKind !== 'geometric_set_surface' && face?.computedNaturalBoundary !== true) ||
        !isSupportedGeometricSetSurface(surface)
    ) {
        return PlanarGeometry.createEmptySample()
    }

    if (surface.type === 'bspline_surface') {
        return GeometricSetBsplineFace.sampleFace(face, surface, settings)
    }
    if (surface.type === 'plane') {
        return sampleGeometricSetPlanarFace(face, surface, settings)
    }
    if (surface.type === 'cone') {
        return sampleGeometricSetConicalFace(face, surface, settings)
    }

    return GeometricSetExtrusionFace.sampleFace(face, surface, settings)
}

/**
 * Reports whether one standalone geometric-set surface has a finite rectangle domain.
 *
 * @param {object|null} surface Surface descriptor.
 * @returns {boolean} Whether the surface can be sampled directly.
 * @private
 */
function isSupportedGeometricSetSurface(surface) {
    if (!hasFiniteDomain(surface?.uDomain) || !hasFiniteDomain(surface?.vDomain)) {
        return false
    }

    return ['bspline_surface', 'linear_extrusion', 'plane', 'cone'].includes(surface.type)
}

/**
 * Reports whether one parameter interval is finite and non-empty.
 *
 * @param {number[]|undefined} domain Surface parameter domain.
 * @returns {boolean} Whether the domain can be sampled.
 * @private
 */
function hasFiniteDomain(domain) {
    return Array.isArray(domain) && domain.length >= 2 && Number.isFinite(domain[0]) && Number.isFinite(domain[1]) && domain[1] > domain[0]
}
