import { SphericalMixedCorners } from './mixed-corners.mjs'
import { SphericalSeam, SPHERICAL_RANGE_COINCIDENCE_TOLERANCE } from './boundaries/periodic-seams.mjs'
import { BsplineRangeScale } from '../../bspline/refinement/range-scale.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { DelaunayTriangles } from '../../bspline/polygons/triangle-cleanup.mjs'
import { StructuredBsplinePolygon } from '../../bspline/polygons/sample.mjs'
import { resolveSphericalTriangulationPoints } from './triangulation-points.mjs'
import { createMeshClassifier } from '../../triangulation/mesh-classifier.mjs'
import { allocateSurfaceFrontier } from '../../triangulation/surface-frontier-allocation.mjs'
import { sampleSphericalNaturalBoundary } from './natural-boundary.mjs'

/** Allocates and orients triangles on spherical patches. */
export class SphericalTriangles {
    /**
     * Triangulates a circular spherical wire with generated pcurves and range nodes.
     *
     * Each distinct pole UV participates in the constrained frontier. The complete pcurve
     * range includes shared endpoints that the classifier wire itself need not retain.
     * Spherical parameter subdivision generates its staggered lattice from this range and
     * the requested deflection; the ordinary Delaunay replay decides which nodes remain.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Spherical surface descriptor.
     * @param {{position: number[], uv: number[]}[]} boundaryLoop Existing edge polygon.
     * @param {object} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Spherical mesh or an empty sample.
     */
    static sampleTriangularPatch(face, surface, boundaryLoop, settings) {
        const edges = face?.bounds?.[0]?.edges ?? []
        if (surface?.type !== 'sphere' || face?.bounds?.length !== 1 || edges.length < 2 || edges.some((edge) => edge.curveType !== 'CIRCLE')) {
            return PlanarGeometry.createEmptySample()
        }
        const projectedLoop = SphericalMixedCorners.sampleTriangularBoundaryLoop(face, surface, settings)
        const naturalBoundarySample = sampleSphericalNaturalBoundary(face, surface, settings, projectedLoop)
        if (naturalBoundarySample) {
            return naturalBoundarySample
        }
        const effectiveLoop = SphericalTriangles.#isValidProjectedSphericalBoundaryLoop(projectedLoop) ? projectedLoop : boundaryLoop
        if ((effectiveLoop?.length ?? 0) < 3) {
            return PlanarGeometry.createEmptySample()
        }

        // Both pcurve branches at a pole are frontier nodes. Registering their common 3D
        // position does not merge their different UVs (node registration).
        const boundaryUvs = effectiveLoop.map((sample) => sample.uv.slice())
        const rangeUvs = effectiveLoop.computedRangeUvs ?? boundaryUvs
        const interiorUvs = SphericalTriangles.resolveSurfaceNodeSourceUvs(boundaryUvs, surface, settings, rangeUvs)
        if (!interiorUvs) {
            return PlanarGeometry.createEmptySample()
        }
        const geometryScale = SphericalSeam.resolveSeamGeometryScale(surface, rangeUvs, settings)
        const allocated = allocateSurfaceFrontier(effectiveLoop.computedFrontierChains, geometryScale)
        const computedBoundary =
            allocated?.samples ??
            effectiveLoop.map((sample, index) => ({
                position: sample.position,
                uv: boundaryUvs[index]
            }))
        const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(
            computedBoundary.map((sample) => sample.uv),
            interiorUvs,
            {
                constraintMode: 'replay',
                retainReplayState: false,
                constraintEdges: allocated?.links,
                constraintBoundaryEdges: allocated?.links,
                // Delaunay mesh initialization heap-sorts the registered frontier in metric U+V order.
                boundaryInsertionOrder: 'sum',
                geometryScale,
                interiorInsertionOrder: 'sum',
                preserveReplayTriangleOrder: true,
                debugBoundaryReplay: globalThis.process?.env?.TRACE_CAD_SPHERICAL_TRIANGLE_FACE_ID === String(face.id)
            }
        )
        if (globalThis.process?.env?.TRACE_CAD_SPHERICAL_TRIANGLE_FACE_ID === String(face.id)) {
            console.error(
                'TRACE_SPHERICAL_TRIANGLE',
                JSON.stringify({
                    faceId: face.id,
                    boundaryUvs,
                    frontierChains: effectiveLoop.computedFrontierChains,
                    frontierPcurves: effectiveLoop.computedFrontierChains?.map((chain) => chain.samples[0]?.projectedUvEvaluator?.surfacePcurve),
                    rangeUvs,
                    interiorUvs,
                    geometryScale,
                    settings: {
                        linearDeflection: settings.linearDeflection,
                        faceChordTolerance: settings.faceChordTolerance,
                        angularDeflection: settings.angularDeflection,
                        minimumCurveLength: settings.minimumCurveLength
                    },
                    radius: surface.radius,
                    triangulation: {
                        positions: triangulation.positions,
                        indices: triangulation.indices,
                        triangleOrders: triangulation.triangleOrders,
                        boundaryReplay: triangulation.boundaryReplay
                    }
                })
            )
        }
        // Mesh generation retains the UV-domain triangle orientation even when distinct
        // pole nodes share one XYZ position. Such a triangle has no usable 3D cross
        // product, so a local-normal winding test cannot apply the face orientation.
        const retained = SphericalTriangles.collectReplayNodes(triangulation, computedBoundary.length)
        const sample = DelaunayTriangles.buildTrimmedSurfacePolygonSample(surface, face.sameSense, computedBoundary, retained, null, {
            triangleOrientation: 'parametric-winding',
            preserveVertices: true
        })
        return {
            ...sample,
            workingUnitPositions: resolveSphericalTriangulationPoints(surface, computedBoundary, retained, settings),
            retainedBoundaryVertexCount: computedBoundary.length
        }
    }

    /**
     * Rebuilds the spherical surface-node lattice in generated row order.
     *
     * @param {number[][]} boundaryUvs Ordered outer classifier wire in spherical UV space.
     * @param {{type: string, radius: number}} surface Spherical surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number, minimumCurveLength: number, lengthUnitScale?: number, faceTolerance?: number}} settings Source-unit sampling budget and working-unit face tolerance.
     * @param {number[][]} [rangeUvs=boundaryUvs] All retained pcurve samples used by the range splitter.
     * @param {number[][][]} [innerWires=[]] Oriented inner pcurve wires registered with the same classifier.
     * @returns {number[][]|null} Generated surface-node UVs, or `null` when the range is invalid.
     * @internal
     */
    static resolveSurfaceNodeSourceUvs(boundaryUvs, surface, settings, rangeUvs = boundaryUvs, innerWires = []) {
        if (surface?.type !== 'sphere' || (boundaryUvs?.length ?? 0) < 3) {
            return null
        }

        const uRange = BsplineRangeScale.resolveSurfaceRange(surface, rangeUvs, 0)
        const vRange = BsplineRangeScale.resolveSurfaceRange(surface, rangeUvs, 1)
        const defaultStep = SphericalTriangles.resolveSurfaceNodeDefaultStep(surface.radius, settings)
        const uStep = SphericalTriangles.#resolveRangeStep(uRange, defaultStep)
        const vStep = SphericalTriangles.#resolveRangeStep(vRange, defaultStep)
        if (!uStep || !vStep) {
            return null
        }

        // Node insertion classifies the candidate and its UV tolerance rectangle
        // against the oriented pcurve wires before inserting it into the triangulation.
        const workingRadius = surface.radius * (Number(settings.lengthUnitScale) || 1)
        const tolerance = SphericalSeam.resolveRangeTolerance(workingRadius, settings.faceTolerance, uRange, vRange)
        const classify = createMeshClassifier([boundaryUvs, ...innerWires], tolerance, uRange, vRange)
        const surfaceNodeUvs = []
        const halfUStep = uStep.step * 0.5
        let shiftedRow = false
        for (let v = vRange[0] + vStep.step; v < vStep.limit; v += vStep.step) {
            shiftedRow = !shiftedRow
            const rowOffset = shiftedRow ? halfUStep : 0
            for (let u = uRange[0] + rowOffset; u < uStep.limit; u += uStep.step) {
                const uv = [u, v]
                if (classify(uv) !== 0) {
                    continue
                }

                surfaceNodeUvs.push(uv)
            }
        }

        return surfaceNodeUvs
    }

    /**
     * Resolves the default angular step for spherical surface-node rows.
     *
     * @param {number} radius Sphere radius.
     * @param {{linearDeflection: number, angularDeflection: number, minimumCurveLength: number}} settings Meshing settings.
     * @returns {number} Shifted-grid angular step in radians.
     * @internal
     */
    static resolveSurfaceNodeDefaultStep(radius, settings) {
        const safeRadius = Math.max(Number(radius) || 0, 0)
        const linearDeflection = Math.max(Number(settings?.faceChordTolerance ?? settings?.linearDeflection) || 0, 0)
        const angularDeflection = Math.max(Number(settings?.angularDeflection) || 0, 0)
        const minimumLength = Math.max(Number(settings?.minimumCurveLength) || 0, 0)
        if (safeRadius <= SPHERICAL_RANGE_COINCIDENCE_TOLERANCE || angularDeflection <= 0) {
            return 0
        }

        const cosine = Math.max(1 - linearDeflection / safeRadius, 0)
        const deflectionStep = Math.min(2 * Math.acos(cosine), angularDeflection)
        const minimumLengthStep = minimumLength > SPHERICAL_RANGE_COINCIDENCE_TOLERANCE ? Math.min(minimumLength / safeRadius, Math.PI / 2) : 0
        return 0.7 * Math.max(deflectionStep, minimumLengthStep)
    }

    /**
     * Resolves one sphere range-splitter step and upper loop limit.
     *
     * @param {number[]} range Min/max UV range.
     * @param {number} defaultStep Default angular step.
     * @returns {{step: number, limit: number}|null} Range step and upper loop limit.
     * @private
     */
    static #resolveRangeStep(range, defaultStep) {
        const difference = range[1] - range[0]
        if (!Number.isFinite(difference) || difference <= 0 || !Number.isFinite(defaultStep) || defaultStep <= 0) {
            return null
        }

        return {
            step: difference / (Math.trunc(difference / defaultStep) + 1),
            limit: range[1] - SPHERICAL_RANGE_COINCIDENCE_TOLERANCE
        }
    }

    /**
     * Collects the frontier and the interior nodes referenced by surviving triangles.
     *
     * Bind every frontier node during mesh initialization, then
     * bind live interior nodes in triangle traversal order. Allocated
     * range candidates rejected by the replay do not enter the final indexed triangulation.
     *
     * @param {{positions: number[][], indices: number[]}} triangulation Replay allocation.
     * @param {number} boundaryCount Number of registered frontier nodes.
     * @returns {{positions: number[][], indices: number[]}} Output node allocation.
     * @internal
     */
    static collectReplayNodes(triangulation, boundaryCount) {
        const positions = triangulation.positions.slice(0, boundaryCount)
        const nodeEvaluationUvs = positions.map((uv, index) => triangulation.nodeEvaluationUvs?.[index] ?? uv)
        const mapping = new Map(positions.map((unused, index) => [index, index]))
        const indices = triangulation.indices.map((index) => {
            if (!mapping.has(index)) {
                mapping.set(index, positions.length)
                positions.push(triangulation.positions[index])
                nodeEvaluationUvs.push(triangulation.nodeEvaluationUvs?.[index] ?? triangulation.positions[index])
            }
            return mapping.get(index)
        })
        return { positions, indices, nodeEvaluationUvs }
    }

    /**
     * Reports whether a projected spherical boundary preserves distinct edge samples.
     *
     * A failed 3D-circle-to-sphere pcurve projection can collapse a non-singular arc to repeated copies
     * of one UV point. The mesher retains the existing edge polygon when no valid projected pcurve is
     * available, so such a candidate must not replace the topological boundary chain. Distinct UV
     * representatives of a singular sphere pole remain valid because their coordinates do not match.
     *
     * @param {{position: number[], uv: number[]}[]} boundaryLoop Projected spherical boundary candidate.
     * @returns {boolean} Whether the projected candidate can replace the sampled edge loop.
     * @private
     */
    static #isValidProjectedSphericalBoundaryLoop(boundaryLoop) {
        if ((boundaryLoop?.length ?? 0) < 3) {
            return false
        }

        for (let index = 0; index < boundaryLoop.length; index += 1) {
            const current = boundaryLoop[index]
            const next = boundaryLoop[(index + 1) % boundaryLoop.length]
            if (Math.hypot(current.uv[0] - next.uv[0], current.uv[1] - next.uv[1]) <= 1e-12) {
                return false
            }
        }

        return true
    }
}
