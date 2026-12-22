import { BsplineGridFilter } from '../bspline/grids/analytical-filter.mjs'

/**
 * Applies the coupled analytical filters and emits their Cartesian product in generation order.
 *
 * @param {object} surface Working extrusion.
 * @param {number[]} uParams Mutable initial U interval parameters.
 * @param {number[]} vParams Mutable initial V interval parameters.
 * @param {object} settings Working meshing settings.
 * @returns {number[][]} Candidate interior surface nodes.
 */
export function collectLinearExtrusionSurfaceNodes(surface, uParams, vParams, settings) {
    const options = { preservePrecision: true }
    const uFilter = BsplineGridFilter.runTrimmedBsplineAnalyticalFilter(surface, 1, vParams, uParams, settings, {
        ...options, skipBoundaryFixedParams: true
    })
    const vFilter = BsplineGridFilter.runTrimmedBsplineAnalyticalFilter(surface, 0, uParams, vParams, settings, {
        ...options, skipBoundaryFixedParams: false
    })
    const retainedU = BsplineGridFilter.filterTrimmedBsplineControlParams(uParams,
        BsplineGridFilter.subtractParameterKeySets(uFilter.paramsToRemove, uFilter.controlParamsForbiddenToRemove, vFilter.fixedParamsForbiddenToRemove), options)
    const retainedV = BsplineGridFilter.filterTrimmedBsplineControlParams(vParams,
        BsplineGridFilter.subtractParameterKeySets(vFilter.paramsToRemove, vFilter.controlParamsForbiddenToRemove, uFilter.fixedParamsForbiddenToRemove), options)
    const seeds = []
    for (const u of retainedU) {
        for (const v of retainedV) {
            // NURBS parameter subdivision generates the complete product. Node insertion
            // classifies each raw UV against its oriented wire before registering it.
            seeds.push([u, v])
        }
    }
    return seeds
}
