import { TorusMeridianPcurveContext } from '../torus/trimmed-faces/pcurves/meridian-pcurve-context.mjs'
import { RevolutionWireTolerance } from '../ruled-surfaces/revolution-owner-tolerance.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { SphericalCircleOwnerCuts } from '../sphere/patches/boundaries/circle-owner-cuts.mjs'
import { TorusFacePcurveContext } from '../torus/trimmed-faces/pcurves/face-pcurve-context.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { PeriodicSeam } from '../periodic/missing-seam.mjs'
import { CircleSampleParameters } from '../sampling/circular-sample-parameters.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../periodic/analytic-edge-domain.mjs'
import { updateSphericalSeamTolerances } from '../sphere/patches/boundaries/seam-tolerances.mjs'

/** Identifies degenerate meshing edges and handles circular samples and seam tolerances. */
export class DegenerateMeshingEdge {
    /**
     * Propagates the constructed missing seam's curve tolerance to existing endpoint vertices.
     * 3D edge curve reconstruction calls boundary construction with max(edge tolerance, 1e-5), and
     * Vertex tolerance correction carries that tolerance onto the seam's incident vertices.
     * @param {object[]} faces Shape faces before meshing.
     * @param {object} settings Working units and owner context.
     * @param {Map<number, number>} tolerances Mutable vertex tolerances in source units.
     * @param {Map<number, number>} [faceTolerances] Mutable owner face shape tolerances in source units.
     * @param {Map|null} [sphereTransfers=null] Complete retained physical sphere curves from this tolerance pass.
     * @param {Map|null} [shapeEdges=null] Edge tolerances contributing to face deflection.
     * @returns {Map<object[], object>|null} Original tolerances by physical wire occurrence for subsequent tessellation.
     */
    static updateMissingSeamVertexTolerances(faces, settings, tolerances, faceTolerances, sphereTransfers = null, shapeEdges = null) {
        // Each bound owns its wire traversal. A structured mesh job retains that alias together with its faces.
        let originalWireTolerances = null
        const scale = Number(settings.lengthUnitScale) || 1
        for (const face of faces) {
            const surface = AnalyticGeometry.describeSurface(face.surface?.entity)
            const revolution = surface?.sourceSurfaceOfRevolution ?? surface
            if (shapeEdges && revolution?.type === 'surface_of_revolution') {
                const original = RevolutionWireTolerance.publishWireTolerances(face, revolution, settings, shapeEdges)
                if (original) {
                    (originalWireTolerances ??= new Map()).set(face.bounds[0].edges, original)
                }
            }
            if (surface?.type === 'sphere') {
                updateSphericalSeamTolerances(face, surface, settings, tolerances, faceTolerances)
                DegenerateMeshingEdge.#updateSphericalSplitOwnerTolerances(face, settings, faceTolerances, scale, sphereTransfers)
                continue
            }
            if (surface?.type === 'torus') {
                const placement = TorusMeridianPcurveContext.buildToroidalMeridianPcurveContext(face, surface, settings)
                const latitude = placement ? null : TorusFacePcurveContext.buildFacePcurveContext(face, surface, settings)?.missingSeam
                if (placement || latitude) {
                    // The isoline inserted by shell assembly has no imported edge record.
                    // 3D edge curve reconstruction still assigns its 1e-5 working-unit
                    // tolerance, which maximum face tolerance must see before the range splitter.
                    const seamTolerance = 1e-5 / scale
                    faceTolerances?.set(face.id, Math.max(faceTolerances.get(face.id) || 0, seamTolerance))
                    for (const bound of face.bounds) {
                        for (const edge of bound.edges) {
                            for (const [id, point] of [[edge.startVertexId, edge.start], [edge.endVertexId, edge.end]]) {
                                if (id === null || id === undefined || !point) {
                                    continue
                                }
                                const uv = AnalyticGeometry.projectToSurface(surface, point)
                                const seamPoint = AnalyticGeometry.evaluateSurface(surface, placement
                                    ? [uv[0], placement.seamV]
                                    : [latitude.selection.seamU, uv[1]]).position
                                const gap = Math.hypot(...point.map((value, axis) => value - seamPoint[axis]))
                                if (gap <= Math.max(tolerances.get(id) || 0, 1e-7 / scale)) {
                                    tolerances.set(id, Math.max(tolerances.get(id) || 0, seamTolerance))
                                }
                            }
                        }
                    }
                }
                continue
            }
            if (!['cone', 'cylinder', 'linear_extrusion'].includes(surface?.type) || face.bounds.length < 2) {
                continue
            }
            const period =
                surface.type === 'linear_extrusion' && surface.basisCurve?.type === 'bspline_curve'
                    ? surface.basisCurve.domain[1] - surface.basisCurve.domain[0]
                    : 2 * Math.PI
            const seam = PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, surface, period, { ...settings, includeSingleClosedRail: true })
            if (!Number.isFinite(seam)) {
                continue
            }
            for (const bound of face.bounds) {
                for (const edge of bound.edges) {
                    for (const [id, point] of [
                        [edge.startVertexId, edge.start],
                        [edge.endVertexId, edge.end]
                    ]) {
                        if (id === null || id === undefined || !point) {
                            continue
                        }
                        const uv = AnalyticGeometry.projectToSurface(surface, point)
                        const seamPoint = AnalyticGeometry.evaluateSurface(surface, [seam, uv[1]]).position
                        const gap = Math.sqrt(seamPoint.reduce((sum, value, axis) => sum + (value - point[axis]) ** 2, 0))
                        if (gap <= Math.max(Number(tolerances.get(id)) || 0, 1e-7 / scale)) {
                            tolerances.set(id, Math.max(Number(tolerances.get(id)) || 0, 1e-5 / scale))
                        }
                    }
                }
            }
        }
        return originalWireTolerances
    }

    /**
     * Retains the two physical endpoint parameters of a circle flagged as degenerate by the mesher.
     * @param {object} edge Closed circular occurrence.
     * @param {object} circle Source circle descriptor.
     * @param {object} settings Shared-vertex tolerance context.
     * @returns {number[][]|null} Endpoint-only polygon, or null for an ordinary edge.
     */
    static sampleDegeneratedCircle(edge, circle, settings) {
        if (circle?.type !== 'circle' || !DegenerateMeshingEdge.isDegeneratedEdge(edge, settings)) {
            return null
        }
        const domain = TransferredEdgeRange.resolveEdgeParameterRange(edge) ?? resolvePeriodicAnalyticEdgeDomain(edge, circle, settings)
        if (!domain) {
            return null
        }
        const parameters = edge.curveMatchesEdgeOrientation === false ? domain.slice().reverse() : domain
        return [edge.start, edge.end].map((point, index) => CircleSampleParameters.retainParameter(point.slice(), circle, parameters[index]))
    }

    /**
     * Validates the edge flag by testing the chord length of a closed edge.
     * This meshing flag is separate from edge degeneracy flag on the imported edge.
     * @param {object} edge Source edge occurrence.
     * @param {object} settings Shared vertex tolerance and working unit context.
     * @returns {boolean} Whether the mesher discards the edge's interior tessellation points.
     */
    static isDegeneratedEdge(edge, settings) {
        if (edge.degenerated) {
            return true
        }
        if (edge.startVertexId === null || edge.startVertexId === undefined || edge.startVertexId !== edge.endVertexId) {
            return false
        }
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        if (!curve) {
            return false
        }
        const scale = Number(settings.lengthUnitScale) || 1
        const tolerance = Math.max(Number(settings.vertexToleranceById?.get(edge.startVertexId)) || 0, 1e-7 / scale)
        const domain =
            TransferredEdgeRange.resolveEdgeParameterRange(edge) ??
            (['circle', 'ellipse'].includes(curve.type) ? resolvePeriodicAnalyticEdgeDomain(edge, curve, settings) : curve.domain)
        if (!domain) {
            return false
        }
        const workingCurve = {
            ...curve,
            ...(curve.origin ? { origin: curve.origin.map((value) => value * scale) } : {}),
            ...(curve.radius !== undefined ? { radius: curve.radius * scale } : {}),
            ...(curve.majorRadius !== undefined ? { majorRadius: curve.majorRadius * scale, minorRadius: curve.minorRadius * scale } : {}),
            ...(curve.controlPoints ? { controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) } : {})
        }
        /**
         * Computes evaluate for meshing edge degeneration.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} Value.
         */
        const evaluate = (parameter) =>
            workingCurve.type === 'bspline_curve'
                ? BsplineCurve.evaluateParametricPosition(workingCurve, parameter)
                : CurveGeometry.evaluatePoint(workingCurve, parameter)
        let previous = evaluate(domain[0])
        let length = 0
        const step = (domain[1] - domain[0]) / 20
        for (let index = 1; index <= 20; index += 1) {
            const point = evaluate(domain[0] + index * step)
            length += Math.sqrt(point.reduce((sum, value, axis) => sum + (value - previous[axis]) ** 2, 0))
            if (length > tolerance * scale) {
                return false
            }
            previous = point
        }
        return length < tolerance * scale
    }

    /**
     * Propagates a generated spherical seam vertex to every face owning its split edge.
     *
     * 3D edge curve reconstruction assigns at least 1e-5 working units to the new
     * meridian. Vertex tolerance check raises its endpoint to that
     * edge tolerance, and maximum face tolerance sees the shared vertex on each incident face.
     * @param {object} face Spherical source face.
     * @param {object} settings Transfer and edge-owner context.
     * @param {Map<number, number>|undefined} faceTolerances Mutable face tolerances in source units.
     * @param {number} scale Working units per source unit.
     * @param {Map|null} sphereTransfers Transferred child records scoped to this owner-incidence pass.
     * @returns {void}
     */
    static #updateSphericalSplitOwnerTolerances(face, settings, faceTolerances, scale, sphereTransfers) {
        if (!faceTolerances) {
            return
        }
        for (const bound of face.bounds) {
            for (const edge of bound.edges) {
                const curve = AnalyticGeometry.describeCurve(edge.curve)
                if (curve?.type !== 'circle') {
                    continue
                }
                const owners = settings.edgeOwnerSamplingInputs?.get(edge.id) ?? []
                const owner = owners.find((entry) => entry.faceId === face.id)
                if (!owner) {
                    continue
                }
                if (sphereTransfers?.has(owner.faceBoundEdges)) {
                    if (!sphereTransfers.get(owner.faceBoundEdges)?.edges.get(edge.id)?.cuts.length) {
                        continue
                    }
                } else {
                    const domain = resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
                    if (!domain || !SphericalCircleOwnerCuts.resolveOwnerCuts(owner, edge.id, domain, settings).length) {
                        continue
                    }
                }
                for (const incident of owners) {
                    faceTolerances.set(incident.faceId, Math.max(Number(faceTolerances.get(incident.faceId)) || 0, 1e-5 / scale))
                }
            }
        }
    }
}
