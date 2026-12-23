import test from 'node:test'
import assert from 'node:assert/strict'
import { BoxDocument } from '../../helpers/box.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSteppedSleeveFixture } from '../helpers/stepped-sleeve-fixture.mjs'
import { materializeFaceOccurrences } from '../helpers/explicit-face-occurrences.mjs'
import { compareGeneratedSurface } from './surface-mesh-comparison.mjs'

/**
 * Creates independent stepped solids in one shape representation, with an optional related construction circle.
 * @param {number[]} counts Axial section count for each solid.
 * @param {boolean} reversed Use reversed ORIENTED_FACE occurrences with compensating bound and normal senses.
 * @param {number} [circleRadius=0] Optional circle radius in millimetres. Zero omits the related curve.
 * @returns {Uint8Array} AP203 data with shared circular rails and separate closed shells.
 */
function sleeveSet(counts, reversed, circleRadius = 0) {
    const records = []
    const solids = []
    let next = 0
    /**
     * Appends an entity to the shared product in order of construction.
     * @param {string} body Entity body including references.
     * @returns {string} New reference.
     */
    function add(body) {
        const ref = `#${++next}`
        records.push(`${ref}=${body};`)
        return ref
    }

    const application = add("APPLICATION_CONTEXT('configuration controlled 3d designs of mechanical parts and assemblies')")
    const context = add(`PRODUCT_CONTEXT('',${application},'mechanical')`)
    const product = add(`PRODUCT('sleeves','sleeves','',(${context}))`)
    const formation = add(`PRODUCT_DEFINITION_FORMATION('','',${product})`)
    const design = add(`PRODUCT_DEFINITION_CONTEXT('',${application},'design')`)
    const definition = add(`PRODUCT_DEFINITION('','',${formation},${design})`)
    const shape = add(`PRODUCT_DEFINITION_SHAPE('', '',${definition})`)
    const length = add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))')
    const angle = add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))')
    const solidAngle = add('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())')
    const precision = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-6),${length},'','')`)
    const units = add(
        `(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${precision}))` +
        `GLOBAL_UNIT_ASSIGNED_CONTEXT((${length},${angle},${solidAngle}))REPRESENTATION_CONTEXT('',''))`
    )
    for (const [index, count] of counts.entries()) {
        const sections = Array.from({ length: count }, (_, i) => [2 + (i % 3) * 0.41, 0.75 + 0.1 * (i % 4)])
        const bytes = buildSteppedSleeveFixture({
            sections, bore: 0.65 + 0.02 * index, phase: 0.32 * index, placement: { translation: [index * 8, 0, index * 0.73] }
        })
        const source = new TextDecoder().decode(bytes)
        const geometry = source.split('DATA;')[1].split('APPLICATION_CONTEXT(')[0]
        const offset = next
        const faces = []
        for (const match of geometry.matchAll(/#(\d+)=([^;]+);/g)) {
            const id = Number(match[1]) + offset
            let body = match[2].replace(/#(\d+)/g, (_, local) => `#${offset + Number(local)}`)
            // Each bound has only one face owner, so reversing the stored face cannot change its neighbors.
            if (reversed && /^(FACE_BOUND|ADVANCED_FACE)\(/.test(body)) {
                body = body.replace(/\.([TF])\.\)$/, (_, sense) => sense === 'T' ? '.F.)' : '.T.)')
            }
            records.push(`#${id}=${body};`)
            next = Math.max(next, id)
            if (body.startsWith('ADVANCED_FACE(')) {
                faces.push(`#${id}`)
            }
        }
        assert.equal(faces.length, 2 * count + 2)
        const uses = reversed ? faces.map((face) => add(`ORIENTED_FACE('',*,${face},.F.)`)) : faces
        const shell = add(`CLOSED_SHELL('',(${uses.join(',')}))`)
        solids.push(add(`MANIFOLD_SOLID_BREP('bore-${index}',${shell})`))
    }

    const model = add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${solids.join(',')}),${units})`)
    add(`SHAPE_DEFINITION_REPRESENTATION(${shape},${model})`)
    if (circleRadius > 0) {
        const center = add("CARTESIAN_POINT('',(0.,0.,0.))")
        const axis = add("DIRECTION('',(0.,0.,1.))")
        const radial = add("DIRECTION('',(1.,0.,0.))")
        const frame = add(`AXIS2_PLACEMENT_3D('',${center},${axis},${radial})`)
        const circle = add(`CIRCLE('',${frame},${circleRadius})`)
        const set = add(`GEOMETRIC_CURVE_SET('',(${circle}))`)
        const wires = add(`GEOMETRICALLY_BOUNDED_WIREFRAME_SHAPE_REPRESENTATION('',(${set}),${units})`)
        add(`SHAPE_REPRESENTATION_RELATIONSHIP('','',${model},${wires})`)
    }
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('stepped sleeves'),'2;1');
FILE_NAME('sleeves','',(''),(''),'','','');
FILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));
ENDSEC;
DATA;
${records.join('\n')}
ENDSEC;
END-ISO-10303-21;`)
}

/**
 * Verifies that every geometric triangle edge in a closed shell has one oppositely wound neighbor.
 * @param {import('../../../src/api/types.mjs').ImportMesh} mesh Closed shell in millimetres.
 * @returns {void}
 */
function assertClosedOrientedMesh(mesh) {
    const positions = mesh.attributes.position.array
    const vertices = []
    // Neighboring faces use separate indices. Weld only for the manifold incidence check.
    for (let index = 0; index < positions.length; index += 3) {
        vertices.push(positions.slice(index, index + 3).map((value) => Math.round(value * 1e7)).join(','))
    }
    const indices = mesh.index.array
    const edges = new Map()
    for (let index = 0; index < indices.length; index += 3) {
        const triangle = indices.slice(index, index + 3).map((vertex) => vertices[vertex])
        assert.equal(new Set(triangle).size, 3)
        for (let side = 0; side < 3; side += 1) {
            const from = triangle[side]
            const to = triangle[(side + 1) % 3]
            const key = from < to ? `${from}|${to}` : `${to}|${from}`
            const uses = edges.get(key) ?? []
            uses.push(from < to ? 1 : -1)
            edges.set(key, uses)
        }
    }
    for (const [edge, uses] of edges) {
        assert.equal(uses.length, 2, `Triangle edge ${edge} must join two triangles`)
        assert.equal(uses[0], -uses[1], `Adjacent triangles must wind oppositely along ${edge}`)
    }
}

for (const counts of [[3], [32], [1, 4, 7, 2, 6, 3, 5]]) {
    for (const reversed of [false, true]) {
        test(`AP203 solid sections ${counts.join(',')} retain complete shells and face order, reversed occurrences ${reversed}`, async () => {
            const source = sleeveSet(counts, reversed)
            const { expected } = await compareGeneratedSurface(materializeFaceOccurrences(source))
            const actual = await ReadStepFile(source)
            assert.deepEqual(actual, expected)
            assert.deepEqual(actual.meshes.map((mesh) => mesh.brep_faces.length), counts.map((count) => 2 * count + 2))
            for (const mesh of actual.meshes) {
                assert.ok(mesh.brep_faces.every((face) => face.first <= face.last))
                assertClosedOrientedMesh(mesh)
            }
        })
    }
}

for (const radius of [1.73, 4.23]) {
    test(`related AP203 construction circle retains its full sweep at radius ${radius} without changing solid output`, async () => {
        const bytes = sleeveSet([4], false, radius)
        const { expected } = await compareGeneratedSurface(bytes)
        const { lines, ...triangles } = await ReadStepFile(bytes, null, { includeWires: true })
        assert.deepEqual(triangles, expected)
        assert.equal(lines.length, 1)
        const positions = lines[0].attributes.position.array
        for (let index = 0; index < positions.length; index += 3) {
            assert.ok(Math.abs(Math.hypot(positions[index], positions[index + 1]) - radius) < 1e-9)
            assert.ok(Math.abs(positions[index + 2]) < 1e-9)
        }
        let sweep = 0
        const indices = lines[0].index.array
        for (let index = 0; index < indices.length; index += 2) {
            const [x1, y1] = positions.slice(3 * indices[index], 3 * indices[index] + 2)
            const [x2, y2] = positions.slice(3 * indices[index + 1], 3 * indices[index + 1] + 2)
            sweep += Math.atan2(x1 * y2 - x2 * y1, x1 * x2 + y1 * y2)
        }
        assert.ok(Math.abs(Math.abs(sweep) - 2 * Math.PI) < 1e-9)
    })
}

/**
 * Builds a through-cut plate using shared points, two multiply connected faces and four planar walls per ring.
 * @param {number} holes Count of rectangular through holes in the plate.
 * @param {'inch'|'millimeter'} unit Source dimensions in this length unit.
 * @returns {Uint8Array} Faceted AP203 solid written with long entity names.
 */
function perforatedPlate(holes, unit) {
    const doc = new BoxDocument()
    const context = doc.context(unit)
    const length = holes * 3 + 1
    const rectangles = [[0, 0, length, 4], ...Array.from({ length: holes }, (_, index) => [3 * index + 1, 1, 3 * index + 3, 3])]
    const vertices = new Map()
    const rings = rectangles.map(([x, y, right, top], index) => {
        const points = [[x, y], [right, y], [right, top], [x, top]]
        if (index > 0) {
            points.reverse()
        }
        return [0, 0.6].map((z) => points.map(([u, v]) => {
            const point = [u, v, z]
            const id = doc.point(point)
            vertices.set(id, point)
            return id
        }))
    })
    /**
     * Adds one face with a counterclockwise exterior and clockwise holes in the outward view.
     * @param {string[][]} loops Point references for each boundary.
     * @returns {string} Face reference.
     */
    function face(loops) {
        const bounds = loops.map((points, index) => {
            const loop = doc.add(`POLY_LOOP('',(${points.join(',')}))`)
            return doc.add(`${index === 0 ? 'FACE_OUTER_BOUND' : 'FACE_BOUND'}('',${loop},.T.)`)
        })
        const [a, b, c] = loops[0].map((id) => vertices.get(id))
        const x = b.map((coordinate, i) => coordinate - a[i])
        const y = c.map((coordinate, i) => coordinate - a[i])
        const z = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]]
        const plane = doc.add(`PLANE('',${doc.frame(a, z, x)})`)
        return doc.add(`FACE_SURFACE('',(${bounds.join(',')}),${plane},.T.)`)
    }
    const faces = [face(rings.map(([base]) => base.toReversed())), face(rings.map(([, top]) => top))]
    for (const [base, top] of rings) {
        for (let side = 0; side < 4; side++) {
            const next = (side + 1) % 4
            faces.push(face([[base[side], base[next], top[next], top[side]]]))
        }
    }
    const shell = doc.add(`CLOSED_SHELL('',(${faces.join(',')}))`)
    const body = doc.add(`FACETED_BREP('',${shell})`)
    const representation = doc.add(`FACETED_BREP_SHAPE_REPRESENTATION('',(${body}),${context})`)
    doc.product('plate', representation)
    return doc.bytes('CONFIG_CONTROL_DESIGN')
}

for (const holes of [1, 3, 9]) {
    for (const unit of ['inch', 'millimeter']) {
        test(`AP203 short names retain the perforated ${unit} plate, hole count ${holes}`, async () => {
            const bytes = perforatedPlate(holes, unit)
            const { expected } = await compareGeneratedSurface(bytes)
            const source = new TextDecoder().decode(bytes)
            const short = source.replaceAll('FACETED_BREP_SHAPE_REPRESENTATION(', 'FBSR(')
                .replaceAll('FACETED_BREP(', 'FCTBR(')
                .replaceAll('CLOSED_SHELL(', 'CLSSHL(')
                .replaceAll('CARTESIAN_POINT(', 'CRTPNT(')
                .replaceAll('POLY_LOOP(', 'PLYLP(')
                .replaceAll('FACE_SURFACE(', 'FCSRF(')
                .replaceAll('FACE_BOUND(', 'FCBND(')
                .replaceAll('FACE_OUTER_BOUND(', 'FCOTBN(')
                .replaceAll('CONVERSION_BASED_UNIT(', 'CNBSUN(')
            const actual = await ReadStepFile(short)
            assert.deepEqual(actual, expected)
            const [mesh] = actual.meshes
            assert.equal(mesh.brep_faces.length, 6 + 4 * holes)
            const x = mesh.attributes.position.array.filter((value, index) => index % 3 === 0)
            assert.ok(Math.abs(Math.max(...x) - (holes * 3 + 1) * (unit === 'inch' ? 25.4 : 1)) < 1e-8)
            assertClosedOrientedMesh(mesh)
        })
    }
}
