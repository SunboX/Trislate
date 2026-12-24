import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SphericalCircleOwnerCuts } from '../../../src/mesh/sampler/sphere/patches/boundaries/periodic-seams.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { EdgePointAccess } from '../../../src/mesh/sampler/sampling/overrides/edge-point-access.mjs'
import {
    SphericalCircleProjection,
    createSphericalCircleTransferProjector
} from '../../../src/mesh/sampler/sphere/patches/boundaries/circle-transfer.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/evaluation-scopes.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Makes a STEP-owned circle and both axial and oblique sphere supports. */
function createGeometry() {
    const entities = StepEntityLinker.link(parseStep(`ISO-10303-21;HEADER;ENDSEC;DATA;
        #1=CARTESIAN_POINT('',(0.,0.,0.));#2=DIRECTION('',(0.,0.,1.));#3=DIRECTION('',(1.,0.,0.));
        #4=AXIS2_PLACEMENT_3D('',#1,#2,#3);#5=SPHERICAL_SURFACE('',#4,3.);#6=CIRCLE('',#4,3.);
        #7=DIRECTION('',(.93,.12,.32));#8=DIRECTION('',(-.12,.93,0.));#9=AXIS2_PLACEMENT_3D('',#1,#7,#8);
        #10=SPHERICAL_SURFACE('',#9,3.);ENDSEC;END-ISO-10303-21;`)).entities
    return { curve: AnalyticGeometry.describeCurve(entities.get(6)), surfaces: [5, 10].map((id) => AnalyticGeometry.describeSurface(entities.get(id))) }
}

/** Starts an independent reference face projector with a copy of both ordered endpoint hints. */
function settings(endpoints = [], options = {}) {
    return {
        lengthUnitScale: 1,
        repairPrecision: 1e-5,
        modelPrecision: 1e-5,
        ...options,
        sphericalProjectionContext: { endpoints: structuredClone(endpoints), evaluators: new WeakMap() }
    }
}

/** Captures generated geometry as well as pcurve construction's nonenumerable raw cache endpoint metadata. */
function snapshot(evaluator, projection) {
    const curve = evaluator.surfacePcurve
    const probes = Object.getOwnPropertyDescriptor(curve, 'projectionEndpointUvs')
    return {
        curve: structuredClone(curve),
        keys: Reflect.ownKeys(curve),
        flags: [probes.writable, probes.enumerable, probes.configurable],
        probes: structuredClone(probes.value),
        endpoints: structuredClone(projection.sphericalProjectionContext.endpoints),
        samples: [0, 0.31, 0.85, 1].map((t) => evaluator.evaluateRaw(curve.domain[0] + (curve.domain[1] - curve.domain[0]) * t))
    }
}

test('transferred circle projections own their coefficients and retain exact ordered endpoint hints', () => {
    withMeshEvaluationScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
        const { curve, surfaces } = createGeometry()
        for (const surface of surfaces) {
            const project = createSphericalCircleTransferProjector(surface)
            assert.notStrictEqual(project, SphericalCircleProjection.buildProjectedCircleUvEvaluator)
            /** Changes the returned arrays and verifies a new face gets an independent exact projection. */
            function compare(first, last, seeds = [], options = {}) {
                const independent = settings(seeds, options)
                const expected = snapshot(SphericalCircleProjection.buildProjectedCircleUvEvaluator(curve, surface, first, last, independent), independent)
                for (let attempt = 0; attempt < 2; attempt++) {
                    const current = settings(seeds, options)
                    const result = project(curve, surface, first, last, current)
                    assert.deepEqual(snapshot(result, current), expected)
                    assert.strictEqual(project(curve, surface, first, last, current), result)
                    const coefficient = result.surfacePcurve.controlPoints?.[0] ?? result.surfacePcurve.origin
                    coefficient[0] = 99
                    result.surfacePcurve.domain[0] = 99
                    result.translate([2 * Math.PI, 0])
                    current.sphericalProjectionContext.endpoints[0].uv[0] = 99
                    current.sphericalProjectionContext.endpoints[1].position[1] = 99
                }
                return expected.endpoints
            }
            const seeds = compare(-0, 0.8 * Math.PI)
            compare(0, 0.8 * Math.PI, seeds)
            const reversed = seeds.toReversed().map(({ position, uv }) => ({ position, uv: [uv[0] + 2 * Math.PI, uv[1]] }))
            compare(0, 0.8 * Math.PI, reversed)
            compare(0.05, 0.9 * Math.PI, seeds, { lengthUnitScale: 1 / 25.4, repairPrecision: 6e-5 })
            StepMeshingScope.withoutPrivateStepMeshingInputs(() => assert.strictEqual(createSphericalCircleTransferProjector(surface), SphericalCircleProjection.buildProjectedCircleUvEvaluator))

            const previous = process.env.TRACE_CAD_SPHERICAL_LINE_FIT
            const print = console.error
            try {
                const ordinary = settings()
                project(curve, surface, 0, 1, ordinary)
                process.env.TRACE_CAD_SPHERICAL_LINE_FIT = '1'
                // The importer looks at the environment again after each callback that could have set a flag.
                StepMeshingScope.observeDiagnosticEnvironment()
                let calls = 0
                console.error = () => calls++
                project(curve, surface, 0, 1, settings())
                assert.equal(calls, 1)
            } finally {
                console.error = print
                if (previous === undefined) delete process.env.TRACE_CAD_SPHERICAL_LINE_FIT
                else process.env.TRACE_CAD_SPHERICAL_LINE_FIT = previous
            }
        }
    }))
})

test('a retained projector reads an editable support after its converted STEP geometry scope ends', () => {
    StepMeshingScope.withPrivateStepMeshingInputs(() => {
        let surface, project
        withMeshEvaluationScope(() => {
            surface = createGeometry().surfaces[0]
            project = createSphericalCircleTransferProjector(surface)
        })
        withMeshEvaluationScope(() => {
            const { curve } = createGeometry()
            const original = project(curve, surface, 0, 1, settings()).evaluateRaw(0.4)
            surface.origin[1] = 1.25
            const changed = SphericalCircleProjection.buildProjectedCircleUvEvaluator(curve, surface, 0, 1, settings()).evaluateRaw(0.4)
            assert.notDeepEqual(changed, original)
            assert.deepEqual(project(curve, surface, 0, 1, settings()).evaluateRaw(0.4), changed)
        })
    })
})

test('a shared circular edge retains the reference child pcurves after its healing order changes', async () => {
    const require = createRequire(import.meta.url)
    const referencePath = REFERENCE_DIAGNOSTIC_MODULE
    const reference = await require(referencePath)({ print() {}, printErr() {} })
    const bytes = [false, true].map((first) => buildSeparateCircularCylinderFixture({
        faceSameSense: true,
        holes: [{ startAngle: 0.8, endAngle: 1.3, splineRails: true }],
        sphericalCap: { first, axis: [0.93, 0.12, 0.32] }
    }))
    const parameters = { linearUnit: 'millimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 1 }
    let inputs
    await ReadStepFile(bytes[0], parameters, {
        parallelMesh: {
            /** Captures the actual per-representation reference scale and topology-repair precision. */
            async runMeshJobs(jobs) {
                inputs = jobs[0].options.meshingSettings
                return jobs.map((job) => ({ ...job, mesh: null }))
            }
        }
    })
    const referenceEdges = bytes.map((source) => {
        const trace = reference.TraceStepTopology(source, { faceIds: [120], linearUnit: parameters.linearUnit })
        return trace.faces[0].wires.flatMap((wire) => wire.edges.filter((edge) => edge.sourceId === 31))
    })
    withMeshEvaluationScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes[0])))
        const root = SemanticDocumentBuilder.build(linked).roots[0]
        const { faces } = PlanarTopology.build(linked, root.representation, { lengthUnitScale: 1 })
        const owners = EdgePointAccess.buildEdgeOwnerSamplingInputs(faces)
        const incident = owners.get(31)
        const sphere = incident.find((owner) => owner.surface.type === 'sphere')
        // Each import lists the faces of an edge once. The two files name the sphere last and first.
        const imports = [incident[0] === sphere ? incident.toReversed() : incident]
        imports.push(imports[0].toReversed())
        const settingsByOrder = imports.map((faces) => ({ ...inputs, edgeOwnerSamplingInputs: new Map(owners).set(31, faces) }))
        for (const order of [0, 1, 0, 1]) {
            const pieces = SphericalCircleOwnerCuts.resolveOwnerPieces(sphere, sphere.edge.id, settingsByOrder[order])
            assert.equal(pieces.length, referenceEdges[order].length)
            assert.ok(pieces.length > 1)
            for (const { domain, pcurve } of pieces) {
                const edge = referenceEdges[order].find((child) => child.firstParameter === domain[0] && child.lastParameter === domain[1])
                assert.ok(edge)
                const spline = edge.pcurveBspline
                assert.deepEqual(pcurve.controlPoints.map((point) => point.slice(0, 2)), spline.controlPoints)
                assert.deepEqual(pcurve.knotVector, spline.knots.flatMap((knot, index) => Array(spline.multiplicities[index]).fill(knot)))
            }
            pieces[0].pcurve.controlPoints[0][0] = 99
            pieces[0].domain[0] = 99
        }
    }))
})
