import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { EllipseCylinderPcurve } from '../../../src/mesh/sampler/pcurves/projected-ellipse-cylinder-pcurve.mjs'
import { EllipsePcurveTransfer } from '../../../src/mesh/sampler/pcurves/prepared-ellipse-pcurve.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Selects the original, located ellipse before shell assembly creates replacement edges. */
function originalEllipse(bytes) {
    const step = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const document = SemanticDocumentBuilder.build(step)
    const face = PlanarTopology.build(step, document.roots[0].representation, { fixPlanarIntersections: false }).faces[0]
    const edge = face.bounds.flatMap((bound) => bound.edges).find((candidate) => candidate.curveType === 'ELLIPSE')
    return { edge, curve: AnalyticGeometry.describeCurve(edge.curve), surface: AnalyticGeometry.describeSurface(face.surface.entity) }
}

/** Reads binary64 coefficients captured immediately after fitting the original pcurve. */
function referenceCoefficients(message) {
    const [, poles, knots] = message.match(/\|poles=([^|]+)\|knots=(.+)/)
    return {
        poles: poles.split(';').map((pair) => pair.split(',').map(Number)),
        knots: knots.split(';').flatMap((tuple) => {
            const [parameter, multiplicity] = tuple.split(',').map(Number)
            return Array(multiplicity).fill(parameter)
        })
    }
}

test('a prepared original ellipse retains reference coefficients on its located physical occurrence', async () => {
    const output = []
    const diagnostic = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
        print: (line) => output.push(line),
        printErr: (line) => output.push(line)
    })
    const bytes = buildSeparateCircularCylinderFixture({ secondAngle: 0.73, secondRailTilt: 0.37, scale: 2.1, rotated: true })
    assert.ok(diagnostic.ReadStepFileWithTrace(bytes, { linearUnit: 'inch' }, {
        faceIds: [12], edgeIds: [31], recordOriginalMeshingPass: true, traceFullShape: true, recordShapeHealing: true
    }).success)
    const reference = referenceCoefficients(output.find((line) => line.startsWith('PROJECTED_PCURVE|degree=3|')))
    const settings = { lengthUnitScale: 1 / 25.4 }
    let expired
    StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => PcurveCache.withScope(() => {
        const { edge, curve, surface } = originalEllipse(bytes)
        const state = {}
        const seeds = [null, null]
        const transfer = EllipsePcurveTransfer.prepareOriginal(edge, curve)
        const value = EllipseCylinderPcurve.buildProjectedEdgePcurve(edge, curve, surface, {
            ...settings, endpointProjectionSeeds: seeds, endpointProjectionCache: []
        }, transfer)
        assert.equal(transfer.sameContinuation, true)
        EllipsePcurveTransfer.retainOriginal(state, transfer, edge, curve, surface, settings, seeds, value)
        const read = (e = edge, c = curve, s = surface, options = settings, hints = seeds, owner = state) =>
            EllipsePcurveTransfer.readOriginal(owner, e, c, s, options, hints)
        expired = read
        const expected = read()
        assert.deepStrictEqual(expected.workingUnitPcurve.controlPoints.map((pole) => pole.slice(0, 2)), reference.poles)
        assert.deepStrictEqual(expected.workingUnitPcurve.knotVector, reference.knots)
        const copy = read()
        copy.domain[0] -= 2
        copy.knotVector[0] += 1
        copy.controlPoints[0][1] += 3
        copy.workingUnitPcurve.controlPoints[0][0] -= 1
        copy.parameterScaleFactor[1] *= 2
        assert.deepStrictEqual(read(), expected)
        for (const options of [
            { lengthUnitScale: 1 }, { workingLengthScale: 12 }, { repairPrecision: 0.02 }, { workingCurveDomain: [1, 2] },
            { workingCurveAlreadyTransferred: true }, { endpointProjectionCache: [{ point: edge.start, uv: [0, 0] }] },
            { storedPcurveProjectionCache: [] }
        ]) assert.equal(read(edge, curve, surface, { ...settings, ...options }), null)
        assert.equal(read(edge, curve, surface, settings, [[1, 2], null]), null)
        assert.equal(read(edge, curve, surface, settings, seeds, {}), null)
        assert.equal(read({ ...edge, composedCylinderPcurve: {} }), null)
        assert.equal(read({ ...edge, pcurve: {} }), null)
        assert.equal(read({ ...edge, transferredParameterRange: [0.125, 0.25] }), null)
        assert.equal(read(edge, { ...curve }), null)
        assert.equal(read(edge, curve, { ...surface }), null)
        const radius = surface.radius
        surface.radius += 1
        assert.equal(read(), null)
        surface.radius = radius
        const major = curve.majorRadius
        curve.majorRadius -= 0.5
        assert.equal(read(), null)
        curve.majorRadius = major
        assert.equal(StepMeshingScope.withoutPrivateStepMeshingInputs(read), null)
        assert.equal(StepMeshingScope.withoutPrivateStepMeshingInputs(() => StepMeshingScope.withPrivateStepMeshingInputs(read)), null)
        const prior = process.env.TRACE_CAD_PROJECTED_ELLIPSE
        try {
            process.env.TRACE_CAD_PROJECTED_ELLIPSE = '1'
            assert.equal(read(), null)
        } finally {
            if (prior === undefined) delete process.env.TRACE_CAD_PROJECTED_ELLIPSE
            else process.env.TRACE_CAD_PROJECTED_ELLIPSE = prior
        }
        assert.deepStrictEqual(read(), expected)
        const revised = EllipsePcurveTransfer.prepareOriginal(edge, curve)
        const end = AnalyticGeometry.evaluateEllipsePoint(curve, value.domain[1]).map((coordinate) => coordinate * settings.lengthUnitScale)
        const other = EllipseCylinderPcurve.buildProjectedEdgePcurve(edge, curve, surface, {
            ...settings, endpointProjectionSeeds: seeds, endpointProjectionCache: [{ point: end, uv: [0.75, -1] }]
        }, revised)
        assert.equal(revised.sameContinuation, false)
        EllipsePcurveTransfer.retainOriginal(state, revised, edge, curve, surface, settings, seeds, other)
        assert.equal(read(), null)
    })), settings.lengthUnitScale)
    assert.equal(expired(), null)
})

test('wire validation follows shared ellipse replacement order in working units', async () => {
    const shipping = await createRequire(import.meta.url)(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    for (const first of [false, true]) {
        const bytes = buildSeparateCircularCylinderFixture({
            firstAngle: 0.31, secondAngle: 2.1, secondRailTilt: 0.48,
            intersectingCylinder: { length: 3.4, meridian: 1.35, vertexAngle: 2.68, first }
        })
        for (const linearUnit of ['millimeter', 'inch', 'foot']) {
            const settings = { linearUnit }
            const expected = shipping.ReadStepFile(bytes, settings)
            assert.deepStrictEqual(await ReadStepFile(bytes, settings), expected)
            const jobs = { parallelMesh: { async runMeshJobs(input, run) { return Promise.all(structuredClone(input).map(run)) } } }
            assert.deepStrictEqual(await ReadStepFile(bytes, settings, jobs), expected)
        }
    }
})
