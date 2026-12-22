import { ExtrusionParameterTransfer } from '../../../brep/surfaces/analytic/adaptors/linear-extrusion-units.mjs'
import { StepGeometryScope } from '../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/line-direction.mjs'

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
