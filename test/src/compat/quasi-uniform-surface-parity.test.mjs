import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referencePromise = require(REFERENCE_MODULE)()

/**
 * Creates a polynomial or rational patch with implicit or explicit STEP knot data.
 *
 * The asymmetric, multi-span control net is generated here; no source-model coordinates are used.
 * Boundary poles are collinear so the four synthetic line trims lie exactly on the support.
 *
 * @param {{explicit?: boolean, rational?: boolean, direct?: boolean}} options STEP representation options.
 * @returns {{source: string, bytes: Uint8Array}} Synthetic STEP input.
 */
function createQuasiUniformSurfaceFixture({ explicit = false, rational = false, direct = false } = {}) {
    const base = createPlanarWireFixture(
        [[0, 0, 0], [5, 0, 0], [5, 3, 0], [0, 3, 0]],
        [[0, 1, 2, 3]]
    )
    const records = []
    const poles = Array.from({ length: 5 }, (_, row) =>
        Array.from({ length: 4 }, (_, column) => {
            const id = 1000 + row * 4 + column
            const height = row > 0 && row < 4 && column > 0 && column < 3 ? (row + column) * 0.125 : 0
            records.push(`#${id}=CARTESIAN_POINT('',(${row * 1.25},${column},${height}));`)
            return `#${id}`
        })
    )
    const poleText = `(${poles.map((row) => `(${row.join(',')})`).join(',')})`
    const weights = poles.map((row, rowIndex) => row.map((_, column) => 1 + (rowIndex * 4 + column) / 32))
    const weightText = `(${weights.map((row) => `(${row.join(',')})`).join(',')})`
    const subtype = explicit
        ? 'B_SPLINE_SURFACE_WITH_KNOTS((4,1,4),(3,1,3),(0.,1.,2.),(0.,1.,2.),.UNSPECIFIED.)'
        : 'QUASI_UNIFORM_SURFACE()'
    const rationalPart = rational ? `RATIONAL_B_SPLINE_SURFACE(${weightText})` : ''
    const surface = direct
        ? explicit
            ? `B_SPLINE_SURFACE_WITH_KNOTS('',3,2,${poleText},.UNSPECIFIED.,.F.,.F.,.F.,(4,1,4),(3,1,3),(0.,1.,2.),(0.,1.,2.),.UNSPECIFIED.)`
            : `QUASI_UNIFORM_SURFACE('',3,2,${poleText},.UNSPECIFIED.,.F.,.F.,.F.)`
        : `(BOUNDED_SURFACE()B_SPLINE_SURFACE(3,2,${poleText},.UNSPECIFIED.,.F.,.F.,.F.)${subtype}` +
          `GEOMETRIC_REPRESENTATION_ITEM()${rationalPart}REPRESENTATION_ITEM('')SURFACE())`
    const source = new TextDecoder().decode(base.bytes)
        .replace(/#17=PLANE\([^;]+;/, `#17=${surface};`)
        .replace('ENDSEC;\nEND-ISO', `${records.join('\n')}\nENDSEC;\nEND-ISO`)
    return { source, bytes: new TextEncoder().encode(source) }
}

for (const rational of [false, true]) {
    test(`quasi-uniform ${rational ? 'rational' : 'polynomial'} surfaces expand to reference STEP knot data`, async () => {
        const referenceBuild = await referencePromise
        const implicit = createQuasiUniformSurfaceFixture({ rational, direct: !rational })
        const explicit = createQuasiUniformSurfaceFixture({ rational, explicit: true, direct: !rational })
        const referenceImplicit = referenceBuild.ReadStepFile(implicit.bytes, null)
        const referenceExplicit = referenceBuild.ReadStepFile(explicit.bytes, null)
        assert.equal(referenceImplicit.success, true)
        assert.ok(referenceImplicit.meshes[0].index.array.length > 0)
        assert.deepEqual(referenceImplicit, referenceExplicit, 'Surface construction must expand the implicit knot sequence')

        const descriptor = AnalyticGeometry.describeSurface(StepEntityLinker.link(parseStep(implicit.source)).entities.get(17))
        const explicitDescriptor = AnalyticGeometry.describeSurface(StepEntityLinker.link(parseStep(explicit.source)).entities.get(17))
        assert.ok(descriptor, 'the implicit STEP surface must be evaluable')
        assert.deepEqual(descriptor, explicitDescriptor)
        assert.deepEqual(descriptor.uKnots, [0, 1, 2])
        assert.deepEqual(descriptor.vKnots, [0, 1, 2])
        assert.deepEqual(descriptor.uMultiplicities, [4, 1, 4])
        assert.deepEqual(descriptor.vMultiplicities, [3, 1, 3])
        assert.deepEqual(descriptor.uDomain, [0, 2])
        assert.deepEqual(descriptor.vDomain, [0, 2])

        const sourceImplicit = await ReadStepFile(implicit.bytes, null)
        const sourceExplicit = await ReadStepFile(explicit.bytes, null)
        assert.equal(sourceImplicit.success, true)
        assert.ok(sourceImplicit.meshes[0].index.array.length > 0)
        assert.deepEqual(sourceImplicit, sourceExplicit, 'the imported mesh must retain the referenceBuild implicit/explicit equivalence')
    })
}

test('direct quasi-uniform surfaces retain their inherited pole fields', () => {
    const direct = createQuasiUniformSurfaceFixture({ direct: true })
    const complex = createQuasiUniformSurfaceFixture({ explicit: true })
    const descriptor = AnalyticGeometry.describeSurface(StepEntityLinker.link(parseStep(direct.source)).entities.get(17))
    const reference = AnalyticGeometry.describeSurface(StepEntityLinker.link(parseStep(complex.source)).entities.get(17))
    assert.ok(descriptor)
    assert.deepEqual({ ...descriptor, sourceKind: 'complex' }, reference)
    assert.deepEqual(AnalyticGeometry.evaluateSurface(descriptor, [0.35, 1.25]), AnalyticGeometry.evaluateSurface(reference, [0.35, 1.25]))
})
