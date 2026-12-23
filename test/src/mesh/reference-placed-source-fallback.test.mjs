import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AuxiliaryRepresentationBounds } from '../../../src/mesh/bounds/placed-topology.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { OccurrenceMeshingSettings } from '../../../src/mesh/settings/occurrence-settings.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { buildRepeatedStepInstanceFixture } from '../helpers/repeated-step-instance-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const shipping = require(REFERENCE_MODULE)({ print() {}, printErr() {} })
const diagnostic = require(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })
const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** Builds a repeated part whose auxiliary ellipse also contributes to the transferred free shape's extent. */
function placedFixture(options) {
    const surface = createPlanarWireFixture([[-2.4, 0.3, 0], [1.7, 0.3, 0], [1.7, 1.91, 0], [-2.4, 1.91, 0]], [[0, 1, 2, 3]], options ?? {
        auxiliaryCurves: [
            { type: 'ellipse', origin: [-3.1, 1.71, 0.41], majorRadius: 4.3, minorRadius: 2.21, normal: [0.3, -0.8, 1], xAxis: [1, 0.2, 0.3] }
        ]
    })
    return buildRepeatedStepInstanceFixture(surface.bytes, [
        { origin: [-7.3, 1.1, 2], zAxis: [0, 0, 1], xAxis: [0.8, 0.6, 0] },
        { origin: [3.8, -2.5, 1.3], zAxis: [0, 1, 0], xAxis: [1, 0, 0] }
    ])
}

/** Adds an independent root with a valid nonrigid occurrence outside the working bounds adaptor's domain. */
function appendScaledFreeShape(bytes) {
    const first = decoder.decode(bytes)
    const lastId = Math.max(...Array.from(first.matchAll(/#(\d+)=/g), (match) => Number(match[1])))
    const [, origin, zAxis, xAxis] = first.match(/AXIS2_PLACEMENT_3D\('',(#\d+),(#\d+),(#\d+)\)/)
    const operator = "CARTESIAN_TRANSFORMATION_OPERATOR_3D('','',''," + [xAxis, '$', origin, '1.7', zAxis].join(',') + ')'
    // The same four sides can bound a bilinear B-spline support. Its placed surface adaptor
    // is distinct from the plane's placed edge adaptors and exercises the source fallback.
    const corners = Array.from(first.matchAll(/=VERTEX_POINT\('',(#\d+)\)/g), (match) => match[1])
    const grid = '((' + corners[0] + ',' + corners[3] + '),(' + corners[1] + ',' + corners[2] + '))'
    const spline = "B_SPLINE_SURFACE_WITH_KNOTS('',1,1," + grid + ",.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.)"
    const later = first.split(/\bDATA;\s*/)[1].split(/\bENDSEC;/)[0]
        .replace(/=PLANE\([^;]+;/, '=' + spline + ';')
        .replace(/ITEM_DEFINED_TRANSFORMATION\([^;]+/, operator)
        .replace(/#(\d+)/g, (_, id) => '#' + (lastId + Number(id)))
    return encoder.encode(first.replace('ENDSEC;\nEND-ISO', later + '\nENDSEC;\nEND-ISO'))
}

/** Collects the same free-shape roots twice, with direct source diagnostics and with the importer's deferred fallback. */
function prepareScopes(bytes, scale) {
    const linked = StepEntityLinker.link(parseStep(decoder.decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(linked)
    const topology = new Map()
    for (const node of semantic.nodes.values()) {
        if (node.representation) topology.set(node.id, PlanarTopology.build(linked, node.representation, { lengthUnitScale: scale }))
    }
    const links = AuxiliaryRepresentationBounds.indexRepresentationLinks(linked)
    const options = { workingLengthScale: scale, pcurveBoundingFaces: [...topology.values()].flatMap((t) => t.faces) }
    const direct = OccurrenceMeshingSettings.collectRootMeshingScopes(semantic.roots, topology, links, options)
    const deferredOptions = { ...options, deferPlacedSourceBounds: true }
    const deferred = OccurrenceMeshingSettings.collectRootMeshingScopes(semantic.roots, topology, links, deferredOptions)
    return { topology, options, deferredOptions, direct, deferred }
}

for (const [linearUnit, scale] of [['millimeter', 1], ['inch', 1 / 25.4]]) {
    test('complete placed free shapes retain their source bounds and reference working gap in ' + linearUnit, async () => {
        const bytes = placedFixture()
        const { topology, options, deferredOptions, direct, deferred } = prepareScopes(bytes, scale)
        assert.equal(deferred.length, 1)
        const root = deferred[0]
        let sourceReads = 0
        const observed = {
            storedWorkingBox: root.storedWorkingBox,
            gap: root.gap,
            /** Counts actual requests for the diagnostic source extent. */
            get box() {
                sourceReads++
                return root.box
            }
        }
        const doc = OccurrenceMeshingSettings.buildDocumentMeshingScope(topology, [observed], deferredOptions)
        assert.equal(OccurrenceMeshingSettings.meshingScopeFallbackBox(root), null)
        assert.equal(OccurrenceMeshingSettings.meshingScopeFallbackBox(doc), null)
        assert.equal(sourceReads, 0)
        const eager = OccurrenceMeshingSettings.buildDocumentMeshingScope(topology, direct, options)
        const sourceBox = doc.box
        assert.deepEqual(sourceBox, eager.box)
        assert.strictEqual(doc.box, sourceBox)
        assert.equal(sourceReads, 1)
        assert.deepEqual(root.box, direct[0].box)
        assert.deepEqual(root.storedWorkingBox, direct[0].storedWorkingBox)
        assert.equal(doc.gap, eager.gap)
        const parameters = { linearUnit }
        const traced = (await diagnostic).ReadStepFileWithTrace(bytes, parameters, {
            traceFullShape: true,
            traceOnly: true,
            recordOriginalMeshingPass: true
        }).trace.meshingSettings
        const jobs = []
        const actual = await ReadStepFile(bytes, parameters, {
            parallelMesh: {
                /** Captures the budget from the same jobs that produce the public result. */
                async runMeshJobs(batch, run) {
                    jobs.push(...batch.map((job) => job.options.meshingSettings))
                    return Promise.all(batch.map(run))
                }
            }
        })
        assert.ok(jobs.length > 0)
        for (const job of jobs) {
            assert.equal(job.workingLinearDeflection, traced.linearDeflection)
            assert.equal(job.occurrenceBoundingBoxGap, traced.boundingBoxGap / scale)
        }
        for (const side of ['min', 'max']) {
            const sign = side === 'min' ? -1 : 1
            const expanded = root.storedWorkingBox[side].map((value) => value + sign * traced.boundingBoxGap)
            assert.deepEqual(expanded, side === 'min' ? traced.boundingBoxMin : traced.boundingBoxMax)
        }
        assert.deepEqual(actual, (await shipping).ReadStepFile(bytes, parameters))
    })
}

test('a later unsupported free shape includes both roots in the document source fallback', async () => {
    const bytes = appendScaledFreeShape(placedFixture())
    const { topology, options, deferredOptions, direct, deferred } = prepareScopes(bytes, 1)
    assert.deepEqual(deferred.map((root) => Boolean(root.storedWorkingBox)), [true, false])
    const expected = OccurrenceMeshingSettings.buildDocumentMeshingScope(topology, direct, options)
    const actual = OccurrenceMeshingSettings.buildDocumentMeshingScope(topology, deferred, deferredOptions)
    assert.equal(actual.storedWorkingBox, null)
    assert.deepEqual(OccurrenceMeshingSettings.meshingScopeFallbackBox(actual), expected.box)
    assert.deepEqual(deferred.map((root) => root.box), direct.map((root) => root.box))
    assert.equal(actual.gap, expected.gap)
    assert.deepEqual(await ReadStepFile(bytes, null), (await shipping).ReadStepFile(bytes, null))
})

/** Applies a signed, rotated 3D transformation to the last of the repeated occurrences. */
function scaleLastOccurrence(bytes, factor) {
    const source = decoder.decode(bytes)
    let id = Math.max(...Array.from(source.matchAll(/#(\d+)=/g), (match) => Number(match[1])))
    const items = []
    /** Appends an operator coordinate or direction and returns its STEP reference. */
    const add = (value) => {
        const ref = '#' + ++id
        items.push(ref + '=' + value + ';')
        return ref
    }
    const x = add("DIRECTION('',(1.,0.3,-0.2))")
    const y = add("DIRECTION('',(-0.7,1.,0.3))")
    const z = add("DIRECTION('',(0.13,-0.27,1.))")
    const origin = add("CARTESIAN_POINT('',(1.2,-2.,0.7))")
    const operator = "CARTESIAN_TRANSFORMATION_OPERATOR_3D('','',''," + [x, y, origin, factor, z].join(',') + ')'
    const last = source.lastIndexOf('ITEM_DEFINED_TRANSFORMATION(')
    return encoder.encode(source.slice(0, last) + source.slice(last).replace(/ITEM_DEFINED_TRANSFORMATION\([^;]+/, operator)
        .replace('ENDSEC;\nEND-ISO', items.join('\n') + '\nENDSEC;\nEND-ISO'))
}

const trimmedLine = { type: 'line', origin: [2.47, -3.13, 1.98], direction: [0.3, 0.7, -0.2], magnitude: 2.3, domain: [-0.37, 1.13] }
for (const [factor, linearUnit, unitScale, options] of [
    [1.7, 'centimeter', 0.1, undefined],
    [0.37, 'inch', 1 / 25.4, { auxiliaryCurves: [trimmedLine] }],
    [-1.3, 'centimeter', 0.1, { auxiliaryCurves: [trimmedLine] }],
    [1.7, 'inch', 1 / 25.4, { edgeCurves: [{ type: 'bspline', poles: [[-2.4, 0.3, 0], [-0.63, -1.71, 0], [1.7, 0.3, 0]] }] }]
]) {
    test('a placed plane retains reference edge-adaptor extrema at scale ' + factor + ' in ' + linearUnit, async () => {
        const bytes = scaleLastOccurrence(placedFixture(options), factor)
        const parameters = { linearUnit }
        const traced = (await diagnostic).ReadStepFileWithTrace(bytes, parameters, {
            traceFullShape: true,
            traceOnly: true,
            recordOriginalMeshingPass: true
        }).trace.meshingSettings
        const [root] = prepareScopes(bytes, unitScale).deferred
        assert.ok(root.storedWorkingBox)
        assert.deepEqual(root.storedWorkingBox.min.map((v) => v - traced.boundingBoxGap), traced.boundingBoxMin)
        assert.deepEqual(root.storedWorkingBox.max.map((v) => v + traced.boundingBoxGap), traced.boundingBoxMax)
        const budgets = []
        const actual = await ReadStepFile(bytes, parameters, {
            parallelMesh: {
                /** Executes all ordinary mesh jobs and captures their actual working-unit deflection. */
                async runMeshJobs(jobs, run) {
                    budgets.push(...jobs.map((job) => job.options.meshingSettings.workingLinearDeflection))
                    return Promise.all(jobs.map(run))
                }
            }
        })
        assert.ok(budgets.length)
        for (const value of budgets) assert.equal(value, traced.linearDeflection)
        assert.deepEqual(actual, (await shipping).ReadStepFile(bytes, parameters))
    })
}
