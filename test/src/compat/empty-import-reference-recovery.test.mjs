import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { buildNaturalBsplineSurfaceFixture } from '../helpers/natural-bspline-surface-fixture.mjs'
import { RecoveryGeometry } from '../helpers/finite-geometry-recovery.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/**
 * Compares complete public geometry, retained nodes and oriented triangle connectivity.
 * @param {Uint8Array} bytes Generated STEP document.
 * @param {object|null} [parameters=null] Import settings or the default output units and tolerances.
 * @param {boolean} [exactAttributes=true] Compare all raw geometry attributes exactly.
 * @param {boolean} [strictRender=true] Require strict rendering order in addition to the oriented triangle graph.
 * @returns {Promise<import('../../../src/api/types.mjs').ImportResult>} The successful import for further structural checks.
 */
async function assertReference(bytes, parameters = null, exactAttributes = true, strictRender = true) {
    const expected = (await referencePromise).ReadStepFile(bytes, parameters)
    assert.equal(expected.success, true)
    assert.ok(expected.meshes.some((mesh) => mesh.index.array.length > 0))
    const actual = await ReadStepFile(bytes, parameters)
    const comparison = compareReferenceResults(actual, expected, { strictRender, exactAttributes })
    assert.equal(comparison.equal, true, JSON.stringify(comparison))
    return actual
}

for (const [kind, description] of [
    ['signed knot', 'signed zero at the first spline knot still yields a bounded patch'],
    ['aligned', 'aligned pole rows remain finite in a curve-only representation'],
    ['sphere', 'a finite spline survives a neighboring sphere with an incompatible form hint'],
    ['saddle', 'mixed saddle curvature survives a geometric curve set'],
    ['gap', 'two separated spline patches survive a gap above the declared uncertainty'],
    ['tangent', 'a tangent discontinuity leaves both neighboring patches independently usable'],
    ['construction', 'a constructive representation and plane do not hide the finite spline member'],
    ['description', 'descriptive and placement entities coexist with a finite spline and an infinite line']
]) {
    test(description, async () => {
        await assertReference(new RecoveryGeometry().curveSet(kind))
    })
}

for (const [kind, description] of [
    ['extrusion', 'an offset extrusion retains its four bounded line trims'],
    ['rectangle', 'an offset plane retains rectangular support bounds and inner parameter ranges'],
    ['plane', 'the four edge midpoints on an offset plane stay on the translated support'],
    ['negative', 'pcurve coordinates on a negatively offset plane keep their original axes'],
    ['narrow offset', 'a narrow offset trim retains its projected length after copying'],
    ['spline', 'an offset bilinear spline preserves the bounds of its stored pcurves'],
    ['bezier', 'a quadratic Bezier support uses its original parameter domain'],
    ['trimmed pcurve', 'a reversed edge with a trimmed pcurve retains the line interval'],
    ['crossed UV', 'a bow tie in UV leaves the simple spatial boundary usable'],
    ['crossed XYZ', 'spatially intersecting diagonals and their pcurves retain both regions'],
    ['disjoint diagonals', 'two crossing diagonal trims recover a bounded spline patch without shared endpoints'],
    ['paired offsets', 'two offset bilinear supports retain independent planar bounds']
]) {
    test(description, async () => {
        const model = new RecoveryGeometry()
        const faces = [model.surfacePatch(kind)]
        if (kind === 'paired offsets') {
            faces.push(model.surfacePatch(kind, 6.1))
        }
        await assertReference(model.document([model.shell(faces)]))
    })
}

for (const [kind, description] of [
    ['nested orientation', 'nested edge orientations preserve the underlying circle'],
    ['missing occurrence', 'a missing edge occurrence beside a full circle keeps the surviving wire'],
    ['internal vertex', 'an interior vertex loop preserves the surrounding planar shell'],
    ['coincident holes', 'coincident line and spline holes retain the finite face'],
    ['crossing', 'an open shell retains both regions of a self-intersecting outer wire'],
    ['closed crossing', 'a declared closed shell recovers both lobes at a planar crossing'],
    ['short step', 'a short transverse step before a diagonal preserves the planar region'],
    ['concave', 'a triangular hole remains inside a nonconvex outer loop'],
    ['extended splitter', 'a retraced divider extends past both sides of the outer boundary'],
    ['crossed splitters', 'two open interior dividers preserve all regions at their crossing'],
    ['long connector', 'a long connector between a line and a circular trim preserves their junction'],
    ['detached approval', 'an approval with a missing target leaves the product geometry reachable'],
    ['bad companion', 'a connected face set retains the valid neighbor of an unbound face'],
    ['mapping', 'a mapped item keeps its representation when the target is an unsupported direction'],
    ['open cubic', 'a nearly closed cubic retains separate endpoints on its planar owner'],
    ['off plane', 'a piecewise linear spline with a lifted interior pole retains the planar owner']
]) {
    test(description, async () => {
        await assertReference(new RecoveryGeometry().planar(kind))
    })
}

for (const [kind, description] of [
    ['nested', 'a nested void preserves both negative shell occurrences'],
    ['bad void', 'an invalid second void preserves the envelope and the first cavity'],
    ['separate edges', 'separately written box edges retain a forward outer wrapper and cavity'],
    ['forward', 'a cavity with an incorrect orientation flag retains every supported face'],
    ['missing pocket', 'an incomplete product retains its open shell despite an unselected solid']
]) {
    test(description, async () => {
        await assertReference(new RecoveryGeometry().solid(kind))
    })
}

for (const [kind, description] of [
    ['face', 'a triangulated face keeps its linked analytic owner'],
    ['shell', 'a tessellated shell preserves its linked open shell'],
    ['solid', 'a tessellated solid preserves its linked boundary representation'],
    ['normal row', 'a four-component normal row does not discard the triangles'],
    ['repeated strip', 'strip decoding retains the repeated terminal index']
]) {
    test(description, async () => {
        await assertReference(new RecoveryGeometry().tessellation(kind))
    })
}

for (const [kind, description] of [
    ['auxiliary curves', 'a secondary curve representation keeps the primary conical solid reachable'],
    ['shallow', 'a shallow conical support resolves both finite latitude bounds'],
    ['axis dimension', 'a two-component frame direction on a conical support preserves the spatial wire'],
    ['apex', 'a retraced seam reaches the apex and preserves the circular cap'],
    ['zero radius', 'a zero-radius cone retains the small lower latitude beside its apex'],
    ['negative vector', 'a negative vector magnitude on a cone seam preserves both edge occurrences'],
    ['repeated selectors', 'repeated parameter selectors on both ends of a trimmed meridian preserve its interval']
]) {
    test(description, async () => {
        await assertReference(new RecoveryGeometry().cone(kind))
    })
}

for (const [kind, description] of [
    ['spline seam', 'two pcurves on a formally nonperiodic spline retain both occurrences of a shared edge'],
    ['aliased latitude', 'two latitude edges can refer to the same stored pcurve'],
    ['duplicate seam', 'a seam with duplicate pcurve references still closes the cylinder']
]) {
    test(description, async () => {
        await assertReference(new RecoveryGeometry().seam(kind))
    })
}

for (const [kind, description] of [
    ['gap', 'a transverse gap between neighboring pcurves preserves a connected cylindrical patch'],
    ['reversed', 'a pcurve opposite to its spatial line keeps the cylinder wire usable'],
    ['collapsed', 'a collapsed inner edge retains the surrounding cylindrical face'],
    ['wrapped hole', 'a cylindrical hole spanning the angular seam retains its interior trim']
]) {
    test(description, async () => {
        await assertReference(new RecoveryGeometry().cylinder(kind))
    })
}

test('two cylindrical spline sectors at different scales retain independent refinement', async () => {
    const result = await assertReference(new RecoveryGeometry().scaledSectors())
    assert.equal(result.meshes.length, 2)
    assert.ok(result.meshes.every((mesh) => mesh.index.array.length > 0))
})

for (const multipleSections of [false, true]) {
    const scope = multipleSections ? 'separate data sections' : 'one data section'
    test(`duplicate placement records preserve downstream references across ${scope}`, async () => {
        const model = new RecoveryGeometry()
        const face = model.surfacePatch('plane')
        const text = new TextDecoder().decode(model.document([model.shell([face])]))
        const [record, placement] = text.match(/(#\d+)=AXIS2_PLACEMENT_3D\([^;]+;/)
        const duplicate = `${placement}=DIRECTION('',(0.,1.,0.));`
        const damaged = text.replace(record, `${duplicate}\n${record}${multipleSections ? '\nENDSEC;\nDATA;' : ''}`)
        await assertReference(new TextEncoder().encode(damaged))
    })
}

test('a rectangular composite retains a bounded patch beside an invalid unbounded parent', async () => {
    await assertReference(new RecoveryGeometry().composite())
})

test('duplicate definitions retain reference locality before and after their consumers', async () => {
    const { bytes } = createPlanarWireFixture(
        [
            [0, 0, 0],
            [2.6, 0, 0],
            [2.6, 1.5, 0],
            [0, 1.5, 0]
        ],
        [[0, 1, 2, 3]]
    )
    const source = new TextDecoder().decode(bytes)
    const plane = source.match(/#(\d+)=PLANE\([^;]+;/)[0]
    const id = plane.match(/^#(\d+)/)[1]
    const duplicate = `#${id}=CARTESIAN_POINT('',(7.,-4.,2.));`
    const late = source.lastIndexOf('ENDSEC;')
    for (const damaged of [
        source.slice(0, late) + duplicate + source.slice(late),
        source.replace(plane, duplicate + plane),
        source.replace('END-ISO-10303-21;', `DATA;${duplicate}ENDSEC;END-ISO-10303-21;`)
    ]) {
        await assertReference(new TextEncoder().encode(damaged))
    }
})

test('Bezier supports retain reference geometry across scale and placement', async () => {
    for (const [scale, moved] of [
        [0.61, false],
        [1.4, true]
    ]) {
        const text = new TextDecoder()
            .decode(buildNaturalBsplineSurfaceFixture(scale, moved))
            .replace('B_SPLINE_SURFACE_WITH_KNOTS', 'BEZIER_SURFACE')
            .replace(',(4,4),(4,4),(0.,1.),(0.,1.),.UNSPECIFIED.)', ')')
        await assertReference(new TextEncoder().encode(text), null, false)
    }
})

test('stray apostrophes retain reference delimiter-based record boundaries', async () => {
    const { bytes } = createPlanarWireFixture(
        [
            [0, 0, 0],
            [3.2, 0, 0],
            [3.2, 2.7, 0],
            [0, 2.7, 0]
        ],
        [[0, 1, 2, 3]]
    )
    const text = new TextDecoder().decode(bytes).replace(/PRODUCT\('[^']*'/, "PRODUCT('part'with'quotes'")
    await assertReference(new TextEncoder().encode(text))
})

test('two-edge planar frontiers are refined before rejecting their endpoint-only polygon', async () => {
    const model = new RecoveryGeometry()
    const face = model.surfacePatch('thin')
    // At the length tolerance, both short sides can collapse before the two remaining rails are sampled.
    const result = await assertReference(model.document([model.shell([face])]), null, true, false)
    const positions = result.meshes[0].attributes.position.array
    const stations = positions.filter((_, index) => index % 3 === 0)
    const min = Math.min(...stations)
    const max = Math.max(...stations)
    // Endpoint-only sampling of the long sides would have no interior X coordinates.
    const interior = stations.filter((x) => x > min && x < max)
    assert.equal(new Set(interior).size, 2)
})

test('AP242 strip decoding retains unused nodes and reference odd/even triangle order', async () => {
    const base = new TextDecoder()
        .decode(buildNaturalBsplineSurfaceFixture())
        .replace('AUTOMOTIVE_DESIGN', 'AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF')
        .replace('GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION', 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION')
    for (const normals of ['()', '((0.,0.,1.,0.))']) {
        const text = base.replace(
            "#10=GEOMETRIC_SET('',(#11));",
            `#10=COMPLEX_TRIANGULATED_FACE('',#12,6,${normals},$,(),((1,2,3,4,4)),());
             #12=COORDINATES_LIST('',6,((-1.,-2.,0.),(-1.,2.,0.),(3.,-2.,0.),(3.,2.,0.),(8.,9.,0.),(9.,8.,0.)));`
        )
        await assertReference(new TextEncoder().encode(text))
    }
})

test('geometric curve sets retain finite surface members across scale and placement', async () => {
    for (const [scale, moved] of [
        [0.43, false],
        [1.7, true]
    ]) {
        const bytes = buildNaturalBsplineSurfaceFixture(scale, moved)
        const changed = new TextEncoder().encode(new TextDecoder().decode(bytes).replace('GEOMETRIC_SET', 'GEOMETRIC_CURVE_SET'))
        const actual = await assertReference(changed, null, false)
        const canonical = await ReadStepFile(bytes)
        assert.deepEqual(actual.meshes, canonical.meshes)
    }
})
