import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceFactory = require(REFERENCE_MODULE)
let referencePromise

/**
 * Builds independently owned tetrahedron solids or planar shells under one named product.
 * @param {number} count Number of topological bodies.
 * @param {'solid'|'shell'|'surface'} kind Topological body type.
 * @returns {Uint8Array} Code-owned STEP input.
 */
function createBodyFixture(count, kind) {
    const records = []
    /** Appends one STEP record and returns its reference. */
    function entity(body) {
        const reference = `#${records.length + 1}`
        records.push(`${reference}=${body};`)
        return reference
    }
    const app = entity("APPLICATION_CONTEXT('mechanical design')")
    const productContext = entity(`PRODUCT_CONTEXT('',${app},'mechanical')`)
    const product = entity(`PRODUCT('body-group','body-group','',(${productContext}))`)
    const formation = entity(`PRODUCT_DEFINITION_FORMATION('','',${product})`)
    const definitionContext = entity(`PRODUCT_DEFINITION_CONTEXT('',${app},'design')`)
    const definition = entity(`PRODUCT_DEFINITION('','',${formation},${definitionContext})`)
    const productShape = entity(`PRODUCT_DEFINITION_SHAPE('','',${definition})`)
    const length = entity('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))')
    const angle = entity('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))')
    const solidAngle = entity('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())')
    const context = entity(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)
        GLOBAL_UNIT_ASSIGNED_CONTEXT((${length},${angle},${solidAngle}))REPRESENTATION_CONTEXT('',''))`)
    const bodies = Array.from({ length: count }, (_, bodyIndex) => {
        const coordinates = [[0, 0, 0], [2, 0, 0], [0, 2, 0], [0, 0, 2]].map((point) => [point[0] + bodyIndex * 4, point[1], point[2]])
        const points = coordinates.map((point) => entity(`CARTESIAN_POINT('',(${point.join(',')}))`))
        if (kind === 'surface') {
            return entity(`B_SPLINE_SURFACE_WITH_KNOTS('patch',1,1,(( ${points[0]},${points[1]} ),( ${points[2]},${points[3]} )),
                .UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.)`)
        }
        const faceIndices = kind === 'solid' ? [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]] : [[0, 2, 1]]
        const faces = faceIndices.map((indices) => {
            const [a, b, c] = indices.map((index) => coordinates[index])
            const u = b.map((value, axis) => value - a[axis])
            const v = c.map((value, axis) => value - a[axis])
            const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
            const z = entity(`DIRECTION('',(${normal.join(',')}))`)
            const x = entity(`DIRECTION('',(${u.join(',')}))`)
            const placement = entity(`AXIS2_PLACEMENT_3D('',${points[indices[0]]},${z},${x})`)
            const plane = entity(`PLANE('',${placement})`)
            const loop = entity(`POLY_LOOP('',(${indices.map((index) => points[index]).join(',')}))`)
            const bound = entity(`FACE_OUTER_BOUND('',${loop},.T.)`)
            return entity(`FACE_SURFACE('',(${bound}),${plane},.T.)`)
        })
        const shell = entity(`${kind === 'solid' ? 'CLOSED_SHELL' : 'OPEN_SHELL'}('body-${bodyIndex}',(${faces.join(',')}))`)
        return kind === 'solid' ? entity(`FACETED_BREP('body-${bodyIndex}',${shell})`) : shell
    })
    const containerType = kind === 'surface' ? 'GEOMETRIC_SET' : 'SHELL_BASED_SURFACE_MODEL'
    const items = kind === 'solid' ? bodies : [entity(`${containerType}('surface group',(${bodies.join(',')}))`)]
    let representationType = 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION'
    if (kind === 'solid') {
        representationType = 'FACETED_BREP_SHAPE_REPRESENTATION'
    } else if (kind === 'surface') {
        representationType = 'GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION'
    }
    const representation = entity(`${representationType}('representation group',(${items.join(',')}),${context})`)
    entity(`SHAPE_DEFINITION_REPRESENTATION(${productShape},${representation})`)
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
${records.join('\n')}
ENDSEC;
END-ISO-10303-21;`)
}

for (const kind of ['solid', 'shell']) {
    for (const count of [1, 2, 3]) {
        test(`assembly mesh names follow the owning shape label for ${count} ${kind} bodies`, async () => {
            const bytes = createBodyFixture(count, kind)
            referencePromise ??= referenceFactory()
            const expected = (await referencePromise).ReadStepFile(bytes, null)
            const actual = await ReadStepFile(bytes, null)
            assert.equal(expected.success, true)
            assert.equal(actual.success, true)
            assert.equal(expected.meshes.length, count)
            assert.deepEqual(actual.root, expected.root)
            assert.deepEqual(actual.meshes.map((mesh) => mesh.name), expected.meshes.map((mesh) => mesh.name))
        })
    }
}

test('unlabeled compound bodies preserve reference names through cloned mesh jobs', async () => {
    const bytes = createBodyFixture(2, 'solid')
    referencePromise ??= referenceFactory()
    const expected = (await referencePromise).ReadStepFile(bytes, null)
    const actual = await ReadStepFile(bytes, null, {
        parallelMesh: {
            runMeshJobs: async (jobs, runJob) =>
                await Promise.all(jobs.toReversed().map(async (job) => structuredClone(await runJob(structuredClone(job)))))
        }
    })
    assert.equal(expected.success, true)
    assert.equal(actual.success, true)
    assert.deepEqual(actual.root, expected.root)
    assert.deepEqual(actual.meshes.map((mesh) => mesh.name), expected.meshes.map((mesh) => mesh.name))
})

for (const count of [1, 2]) {
    test(`reference standalone mesh names stay empty for a geometric set with ${count} surfaces`, async () => {
        const bytes = createBodyFixture(count, 'surface')
        referencePromise ??= referenceFactory()
        const expected = (await referencePromise).ReadStepFile(bytes, null)
        const actual = await ReadStepFile(bytes, null)
        assert.equal(expected.success, true)
        assert.equal(actual.success, true)
        assert.equal(expected.meshes.length, 1)
        assert.deepEqual(actual.root, expected.root)
        assert.deepEqual(actual.meshes.map((mesh) => mesh.name), expected.meshes.map((mesh) => mesh.name))
    })
}
