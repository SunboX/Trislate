import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { hasComposedFreeBoundary, recordComposedSmallEdgeRemoval } from '../../../src/mesh/sampler/wires/shape-tolerances.mjs'
import { buildPeriodicBsplineCircleBandFixture } from '../helpers/periodic-bspline-circle-band-fixture.mjs'
import { buildSplitPeriodicBsplineBandFixture } from '../helpers/split-periodic-bspline-band-fixture.mjs'
import { compareSplineShell } from './generated-spline-comparison.mjs'

/**
 * Checks the two opposite incidences of every welded segment, including the seam and cap boundaries.
 * @param {import('../../../src/api/types.mjs').ImportMesh} mesh Shell tessellated in millimetres.
 * @returns {void}
 */
function assertClosedShell(mesh) {
    const positions = mesh.attributes.position.array
    const indices = mesh.index.array
    // Each face owns a separate node range. Identify coincident positions to 1e-6 mm.
    const vertices = Array.from({ length: positions.length / 3 }, (_, index) =>
        positions
            .slice(3 * index, 3 * index + 3)
            .map((value) => Math.round(value * 1e6))
            .join(',')
    )
    const uses = new Map()
    for (let index = 0; index < indices.length; index += 3) {
        const triangle = indices.slice(index, index + 3).map((id) => vertices[id])
        for (let side = 0; side < 3; side++) {
            const from = triangle[side]
            const to = triangle[(side + 1) % 3]
            const key = from < to ? `${from}:${to}` : `${to}:${from}`
            const edge = uses.get(key) ?? { forward: 0, reverse: 0 }
            if (from < to) {
                edge.forward++
            } else {
                edge.reverse++
            }
            uses.set(key, edge)
        }
    }
    assert.ok(uses.size > 0)
    for (const edge of uses.values()) {
        assert.deepEqual(edge, { forward: 1, reverse: 1 })
    }
}

/**
 * Replaces the top cap with a 45-degree frustum and a new planar cap 1 mm higher.
 * The shared circle has a separate forward occurrence on the cone and a reverse occurrence on the spline.
 * @param {Uint8Array} bytes Generated circular band with two planar caps in the standard axial frame.
 * @returns {Uint8Array} Four-face shell with the original upper rail shared between two curved supports.
 */
function extendBandWithCone(bytes) {
    const source = new TextDecoder().decode(bytes)
    const [x, y, z] = source
        .match(/#3=CARTESIAN_POINT\('',\((.*?)\)\);/)[1]
        .split(',')
        .map(Number)
    const modified = source
        .replace(
            "#25=PLANE('',#7);",
            `#25=CONICAL_SURFACE('',#7,3.1,${Math.PI / 4});
#200=CARTESIAN_POINT('',(${x},${y},${z + 1}));
#201=AXIS2_PLACEMENT_3D('',#200,#4,#5);
#202=CIRCLE('',#201,4.1);
#203=CARTESIAN_POINT('',(${x + 4.1},${y},${z + 1}));
#204=VERTEX_POINT('',#203);
#205=EDGE_CURVE('',#204,#204,#202,.T.);
#206=ORIENTED_EDGE('',*,*,#205,.F.);
#207=EDGE_LOOP('',(#206));
#208=FACE_BOUND('',#207,.T.);
#212=ORIENTED_EDGE('',*,*,#15,.T.);
#213=EDGE_LOOP('',(#212));
#209=FACE_BOUND('',#213,.T.);
#210=PLANE('',#201);
#211=ADVANCED_FACE('',(#208),#210,.F.);`
        )
        .replace('(#21),#25,.F.', '(#209,#208),#25,.T.')
        .replace('(#22,#24,#26)', '(#22,#24,#26,#211)')
    return new TextEncoder().encode(modified)
}

/**
 * Moves the lower split vertex along a circular spline to form a short child next to its seam.
 * @param {number} angle Small positive angular separation in radians.
 * @returns {Uint8Array} Shell with a shared two-segment rail on both ends.
 */
function buildShortRail(angle) {
    const bytes = buildSplitPeriodicBsplineBandFixture({ railSplits: [[1], [2]] })
    const source = new TextDecoder().decode(bytes)
    const [x, y, z] = source
        .match(/#2=CARTESIAN_POINT\('',\((.*?)\)\);/)[1]
        .split(',')
        .map(Number)
    const point = [x + 2 * Math.cos(angle), y + 2 * Math.sin(angle), z]
    const modified = source.replace(
        "#900=VERTEX_POINT('',#102);",
        `#1000=CARTESIAN_POINT('',(${point.join(',')}));\n#900=VERTEX_POINT('',#1000);`
    )
    assert.notEqual(modified, source)
    return new TextEncoder().encode(modified)
}

for (const uvSwapped of [false, true]) {
    const orientation = { uvSwapped, reverseFace: uvSwapped }
    test(`shared circular rails retain cone and spherical-cap projection branches, transposed ${uvSwapped}`, async () => {
        const band = buildPeriodicBsplineCircleBandFixture({ ...orientation, planarCaps: true })
        const cone = extendBandWithCone(band)
        const sphere = new TextEncoder().encode(
            new TextDecoder().decode(band).replace("#25=PLANE('',#7);", "#25=SPHERICAL_SURFACE('',#7,3.1);")
        )
        assert.notDeepEqual(sphere, band)
        for (const parameters of [
            null,
            { linearUnit: 'centimeter' },
            { linearUnit: 'inch' },
            { linearUnit: 'foot' },
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.6 }
        ]) {
            const shell = await compareSplineShell(cone, parameters, 4, true)
            await compareSplineShell(sphere, parameters, 3, true)
            if (parameters === null) {
                assertClosedShell(shell)
            }
        }
    })

    test(`shifted periodic seams share spline parameters with planar caps, transposed ${uvSwapped}`, async () => {
        for (const bytes of [
            buildPeriodicBsplineCircleBandFixture({
                ...orientation,
                planarCaps: true,
                permutation: [2, 0, 1],
                splineRails: true,
                railQuarterTurns: [1, 3]
            }),
            buildSplitPeriodicBsplineBandFixture({
                ...orientation,
                storedPcurves: true,
                railSplits: [
                    [1, 2],
                    [2, 3]
                ],
                quarterTurns: [1, 3]
            }),
            buildSplitPeriodicBsplineBandFixture({
                ...orientation,
                storedPcurves: true,
                railSplits: [[1], [2]],
                parameterOffset: -0.5,
                lineShift: 0.25
            })
        ]) {
            assertClosedShell(await compareSplineShell(bytes, null, 3, true))
            for (const linearUnit of ['centimeter', 'inch', 'foot']) {
                await compareSplineShell(bytes, { linearUnit }, 3, true)
            }
        }
    })
}

test('split spline rails retain shell incidence across working units and mesh runners', async () => {
    for (const angle of [1e-3, 1e-4]) {
        const bytes = buildShortRail(angle)
        assertClosedShell(await compareSplineShell(bytes, null, 3))
        for (const linearUnit of ['foot', 'meter']) {
            await compareSplineShell(bytes, { linearUnit }, 3, true)
        }
    }
})

test('removing a short child on one face exposes the remaining owner of the same interval', async () => {
    const bytes = buildShortRail(1e-4)
    for (const linearUnit of ['foot', 'meter']) {
        let checked = false
        const result = await ReadStepFile(
            bytes,
            { linearUnit },
            {
                parallelMesh: {
                    /**
                     * Uses the actual owner graph in an independent scope to exercise face-local removal.
                     * The original job and its sampling inputs remain intact for the public import.
                     * @param {import('../../../src/mesh/jobs/types.mjs').MeshJob[]} jobs Generated shell occurrences.
                     * @param {import('../../../src/mesh/jobs/types.mjs').RunMeshJob} run Unmodified mesh sampler.
                     * @returns {Promise<object[]>} Completed jobs.
                     */
                    async runMeshJobs(jobs, run) {
                        const [{ faces, options }] = jobs
                        const owners = new Map(options.meshingSettings.edgeOwnerSamplingInputs)
                        const settings = { edgeOwnerSamplingInputs: owners }
                        const [edgeId, pair] = [...owners.entries()].find(([, entries]) => {
                            const [first, last] = entries[0].edge.transferredParameterRange
                            return last - first < 0.001
                        })
                        assert.equal(pair.length, 2)
                        const [a, b] = pair.map((owner) => owner.faceId)
                        assert.notEqual(a, b)
                        const [first, last] = pair[0].edge.transferredParameterRange
                        const middle = (first + last) / 2
                        assert.equal(hasComposedFreeBoundary(faces, settings), false)
                        recordComposedSmallEdgeRemoval(settings, a, edgeId, [first, middle])
                        assert.equal(hasComposedFreeBoundary(faces, settings), true)
                        assert.equal(
                            hasComposedFreeBoundary(
                                faces.filter((face) => face.id !== b),
                                settings
                            ),
                            false
                        )
                        // Removing the other half on the second face leaves two distinct free intervals.
                        recordComposedSmallEdgeRemoval(settings, b, edgeId, [middle, last])
                        assert.equal(hasComposedFreeBoundary(faces, settings), true)
                        recordComposedSmallEdgeRemoval(settings, b, edgeId, [first, middle])
                        recordComposedSmallEdgeRemoval(settings, a, edgeId, [middle, last])
                        assert.equal(hasComposedFreeBoundary(faces, settings), false)
                        assert.equal(hasComposedFreeBoundary(faces, options.meshingSettings), false)
                        checked = true
                        return Promise.all(jobs.map((job) => run(job)))
                    }
                }
            }
        )
        assert.equal(result.success, true)
        assert.equal(checked, true)
    }
})
