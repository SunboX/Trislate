import { createRequire } from 'node:module'
import test from 'node:test'
import assert from 'node:assert/strict'
import { encodePhysicalExtrusionBounds } from '../helpers/physical-extrusion-bounds.mjs'
import { assertReferenceMesh } from '../helpers/reference-mesh-geometry.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildFiniteExtrusionFixture } from '../helpers/finite-extrusion-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Returns an axis-aligned extent of an imported mesh. */
function axisExtent(mesh, axis) {
    const values = mesh.attributes.position.array.filter((_, index) => index % 3 === axis)
    return Math.max(...values) - Math.min(...values)
}

let referencePromise
for (const inches of [false, true]) {
    test(`trimmed geometric-set extrusions retain their physical sweep in ${inches ? 'inches' : 'millimeters'}`, async () => {
        referencePromise ??= createRequire(import.meta.url)(REFERENCE_MODULE)()
        const referenceBuild = await referencePromise
        const params = { linearUnit: 'millimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.05, angularDeflection: 0.5 }
        const bytes = buildFiniteExtrusionFixture(inches)
        const expected = referenceBuild.ReadStepFile(encodePhysicalExtrusionBounds(bytes, params), params)
        const actual = await ReadStepFile(bytes, params)
        assert.equal(expected.success, true)
        assert.equal(actual.success, true)
        assert.equal(expected.meshes.length, 1)
        assert.equal(actual.meshes.length, 1)
        const referenceMesh = expected.meshes[0]
        const sourceMesh = actual.meshes[0]
        assert.ok(Math.abs(axisExtent(referenceMesh, 0) - (inches ? 25.4 : 1)) < 1e-5, 'Reference basis follows the source length unit')
        assert.ok(Math.abs(axisExtent(referenceMesh, 2) - 0.6 * (inches ? 25.4 : 1)) < 1e-6, 'The swept extent follows the source vector in millimeters')
        for (const axis of [0, 1, 2]) {
            assert.ok(Math.abs(axisExtent(sourceMesh, axis) - axisExtent(referenceMesh, axis)) < 1e-5, `Reference extent on axis ${axis}`)
        }
        assert.equal(sourceMesh.attributes.position.array.length, referenceMesh.attributes.position.array.length, 'Reference vertex count')
        assert.equal(sourceMesh.index.array.length, referenceMesh.index.array.length, 'Reference triangle count')
        assertReferenceMesh(sourceMesh, referenceMesh)
    })
}

for (const basis of ['line', 'circle', 'ellipse']) {
    test(`natural standalone extrusion edges use the reference ${basis} adaptor`, async () => {
        referencePromise ??= createRequire(import.meta.url)(REFERENCE_MODULE)()
        const referenceBuild = await referencePromise
        const params = { linearDeflectionType: 'absolute_value', linearDeflection: 0.05, angularDeflection: 0.5 }
        const bytes = buildFiniteExtrusionFixture(false, basis)
        const expected = referenceBuild.ReadStepFile(bytes, params)
        const actual = await ReadStepFile(bytes, params)
        assert.equal(expected.success, true)
        assert.equal(actual.success, true)
        assert.equal(actual.meshes.length, expected.meshes.length)
        const referenceMesh = expected.meshes[0]
        const sourceMesh = actual.meshes[0]
        assert.equal(sourceMesh.attributes.position.array.length, referenceMesh.attributes.position.array.length, 'Reference vertex count')
        assert.equal(sourceMesh.index.array.length, referenceMesh.index.array.length, 'Reference triangle count')
        assertReferenceMesh(sourceMesh, referenceMesh)
        for (const axis of [0, 1, 2]) {
            assert.ok(Math.abs(axisExtent(sourceMesh, axis) - axisExtent(referenceMesh, axis)) < 1e-5, `Reference extent on axis ${axis}`)
        }
    })
}

for (const outputUnit of [undefined, 'inch', 'centimeter']) {
    test(`finite extrusion matches reference absolute deflection and ${outputUnit ?? 'default'} output units`, async () => {
        referencePromise ??= createRequire(import.meta.url)(REFERENCE_MODULE)()
        const referenceBuild = await referencePromise
        const params = {
            linearDeflectionType: 'absolute_value',
            linearDeflection: 0.05,
            angularDeflection: 0.5,
            ...(outputUnit ? { linearUnit: outputUnit } : {})
        }
        const bytes = buildFiniteExtrusionFixture(true)
        const expected = referenceBuild.ReadStepFile(encodePhysicalExtrusionBounds(bytes, params), params)
        const actual = await ReadStepFile(bytes, params)
        assert.equal(expected.success, true)
        assert.equal(actual.success, true)
        assert.equal(actual.meshes.length, expected.meshes.length)
        assertReferenceMesh(actual.meshes[0], expected.meshes[0])
    })
}

for (const basis of ['bspline', 'line', 'circle', 'ellipse']) {
    for (const inches of [false, true]) {
        for (const linearUnit of ['millimeter', 'inch', 'foot']) {
            test(`natural extrusion bounds drive the reference relative budget ${JSON.stringify({ basis, inches, linearUnit })}`, async () => {
                referencePromise ??= createRequire(import.meta.url)(REFERENCE_MODULE)()
                const bytes = buildFiniteExtrusionFixture(inches, basis)
                const parameters = { linearUnit }
                const expected = (await referencePromise).ReadStepFile(encodePhysicalExtrusionBounds(bytes, parameters), parameters)
                const actual = await ReadStepFile(bytes, parameters)
                const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
            })
        }
    }
}

test('cloned extrusion jobs preserve the physical profile and sweep parameters', async () => {
    referencePromise ??= createRequire(import.meta.url)(REFERENCE_MODULE)()
    const referenceBuild = await referencePromise
    const source = new TextDecoder().decode(buildFiniteExtrusionFixture(true, 'line'))
    const bytes = new TextEncoder().encode(source.replace("#14=VECTOR('',#15,1.)", "#14=VECTOR('',#15,1.73)")
        .replace("#21=VECTOR('',#22,1.)", "#21=VECTOR('',#22,0.62)"))
    const params = { linearUnit: 'centimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.0073, angularDeflection: 0.67 }
    let calls = 0
    const imported = await ReadStepFile(bytes, params, {
        parallelMesh: {
            /** Exercises both directions of the external mesh-job transport. */
            async runMeshJobs(jobs, run) {
                calls += jobs.length
                return Promise.all(jobs.map(async (job) => structuredClone(await run(structuredClone(job)))))
            }
        }
    })
    assert.ok(calls > 0)
    const reference = referenceBuild.ReadStepFile(encodePhysicalExtrusionBounds(bytes, params), params)
    assert.deepEqual(imported, reference)
})
