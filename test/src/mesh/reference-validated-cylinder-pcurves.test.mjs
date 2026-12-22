import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { CylinderWirePcurveContext } from '../../../src/mesh/sampler/cylinder/wire-pcurve-context.mjs'
import { CylinderStoredPcurve } from '../../../src/mesh/sampler/cylinder/stored-pcurve.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { ValidatedCylinderFace } from '../../../src/mesh/sampler/cylinder/validated-cylinder-face.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-uv.mjs'
import { ProjectedPcurveEvaluation } from '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { prepareCylinderAdjacentWireTolerances } from '../../../src/mesh/sampler/cylinder/adjacent-wire-tolerances.mjs'
import { resolveFaceRepairSettings } from '../../../src/mesh/sampler/wires/face-topology-repair-precision.mjs'
import { measureSharedParameterPcurveTolerance } from '../../../src/mesh/sampler/pcurves/shared-parameter-validation.mjs'
import { resolveCylinderOwnerTolerance } from '../../../src/mesh/sampler/cylinder/owner-tolerance.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const diagnostic = await require(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })
const stock = await require(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })

/** Transfers a complete STEP wire with the import's real owning face and length unit. */
function prepareWire(bytes, scale) {
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const representation = SemanticDocumentBuilder.build(linked).roots[0].representation
    const settings = { lengthUnitScale: scale, modelPrecision: 1e-7 / scale }
    const faces = PlanarTopology.build(linked, representation, settings).faces
    const face = faces.find((item) => AnalyticGeometry.describeSurface(item.surface.entity)?.type === 'cylinder')
    prepareCylinderAdjacentWireTolerances(faces, settings, ValidatedCylinderFace.retainFace)
    return { face, surface: AnalyticGeometry.describeSurface(face.surface.entity), settings: resolveFaceRepairSettings(face, settings) }
}

test('the discretizer reads the physical cylindrical occurrence at reference adaptor parameters', async () => {
    for (const rotated of [false, true]) {
        const bytes = buildSeparateCircularCylinderFixture({
            radius: 2.37, height: 5.9, faceSameSense: !rotated, rotated, includeCircularBounds: false,
            holes: [{ startAngle: 0.24, endAngle: 2.63, lower: 0.7, upper: 5.4, splineRails: rotated }]
        })
        for (const [linearUnit, scale] of [['millimeter', 1], ['inch', 1 / 25.4], ['meter', 0.001]]) {
            const params = { linearUnit, linearDeflectionType: 'absolute_value', linearDeflection: 0.014 * scale, angularDeflection: 0.79 }
            const ref = diagnostic.TraceStepTopology(bytes, { linearUnit, faceIds: [12], traceSurfaceGeometry: true })
            assert.equal(ref.success, true)
            assert.equal(ref.faces.length, 1)
            StepMeshingScope.withPrivateStepMeshingInputs(() => withMeshEvaluationScope(() => {
                const { face, surface, settings } = prepareWire(bytes, scale)
                const records = ValidatedCylinderFace.readValidatedWire(face, surface, settings, face.bounds[0])
                assert.equal(records?.size, face.bounds[0].edges.length)
                for (const edge of face.bounds[0].edges) {
                    const occurrence = ref.faces[0].wires.flatMap((wire) => wire.edges).find((item) => item.sourceId === edge.id)
                    const { pcurve, domain } = records.get(edge)
                    assert.deepStrictEqual(domain, [occurrence.pcurveFirstParameter, occurrence.pcurveLastParameter])
                    if (pcurve.type === 'bspline_curve') {
                        assert.deepStrictEqual(pcurve.controlPoints.map(([u, v]) => [u, v]), occurrence.pcurveBspline.controlPoints)
                    }
                    const exposed = CylinderStoredPcurve.exposePcurve(pcurve, scale, domain)
                    for (const { parameter, uv } of occurrence.pcurveSamples) {
                        const value = ProjectedPcurveEvaluation.evaluateUv(exposed, parameter)
                        assert.deepStrictEqual(WorkingUv.read(value, [1, scale]) ?? [value[0], value[1] * scale], uv)
                    }
                }
            }, scale))
            const reference = stock.ReadStepFile(bytes, params)
            assert.equal(reference.success, true)
            assert.deepStrictEqual(await ReadStepFile(bytes, params), reference)
            const result = await ReadStepFile(bytes, params, {
                parallelMesh: {
                    /** Executes independently cloned STEP jobs as an external mesh runner. */
                    async runMeshJobs(jobs, run) {
                        return Promise.all(structuredClone(jobs).map(run))
                    }
                }
            })
            assert.deepStrictEqual(result, reference)
        }
    }
})

test('a physical pcurve read follows changes to the wire, projection range and private lifetime', () => {
    const bytes = buildSeparateCircularCylinderFixture({
        includeCircularBounds: false, holes: [{ startAngle: 0.37, endAngle: 1.77, lower: 0.4, upper: 1.2 }]
    })
    let later
    StepMeshingScope.withPrivateStepMeshingInputs(() => withMeshEvaluationScope(() => {
        const { face, surface, settings } = prepareWire(bytes, 1)
        const bound = face.bounds[0]
        const read = (options = settings) => ValidatedCylinderFace.readValidatedWire(face, surface, options, bound)
        assert.ok(read())
        const edge = bound.edges[1]
        const saved = edge.start[0]
        edge.start[0] = saved + 0.000001
        assert.equal(read(), null)
        edge.start[0] = saved
        bound.edges.reverse()
        assert.equal(read(), null)
        bound.edges.reverse()
        const savedRange = edge.pcurveProjectionWorkingRange
        edge.pcurveProjectionWorkingRange = [0, 1]
        assert.equal(read(), null)
        edge.pcurveProjectionWorkingRange = savedRange
        assert.equal(read({ ...settings, lengthUnitScale: 0.01 }), null)
        assert.equal(read({ ...settings, repairPrecision: settings.repairPrecision * 2 }), null)
        assert.equal(read({ ...settings, endpointProjectionSeeds: [[0, -0], null] }), null)
        assert.equal(read({ ...settings, onSegmentEvaluation() {} }), null)
        assert.ok(read())
        assert.equal(StepMeshingScope.withoutPrivateStepMeshingInputs(() => read()), null)
        later = read
    }))
    assert.equal(later(), null)
})


test('cylindrical edge bounds use the validation result for the same transferred occurrence', () => {
    for (const rotated of [false, true]) {
        const bytes = buildSeparateCircularCylinderFixture({
            radius: 2.37, height: 5.9, faceSameSense: !rotated, rotated, includeCircularBounds: false,
            holes: [{ startAngle: 0.24, endAngle: 2.63, lower: 0.7, upper: 5.4, splineRails: true }]
        })
        for (const [linearUnit, scale] of [['millimeter', 1], ['inch', 1 / 25.4], ['meter', 0.001]]) {
            const reference = diagnostic.TraceStepTopology(bytes, { linearUnit, faceIds: [12] })
            const occurrences = reference.faces[0].wires.flatMap((wire) => wire.edges)
            StepMeshingScope.withPrivateStepMeshingInputs(() => withMeshEvaluationScope(() => {
                const { face, surface, settings } = prepareWire(bytes, scale)
                const ownerOptions = { ...settings, owningFace: face }
                const context = CylinderWirePcurveContext.buildContext(face, surface, ownerOptions)
                const splines = context.entries.filter(({ edge }) => AnalyticGeometry.describeCurve(edge.curve).type === 'bspline_curve')
                assert.equal(splines.length, 2)
                for (const entry of splines) {
                    const observed = ValidatedCylinderFace.readValidatedOwnerTolerance(face, surface, ownerOptions, entry.edge)
                    const fresh = measureSharedParameterPcurveTolerance(entry.workingCurve, context.workingSurface, entry.pcurve, {
                        domain: entry.domain
                    })
                    assert.notEqual(observed, null)
                    assert.equal(observed, fresh)
                    const referenceEdge = occurrences.find((occurrence) => occurrence.sourceId === entry.edge.id)
                    assert.equal(Math.max(1e-7, observed), referenceEdge.tolerance)
                    assert.equal(resolveCylinderOwnerTolerance(entry.edge, surface, ownerOptions), observed / scale)
                    assert.equal(ValidatedCylinderFace.readValidatedOwnerTolerance(face, surface, ownerOptions, structuredClone(entry.edge)), null)
                    assert.equal(StepMeshingScope.withoutPrivateStepMeshingInputs(() => ValidatedCylinderFace.readValidatedOwnerTolerance(face, surface, ownerOptions, entry.edge)), null)
                    const first = face.bounds[0].edges[0]
                    const originalRange = first.workingParameterRange
                    first.workingParameterRange = [0.11, 0.6]
                    assert.equal(ValidatedCylinderFace.readValidatedOwnerTolerance(face, surface, ownerOptions, entry.edge), null)
                    first.workingParameterRange = originalRange
                    assert.equal(ValidatedCylinderFace.readValidatedOwnerTolerance(face, surface, { ...ownerOptions, forceProjectedCurveOnSurface: true }, entry.edge), null)
                }
            }, scale))
        }
    }
})
