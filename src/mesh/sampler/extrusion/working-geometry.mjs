import { ExtrusionParameterTransfer } from '../../../brep/surfaces/analytic/adaptors/swept-surfaces.mjs'
import { StepGeometryScope } from '../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { WorkingUv, WorkingPoint } from '../geometry/working-point.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/step-meshing-scope.mjs'
import { RetainedOwnerPcurve } from '../../../brep/pcurves/retained-owner-pcurve.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { EdgePointAccess } from '../sampling/overrides/edge-point-access.mjs'
import { PcurveEvaluation } from '../bspline/rails/curve-on-surface-evaluation.mjs'
import { WorkingTangentialCurve } from '../bspline/rails/working-tangential-curve.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { transferParametricEdge } from '../../../brep/transfer/parametric-edge-transfer.mjs'
import { resolveTrimmedCurveParameterRange } from '../geometry/bounds/meshing-geometry-bounding-gap.mjs'
import { measureSharedParameterPcurveTolerance } from '../pcurves/shared-parameters.mjs'
import { BsplineGridFilter } from '../bspline/grids/trimmed-grid-controls.mjs'

/** Places extrusion support and its pcurves in working coordinates. */
export class WorkingExtrusionGeometry {
    /**
     * Transfers extrusion geometry, stored pcurve coordinates and meshing budgets into working units.
     * Surface parameter subdivision evaluates transferred poles before measuring its twenty chords;
     * its NURBS filter and node controller consume the same geometry and length-bearing V coordinate.
     * @param {object} surface Source-unit extrusion.
     * @param {object[]} boundary Source-unit boundary samples.
     * @param {object} settings Source-unit meshing settings with retained working budgets.
     * @returns {object} Transferred surface, boundary, settings and source-to-working scale.
     */
    static buildExtrusion(surface, boundary, settings) {
        const scale = Math.max(Number(settings.lengthUnitScale) || 1, 1e-12)
        const workingSurface = WorkingExtrusionGeometry.buildWorkingExtrusionSurface(surface, scale)
        const workingBoundary = WorkingExtrusionGeometry.buildExtrusionBoundary(boundary, scale)
        const workingSettings = {
            ...settings,
            lengthUnitScale: 1,
            linearDeflection:
                Number(settings.workingDeflectionSource) === Number(settings.linearDeflection)
                    ? settings.workingLinearDeflection
                    : settings.linearDeflection * scale,
            minimumCurveLength:
                Number(settings.workingMinimumCurveLengthSource) === Number(settings.minimumCurveLength)
                    ? settings.workingMinimumCurveLength
                    : settings.minimumCurveLength * scale,
            supportTransform:
                settings.workingSurfaceTransform ??
                settings.supportTransform?.map((row, axis) => row.map((x, column) => (axis < 3 && column === 3 ? x * scale : x)))
        }
        return { workingSurface, workingBoundary, workingSettings, scale }
    }

    /**
     * Converts the source geometry and its length-bearing parameter domains together.
     * The extrusion adaptor has a unit V direction, so its V range is a distance.
     * A line or parabola also carries a length-valued U range in this adaptor.
     * @param {object} surface Source-coordinate extrusion descriptor.
     * @param {number} scale Output units per source length unit.
     * @returns {object} Working-coordinate extrusion shared by bounds and tessellation.
     */
    static buildWorkingExtrusionSurface(surface, scale) {
        const transferred = surface.workingRectangularTrim
        if (transferred?.documentScale === scale && !surface.extrusionWorkingScale) {
            return StepGeometryScope.resolveDerivedGeometry(surface, 'linear-extrusion-working:' + scale, () => ({
                ...surface,
                ...transferred.geometry,
                extrusionWorkingScale: scale
            }))
        }
        const basis = surface.basisCurve
        return StepGeometryScope.resolveDerivedGeometry(surface, 'linear-extrusion-working:' + scale, () => ({
            ...surface,
            extrusionWorkingScale: surface.extrusionWorkingScale ?? scale,
            extrusionVector:
                surface.extrusionWorkingScale && scale === 1
                    ? surface.extrusionVector
                    : resolveTransferredLineDirection(
                          {
                              stepDirection: surface.stepDirection,
                              vectorMagnitude: surface.vectorMagnitude,
                              direction: surface.extrusionVector
                          },
                          scale
                      ),
            basisCurve: ExtrusionParameterTransfer.scaleExtrusionProfile(basis, scale),
            ...(surface.rectangularTrimmed && (basis.type === 'line' || basis.type === 'parabola')
                ? { uDomain: surface.uDomain.map((x) => x * scale) }
                : {}),
            ...(surface.vDomain ? { vDomain: surface.vDomain.map((x) => x * scale) } : {})
        }))
    }

    /**
     * Transfers stored extrusion samples without rebuilding their shared surface geometry.
     * @param {object[]} boundary Source-unit boundary samples.
     * @param {number} scale Source-to-working length scale.
     * @returns {object[]} Samples retaining the independently stored working XYZ and UV.
     */
    static buildExtrusionBoundary(boundary, scale) {
        return boundary.map((sample) => ({
            ...sample,
            position: WorkingPoint.read(sample.position, scale) ?? sample.position.map((x) => x * scale),
            uv: WorkingUv.read(sample.uv, [1, scale]) ?? [sample.uv[0], sample.uv[1] * scale]
        }))
    }

    /**
     * Exposes a transferred extrusion pcurve in document UV units. The fitted working coefficients
     * and raw line fitting endpoint probes remain available for 2D tessellation and the next edge projection.
     * @param {object} fitted Stored line or spline projected in working coordinates.
     * @param {number} scale Working units per document length.
     * @returns {object} Face-local pcurve retaining its working representation.
     */
    static exposeExtrusionPcurve(fitted, scale) {
        const working = fitted.workingUnitPcurve ?? fitted
        return {
            ...working,
            ...(working.type === 'line'
                ? {
                      origin: [working.origin[0], working.origin[1] / scale, 0],
                      direction: [working.direction[0], working.direction[1] / scale, 0]
                  }
                : { controlPoints: working.controlPoints.map(([u, v]) => [u, v / scale, 0]) }),
            workingUnitPcurve: working,
            parameterScaleFactor: [1, scale],
            projectionEndpointUvs: fitted.projectionEndpointUvs?.map((uv) =>
                WorkingUv.retain([uv[0], uv[1] / scale], uv, [1, scale])
            )
        }
    }
}

/** @type {WeakMap<object, Map<number, object[]>>} */
const ownersByOptions = new WeakMap()

/**
 * Indexes the edges of an extruded face once for all its tolerances. The projection of an edge continues the one of
 * the preceding edge, and the owner index identifies this walk. With an index per edge, every edge would repeat the
 * projections of all its predecessors.
 * @param {object} options Transfer settings shared by all edges of the owning face.
 * @returns {Map<number, object[]>} Owner records of the face by edge.
 */
function resolveFaceOwners(options) {
    let owners = ownersByOptions.get(options)
    if (!owners) {
        owners = EdgePointAccess.buildEdgeOwnerSamplingInputs([options.owningFace].filter(Boolean))
        ownersByOptions.set(options, owners)
    }
    return owners
}

/**
 * Measures a transferred extrusion trim against its stored, same-range pcurve.
 * Edge validation samples both adaptors on the physical 3D curve's working interval.
 * @param {object} edge Owner-local trim edge.
 * @param {object} surface Extrusion support in source coordinates.
 * @param {object} options Transfer precision, owner face and unit context.
 * @returns {number|null} Tolerance in source units, or null for an unsupported pcurve.
 */
export function resolveExtrusionOwnerTolerance(edge, surface, options) {
    const curve = AnalyticGeometry.describeCurve(edge?.curve)
    if (surface?.type !== 'linear_extrusion' || !curve) {
        return null
    }
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale ?? 1)
    const settings = { ...options, lengthUnitScale: scale }
    let pcurve = RetainedOwnerPcurve.resolveOwnerPcurve(edge, settings, surface)
    let workingCurve
    let domain
    if (pcurve) {
        // Validate the stored curve pair even when a straight 3D curve projects
        // to a curved 2D curve on the extrusion.
        const transfer = transferParametricEdge(edge, settings, curve)
        workingCurve = transfer.curve
        domain = transfer.range
    } else {
        if (curve.type !== 'bspline_curve') {
            return null
        }
        settings.edgeOwnerSamplingInputs ??= resolveFaceOwners(options)
        const evaluation = PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, {
            ...settings,
            endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface),
            reverseProjectionWalk: BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(edge, settings, surface)
        })
        if (!evaluation?.pcurve) {
            return null
        }
        pcurve = evaluation.pcurve
        domain = resolveTrimmedCurveParameterRange(edge, curve, settings)
        workingCurve = WorkingTangentialCurve.buildOrderedCurve(curve, scale)
    }
    const { workingSurface } = WorkingExtrusionGeometry.buildExtrusion(surface, [], settings)
    const workingPcurve = pcurve.workingUnitPcurve ?? pcurve
    const tolerance = measureSharedParameterPcurveTolerance(workingCurve, workingSurface, workingPcurve, { domain })
    return tolerance === null ? null : tolerance / scale
}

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
