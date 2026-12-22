import { geometryKind } from '../helpers/diagnostic-output.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import { CylinderSplineCuts } from '../../../src/mesh/sampler/cylinder/periodic-spline-cuts.mjs'
import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../../src/mesh/sampler/periodic/analytic-edge-domain.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Counts the raw evaluator's curve-cache records for independently scoped reads of one physical edge. */
function curveDiagnostics(operation) {
    const old = process.env.DEBUG_CURVE_CACHE_COEFFICIENTS
    const original = console.log
    const records = []
    try {
        process.env.DEBUG_CURVE_CACHE_COEFFICIENTS = '1'
        console.log = (label, value, ...rest) => {
            if (label === 'CURVE_CACHE') records.push(value)
            else original(label, value, ...rest)
        }
        operation()
        return records
    } finally {
        console.log = original
        if (old === undefined) delete process.env.DEBUG_CURVE_CACHE_COEFFICIENTS
        else process.env.DEBUG_CURVE_CACHE_COEFFICIENTS = old
    }
}

/** Checks the split parameters and shared vertices seen by active and suspended readers. */
function checkDonors(bytes, parameters, reference, events) {
    const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(document)
    const { faces } = PlanarTopology.build(document, semantic.roots[0].representation, { fixPlanarIntersections: false })
    const settings = buildMeshingSettings(faces, parameters, semantic.units.length)
    const edge = faces[0].bounds.flatMap((bound) => bound.edges).find((item) => item.curveType === 'ELLIPSE')
    const owners = settings.edgeOwnerSamplingInputs.get(edge.id)
    const domain = resolvePeriodicAnalyticEdgeDomain(edge, AnalyticGeometry.describeCurve(edge.curve), settings)
    /** Queries the final physical edge or the earlier donors visible at a face visit. */
    const read = (range = domain, before = null) => CylinderSplineCuts.resolvePeriodicCylinderOwnerCuts(edge, range, settings, before)
    const full = read()
    assert.equal(events.length, owners.length)
    for (const [index, owner] of owners.entries()) {
        assert.deepEqual(read(domain, owner.faceId).map((cut) => cut.parameter), events.slice(0, index).flat())
    }
    assert.deepEqual(full.map((cut) => cut.parameter), events.flat())
    assert.ok(full.length > 0)
    const referenceEdges = reference.faces.flatMap((face) =>
        face.wires.flatMap((wire) => wire.edges.filter((item) => item.sourceId === edge.id))
    )
    for (const cut of full) {
        const point = WorkingPoint.read(cut.position, settings.lengthUnitScale)
        assert.ok(referenceEdges.some((item) => item.vertices.some((vertex) => vertex.every((value, i) => Object.is(value, point[i])))))
    }
    const expected = full.map((cut) => ({ ...cut, position: cut.position.slice() }))
    const copied = full.computedCopiedDomain.slice()
    full[0].position.fill(Infinity)
    full[0].parameter = NaN
    full.computedCopiedDomain[1] = -Infinity
    assert.deepEqual(read().slice(), expected)
    assert.deepEqual(read().computedCopiedDomain, copied)
    assert.deepEqual(read([domain[0], expected[0].parameter]).slice(), [])
    assert.deepEqual(StepMeshingScope.withoutPrivateStepMeshingInputs(() => read().slice()), expected)
    const observed = curveDiagnostics(read)
    assert.ok(observed.length > 0)
    assert.deepEqual(observed, StepMeshingScope.withoutPrivateStepMeshingInputs(() => curveDiagnostics(read)))
}

test('periodic donors retain the reference interior roots per physical edge, working unit and face visit', async () => {
    const require = createRequire(import.meta.url)
    const events = []
    const referenceBuild = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print() {},
        /** Follows the original missing-seam decisions and their interior B-spline cuts. */
        printErr(line) {
            if (line.startsWith('MISSING_SEAM_DECISION|stage=selected|')) events.push([])
            const cut = /^TRACE_COMPOSE_SPLIT\|curveType=([^|]+)\|[^|]+\|parameter=([^|]+)\|.*\|position=1$/.exec(line)
            if (cut && geometryKind(cut[1]) === 'BSplineCurve') {
                events.at(-1).push(Number(cut[2]))
            }
        }
    })
    const stock = await require(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    for (const [first, rotated, tilt, linearUnit, scale] of [
        [false, false, 0.41, 'millimeter', 1],
        [true, false, 0.48, 'foot', 1 / 304.8],
        [false, true, 0.69, 'inch', 1 / 25.4]
    ]) {
        const options = {
            rotated,
            firstAngle: 0.31,
            secondAngle: 2.1,
            secondRailTilt: tilt,
            intersectingCylinder: { length: 3.4, meridian: 1.35, vertexAngle: 2.68, first }
        }
        const bytes = buildSeparateCircularCylinderFixture(options)
        const parameters = { linearUnit }
        events.length = 0
        const reference = referenceBuild.TraceStepTopology(bytes, { ...parameters, faceIds: [12, 130], traceSurfaceGeometry: true, traceHealing: true })
        assert.ok(reference.success)
        StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => checkDonors(bytes, parameters, reference, events)), scale)
        const expected = stock.ReadStepFile(bytes, parameters)
        assert.deepEqual(await ReadStepFile(bytes, parameters), expected)
        const cloned = {
            parallelMesh: {
                /** Receives the independently mutable mesh inputs a worker would see. */
                async runMeshJobs(jobs, run) {
                    return Promise.all(structuredClone(jobs).map(run))
                }
            }
        }
        assert.deepEqual(await ReadStepFile(bytes, parameters, cloned), expected)
    }
})
