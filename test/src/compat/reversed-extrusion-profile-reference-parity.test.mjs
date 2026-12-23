import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildFiniteExtrusionFixture } from '../helpers/finite-extrusion-fixture.mjs'
import { encodePhysicalExtrusionBounds } from '../helpers/physical-extrusion-bounds.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const stock = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/** Builds an asymmetric open or periodic spline, or a STEP analytic basis, with reversed rectangular trim parameters. */
function reversedExtrusion(profile) {
    const spline = profile === 'nonuniform' || profile === 'periodic'
    const basis = spline || profile === 'parabola' || profile === 'hyperbola' ? 'bspline' : profile
    let text = new TextDecoder().decode(buildFiniteExtrusionFixture(true, basis))
    let limits = '0.,1.'
    if (spline) {
        const nonuniform = "B_SPLINE_CURVE_WITH_KNOTS('',3,(#100,#101,#102,#103,#104,#105),.UNSPECIFIED.,.F.,.F.,(4,1,1,4),(-0.7,0.18,1.23,4.9),.UNSPECIFIED.)"
        const periodic = "B_SPLINE_CURVE_WITH_KNOTS('',2,(#100,#101,#102,#103),.UNSPECIFIED.,.T.,.F.,(1,1,1,1,1),(0.,0.7,1.4,2.83,4.),.UNSPECIFIED.)"
        text = text.replace(/#13=B_SPLINE_CURVE_WITH_KNOTS[^;]+;/, `#13=${profile === 'periodic' ? periodic : nonuniform};`)
        text = text.replace('#100=CARTESIAN_POINT', "#104=CARTESIAN_POINT('',(1.3,0.31,0.));\n#105=CARTESIAN_POINT('',(1.67,0.11,0.));\n#100=CARTESIAN_POINT")
        limits = profile === 'periodic' ? '0.4,2.1' : '-0.2,3.9'
    } else if (profile === 'parabola' || profile === 'hyperbola') {
        const curve = profile === 'parabola' ? "PARABOLA('',#20,0.5)" : "HYPERBOLA('',#20,1.,0.6)"
        text = text.replace(/#13=B_SPLINE_CURVE_WITH_KNOTS[^;]+;/, `#13=${curve};`)
        limits = '-0.6,0.35'
    }
    return new TextEncoder().encode(text.replace('0.,1.,0.,0.6,.T.,.T.', `${limits},-0.23,0.84,.F.,.F.`))
}

/** Measures vertical boundary spans independently of the curved profile's own height. */
function hasAxialSpan(result, height) {
    const points = result.meshes[0].attributes.position.array
    const extents = new Map()
    for (let index = 0; index < points.length; index += 3) {
        const column = JSON.stringify([points[index], points[index + 1]])
        const z = points[index + 2]
        const previous = extents.get(column)
        extents.set(column, previous ? [Math.min(previous[0], z), Math.max(previous[1], z)] : [z, z])
    }
    return [...extents.values()].some(([bottom, top]) => Math.abs(top - bottom - height) < 1e-12)
}

for (const profile of ['line', 'parabola', 'hyperbola', 'nonuniform', 'periodic', 'rational-bspline']) {
    test(`rectangular extrusion reverses the ${profile} U basis and retains the authored sweep`, async () => {
        const bytes = reversedExtrusion(profile)
        const referenceBuild = await stock
        const parameters = { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.014, angularDeflection: 0.7 }
        // The file uses inches and a unit extrusion vector, so the reader consumes these exact physical parameters.
        const original = referenceBuild.ReadStepFile(bytes, parameters)
        assert.ok(original.meshes[0]?.index.array.length)
        assert.deepStrictEqual(await ReadStepFile(bytes, parameters), original)

        const millimeters = { ...parameters, linearUnit: 'millimeter', linearDeflection: 0.23 }
        // The independent working-unit encoding describes the same physical synthetic surface to the reference reader.
        const reference = referenceBuild.ReadStepFile(encodePhysicalExtrusionBounds(bytes, millimeters), millimeters)
        const actual = await ReadStepFile(bytes, millimeters)
        assert.deepStrictEqual(actual, reference)
        assert.ok(hasAxialSpan(actual, (0.84 + 0.23) * 25.4))

        let jobs = 0
        const cloned = await ReadStepFile(bytes, millimeters, {
            parallelMesh: {
                /** Copies each job and result across the structured-clone boundary. */
                runMeshJobs(items, run) {
                    jobs += items.length
                    return Promise.all(items.map(async (item) => structuredClone(await run(structuredClone(item)))))
                }
            }
        })
        assert.deepStrictEqual(cloned, reference)
        assert.ok(jobs > 0)
    })
}
