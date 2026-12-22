import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { REFERENCE_DIAGNOSTIC_MODULE } from './lib/reference-build.mjs'

const require = createRequire(import.meta.url)

/**
 * Parses one comma-separated list of positive integer identifiers.
 *
 * @param {string} value Command-line value.
 * @returns {number[]} Parsed identifiers.
 */
function parseIds(value) {
    return String(value ?? '')
        .split(',')
        .map((entry) => Number.parseInt(entry.trim(), 10))
        .filter((entry) => Number.isInteger(entry) && entry > 0)
}

/**
 * Loads the local diagnostic reference module.
 *
 * @returns {Promise<object>} Initialized reference importer.
 */
async function loadReferenceImporter() {
    const modulePath = path.resolve(REFERENCE_DIAGNOSTIC_MODULE)
    const importerFactory = require(modulePath)
    return importerFactory({
        locateFile: (targetPath) => path.join(path.dirname(modulePath), targetPath)
    })
}

/**
 * Imports one STEP payload with the reference meshing trace enabled.
 *
 * @param {string} filePath STEP file path.
 * @param {number[]} outputFaceIds One-based output face identifiers.
 * @param {number[]} faceIds STEP face entity identifiers.
 * @param {number[]} edgeIds STEP edge entity identifiers.
 * @param {boolean} traceFullShape Whether to trace the ordinary full-shape meshing pass.
 * @param {number|null} absoluteLinearDeflection Optional absolute reference meshing deflection.
 * @param {boolean} traceLoad Whether unresolved load-time edges should be recorded.
 * @param {object} historyOptions Optional reference replay and iteration snapshot controls.
 * @param {number|null} angularDeflection Optional reference angular deflection in radians.
 * @returns {Promise<object>} Reference trace result.
 */
async function inspectReferenceStepTrace(filePath, outputFaceIds, faceIds, edgeIds, traceFullShape, absoluteLinearDeflection, traceLoad, historyOptions, angularDeflection) {
    const absolutePath = path.resolve(filePath)
    const bytes = new Uint8Array(await fs.readFile(absolutePath))
    const importer = await loadReferenceImporter()
    const params = {}
    if (Number.isFinite(absoluteLinearDeflection)) {
        params.linearDeflectionType = 'absolute_value'
        params.linearDeflection = absoluteLinearDeflection
    }
    if (Number.isFinite(angularDeflection)) {
        params.angularDeflection = angularDeflection
    }
    const result = importer.ReadStepFileWithTrace(bytes, Object.keys(params).length > 0 ? params : null, {
        recordOutputFaces: outputFaceIds.length > 0,
        traceOnly: true,
        traceFullShape,
        recordUnresolvedEdges: traceLoad,
        outputFaceIds,
        faceIds,
        edgeIds,
        ...historyOptions
    })
    return {
        success: result?.success === true,
        trace: result?.trace ?? null
    }
}

/**
 * Keeps the final face mesh and the compact reference range/frontier diagnostics needed for parity work.
 *
 * @param {object} result Full reference trace result.
 * @returns {object} Compact trace payload.
 */
function compactReferenceTraceResult(result) {
    return {
        success: result?.success === true,
        trace: {
            meshingSettings: result?.trace?.meshingSettings ?? null,
            meshingSettingsHistory: result?.trace?.meshingSettingsHistory ?? [],
            edges: (result?.trace?.edges ?? []).map((edge) => ({
                edgeId: edge.edgeId,
                faceId: edge.faceId,
                faceIds: edge.faceIds,
                sameParam: edge.sameParam,
                sameRange: edge.sameRange,
                edgeTolerance: edge.edgeTolerance,
                edgeDeflection: edge.edgeDeflection,
                edgeAngularDeflection: edge.edgeAngularDeflection,
                preciseLinearDeflection: edge.preciseLinearDeflection,
                preciseAngularDeflection: edge.preciseAngularDeflection,
                minimumSegmentLength: edge.minimumSegmentLength,
                curveType: edge.curveType,
                curveFirstParameter: edge.curveFirstParameter,
                curveLastParameter: edge.curveLastParameter,
                curveDegree: edge.curveDegree,
                curveMultiplicities: edge.curveMultiplicities,
                curveKnots: edge.curveKnots,
                curvePoles: edge.curvePoles,
                curveWeights: edge.curveWeights,
                pcurveAdaptorType: edge.pcurveAdaptorType,
                pcurveType: edge.pcurveType,
                pcurveFirstParameter: edge.pcurveFirstParameter,
                pcurveLastParameter: edge.pcurveLastParameter,
                pcurveDegree: edge.pcurveDegree,
                hasPCurveLine: edge.hasPCurveLine,
                pcurveLineLocation: edge.pcurveLineLocation,
                pcurveLineDirection: edge.pcurveLineDirection,
                projectedSequenceParts: edge.projectedSequenceParts,
                interpolationSamples: edge.interpolationSamples,
                interpolationPoints: edge.interpolationPoints,
                interpolationTangents: edge.interpolationTangents,
                pcurveMultiplicities: edge.pcurveMultiplicities,
                pcurveKnots: edge.pcurveKnots,
                pcurvePoles: edge.pcurvePoles,
                pcurveSamples: edge.pcurveSamples,
                splitAttempts: edge.splitAttempts,
                finalParameters: edge.finalParameters,
                finalPoints: edge.finalPoints,
                finalUvParameters: edge.finalUvParameters,
                finalUvs: edge.finalUvs
            })),
            faces: (result?.trace?.faces ?? []).map((face) => ({
                faceId: face.faceId,
                rangeSplitterRangeMin: face.rangeSplitterRangeMin,
                rangeSplitterRangeMax: face.rangeSplitterRangeMax,
                rangeSplitterLength: face.rangeSplitterLength,
                rangeSplitterDelta: face.rangeSplitterDelta,
                rangeSplitterTransform: face.rangeSplitterTransform,
                rangeSplitterTransformScale: face.rangeSplitterTransformScale,
                rangeSplitterSegments: face.rangeSplitterSegments,
                classifierWires: face.classifierWires,
                surfaceDeflectionResolution: face.surfaceDeflectionResolution,
                surfaceMinimumSizeResolution: face.surfaceMinimumSizeResolution,
                surfaceUParams: face.surfaceUParams,
                surfaceVParams: face.surfaceVParams,
                surfaceUParamsToRemove: face.surfaceUParamsToRemove,
                surfaceVParamsToRemove: face.surfaceVParamsToRemove,
                surfaceFilterSteps: face.surfaceFilterSteps,
                frontierUvNodes: face.frontierUvNodes,
                frontierTriangles: face.frontierTriangles,
                preFrontierAdjustUvNodes: face.preFrontierAdjustUvNodes,
                preFrontierAdjustTriangles: face.preFrontierAdjustTriangles,
                acceptedSurfaceNodes: face.acceptedSurfaceNodes,
                surfaceNodeDecisions: face.surfaceNodeDecisions,
                surfaceNodeReplay: face.surfaceNodeReplay,
                preControlUvNodes: face.preControlUvNodes,
                preControlTriangles: face.preControlTriangles,
                controlNodes: face.controlNodes,
                controlNodeDecisions: face.controlNodeDecisions,
                controlIterationTriangulations: face.controlIterationTriangulations,
                points: face.points,
                uvNodes: face.uvNodes,
                triangles: face.triangles,
                edgePolygons: face.edgePolygons
            })),
            outputFaces: (result?.trace?.outputFaces ?? []).map((face) => ({
                faceId: face.faceId,
                sourceFaceId: face.sourceFaceId,
                points: face.points,
                uvNodes: face.uvNodes,
                triangles: face.triangles,
                edgePolygons: face.edgePolygons
            }))
        }
    }
}

const filePath = process.argv[2]
const faceArgument = process.argv.find((argument) => argument.startsWith('--faces='))
const stepFaceArgument = process.argv.find((argument) => argument.startsWith('--step-faces='))
const stepEdgeArgument = process.argv.find((argument) => argument.startsWith('--step-edges='))
const outputArgument = process.argv.find((argument) => argument.startsWith('--output='))
const linearDeflectionArgument = process.argv.find((argument) => argument.startsWith('--linear-deflection='))
const angularDeflectionArgument = process.argv.find((argument) => argument.startsWith('--angular-deflection='))
const outputFaceIds = parseIds(faceArgument?.slice('--faces='.length))
const faceIds = parseIds(stepFaceArgument?.slice('--step-faces='.length))
const edgeIds = parseIds(stepEdgeArgument?.slice('--step-edges='.length))
const absoluteLinearDeflection = Number(linearDeflectionArgument?.slice('--linear-deflection='.length))
const angularDeflection = Number(angularDeflectionArgument?.slice('--angular-deflection='.length))
if (angularDeflectionArgument && (!Number.isFinite(angularDeflection) || angularDeflection <= 0)) {
    throw new Error('--angular-deflection must be a positive number in radians')
}
const compact = process.argv.includes('--compact')
const traceFullShape = process.argv.includes('--full-shape')
const traceLoad = process.argv.includes('--trace-load')
const controlIterationArgument = process.argv.find((argument) => argument.startsWith('--control-iterations='))
const projectionPointsArgument = process.argv.find((argument) => argument.startsWith('--projection-points='))
const projectionPoints = projectionPointsArgument ? JSON.parse(projectionPointsArgument.slice('--projection-points='.length)) : []
if (!Array.isArray(projectionPoints) || projectionPoints.some((point) => !Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite))) {
    throw new Error('--projection-points must be a JSON array of finite XYZ points in reference working units')
}
const historyOptions = {
    projectionPoints,
    recordShapeHealing: process.argv.includes('--trace-healing'),
    recordOriginalMeshingPass: process.argv.includes('--original-meshing-pass'),
    controlIterationIds: parseIds(controlIterationArgument?.slice('--control-iterations='.length)),
    recordControlIterationTriangulations: !process.argv.includes('--no-control-triangulations'),
    recordControlIterationReplay: !process.argv.includes('--no-control-replay'),
    recordControlNodeDecisions: !process.argv.includes('--no-control-decisions'),
    recordSurfaceNodeReplay: !process.argv.includes('--no-surface-replay'),
    recordFrontierNodeReplay: !process.argv.includes('--no-frontier-replay')
}
if (!filePath || (outputFaceIds.length === 0 && faceIds.length === 0 && edgeIds.length === 0 && !traceLoad)) {
    throw new Error(
        'Usage: node tools/inspect-reference-step-trace.mjs <step-file> (--faces=<one-based-output-face-ids> | --step-faces=<step-face-entity-ids> | --step-edges=<step-edge-entity-ids>)'
    )
}

const result = await inspectReferenceStepTrace(
    filePath,
    outputFaceIds,
    faceIds,
    edgeIds,
    traceFullShape,
    Number.isFinite(absoluteLinearDeflection) && absoluteLinearDeflection > 0 ? absoluteLinearDeflection : null,
    traceLoad,
    historyOptions,
    Number.isFinite(angularDeflection) ? angularDeflection : null
)
const serializedResult = JSON.stringify(compact ? compactReferenceTraceResult(result) : result, null, compact ? 0 : 2)
if (outputArgument) {
    await fs.writeFile(path.resolve(outputArgument.slice('--output='.length)), serializedResult)
} else {
    console.log(serializedResult)
}
