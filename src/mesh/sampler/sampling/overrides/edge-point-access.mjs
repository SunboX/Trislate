import { PlanarEdgeAmplification } from '../../planar/edge-amplification.mjs'
import { MeshingPcurveOwner } from '../../pcurves/meshing-owner-pcurves.mjs'
import { EllipseSampleParameters } from '../ellipse-sample-parameters.mjs'
import { PeriodicCircleSeam } from '../../periodic/circular-periodic-seam-sampling.mjs'
import { SphericalCircleTransfer } from '../../sphere/patches/boundaries/circle-transfer.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CircleSampleParameters } from '../circular-sample-parameters.mjs'
import { BsplineSampleParameters } from '../../bspline/sample-parameters.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { PeriodicReplacementRange } from '../../periodic/replacement-range.mjs'
import { WorkingTangentialCurve } from '../../bspline/rails/working-tangential-curve-evaluation.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { resolvePeriodicMissingSeamEllipseCuts } from '../../periodic/ellipse-edge-sampling.mjs'

/** Resolves owner-specific edge points and their retained overrides. */
export class EdgePointAccess {
    /**
     * Orients one shared edge polygon into the current topological edge direction.
     *
     * @param {object} edge Edge descriptor.
     * @param {number[][]} points Ordered edge points.
     * @returns {number[][]} Oriented edge points with exact topological endpoints.
     * @internal
     */
    static orientEdgeOverridePoints(edge, points) {
        if ((points?.length ?? 0) < 2) {
            return []
        }

        const firstPoint = points[0]
        const lastPoint = points[points.length - 1]
        const sameOrientation = CircularRailSampling.pointDistance(firstPoint, edge.start) < 1e-5 && CircularRailSampling.pointDistance(lastPoint, edge.end) < 1e-5
        const reversedOrientation = CircularRailSampling.pointDistance(firstPoint, edge.end) < 1e-5 && CircularRailSampling.pointDistance(lastPoint, edge.start) < 1e-5
        if (!sameOrientation && !reversedOrientation) {
            return []
        }

        const oriented = sameOrientation ? points.slice() : points.slice().reverse()
        return oriented.map((point, index) => {
            if (index === 0) {
                return BsplineSampleParameters.copyRetainedParameter(point, CircleSampleParameters.copyRetainedParameter(point, edge.start.slice()))
            }
            if (index === oriented.length - 1) {
                return BsplineSampleParameters.copyRetainedParameter(point, CircleSampleParameters.copyRetainedParameter(point, edge.end.slice()))
            }
            return BsplineSampleParameters.copyRetainedParameter(point, CircleSampleParameters.copyRetainedParameter(point, point.slice()))
        })
    }

    /**
     * Collects the owning surface types for each topological edge id.
     *
     * @param {object[]} faces Supported topology faces.
     * @returns {Map<number, Set<string>>} Surface-type owners by edge id.
     * @internal
     */
    static buildEdgeOwnerSurfaceTypes(faces) {
        const owners = new Map()

        for (const face of faces ?? []) {
            const surfaceType = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)?.type ?? null
            if (!surfaceType) {
                continue
            }

            for (const bound of face?.bounds ?? []) {
                for (const edge of bound?.edges ?? []) {
                    if (!owners.has(edge.id)) {
                        owners.set(edge.id, new Set())
                    }
                    owners.get(edge.id).add(surfaceType)
                }
            }
        }

        return owners
    }

    /**
     * Collects the owning face-local sampling inputs for each topological edge id.
     *
     * Shared-edge 2D split insertion needs more than the owner surface type because multiple B-spline
     * faces can co-own one topological edge while each contributes a different pcurve split chain. The
     * retained owner occurrences are stored once per face so the rail sampler can replay those
     * face-local midpoint checks without changing its public call sites.
     *
     * @param {object[]} faces Supported topology faces.
     * @returns {Map<number, {faceId: number, faceSameSense: boolean, edge: object, surface: object, surfaceEntityKey: string|null, faceBoundCount: number, faceBoundEdgeCounts: number[], faceBoundSameSenses: boolean[], faceBoundEdges: object[][], boundEdgeCount: number, boundEdges: object[]}[]>} Owner sampling inputs by edge id.
     * @internal
     */
    static buildEdgeOwnerSamplingInputs(faces) {
        const owners = new Map()

        for (const face of faces ?? []) {
            const surfaceEntity = face?.surface?.entity ?? null
            const surface = AnalyticGeometry.describeSurface(surfaceEntity)
            if (!surface) {
                continue
            }

            // Mesh face owns its wires once; incident edge records only refer
            // to the face. These metadata arrays are read-only throughout meshing.
            const faceInputs = {
                faceBoundFirstTransferWireShifted: (face.bounds ?? []).map((candidate) => candidate.firstTransferWireShifted),
                faceBoundLackingTolerances: (face.bounds ?? []).map((candidate) => candidate.lackingTolerances),
                faceBoundCount: face.bounds?.length ?? 0,
                faceBoundLoopIds: (face.bounds ?? []).map((bound) => bound.sourceLoopId),
                faceBoundTransferSenses: (face.bounds ?? []).map((bound) => bound.transferBoundSameSense),
                faceBoundEdgeCounts: (face.bounds ?? []).map((candidate) => candidate.edges?.length ?? 0),
                // Extended topology may already have composed the source face/bound senses.
                // Mesh repair must visit the published local wire without composing them again.
                faceBoundLocalWireOrientations: (face.bounds ?? []).map((candidate) => candidate.localWireOrientation),
                faceBoundSameSenses: (face.bounds ?? []).map((candidate) => candidate.sameSense !== false),
                faceBoundPeriodicConicalApices: (face.bounds ?? []).map((candidate) => candidate.periodicConicalApex ?? null),
                faceBoundEdges: (face.bounds ?? []).map((candidate) => candidate.edges ?? []),
                facePcurveTransferBoundEdges: (face.pcurveTransferBounds ?? face.bounds ?? []).map((candidate) => candidate.edges ?? []),
                // A singular VERTEX_LOOP becomes a full periodic degenerate pcurve
                // during topology repair. Earlier owners can split shared edges at its seam.
                faceBoundVertices: (face.bounds ?? []).map((candidate) =>
                    candidate.loopType === 'vertex' && Array.isArray(candidate.vertex) ? candidate.vertex.slice() : null
                )
            }

            const {
                faceBoundLackingTolerances,
                faceBoundCount,
                faceBoundEdgeCounts,
                faceBoundSameSenses,
                faceBoundPeriodicConicalApices,
                faceBoundEdges,
                facePcurveTransferBoundEdges,
                faceBoundVertices
            } = faceInputs

            MeshingPcurveOwner.registerMeshingPcurveOwner(surface, faceBoundEdges, face)
            SphericalCircleTransfer.registerSphericalPoleWire(surface, faceBoundEdges)
            const surfaceEntityKey = Number.isFinite(surfaceEntity?.id) ? `entity:${surfaceEntity.id}` : null
            const hasTransferPrecision = Object.hasOwn(face, 'representationPrecision')
            for (const bound of face?.bounds ?? []) {
                for (const edge of bound?.edges ?? []) {
                    let edgeOwners = owners.get(edge.id)
                    if (!edgeOwners) {
                        edgeOwners = []
                        owners.set(edge.id, edgeOwners)
                    } else if (edgeOwners.some((candidate) => candidate.faceId === face.id)) {
                        continue
                    }

                    const owner = {
                        faceId: face.id,
                        faceTransferOrder: face.shapeTransferOrder,
                        faceTransferSameSense: face.transferFaceSameSense,
                        faceBoundLoopIds: faceInputs.faceBoundLoopIds,
                        faceBoundTransferSenses: faceInputs.faceBoundTransferSenses,
                        faceSameSense: face.sameSense,
                        edge,
                        surface,
                        surfaceEntityKey,
                        faceBoundFirstTransferWireShifted: faceInputs.faceBoundFirstTransferWireShifted,
                        faceBoundLackingTolerances,
                        faceBoundCount,
                        faceBoundEdgeCounts,
                        faceBoundLocalWireOrientations: faceInputs.faceBoundLocalWireOrientations,
                        faceBoundSameSenses,
                        faceBoundPeriodicConicalApices,
                        faceBoundEdges,
                        facePcurveTransferBoundEdges,
                        faceBoundVertices,
                        boundEdgeCount: bound.edges?.length ?? 0,
                        boundEdges: bound.edges ?? []
                    }
                    if (hasTransferPrecision) {
                        owner.representationPrecision = face.representationPrecision
                    }
                    edgeOwners.push(owner)
                }
            }
        }

        return owners
    }

    /**
     * Resolves a shared edge override in the current edge orientation when available.
     *
     * @param {object} edge Edge descriptor.
     * @param {{edgePointOverrides?: Map<number, {start: number[], end: number[], points: number[][]}>}} settings Meshing settings.
     * @returns {number[][]|null} Override points or `null` when no override applies.
     * @internal
     */
    static resolveEdgePointOverride(edge, settings) {
        if (['B_SPLINE_CURVE_WITH_KNOTS', 'CIRCLE', 'ELLIPSE'].includes(edge.curveType)) {
            const amplification = PlanarEdgeAmplification.resolveSharedEdgeAmplification(edge, settings)
            if (amplification) {
                // Mesh repair clears and retessellates the shared topological edge after initial
                // discretization. Every owner must see those retained parameters, not an older polygon.
                const curve = AnalyticGeometry.describeCurve(edge.curve)
                const parameters =
                    edge.curveMatchesEdgeOrientation === false ? amplification.parameters.slice().reverse() : amplification.parameters
                const scale = Number(settings.lengthUnitScale) || 1
                const workingCurve = curve.type === 'bspline_curve' ? WorkingTangentialCurve.buildOrderedCurve(curve, scale) : null
                const workingCircle =
                    curve.type === 'circle'
                        ? { ...curve, origin: curve.origin.map((value) => value * scale), radius: curve.radius * scale }
                        : null
                const workingEllipse =
                    curve.type === 'ellipse'
                        ? {
                              ...curve,
                              origin: curve.origin.map((value) => value * scale),
                              majorRadius: curve.majorRadius * scale,
                              minorRadius: curve.minorRadius * scale
                          }
                        : null
                const split =
                    workingCircle && amplification.parts?.length ? PeriodicCircleSeam.resolveMissingSeamCuts(edge, curve, settings) : null
                const ellipseCuts =
                    workingEllipse && amplification.parts?.length ? resolvePeriodicMissingSeamEllipseCuts(edge, curve, settings) : null
                const domain = [Math.min(parameters[0], parameters.at(-1)), Math.max(parameters[0], parameters.at(-1))]
                const partParameters =
                    workingEllipse && amplification.parts?.length
                        ? amplification.parts.map((part) => part.curveParameterValues)
                        : workingCircle && amplification.parts?.length
                          ? amplification.parts.map((part) => {
                                const [start, finish] = PeriodicReplacementRange.copyRange(
                                    domain[0],
                                    domain[1],
                                    part.start,
                                    part.end,
                                    Math.PI * 2
                                )
                                const step = (finish - start) / (part.parameters.length - 1)
                                let current = start
                                const values = part.parameters.map((unused, index) => {
                                    const value = index === part.parameters.length - 1 ? finish : current
                                    current += step
                                    return value
                                })
                                return values
                            })
                          : null
                const curveParameterValues = partParameters?.flatMap((values, index) => (index ? values.slice(1) : values))
                if (curveParameterValues && edge.curveMatchesEdgeOrientation === false) {
                    curveParameterValues.reverse()
                }
                const points = parameters.map((parameter, index) => {
                    const curveParameterValue = curveParameterValues?.[index] ?? parameter
                    const workingPoint =
                        workingCurve && index > 0 && index < parameters.length - 1
                            ? BsplineCurve.evaluateAdaptorPoint(workingCurve, parameter, domain)
                            : null
                    const splitVertex =
                        split?.seamVertices.get(parameter) ?? ellipseCuts?.cuts.find((cut) => cut.parameter === parameter)?.position
                    const point = splitVertex
                        ? WorkingPoint.copy(splitVertex, splitVertex.slice())
                        : index === 0
                          ? edge.start.slice()
                          : index === parameters.length - 1
                            ? edge.end.slice()
                            : curve.type === 'circle'
                              ? AnalyticGeometry.evaluateCirclePoint(curve, curveParameterValue)
                              : curve.type === 'ellipse'
                                ? AnalyticGeometry.evaluateEllipsePoint(curve, curveParameterValue)
                                : WorkingPoint.retain(
                                      workingPoint.map((value) => value / scale),
                                      workingPoint,
                                      scale
                                  )
                    if (workingCircle) {
                        const endpoint = index === 0 ? edge.start : index === parameters.length - 1 ? edge.end : null
                        const evaluatedPosition = splitVertex
                            ? (WorkingPoint.read(splitVertex, scale) ?? splitVertex.map((value) => value * scale))
                            : endpoint
                              ? (WorkingPoint.read(endpoint, scale) ?? endpoint.map((value) => value * scale))
                              : AnalyticGeometry.evaluateCirclePoint(workingCircle, curveParameterValue)
                        WorkingPoint.retain(point, evaluatedPosition, scale)
                    }
                    if (workingEllipse) {
                        const endpoint = index === 0 ? edge.start : index === parameters.length - 1 ? edge.end : null
                        const evaluatedPosition = splitVertex
                            ? (WorkingPoint.read(splitVertex, scale) ?? splitVertex.map((value) => value * scale))
                            : endpoint
                              ? (WorkingPoint.read(endpoint, scale) ?? endpoint.map((value) => value * scale))
                              : AnalyticGeometry.evaluateEllipsePoint(workingEllipse, curveParameterValue)
                        WorkingPoint.retain(point, evaluatedPosition, scale)
                    }
                    return curve.type === 'circle'
                        ? CircleSampleParameters.retainParameter(point, curve, parameter)
                        : curve.type === 'ellipse'
                          ? EllipseSampleParameters.retainParameter(point, curve, parameter)
                          : BsplineSampleParameters.retainParameter(point, edge.curve, parameter)
                })
                if (['circle', 'ellipse'].includes(curve.type) && amplification.parts?.length) {
                    const sortedPoints = edge.curveMatchesEdgeOrientation === false ? points.toReversed() : points
                    let offset = 0
                    const ranges = []
                    const chains = amplification.parts.map((part, partIndex) => {
                        const first = offset
                        const chain = part.parameters.map((parameter, index) => ({
                            position: sortedPoints[first + index],
                            parameter,
                            curveParameterValue: partParameters?.[partIndex]?.[index]
                        }))
                        if (workingEllipse) {
                            chain.sourceDomain = [part.start, part.end]
                        }
                        offset += part.parameters.length - 1
                        ranges.push([first, offset])
                        return chain
                    })
                    Object.defineProperty(points, 'computedSplitSampleRanges', { value: ranges })
                    Object.defineProperty(points, 'computedSplitSampleChains', { value: chains })
                }
                return points
            }
        }
        const override = settings?.edgePointOverrides?.get(edge.id) ?? null
        if (!override) {
            return null
        }
        // Explicit coordinates survive worker cloning; restore local provenance here.
        if (override.workingPointScale === settings.lengthUnitScale && override.storedWorkingPoints?.length === override.points.length) {
            const physicalVertices = override.physicalVertexIndices?.length ? new Set(override.physicalVertexIndices) : null
            override.points.forEach((point, index) =>
                WorkingPoint.retain(point, override.storedWorkingPoints[index], settings.lengthUnitScale, null, null, physicalVertices?.has(index) === true)
            )
        }
        if (edge.curveType === 'CIRCLE' && override.circularParameters?.length === override.points.length) {
            const circle = AnalyticGeometry.describeCurve(edge.curve)
            override.points.forEach((point, index) => {
                const parameter = override.circularParameters[index]
                if (Number.isFinite(parameter)) {
                    CircleSampleParameters.retainParameter(point, circle, parameter)
                }
            })
        }

        const forward = PlanarGeometry.pointsEqual(override.start, edge.start) && PlanarGeometry.pointsEqual(override.end, edge.end)
        if (forward || (PlanarGeometry.pointsEqual(override.start, edge.end) && PlanarGeometry.pointsEqual(override.end, edge.start))) {
            const polygons = override.circularPolygons
            if (!polygons) {
                return forward ? override.points : override.points.toReversed()
            }
            // Rebuild 3D curve children from the current job's plain data. A caller
            // can clone, replace or freeze its point array before running the job.
            const points = forward ? override.points.slice() : override.points.toReversed()
            let offset = 0
            const ranges = []
            const chains = []
            for (const parameters of polygons) {
                if (!Array.isArray(parameters) || parameters.length < 2) {
                    return points
                }
                const first = offset
                offset += parameters.length - 1
                if (offset >= override.points.length) {
                    return points
                }
                const chain = parameters.map((parameter, index) => ({
                    parameter,
                    position: override.points[override.reversedCircularPolygons ? override.points.length - 1 - first - index : first + index]
                }))
                chains.push(chain)
                ranges.push([first, offset])
            }
            if (offset === points.length - 1) {
                Object.defineProperty(points, 'computedSplitSampleRanges', { value: ranges })
                Object.defineProperty(points, 'computedSplitSampleChains', { value: chains })
            }
            return points
        }

        return null
    }
}
