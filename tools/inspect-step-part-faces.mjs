import { PlanarTopology } from '../src/brep/topology/index.mjs'
import { CylinderClassifierFace } from '../src/mesh/sampler/ruled-surfaces/boundaries/constrained-cylinder-classifier-face.mjs'
import { StepEntityLinker } from '../src/step/linker.mjs'
import { AnalyticWireReplay } from '../src/mesh/sampler/ruled-surfaces/boundaries/analytic-wire-replay.mjs'
import { RuledWireLoops } from '../src/mesh/sampler/ruled-surfaces/boundaries/wire-loop-sampling.mjs'
import { ClosedCircleEdgeSampling } from '../src/mesh/sampler/geometry/closed-circle-edge-sampling.mjs'
import { PlanarAnalyticWire } from '../src/mesh/sampler/planar/loops/analytic-wire.mjs'
import { samplePolyloopPcurves } from '../src/mesh/sampler/planar/loops/polyloop-pcurves.mjs'
import { MeshingBounds } from '../src/mesh/sampler/geometry/bounds/bounds.mjs'
import { WorkingSurfaceBounds } from '../src/mesh/bounds/working.mjs'
import { LengthUnitUtils } from '../src/mesh/settings/length-unit-utils.mjs'
import { AnalyticGeometry } from '../src/brep/surfaces/analytic/core.mjs'
import { SurfaceSampler } from '../src/mesh/sampler/core.mjs'
import { RuledEdgeSampling } from '../src/mesh/sampler/ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { WorkingTangentialCurve } from '../src/mesh/sampler/bspline/rails/working-tangential-curve-evaluation.mjs'
import { TangentialDeflection } from '../src/mesh/sampler/bspline/rails/tangential-deflection.mjs'
import { BsplineRailSampling } from '../src/mesh/sampler/bspline/rails/sampling-core.mjs'
import { SemanticDocumentBuilder } from '../src/assembly/semantic-builder/core.mjs'
import { CircularRailSampling } from '../src/mesh/sampler/bands/circular-rail-parameters.mjs'
import fs from 'node:fs/promises'
import path from 'node:path'

import { findClosestBsplineParameter } from '../src/mesh/sampler/bspline/segment-sampling.mjs'
import { parseStep } from '../src/step/parser.mjs'

/**
 * Parses a comma-separated list of face indexes and inclusive ranges.
 *
 * @param {string} value Command-line range expression.
 * @returns {number[]} Sorted unique face indexes.
 */
function parseFaceIndexes(value) {
    const indexes = new Set()
    for (const token of String(value ?? '').split(',')) {
        const [startText, endText = startText] = token.split('-')
        const start = Number.parseInt(startText, 10)
        const end = Number.parseInt(endText, 10)
        if (!Number.isInteger(start) || !Number.isInteger(end)) {
            continue
        }
        for (let index = Math.min(start, end); index <= Math.max(start, end); index += 1) {
            indexes.add(index)
        }
    }
    return [...indexes].sort((left, right) => left - right)
}

/**
 * Resolves meshing settings for all represented parts as one unplaced shape.
 *
 * @param {object[]} faces Topology faces of the meshing scope.
 * @param {object|null} params Import meshing parameters, or `null` for the defaults.
 * @param {object|null} lengthUnit Document length unit.
 * @returns {object} Meshing settings.
 */
function buildMeshingSettings(faces, params, lengthUnit) {
    const workingScale = LengthUnitUtils.transferUnitScale(lengthUnit, params?.linearUnit)
    const scope = {
        pcurveBoundingFaces: faces,
        workingLengthScale: workingScale,
        modelPrecision: SurfaceSampler.resolveModelPrecisionInDocumentUnits(lengthUnit, workingScale)
    }
    const { box, gap } = MeshingBounds.resolveFacesBoxAndGap(faces, scope)
    const workingBoundingBox = WorkingSurfaceBounds.resolveBounds(faces, workingScale, undefined, scope)
    return SurfaceSampler.buildMeshingSettingsForBoundingBox(faces, params, lengthUnit, box, gap, { ...scope, workingBoundingBox })
}

/**
 * Samples one wire of a holed planar face from its generated pcurves, before the face orients its wires.
 *
 * @param {object} face Planar face that keeps only the wire of interest.
 * @param {object} surface Plane descriptor.
 * @param {object} settings Meshing settings.
 * @returns {{position: number[], uv: number[]}[]} Document-unit positions with working-unit UVs, or an empty array for an unsupported wire.
 */
function samplePlanarWire(face, surface, settings) {
    const wire =
        samplePolyloopPcurves(face, surface, settings) ?? PlanarAnalyticWire.samplePlanarAnalyticWire(face, surface, settings)
    return wire?.samples ?? []
}

/**
 * Resolves the raw 3D tangential-deflection parameters for a B-spline edge.
 *
 * @param {object} edge Edge descriptor.
 * @param {object} settings Meshing settings.
 * @returns {number[]|null} Oriented curve parameters, or `null` for non-B-spline edges.
 */
function resolveEdgeTangentialParameters(edge, settings) {
    const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
    if (curve?.type !== 'bspline_curve') {
        return null
    }

    return TangentialDeflection.resolveBsplineParameters(
        curve,
        findClosestBsplineParameter(curve, edge.start),
        findClosestBsplineParameter(curve, edge.end),
        settings
    )
}

/**
 * Collects the final Brent refinement trace for one B-spline edge.
 *
 * @param {object} edge Edge descriptor.
 * @param {object} settings Meshing settings.
 * @returns {object[]} Refinement trace entries.
 */
function resolveEdgeTangentialTrace(edge, settings) {
    if (!process.env.DEBUG_RANGE_FACE_ID) {
        return []
    }
    const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
    if (curve?.type !== 'bspline_curve') {
        return []
    }
    const trace = []
    const evaluation = WorkingTangentialCurve.buildOrderedEvaluation(curve, settings)
    TangentialDeflection.resolveBsplineParameters(
        curve,
        findClosestBsplineParameter(curve, edge.start),
        findClosestBsplineParameter(curve, edge.end),
        settings,
        { onRefinementStep: (step) => trace.push(step) }
    )
    return trace.map((step) =>
        step.type === 'value' && evaluation
            ? {
                  ...step,
                  point: evaluation.evaluatePoint(step.parameter)
              }
            : step
    )
}

/**
 * Builds compact topology and sampled-mesh diagnostics for one face.
 *
 * @param {object} face Topology face descriptor.
 * @param {object} settings Meshing settings shared by the document.
 * @param {number} faceIndex Part-local face index.
 * @returns {object} Serializable face diagnostics.
 */
function describeFace(face, settings, faceIndex) {
    const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
    const sample = SurfaceSampler.sample(face, settings)
    const analyticWireReplay =
        surface?.type === 'cylinder' && (face?.bounds?.[0]?.edges ?? []).some((edge) => edge.curveType === 'ELLIPSE')
            ? AnalyticWireReplay.buildWireReplay(face.bounds[0], surface, settings, face.sameSense)
            : null
    const analyticClassifierSample = analyticWireReplay
        ? CylinderClassifierFace.sampleConstrainedCylinderClassifierFace(face, surface, analyticWireReplay.frontierLoop, settings, {
              boundaryConstraintEdges: analyticWireReplay.boundaryConstraintEdges,
              constraintEdges: analyticWireReplay.constraintEdges,
              edgePolygons: analyticWireReplay.edgePolygons,
              boundaryBaseMode: 'classifier_replay',
              boundaryBaseUvs: analyticWireReplay.classifierBoundaryUvs,
              preserveClassifierUvs: true
          })
        : null
    return {
        faceIndex,
        faceId: face?.id ?? null,
        sameSense: face?.sameSense ?? null,
        surface,
        settings: {
            linearDeflection: settings?.linearDeflection,
            minimumCurveLength: settings?.minimumCurveLength,
            averageBoundingBoxSize: settings?.averageBoundingBoxSize,
            maxBoundingBoxSize: settings?.maxBoundingBoxSize,
            boundingBoxGap: settings?.boundingBoxGap,
            modelPrecision: settings?.modelPrecision,
            occurrenceLinearDeflection: settings?.occurrenceLinearDeflection,
            topologyLinearDeflection: settings?.topologyLinearDeflection
        },
        bounds: (face?.bounds ?? []).map((bound) => {
            const loopSamples = RuledWireLoops.sampleLoop(bound, surface, settings)
            const planarHoledSamples =
                surface?.type === 'plane' && (face?.bounds?.length ?? 0) > 1
                    ? samplePlanarWire({ ...face, bounds: [bound] }, surface, settings)
                    : []
            const boundEdges = bound?.edges ?? []
            const boundLineEdges = boundEdges.filter((edge) => edge?.curveType === 'LINE')
            return {
                type: bound?.type ?? null,
                sameSense: bound?.sameSense ?? null,
                sampledPointCount: loopSamples.length,
                sampledPoints: loopSamples,
                planarHoledSampledPointCount: planarHoledSamples.length,
                planarHoledSampledPoints: planarHoledSamples,
                edges: boundEdges.map((edge) => ({
                    id: edge?.id ?? null,
                    descriptorKeys: Object.keys(edge ?? {}).sort(),
                    curveFirstParameter: edge?.curveFirstParameter ?? null,
                    curveLastParameter: edge?.curveLastParameter ?? null,
                    firstParameter: edge?.firstParameter ?? null,
                    lastParameter: edge?.lastParameter ?? null,
                    startParameter: edge?.startParameter ?? null,
                    endParameter: edge?.endParameter ?? null,
                    ownerSurfaceTypes: [...(settings?.edgeOwnerSurfaceTypes?.get(edge?.id) ?? new Set())].sort(),
                    ownerSamplingInputs: (settings?.edgeOwnerSamplingInputs?.get(edge?.id) ?? []).map((owner) => ({
                        faceId: owner?.faceId ?? null,
                        surfaceType: owner?.surface?.type ?? null,
                        surface: owner?.surface ?? null,
                        faceSameSense: owner?.faceSameSense ?? null,
                        faceBoundCount: owner?.faceBoundCount ?? null,
                        boundEdgeCount: owner?.boundEdgeCount ?? null,
                        boundEdges: (owner?.boundEdges ?? []).map((candidate) => ({
                            id: candidate?.id ?? null,
                            curveType: candidate?.curveType ?? null,
                            sameSense: candidate?.sameSense ?? null
                        })),
                        faceBoundEdges: (owner?.faceBoundEdges ?? []).map((candidateBound) =>
                            candidateBound.map((candidate) => ({
                                id: candidate?.id ?? null,
                                curveType: candidate?.curveType ?? null,
                                sameSense: candidate?.sameSense ?? null,
                                start: candidate?.start ?? null,
                                end: candidate?.end ?? null
                            }))
                        )
                    })),
                    pointOverrideCount: settings?.edgePointOverrides?.get(edge?.id)?.points?.length ?? 0,
                    pointOverridePoints: settings?.edgePointOverrides?.get(edge?.id)?.points ?? null,
                    edgeTolerance: settings?.edgeToleranceById?.get(edge?.id) ?? null,
                    linearExtrusionOwnerPoints:
                        surface?.type === 'linear_extrusion' && edge?.curveType === 'B_SPLINE_CURVE_WITH_KNOTS'
                            ? BsplineRailSampling.sampleLinearExtrusionSurfaceRailEdgePoints(edge, surface, settings)
                            : null,
                    segmentOverrideCount: settings?.edgeSegmentOverrides?.get(edge?.id) ?? null,
                    curveTangentialParameters: resolveEdgeTangentialParameters(edge, settings),
                    curveTangentialTrace: resolveEdgeTangentialTrace(edge, settings),
                    curveType: edge?.curveType ?? null,
                    sourceCurveType: edge?.sourceCurveType ?? null,
                    pcurveType: edge?.pcurve?.curve?.name ?? edge?.pcurve?.curve?.type ?? null,
                    pcurveEntityId: edge?.pcurve?.curve?.id ?? null,
                    sameSense: edge?.sameSense ?? null,
                    curveMatchesEdgeOrientation: edge?.curveMatchesEdgeOrientation ?? null,
                    start: edge?.start ?? null,
                    end: edge?.end ?? null,
                    curve: AnalyticGeometry.describeCurve(edge?.curve ?? null),
                    circularParameterRange:
                        edge?.curveType === 'CIRCLE'
                            ? CircularRailSampling.resolveTransferredEdgeRange(edge, AnalyticGeometry.describeCurve(edge?.curve ?? null), settings)
                            : null,
                    closedCircleParameterSegments:
                        edge?.curveType === 'CIRCLE'
                            ? ClosedCircleEdgeSampling.resolveEdgeParameterSegments(
                                  edge,
                                  AnalyticGeometry.describeCurve(edge?.curve ?? null)?.radius,
                                  settings
                              )
                            : null,
                    sampledPoints: RuledEdgeSampling.sampleEdgePoints(
                        edge,
                        surface,
                        settings,
                        false,
                        false,
                        false,
                        boundEdges.length,
                        boundLineEdges.length,
                        false,
                        false,
                        boundLineEdges,
                        boundEdges
                    )
                }))
            }
        }),
        sample: {
            vertices: sample?.positions?.length ?? 0,
            triangles: (sample?.indices?.length ?? 0) / 3,
            positions: sample?.positions ?? [],
            indices: sample?.indices ?? []
        },
        analyticWireReplay,
        analyticClassifierSample,
        rangeDebug:
            globalThis.__rangeDebugResult?.faceId === face?.id ? globalThis.__rangeDebugResult : null,
        complexSurfaceDebug:
            globalThis.__complexSurfaceDebugResult?.faceId === face?.id ? globalThis.__complexSurfaceDebugResult : null,
        rationalReplayDebug:
            globalThis.__rationalReplayDebugResult?.faceId === face?.id ? globalThis.__rationalReplayDebugResult : null,
        rangeEdgeDebug: globalThis.__rangeDirectEdgeSampleDebug ?? null,
        periodicBandDebug: globalThis.__periodicBandDebugResult ?? null
    }
}

const [fileArgument, partName, faceRange] = process.argv.slice(2)
if (!fileArgument || !partName || !faceRange) {
    throw new Error('Usage: node tools/inspect-step-part-faces.mjs <step-file> <part-name> <face-indexes>')
}

const absolutePath = path.resolve(fileArgument)
const source = await fs.readFile(absolutePath, 'utf8')
const linked = StepEntityLinker.link(parseStep(source))
const semantic = SemanticDocumentBuilder.build(linked)
const partIndexArgument = process.argv.find((argument) => argument.startsWith('--part-index='))
const partIndex = Number.parseInt(partIndexArgument?.slice('--part-index='.length) ?? '0', 10)
const matchingParts = [...semantic.nodes.values()].filter((node) => node?.kind === 'part' && node?.name === partName && node?.representation)
const part = matchingParts[Number.isInteger(partIndex) && partIndex >= 0 ? partIndex : 0]
if (!part?.representation) {
    throw new Error(`Missing represented part ${partName} at match index ${partIndex}`)
}

const allFaces = [...semantic.nodes.values()]
    .filter((node) => node?.kind === 'part' && node?.representation)
    .flatMap((node) => PlanarTopology.build(linked, node.representation).faces)
const partFaces = PlanarTopology.build(linked, part.representation).faces
const linearDeflectionArgument = process.argv.find((argument) => argument.startsWith('--linear-deflection='))
const linearDeflection = Number(linearDeflectionArgument?.slice('--linear-deflection='.length))
const settings = buildMeshingSettings(
    allFaces,
    Number.isFinite(linearDeflection) && linearDeflection > 0
        ? {
              linearDeflectionType: 'absolute_value',
              linearDeflection
          }
        : null,
    semantic.units.length
)
const diagnostics = parseFaceIndexes(faceRange)
    .filter((faceIndex) => faceIndex >= 0 && faceIndex < partFaces.length)
    .map((faceIndex) => describeFace(partFaces[faceIndex], settings, faceIndex))

process.stdout.write(`${JSON.stringify(diagnostics, null, 2)}\n`)
