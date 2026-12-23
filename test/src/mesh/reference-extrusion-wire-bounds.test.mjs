import { WorkingSurfaceBounds } from '../../../src/mesh/bounds/working.mjs'
import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { resolveNonperiodicExtrusionPcurveBounds } from '../../../src/mesh/sampler/geometry/bounds/toroidal-and-extrusion-bounds.mjs'
import { buildBsplineExtrusionWireFixture } from '../helpers/bspline-extrusion-wire-fixture.mjs'

// Reference initial boundary representation bounds and meshing budgets, before triangulation, from independent
// synthetic B-spline extrusion wires. No gallery geometry or mesh templates are embedded.
const fixtures = JSON.parse(readFileSync(new URL('../helpers/reference-extrusion-wire-bounds.json', import.meta.url), 'utf8'))

test('extrusion working bounds retain reference healed pcurves and mixed-span curve grid arithmetic', async () => {
    for (const { options, parameters, expected } of fixtures) {
        const fixture = buildBsplineExtrusionWireFixture(options)
        const scale = { millimeter: 1, centimeter: 0.1, meter: 0.001, inch: 1 / 25.4 }[parameters.linearUnit]
        let observed = false
        await ReadStepFile(fixture.bytes, parameters, {
            parallelMesh: {
                /** Captures prepared importer settings without replacing geometry with a canned mesh. */
                async runMeshJobs(jobs) {
                    const face = jobs[0].faces[0]
                    const settings = { modelPrecision: 3.214567891e-4, workingLengthScale: scale, workingUvOutput: true }
                    const bounds = WorkingSurfaceBounds.resolveBounds([face], scale, AffineTransform.identity(), settings)
                    const range = resolveNonperiodicExtrusionPcurveBounds(face, AnalyticGeometry.describeSurface(face.surface.entity), settings)
                    assert.deepEqual(bounds, expected.box, JSON.stringify({ options, parameters }))
                    assert.deepEqual([range.uMin, range.uMax, range.vMin, range.vMax], expected.range)
                    assert.equal(jobs[0].options.meshingSettings.workingLinearDeflection, expected.budget)
                    observed = true
                    return []
                }
            }
        })
        assert.equal(observed, true)
    }
})
