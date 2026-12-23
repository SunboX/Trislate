import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceBuild = require(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
const diagnostic = require(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {},
    printErr() {}
})

/** Adds a second planar polygon that uses the same STEP Cartesian point identities along one side. */
function sharedPolygonFixture(sameTraversal, forwardFace, secondFirst) {
    const points = [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0], [0, -2, 0], [4, -2, 0]]
    const { bytes, faceId } = createPlanarWireFixture(points, [[0, 1, 2, 3]], { faceted: true })
    const source = new TextDecoder().decode(bytes)
    const vertices = [...source.matchAll(/VERTEX_POINT\('',(#\d+)\)/g)].map((match) => match[1])
    const plane = source.match(/FACE_SURFACE\('',\(#[0-9]+\),(#[0-9]+),/)[1]
    const first = 1 + Math.max(...[...source.matchAll(/^#(\d+)=/gm)].map((match) => Number(match[1])))
    const secondId = first + 2
    const polygon = (sameTraversal ? [0, 1, 5, 4] : [1, 0, 4, 5]).map((index) => vertices[index]).join(',')
    const other = `#${first}=POLY_LOOP('',(${polygon}));\n#${first + 1}=FACE_BOUND('',#${first},.T.);\n` +
        `#${secondId}=FACE_SURFACE('',(#${first + 1}),${plane},.${forwardFace ? 'T' : 'F'}.);\n`
    const faceIds = secondFirst ? [secondId, faceId] : [faceId, secondId]
    const shell = `OPEN_SHELL('',(${faceIds.map((id) => `#${id}`).join(',')}))`
    const document = source.replace(/OPEN_SHELL\('',\(#\d+\)\)/, shell).replace('ENDSEC;\nEND-ISO', `${other}ENDSEC;\nEND-ISO`)
    return { bytes: new TextEncoder().encode(document), faceIds }
}

for (const traversal of [false, true]) {
    for (const sense of [false, true]) {
        for (const secondFirst of [false, true]) {
            test(`shared faceted shell (same traversal=${traversal}, forward face=${sense}, second first=${secondFirst})`, async () => {
                const { bytes, faceIds } = sharedPolygonFixture(traversal, sense, secondFirst)
                const reference = await referenceBuild
                const topology = (await diagnostic).TraceStepTopology(bytes, { faceIds })
                const computedFaces = topology.faces
                assert.equal(computedFaces.length, 2)
                const referenceShared = computedFaces.map((face) =>
                    face.wires[0].edges.find((edge) => edge.vertices.every((point) => point[1] === 0))
                )
                assert.ok(referenceShared.every(Boolean))
                const groups = []
                const parallelMesh = {
                    runMeshJobs(jobs, run) {
                        const batch = structuredClone(jobs)
                        groups.push(...batch.flatMap((job) => job.faces))
                        return Promise.all(batch.map(run))
                    }
                }
                const expected = reference.ReadStepFile(bytes, null)
                assert.deepEqual(await ReadStepFile(bytes, null, { parallelMesh }), expected)
                assert.equal(groups.length, 2)
                const shared = groups.map((face) => face.bounds[0].edges.find((edge) => edge.start[1] === 0 && edge.end[1] === 0))
                assert.equal(shared[0].id, shared[1].id)
                for (const [index, edge] of shared.entries()) {
                    assert.equal(edge.healedEdgeTolerance, referenceShared[index].tolerance)
                    assert.deepEqual(edge.vertexTolerances, referenceShared[index].vertexTolerances)
                }
                const inch = {
                    linearUnit: 'inch',
                    linearDeflectionType: 'absolute_value',
                    linearDeflection: 0.003,
                    angularDeflection: 0.62
                }
                assert.deepEqual(await ReadStepFile(bytes, inch), reference.ReadStepFile(bytes, inch))
            })
        }
    }
}
