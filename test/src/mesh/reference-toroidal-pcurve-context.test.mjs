import { buildToroidalRectangleFixture } from '../helpers/toroidal-rectangle-fixture.mjs'
import { linkGeneratedStep } from './generated-trim-geometry.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { TorusFacePcurveContext } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/face-pcurve-context.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { PcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/pcurve-interpolation.mjs'
import { PcurveApproximation } from '../../../src/mesh/sampler/bspline/projected-pcurves/approximation.mjs'
import { AnalyticPcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/evaluation-scopes.mjs'
import { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import {
    resolveToroidalCircleOwnerCuts,
    resolveToroidalCircleOwnerCutSamples
} from '../../../src/mesh/sampler/torus/trimmed-faces/periodic-latitude-band.mjs'
import { buildPeriodicLatitudeBandFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePath = REFERENCE_DIAGNOSTIC_MODULE

/**
 * Resolves the topology owner before constructing a mesh or edge sampling maps.
 * @returns {{face: object, surface: object}} Torus patch and its support geometry.
 */
function readOwner() {
    const { linked, semantic } = linkGeneratedStep(buildToroidalRectangleFixture({ sharedSplineSegments: 4 }))
    const faces = [...semantic.nodes.values()].filter((node) => node.representation)
        .flatMap((node) => PlanarTopology.build(linked, node.representation).faces)
    const face = faces.find((candidate) => candidate.id === 58)
    return { face, surface: AnalyticGeometry.describeSurface(face.surface.entity) }
}

test('retained torus pcurve context matches reference healed coefficients without a meshing budget', async () => {
    const { face, surface } = readOwner()
    const context = TorusFacePcurveContext.buildFacePcurveContext(face, surface, { lengthUnitScale: 1, modelPrecision: 1e-7 })
    const entry = context.entries.find((candidate) => candidate.edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS')
    assert.ok(entry)
    const referenceBuild = await createRequire(import.meta.url)(referencePath)({
        locateFile: (file) => path.join(path.dirname(referencePath), file), print: () => {}, printErr: () => {}
    })
    const bytes = buildToroidalRectangleFixture({ sharedSplineSegments: 4 })
    const reference = referenceBuild.ReadStepFileWithTrace(bytes, null, {
        faceIds: [58], edgeIds: context.entries.map((candidate) => candidate.edge.id), traceOnly: true,
        recordControlIterationTriangulations: false, recordControlIterationReplay: false,
        recordSurfaceNodeReplay: false, recordFrontierNodeReplay: false, recordControlNodeDecisions: false
    })
    assert.equal(reference.success, true)
    for (const candidate of context.entries) {
        const expected = reference.trace.edges.find((edge) => edge.edgeId === candidate.edge.id)
        assert.ok(expected, `Missing diagnostic owner edge ${candidate.edge.id}`)
        if (candidate.pcurve.controlPoints) {
            assert.deepEqual(candidate.pcurve.controlPoints.map((point) => point.slice(0, 2)), expected.pcurvePoles)
            assert.deepEqual(candidate.domain, [expected.pcurveFirstParameter, expected.pcurveLastParameter])
        } else {
            assert.deepEqual(candidate.pcurve.origin, expected.pcurveLineLocation)
            assert.deepEqual(candidate.pcurve.direction, expected.pcurveLineDirection)
        }
    }
    const varied = TorusFacePcurveContext.buildFacePcurveContext(face, surface, {
        lengthUnitScale: 1, modelPrecision: 1e-7, linearDeflection: 0.13, angularDeflection: 1.1, minimumCurveLength: 0.09
    })
    assert.deepEqual(varied.entries.map((candidate) => candidate.pcurve), context.entries.map((candidate) => candidate.pcurve))
})

test('cubic pcurve caches retain immutable raw projection endpoints without debug tracing', () => {
    const samples = Array.from({ length: 23 }, (_, index) => ({
        parameter: index / 22, uv: [0.27 + index / 11, Math.sin(index / 22)]
    }))
    const expected = [samples[0].uv.slice(), samples.at(-1).uv.slice()]
    const pcurve = PcurveInterpolation.buildInterpolatedFromSamples({ domain: [0, 1] }, samples)
    assert.deepEqual(pcurve.projectionEndpointUvs, expected)
    samples[0].uv[0] = 7
    assert.deepEqual(pcurve.projectionEndpointUvs, expected)
    assert.equal(Object.isFrozen(pcurve.projectionEndpointUvs), true)
    assert.equal(Object.isFrozen(pcurve.projectionEndpointUvs[0]), true)
    assert.equal(Object.getOwnPropertyDescriptor(pcurve, 'projectionEndpointUvs').writable, false)
})

test('pcurve reconstruction keeps the healed edge interval independently of the full B-spline domain', async () => {
    const { face, surface } = readOwner()
    const edge = face.bounds.flatMap((bound) => bound.edges).find((candidate) => candidate.curveType === 'B_SPLINE_CURVE_WITH_KNOTS')
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    const domain = curve.domain.map((value, index) => value + (index === 0 ? 1 : -1) * (curve.domain[1] - curve.domain[0]) * 0.2)
    const trimmed = {
        ...edge, transferredParameterRange: domain, curveMatchesEdgeOrientation: true,
        start: CurveGeometry.evaluatePoint(curve, domain[0]), end: CurveGeometry.evaluatePoint(curve, domain[1])
    }
    const wires = TorusFacePcurveContext.buildProjectedPcurveWires({ bounds: [{ edges: [trimmed] }] }, surface, {
        lengthUnitScale: 1, modelPrecision: 1e-7
    })
    assert.deepEqual(wires[0].chains[0].domain, domain)
    assert.deepEqual(wires[0].chains[0].pcurve.domain, domain)
    assert.deepEqual(wires[0].chains[0].map((sample) => sample.parameter), domain)
    assert.deepEqual(AnalyticGeometry.describeCurve(edge.curve).domain, curve.domain)
})

test('a retained toroidal spline isolates its poles and keys the ordered projection cache and trimmed curve', async (t) => {
    const { face } = readOwner()
    const edge = face.bounds.flatMap((bound) => bound.edges).find((candidate) => candidate.curveType === 'B_SPLINE_CURVE_WITH_KNOTS')
    const uncached = AnalyticPcurveInterpolation.buildInterpolatedToroidalPcurve
    const generation = t.mock.method(AnalyticPcurveInterpolation, 'buildInterpolatedToroidalPcurve')
    StepMeshingScope.withPrivateStepMeshingInputs(() => withMeshEvaluationScope(() => {
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        const curve = { ...AnalyticGeometry.describeCurve(edge.curve) }
        const options = { lengthUnitScale: 1, modelPrecision: 1e-7, endpointProjectionCache: [] }
        const original = uncached(curve, surface, options)
        const first = PcurveApproximation.build(curve, surface, options)
        first.controlPoints[0][0] += 1
        const second = PcurveApproximation.build(curve, surface, options)
        assert.deepEqual(second, original)
        assert.deepEqual(second.projectionEndpointUvs, original.projectionEndpointUvs)
        assert.equal(generation.mock.callCount(), 1)

        options.endpointProjectionCache.push({ point: CurveGeometry.evaluatePoint(curve, curve.domain[0]), uv: [2 * Math.PI, 0] })
        assert.deepEqual(PcurveApproximation.build(curve, surface, options), uncached(curve, surface, options))
        curve.domain = [curve.domain[0], (curve.domain[0] + curve.domain[1]) / 2]
        assert.deepEqual(PcurveApproximation.build(curve, surface, options), uncached(curve, surface, options))
        assert.equal(generation.mock.callCount(), 3)

        StepMeshingScope.exposeGeometry()
        for (let index = 0; index < 2; index++) {
            assert.deepEqual(PcurveApproximation.build(curve, surface, options), uncached(curve, surface, options))
        }
        assert.equal(generation.mock.callCount(), 5)
    }))
})

test('placed torus owner pcurves retain reference UV coefficients through endpoint caches', async () => {
    const source = new TextDecoder().decode(buildToroidalRectangleFixture({ sharedSplineSegments: 4 }))
    const referenceBuild = await createRequire(import.meta.url)(referencePath)({
        locateFile: (file) => path.join(path.dirname(referencePath), file), print: () => {}, printErr: () => {}
    })
    for (const placement of [
        { translation: [0.37, -0.41, 0.23] },
        { permutation: [2, 0, 1], translation: [-1.3, 2.1, 0.7] }
    ]) {
        const bytes = buildStepFaceSubsetFixture(source, 58, placement)
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const semantic = SemanticDocumentBuilder.build(linked)
        const node = [...semantic.nodes.values()].find((candidate) => candidate.representation)
        const face = PlanarTopology.build(linked, node.representation).faces[0]
        const context = TorusFacePcurveContext.buildFacePcurveContext(face, AnalyticGeometry.describeSurface(face.surface.entity), {
            modelPrecision: 1e-7, lengthUnitScale: 1
        })
        const reference = referenceBuild.TraceStepTopology(bytes, { faceIds: [58] })
        assert.equal(reference.success, true)
        const referenceEdges = reference.faces[0].wires.flatMap((wire) => wire.edges)
        for (const entry of context.entries.filter((candidate) => candidate.pcurve.controlPoints)) {
            const expected = referenceEdges.find((edge) => edge.sourceId === entry.edge.id)
            assert.ok(expected)
            for (const sample of expected.pcurveSamples) {
                assert.deepEqual(entry.evaluateUv(sample.parameter), sample.uv,
                    JSON.stringify({ placement, edge: entry.edge.id, parameter: sample.parameter }))
            }
        }
    }
})

test('working-wire projection and healing preserve mixed torus owner coefficients after placement', async () => {
    const referenceBuild = await createRequire(import.meta.url)(referencePath)({
        locateFile: (file) => path.join(path.dirname(referencePath), file), print: () => {}, printErr: () => {}
    })
    for (const sharedSplineSegments of [2, 3, 5]) {
        const source = new TextDecoder().decode(buildToroidalRectangleFixture({ sharedSplineSegments }))
        const faceId = Number(source.match(/#(\d+)=ADVANCED_FACE/)[1])
        for (const placement of [{}, { permutation: [2, 0, 1], translation: [0.37, -0.41, 0.23] }]) {
            const bytes = buildStepFaceSubsetFixture(source, faceId, placement)
            const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
            const semantic = SemanticDocumentBuilder.build(linked)
            const node = [...semantic.nodes.values()].find((candidate) => candidate.representation)
            const face = PlanarTopology.build(linked, node.representation).faces[0]
            const context = TorusFacePcurveContext.buildFacePcurveContext(face, AnalyticGeometry.describeSurface(face.surface.entity), {
                modelPrecision: 1e-7, lengthUnitScale: 1
            })
            const reference = referenceBuild.TraceStepTopology(bytes, { faceIds: [faceId] })
            assert.equal(reference.success, true)
            const referenceEdges = reference.faces[0].wires.flatMap((wire) => wire.edges)
            for (const entry of context.entries) {
                const expected = referenceEdges.find((edge) => edge.sourceId === entry.edge.id)
                assert.ok(expected)
                for (const sample of expected.pcurveSamples) {
                    assert.deepEqual(entry.evaluateUv(sample.parameter), sample.uv,
                        JSON.stringify({ faceId, placement, edge: entry.edge.id, parameter: sample.parameter }))
                }
            }
        }
    }
})

test('latitude seam cuts match reference child intervals and inserted vertices on either physical wire', async () => {
    const referenceBuild = await createRequire(import.meta.url)(referencePath)({
        locateFile: (file) => path.join(path.dirname(referencePath), file), print: () => {}, printErr: () => {}
    })
    for (const lowerFirst of [false, true]) {
        const bytes = buildPeriodicLatitudeBandFixture({ major: 4.2, minor: 0.8, lower: -0.7, upper: 0.5, seam: 0.22, lowerSeam: 1.18, lowerFirst })
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const document = SemanticDocumentBuilder.build(linked)
        const node = [...document.nodes.values()].find((candidate) => candidate.representation)
        const face = PlanarTopology.build(linked, node.representation).faces[0]
        const topology = referenceBuild.TraceStepTopology(bytes, { faceIds: [face.id] })
        assert.equal(topology.success, true)
        const edges = topology.faces[0].wires.flatMap((wire) => wire.edges)

        StepMeshingScope.withPrivateStepMeshingInputs(() => StepGeometryScope.withScope(() => {
            const surface = AnalyticGeometry.describeSurface(face.surface.entity)
            const owner = {
                surface, faceId: face.id, faceSameSense: face.sameSense,
                faceBoundEdges: face.bounds.map((bound) => bound.edges), faceBoundSameSenses: face.bounds.map((bound) => bound.sameSense)
            }
            const settings = { lengthUnitScale: 1, modelPrecision: 1e-7 }
            const cutCounts = []
            for (const [edge] of owner.faceBoundEdges) {
                const children = edges.filter((child) => child.sourceId === edge.id)
                // Reference source vertex zero denotes the vertex that edge splitting inserted.
                const child = children.find((candidate) => candidate.vertexSourceIds[0] === 0)
                const expected = child ? [{ parameter: child.firstParameter, position: child.vertices[0] }] : []
                const domain = [0, 2 * Math.PI]
                assert.equal(children.length, 1 + expected.length)
                assert.deepEqual(resolveToroidalCircleOwnerCuts(owner, edge.id, domain, settings), expected.map((sample) => sample.parameter))
                assert.deepEqual(resolveToroidalCircleOwnerCutSamples(owner, edge.id, domain, settings), expected)
                cutCounts.push(expected.length)
            }
            assert.deepEqual(cutCounts, lowerFirst ? [1, 0] : [0, 1])
        }))
    }
})
