import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'

/** Adds a closed tetrahedral shell alongside an open triangle in one surface model. */
function mixedShellFixture() {
    const triangle = createPlanarWireFixture([[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 1, 2]], { faceted: true })
    const source = new TextDecoder().decode(triangle.bytes)
    let id = Math.max(...Array.from(source.matchAll(/^#(\d+)=/gm), (entry) => Number(entry[1])))
    const extra = []
    /** Appends an entity and returns a reference to it. */
    function entity(body) {
        extra.push(`#${++id}=${body};`)
        return `#${id}`
    }
    const corners = [[10, 0, 0], [11, 0, 0], [10, 1, 0], [10, 0, 1]]
    const points = corners.map((p) => entity(`CARTESIAN_POINT('',(${p.join(',')}))`))
    /** Defines an outward-facing facet with the same Cartesian points along common edges. */
    function face(indices, normal, direction) {
        const loop = entity(`POLY_LOOP('',(${indices.map((index) => points[index]).join(',')}))`)
        const bound = entity(`FACE_OUTER_BOUND('',${loop},.T.)`)
        const z = entity(`DIRECTION('',(${normal.join(',')}))`)
        const x = entity(`DIRECTION('',(${direction.join(',')}))`)
        const axis = entity(`AXIS2_PLACEMENT_3D('',${points[indices[0]]},${z},${x})`)
        const plane = entity(`PLANE('',${axis})`)
        return entity(`FACE_SURFACE('',(${bound}),${plane},.T.)`)
    }
    const faces = [
        face([0, 2, 1], [0, 0, -1], [1, 0, 0]),
        face([0, 1, 3], [0, -1, 0], [1, 0, 0]),
        face([0, 3, 2], [-1, 0, 0], [0, 1, 0]),
        face([1, 2, 3], [1, 1, 1], [-1, 1, 0])
    ]
    const closed = entity(`CLOSED_SHELL('OPEN_SHELL',(${faces.join(',')}))`)
    return source.replace(/SHELL_BASED_SURFACE_MODEL\('',\((#\d+)\)\)/, `SHELL_BASED_SURFACE_MODEL('',($1,${closed}))`)
        .replace('ENDSEC;\nEND-ISO', `${extra.join('\n')}\nENDSEC;\nEND-ISO`)
}

test('the optional shell flag follows the STEP owner across serial and cloned worker reads', async () => {
    const source = mixedShellFixture()
    const plain = await ReadStepFile(source)
    assert.equal(plain.success, true)
    assert.equal(plain.meshes.length, 2)
    assert.equal(plain.meshes.some((mesh) => 'openShell' in mesh), false)
    assert.deepEqual(await ReadStepFile(source, null, { includeOpenShellFlags: false }), plain)
    const normalsOnly = await ReadStepFile(source, null, { includeSurfaceNormals: true })
    assert.equal(normalsOnly.meshes.some((mesh) => 'openShell' in mesh), false)
    const flagged = await ReadStepFile(source, null, { includeOpenShellFlags: true })
    const expected = structuredClone(plain)
    const sheet = expected.meshes.find((mesh) => mesh.attributes.position.array[0] < 5)
    sheet.openShell = true
    assert.deepEqual(flagged, expected)
    let jobsRun = 0
    const workerResult = await ReadStepFile(source, null, {
        includeOpenShellFlags: true,
        parallelMesh: {
            /** Simulates posting mesh jobs and returning each worker's independent result. */
            async runMeshJobs(jobs, runJob) {
                jobsRun += jobs.length
                return Promise.all(jobs.map(async (job) => structuredClone(await runJob(structuredClone(job)))))
            }
        }
    })
    assert.ok(jobsRun > 0)
    assert.deepEqual(workerResult, expected)
})
