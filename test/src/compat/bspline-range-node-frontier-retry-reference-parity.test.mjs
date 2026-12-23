import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { StepUnits } from '../../../src/assembly/semantic-builder/units.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { materializeClosedSplineTrims } from '../helpers/explicit-closed-spline-trims.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { maxTriangleControlHullGap, maxTriangleSurfaceDeviation } from '../helpers/surface-deviation.mjs'

/**
 * Extends the lower quadratic edge beyond its trim, returning to the start vertex from outside the patch.
 * @param {number|null} vInteriorKnot Optional simple knot across the patch, or null for a single span.
 * @returns {Uint8Array} Bounded patch with two competing projections of one corner.
 */
function buildAmbiguousTrim(vInteriorKnot) {
    const patch = buildMultiwireBsplineFixture({ holes: [], translation: [0, 0, 0], vInteriorKnot })
    const source = new TextDecoder().decode(patch)
    const entities = parseStep(source).entities
    const face = [...entities.values()].find((entity) => entity.name === 'ADVANCED_FACE')
    const edge = [...entities.values()].find((entity) => entity.name === 'EDGE_CURVE')
    const curveId = edge.args[3].id
    const [, midpoint, end] = entities.get(curveId).args[2]
    let next = Math.max(...entities.keys()) + 1
    const records = []
    // Both endpoints are inside the 0.0001 mm model uncertainty. The final tangent
    // passes closer to the vertex, but only the first span runs towards the edge end.
    const extra = [
        [0.00001, 0.00002, 0],
        [16, -8, 0],
        [8, -10, 0],
        [0, -3, 0],
        [0, 0.000002, 0]
    ].map((xyz) => {
        const ref = `#${next++}`
        records.push(`${ref}=CARTESIAN_POINT('',(${xyz.join(',')}));`)
        return ref
    })
    const poles = [extra[0], `#${midpoint.id}`, `#${end.id}`, ...extra.slice(1)]
    records.push(
        `#${curveId}=B_SPLINE_CURVE_WITH_KNOTS('',2,(${poles.join(',')}),.UNSPECIFIED.,.F.,.F.,(3,2,2,3),(0.,1.,2.,3.),.UNSPECIFIED.);`
    )
    const modified = source.replace(new RegExp(`#${curveId}=B_SPLINE_CURVE_WITH_KNOTS[^;]+;`), records.join('\n'))
    return buildStepFaceSubsetFixture(modified, face.id, {}, { lengthPrecision: 0.0001 })
}

test('ambiguous B-spline frontier endpoints retain the trimmed span and ordered range nodes', async (context) => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    for (const knot of [null, 0.25, 0.375, 0.5]) {
        const bytes = buildAmbiguousTrim(knot)
        const step = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const precision = StepUnits.resolveLengthPrecision(step, StepUnits.resolveLength(step))
        const face = [...step.entities.values()].find((entity) => entity.name === 'ADVANCED_FACE')
        const surface = AnalyticGeometry.describeSurface(face.linkedArgs[2])
        for (const angularDeflection of [1, 0.25]) {
            await context.test(`interior knot ${knot}, angular deflection ${angularDeflection}`, async () => {
                const parameters = {
                    linearUnit: 'centimeter',
                    linearDeflectionType: 'absolute_value',
                    linearDeflection: 0.01,
                    angularDeflection
                }
                const unadjusted = reference.ReadStepFile(bytes, parameters)
                // Moving only an unused terminal pole resolves the projection ambiguity without changing the trimmed span.
                const expected = reference.ReadStepFile(materializeClosedSplineTrims(bytes, parameters), parameters)
                const actual = await ReadStepFile(bytes, parameters)
                assert.equal(expected.success, true)
                assert.equal(unadjusted.success, true)
                assert.equal(actual.success, true)
                assert.ok(isDeepStrictEqual(actual, expected), 'All public scalars must retain their serialization order')
                const millimetersPerCentimeter = 10
                const tolerance = parameters.linearDeflection * millimetersPerCentimeter + precision
                const result = extractPublicFace(actual.meshes[0], 0)
                const wrongSpan = extractPublicFace(unadjusted.meshes[0], 0)
                assert.ok(result.indices.length > 0 && wrongSpan.indices.length > 0)
                const error = maxTriangleSurfaceDeviation(result, surface, millimetersPerCentimeter)
                const gap = maxTriangleControlHullGap(wrongSpan, surface, millimetersPerCentimeter)
                assert.ok(error <= tolerance, `Triangle centers deviate by ${error} mm, tolerance ${tolerance} mm`)
                assert.ok(gap > tolerance, `The unadjusted reference must leave the patch by more than ${tolerance} mm`)
            })
        }
    }
})
