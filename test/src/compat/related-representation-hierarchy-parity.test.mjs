import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import test from 'node:test'
import { materializeClosedSplineTrims } from '../helpers/explicit-closed-spline-trims.mjs'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { BoxDocument } from '../../helpers/box.mjs'
import { buildBoxAssembly } from '../../helpers/box-assembly.mjs'
import { materializeFaceOccurrences } from '../helpers/explicit-face-occurrences.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { sampleSingleLoopFace } from '../../../src/mesh/sampler/planar/loops/loop-triangulation.mjs'
import { REFERENCE_DIR, REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceFactory = require(REFERENCE_MODULE)
let referencePromise

/**
 * Imports equivalent STEP data with the external reference build and the JavaScript reader.
 *
 * @param {Uint8Array|string} input STEP bytes or source text.
 * @param {object|null} [options=null] Public import execution options.
 * @param {Uint8Array|null} [referenceBytes=null] Equivalent explicit input when the reference reader drops oriented faces.
 * @returns {Promise<{source: object, referenceBuild: object}>} Imported results.
 */
async function importBoth(input, options = null, referenceBytes = null) {
    const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input
    referencePromise ??= referenceFactory({ locateFile: (fileName) => path.join(REFERENCE_DIR, fileName) })
    const importer = await referencePromise
    const referenceBuild = importer.ReadStepFile(referenceBytes ?? bytes, null)
    const source = await ReadStepFile(bytes, null, options)
    assert.equal(referenceBuild.success, true)
    assert.equal(source.success, true)
    assert.ok(source.meshes.every((mesh) => !Object.hasOwn(mesh, 'sourceRepresentationId')))
    return { source, referenceBuild }
}

/**
 * Builds a small code-owned STEP document with independently transferred solid and shell representations.
 *
 * @param {{openSolid?: boolean, shellCount?: number, emptyPosition?: string|null, wireOwner?: string}} [options={}] Fixture topology options.
 * @returns {string} Synthetic STEP source.
 */
function createRelatedRepresentationFixture({ openSolid = false, shellCount = 2, emptyPosition = null, wireOwner } = {}) {
    const records = []
    /**
     * Appends one STEP entity and returns its reference.
     * @param {string} body Entity body without label or terminator.
     * @returns {string} STEP entity reference.
     */
    function entity(body) {
        records.push(`#${records.length + 1}=${body};`)
        return `#${records.length}`
    }
    const application = entity("APPLICATION_CONTEXT('configuration controlled 3d designs of mechanical parts and assemblies')")
    entity(`APPLICATION_PROTOCOL_DEFINITION('international standard','config_control_design',1994,${application})`)
    const productContext = entity(`PRODUCT_CONTEXT('',${application},'mechanical')`)
    const product = entity(`PRODUCT('sample','sample','',(${productContext}))`)
    const formation = entity(`PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE('','',${product},.NOT_KNOWN.)`)
    const definitionContext = entity(`PRODUCT_DEFINITION_CONTEXT('part definition',${application},'design')`)
    const definition = entity(`PRODUCT_DEFINITION('design','',${formation},${definitionContext})`)
    const definitionShape = entity(`PRODUCT_DEFINITION_SHAPE('','',${definition})`)
    const lengthUnit = entity('(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.))')
    const angleUnit = entity('(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.))')
    const solidAngleUnit = entity('(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT())')
    const uncertainty = entity(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),${lengthUnit},'distance_accuracy_value','')`)
    const context = entity(
        `(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${uncertainty})) GLOBAL_UNIT_ASSIGNED_CONTEXT((${lengthUnit},${angleUnit},${solidAngleUnit})) REPRESENTATION_CONTEXT('',''))`
    )
    const origin = entity("CARTESIAN_POINT('',(0.,0.,0.))")
    const zDirection = entity("DIRECTION('',(0.,0.,1.))")
    const xDirection = entity("DIRECTION('',(1.,0.,0.))")
    const placement = entity(`AXIS2_PLACEMENT_3D('',${origin},${zDirection},${xDirection})`)
    const representation = entity(`SHAPE_REPRESENTATION('',(${placement}),${context})`)
    if (wireOwner !== 'assigned') {
        entity(`SHAPE_DEFINITION_REPRESENTATION(${definitionShape},${representation})`)
    }
    const points = [
        origin,
        entity("CARTESIAN_POINT('',(2.,0.,0.))"),
        entity("CARTESIAN_POINT('',(0.,2.,0.))"),
        entity("CARTESIAN_POINT('',(0.,0.,2.))")
    ]
    const coordinates = [
        [0, 0, 0],
        [2, 0, 0],
        [0, 2, 0],
        [0, 0, 2]
    ]
    /**
     * Creates a planar triangle with its own support plane.
     * @param {number[]} vertexIndices Three vertex indices in winding order.
     * @returns {string} Face reference.
     */
    function face(vertexIndices) {
        const [a, b, c] = vertexIndices.map((index) => coordinates[index])
        const u = b.map((value, axis) => value - a[axis])
        const v = c.map((value, axis) => value - a[axis])
        const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
        const n = entity(`DIRECTION('',(${normal.join(',')}))`)
        const x = entity(`DIRECTION('',(${u.join(',')}))`)
        const frame = entity(`AXIS2_PLACEMENT_3D('',${points[vertexIndices[0]]},${n},${x})`)
        const plane = entity(`PLANE('',${frame})`)
        const loop = entity(`POLY_LOOP('',(${vertexIndices.map((index) => points[index]).join(',')}))`)
        const bound = entity(`FACE_OUTER_BOUND('',${loop},.T.)`)
        return entity(`FACE_SURFACE('',(${bound}),${plane},.T.)`)
    }
    /**
     * Appends a transferred geometric compound with no meshable faces.
     * @returns {void} Attaches the new compound to the parent representation.
     */
    function emptyRepresentation() {
        const geometricSet = entity(`GEOMETRIC_SET('',(${origin}))`)
        const geometricRepresentation = entity(`GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION('',(${geometricSet}),${context})`)
        entity(`SHAPE_REPRESENTATION_RELATIONSHIP('','',${representation},${geometricRepresentation})`)
    }
    if (emptyPosition === 'before') {
        emptyRepresentation()
    }
    const solidFaces = [
        [0, 2, 1],
        [0, 1, 3],
        [0, 3, 2],
        [1, 2, 3]
    ]
        .slice(0, openSolid ? 3 : 4)
        .map(face)
    const shell = entity(`CLOSED_SHELL('',(${solidFaces.join(',')}))`)
    const solid = entity(`FACETED_BREP('',${shell})`)
    const circle = wireOwner && entity(`CIRCLE('',${placement},3.)`)
    const wireSet = circle && entity(`GEOMETRIC_CURVE_SET('',(${circle}))`)
    const solidRepresentation =
        wireOwner === 'mixed'
            ? entity(`SHAPE_REPRESENTATION('',(${solid},${wireSet}),${context})`)
            : entity(`FACETED_BREP_SHAPE_REPRESENTATION('',(${solid}),${context})`)
    entity(`SHAPE_REPRESENTATION_RELATIONSHIP('','',${representation},${solidRepresentation})`)
    if (wireOwner === 'assigned') {
        entity(`SHAPE_DEFINITION_REPRESENTATION(${definitionShape},${solidRepresentation})`)
    }
    if (wireSet && wireOwner !== 'mixed') {
        const wireRepresentation = entity(`GEOMETRICALLY_BOUNDED_WIREFRAME_SHAPE_REPRESENTATION('',(${wireSet}),${context})`)
        entity(`SHAPE_REPRESENTATION_RELATIONSHIP('','',${representation},${wireRepresentation})`)
        if (wireOwner === 'assigned' || wireOwner === 'related-and-assigned') {
            entity(`SHAPE_DEFINITION_REPRESENTATION(${definitionShape},${wireRepresentation})`)
        }
    }
    if (emptyPosition === 'between') {
        emptyRepresentation()
    }
    if (shellCount > 0) {
        const shells = Array.from({ length: shellCount }, (_, index) =>
            entity(`OPEN_SHELL('',(${face(index % 2 === 0 ? [0, 1, 2] : [0, 1, 3])}))`)
        )
        const surfaceModel = entity(`SHELL_BASED_SURFACE_MODEL('',(${shells.join(',')}))`)
        const surfaceRepresentation = entity(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(${surfaceModel}),${context})`)
        entity(`SHAPE_REPRESENTATION_RELATIONSHIP('','',${representation},${surfaceRepresentation})`)
    }
    if (emptyPosition === 'after') {
        emptyRepresentation()
    }
    return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));\nENDSEC;\nDATA;\n${records.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`
}

/**
 * Assigns direct representations and relationship occurrences in independently controlled order.
 * Uppercase owner names attach to a second definition shape on the same product definition.
 * @param {string[]} assignments Direct representation owners in entity order.
 * @param {string[][]} relationships Ordered pairs of related representations.
 * @returns {string} Generated STEP document.
 */
function createProductTransferOrder(assignments, relationships) {
    const source = createRelatedRepresentationFixture({ shellCount: 0, wireOwner: 'related-and-assigned' })
    const frame = source.match(/(#\d+)=SHAPE_REPRESENTATION\(/)[1]
    const solid = source.match(/(#\d+)=FACETED_BREP_SHAPE_REPRESENTATION\(/)[1]
    const wire = source.match(/(#\d+)=GEOMETRICALLY_BOUNDED_WIREFRAME_SHAPE_REPRESENTATION\(/)[1]
    const owners = { frame, solid, wire }
    const [, definitionShape, definition] = source.match(/(#\d+)=PRODUCT_DEFINITION_SHAPE\('','',(#\d+)\)/)
    const records = []
    /**
     * Allocates one new, independent assignment or relationship record.
     * @param {string} body Entity body without label or terminator.
     * @returns {string} STEP entity reference.
     */
    function add(body) {
        const reference = '#' + (1000 + records.length)
        records.push(`${reference}=${body};`)
        return reference
    }
    const alternate = assignments.some((name) => name !== name.toLowerCase())
        ? add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`)
        : definitionShape
    for (const [first, last] of relationships) {
        add(`SHAPE_REPRESENTATION_RELATIONSHIP('','',${owners[first]},${owners[last]})`)
    }
    for (const name of assignments) {
        const shape = name === name.toLowerCase() ? definitionShape : alternate
        add(`SHAPE_DEFINITION_REPRESENTATION(${shape},${owners[name.toLowerCase()]})`)
    }
    return source
        .replace(/^#\d+=SHAPE_(?:DEFINITION_REPRESENTATION|REPRESENTATION_RELATIONSHIP)\([^;]+;\n/gm, '')
        .replace('ENDSEC;\nEND-ISO-10303-21;', records.join('\n') + '\nENDSEC;\nEND-ISO-10303-21;')
}

test('assembly transfer retains every non-null representation occurrence in product order', async () => {
    const original = createRelatedRepresentationFixture({ shellCount: 0, wireOwner: 'related-and-assigned' })
    const relationships = [
        ['frame', 'solid'],
        ['frame', 'wire']
    ]
    const cases = [
        original,
        createProductTransferOrder(['wire', 'frame'], relationships),
        createProductTransferOrder(
            ['frame', 'wire'],
            [
                ['wire', 'frame'],
                ['solid', 'frame']
            ]
        ),
        createProductTransferOrder(['solid', 'solid'], []),
        createProductTransferOrder(
            ['frame'],
            [
                ['frame', 'solid'],
                ['solid', 'frame']
            ]
        ),
        createProductTransferOrder(['wire', 'wire'], []),
        createProductTransferOrder(['solid', 'wire'], [['solid', 'wire']]),
        createProductTransferOrder(
            ['frame'],
            [
                ['frame', 'wire'],
                ['wire', 'solid']
            ]
        ),
        createProductTransferOrder(['frame', 'frame'], []),
        createProductTransferOrder(['WIRE', 'frame', 'SOLID'], relationships)
    ]
    referencePromise ??= referenceFactory({ locateFile: (fileName) => path.join(REFERENCE_DIR, fileName) })
    const referenceBuild = await referencePromise
    for (const [index, fixture] of cases.entries()) {
        const bytes = new TextEncoder().encode(fixture)
        for (const parameters of [
            null,
            { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.011, angularDeflection: 0.73 }
        ]) {
            const expected = referenceBuild.ReadStepFile(bytes, parameters)
            assert.deepEqual(await ReadStepFile(bytes, parameters), expected, `case ${index}, unit ${parameters?.linearUnit ?? 'default'}`)
        }
    }
    const bytes = new TextEncoder().encode(original)
    const expected = referenceBuild.ReadStepFile(bytes, null)
    assert.deepEqual(
        expected.root.children[0].children.map((node) => node.name),
        ['SOLID', 'COMPOUND', 'COMPOUND']
    )
    const { lines, ...withWires } = await ReadStepFile(bytes, null, { includeWires: true })
    assert.deepEqual(withWires, expected)
    assert.equal(lines.length, 1)
    assert.notEqual(lines[0].auxiliary, true)
})

/**
 * Adds a finite bilinear patch to a product alongside its solid, with no shell wrapper for the patch.
 * @returns {Uint8Array} AP203 product with two related representations.
 */
function buildGeometricPatch() {
    const doc = new BoxDocument()
    const context = doc.context()
    const frame = doc.frame([0, 0, 0])
    const owner = doc.add(`SHAPE_REPRESENTATION('',(${frame}),${context})`)
    doc.product('Mount', owner)
    const solid = doc.box(context, { size: [4, 3, 1] })
    const body = doc.add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${solid}),${context})`)
    const corners = [
        [0, 0, 2],
        [0, 2, 2],
        [3, 0, 2],
        [3, 2, 3]
    ].map((xyz) => doc.point(xyz))
    const [a, b, c, d] = corners
    const patch = doc.add(
        `B_SPLINE_SURFACE_WITH_KNOTS('',1,1,((${a},${b}),(${c},${d})),.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.)`
    )
    const set = doc.add(`GEOMETRIC_SET('',(${patch}))`)
    const related = doc.add(`GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION('',(${set}),${context})`)
    for (const representation of [body, related]) {
        doc.add(`SHAPE_REPRESENTATION_RELATIONSHIP('','',${owner},${representation})`)
    }
    return doc.bytes('CONFIG_CONTROL_DESIGN')
}

test('related geometric surfaces keep their reference representation child and do not become an empty child', async () => {
    const { source, referenceBuild } = await importBoth(buildGeometricPatch())
    assert.equal(source.meshes.length, 2)
    assert.deepEqual(source.root.children[0].children[1].meshes, [1])
    assert.equal(source.meshes[1].brep_faces.length, 1)
    assert.deepEqual(source.root, referenceBuild.root)
    assert.deepEqual(
        source.meshes.map((mesh) => mesh.name),
        referenceBuild.meshes.map((mesh) => mesh.name)
    )
})

test('a shaded solid distinguishes auxiliary curve representations from assigned and mixed geometry', async () => {
    for (const wireOwner of ['related', 'assigned', 'mixed']) {
        const source = createRelatedRepresentationFixture({ shellCount: 0, wireOwner })
        const result = await ReadStepFile(source, null, { includeWires: true })
        assert.equal(result.success, true, wireOwner)
        assert.equal(result.meshes.length, 1, wireOwner)
        assert.equal(result.lines.length, 1, wireOwner)
        assert.ok(result.lines[0].index.array.length > 0)
        assert.equal(result.lines[0].auxiliary === true, wireOwner === 'related', wireOwner)
    }
})

test('related representations group all meshes from a surface model under the owning reference child', async () => {
    const { source, referenceBuild } = await importBoth(createRelatedRepresentationFixture())
    assert.equal(referenceBuild.meshes.length, 3)
    assert.deepEqual(source.root, referenceBuild.root)
    assert.deepEqual(
        source.meshes.map((mesh) => mesh.name),
        referenceBuild.meshes.map((mesh) => mesh.name)
    )
})

test('faceted surface-model shells retain their shared reference chord and registered nodes', async () => {
    const diagnostic = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print() {},
        printErr() {}
    })
    referencePromise ??= referenceFactory({ locateFile: (fileName) => path.join(REFERENCE_DIR, fileName) })
    const stock = await referencePromise
    const original = createRelatedRepresentationFixture()
    const reversed = original.replace(/SHELL_BASED_SURFACE_MODEL\('',\((#\d+),(#\d+)\)\)/, "SHELL_BASED_SURFACE_MODEL('',($2,$1))")
    assert.notEqual(original, reversed)
    for (const source of [original, reversed]) {
        const bytes = new TextEncoder().encode(source)
        const faceIds = [...source.matchAll(/OPEN_SHELL\('',\(#(\d+)\)\)/g)].map((match) => Number(match[1]))
        const topology = diagnostic.TraceStepTopology(bytes, { faceIds }).faces
        const computedFaces = diagnostic.ReadStepFileWithTrace(bytes, null, { faceIds, traceOnly: true, recordOriginalMeshingPass: true })
            .trace.faces
        assert.equal(topology.length, 2)
        const records = new Map()
        const actual = await ReadStepFile(bytes, null, {
            parallelMesh: {
                /**
                 * Reads each physical wire at the public worker boundary used for face discretization.
                 * @param {object[]} jobs Prepared face jobs to clone and inspect.
                 * @param {(job:object)=>object} run Standard job runner.
                 * @returns {Promise<object[]>} Completed jobs in input order.
                 */
                async runMeshJobs(jobs, run) {
                    const batch = structuredClone(jobs)
                    for (const { faces, options } of batch) {
                        for (const face of faces.filter((candidate) => faceIds.includes(candidate.id))) {
                            const surface = AnalyticGeometry.describeSurface(face.surface.entity)
                            const mesh = sampleSingleLoopFace(face, surface, options.meshingSettings)
                            records.set(face.id, { edges: face.bounds[0].edges, mesh })
                        }
                    }
                    return Promise.all(batch.map(run))
                }
            }
        })
        assert.deepEqual(actual, stock.ReadStepFile(bytes, null))
        for (const [i, face] of topology.entries()) {
            const other = topology[1 - i]
            const expected = face.wires[0].edges.find((edge) => other.wires[0].edges.some((mate) => mate.edgeIndex === edge.edgeIndex))
            const { edges, mesh } = records.get(face.sourceId)
            const mateEdges = records.get(other.sourceId).edges
            const shared = edges.find((edge) => mateEdges.some((mate) => mate.id === edge.id))
            assert.ok(shared && expected)
            assert.equal(shared.healedEdgeTolerance, expected.tolerance)
            assert.deepEqual(shared.vertexTolerances, expected.vertexTolerances)
            const reference = computedFaces.find((entry) => entry.faceId === face.sourceId)
            assert.deepEqual(mesh.positions, reference.points)
            assert.deepEqual(mesh.indices, reference.triangles)
        }
    }
})

test('a nominal solid with free boundary edges retains the reference shell label', async () => {
    const { source, referenceBuild } = await importBoth(createRelatedRepresentationFixture({ openSolid: true }))
    assert.equal(referenceBuild.root.children[0].children[0].name, 'SHELL')
    assert.deepEqual(source.root, referenceBuild.root)
})

test('representation ownership survives structured-cloned mesh jobs that complete out of order', async () => {
    const { source, referenceBuild } = await importBoth(createRelatedRepresentationFixture(), {
        parallelMesh: {
            runMeshJobs: async (jobs, runJob) =>
                await Promise.all(jobs.toReversed().map(async (job) => structuredClone(await runJob(structuredClone(job)))))
        }
    })
    assert.deepEqual(source.root, referenceBuild.root)
    assert.deepEqual(
        source.meshes.map((mesh) => mesh.name),
        referenceBuild.meshes.map((mesh) => mesh.name)
    )
})

/**
 * Replaces a tetrahedron face with several polygon wires on its original support plane.
 *
 * @param {number[][][]} loops Additional coplanar polygon coordinate lists.
 * @param {boolean} [curved=false] Whether each loop describes the poles of two quadratic B-spline edges.
 * @returns {string} Synthetic STEP source with intentionally unclassified inner wires.
 */
function createMultipleWireFixture(loops, curved = false) {
    let source = createRelatedRepresentationFixture({ shellCount: 0 })
    let nextId = 1000
    const records = []
    /**
     * Appends a new entity without changing the original fixture's references.
     * @param {string} body Entity body without label or terminator.
     * @returns {string} STEP entity reference.
     */
    function entity(body) {
        const reference = `#${nextId++}`
        records.push(`${reference}=${body};`)
        return reference
    }
    const extraBounds = loops.map((loop) => {
        if (curved) {
            const poles = loop.map((point) => entity(`CARTESIAN_POINT('',(${point.join(',')}))`))
            const firstVertex = entity(`VERTEX_POINT('',${poles[0]})`)
            const lastVertex = entity(`VERTEX_POINT('',${poles[2]})`)
            const firstCurve = entity(
                `B_SPLINE_CURVE_WITH_KNOTS('',2,(${poles.slice(0, 3).join(',')}),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.)`
            )
            const lastCurve = entity(
                `B_SPLINE_CURVE_WITH_KNOTS('',2,(${[poles[2], poles[3], poles[0]].join(',')}),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.)`
            )
            const firstEdge = entity(`EDGE_CURVE('',${firstVertex},${lastVertex},${firstCurve},.T.)`)
            const lastEdge = entity(`EDGE_CURVE('',${lastVertex},${firstVertex},${lastCurve},.T.)`)
            const firstOrientedEdge = entity(`ORIENTED_EDGE('',*,*,${firstEdge},.T.)`)
            const lastOrientedEdge = entity(`ORIENTED_EDGE('',*,*,${lastEdge},.T.)`)
            const edgeLoop = entity(`EDGE_LOOP('',(${firstOrientedEdge},${lastOrientedEdge}))`)
            return entity(`FACE_BOUND('',${edgeLoop},.T.)`)
        }
        const points = loop.map((point) => entity(`CARTESIAN_POINT('',(${point.join(',')}))`))
        const polygon = entity(`POLY_LOOP('',(${points.join(',')}))`)
        return entity(`FACE_BOUND('',${polygon},.T.)`)
    })
    source = source.replace(
        /FACE_SURFACE\('',\((#\d+)\)/,
        (_match, firstBound) => `FACE_SURFACE('',(${[firstBound, ...extraBounds].join(',')})`
    )
    return source.replace('ENDSEC;\nEND-ISO-10303-21;', `${records.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`)
}

test('disjoint planar wires become separate faces according to reference containment rather than bound labels', async () => {
    const { source, referenceBuild } = await importBoth(
        createMultipleWireFixture([
            [
                [4, 0, 0],
                [4, 2, 0],
                [6, 0, 0]
            ]
        ])
    )
    assert.equal(
        referenceBuild.meshes.reduce((count, mesh) => count + mesh.brep_faces.length, 0),
        5
    )
    assert.equal(
        source.meshes.reduce((count, mesh) => count + mesh.brep_faces.length, 0),
        5
    )
    assert.equal(source.meshes.length, referenceBuild.meshes.length)
})

test('contained planar wires remain holes in the reference containing face', async () => {
    const { source, referenceBuild } = await importBoth(
        createMultipleWireFixture([
            [
                [0.2, 0.2, 0],
                [0.6, 0.2, 0],
                [0.2, 0.6, 0]
            ]
        ])
    )
    assert.equal(
        referenceBuild.meshes.reduce((count, mesh) => count + mesh.brep_faces.length, 0),
        4
    )
    assert.equal(
        source.meshes.reduce((count, mesh) => count + mesh.brep_faces.length, 0),
        4
    )
})

test('two-vertex B-spline wires use their curved boundaries for reference face splitting', async () => {
    const { source, referenceBuild } = await importBoth(
        createMultipleWireFixture(
            [
                [
                    [4, 0, 0],
                    [5, 2, 0],
                    [6, 0, 0],
                    [5, -2, 0]
                ]
            ],
            true
        )
    )
    assert.equal(
        referenceBuild.meshes.reduce((count, mesh) => count + mesh.brep_faces.length, 0),
        5
    )
    assert.equal(
        source.meshes.reduce((count, mesh) => count + mesh.brep_faces.length, 0),
        5
    )
    assert.equal(source.meshes.length, referenceBuild.meshes.length)
})

/**
 * Adds an inner circular trim and a disjoint spline loop to one plane of a closed shell.
 * The external loop must produce an extra face even though both were supplied as inner bounds.
 * @returns {Uint8Array} AP203 solid with an intentionally unclassified planar region.
 */
function buildMixedWireShell() {
    const doc = new BoxDocument()
    const context = doc.context()
    const solid = doc.box(context)
    const representation = doc.add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${solid}),${context})`)
    doc.product('Section', representation)
    const frame = doc.frame([3, 3, 0])
    const circle = doc.add(`CIRCLE('',${frame},1.)`)
    const point = doc.point([4, 3, 0])
    const vertex = doc.add(`VERTEX_POINT('',${point})`)
    const edge = doc.add(`EDGE_CURVE('',${vertex},${vertex},${circle},.T.)`)
    const circularUse = doc.add(`ORIENTED_EDGE('',*,*,${edge},.T.)`)
    const circleLoop = doc.add(`EDGE_LOOP('',(${circularUse}))`)
    const hole = doc.add(`FACE_BOUND('',${circleLoop},.T.)`)
    const poles = [
        [12, 2, 0],
        [14, 4, 0],
        [16, 2, 0],
        [14, 0, 0]
    ].map((xyz) => doc.point(xyz))
    const first = doc.add(`VERTEX_POINT('',${poles[0]})`)
    const last = doc.add(`VERTEX_POINT('',${poles[2]})`)
    const arcs = [
        [first, last, poles[0], poles[1], poles[2]],
        [last, first, poles[2], poles[3], poles[0]]
    ].map(([from, to, a, b, c]) => {
        const curve = doc.add(`B_SPLINE_CURVE_WITH_KNOTS('',2,(${a},${b},${c}),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.)`)
        const arc = doc.add(`EDGE_CURVE('',${from},${to},${curve},.T.)`)
        return doc.add(`ORIENTED_EDGE('',*,*,${arc},.T.)`)
    })
    const splineLoop = doc.add(`EDGE_LOOP('',(${arcs.join(',')}))`)
    const island = doc.add(`FACE_BOUND('',${splineLoop},.T.)`)
    const text = new TextDecoder().decode(doc.bytes('CONFIG_CONTROL_DESIGN'))
    return new TextEncoder().encode(text.replace(/ADVANCED_FACE\('',\((#\d+)\)/, `ADVANCED_FACE('',($1,${hole},${island})`))
}

test('planar wire healing retains the reference transferred face count for the AP203 mixed shell', async () => {
    const bytes = buildMixedWireShell()
    const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const representation = [...document.entities.values()].find((entity) => entity.name === 'ADVANCED_BREP_SHAPE_REPRESENTATION')
    const topology = PlanarTopology.build(document, representation)
    referencePromise ??= referenceFactory({ locateFile: (fileName) => path.join(REFERENCE_DIR, fileName) })
    const referenceBuild = (await referencePromise).ReadStepFile(materializeClosedSplineTrims(bytes), null)
    assert.equal(referenceBuild.success, true)
    assert.equal(topology.faces.length, 7)
    assert.deepEqual(
        topology.groups.map((group) => group.faces.length),
        [6, 1]
    )
    assert.equal(topology.groups[0].faces.length, referenceBuild.meshes[0].brep_faces.length)
    assert.equal(
        topology.faces.length,
        referenceBuild.meshes.reduce((count, mesh) => count + mesh.brep_faces.length, 0)
    )
})

test('referenced related representations preserve reference mesh labels beneath occurrence labels', async () => {
    const { source, referenceBuild } = await importBoth(buildBoxAssembly({ related: true, separate: true }))
    assert.equal(source.root.children[0].children[1].name, 'Row')
    assert.equal(source.meshes[1].name, 'Row part 1')
    assert.deepEqual(source.root, referenceBuild.root)
    assert.deepEqual(
        source.meshes.map((mesh) => mesh.name),
        referenceBuild.meshes.map((mesh) => mesh.name)
    )
})

test('an auxiliary representation without transferred meshes retains the reference compound siblings', async () => {
    const exchange = createRelatedRepresentationFixture({ emptyPosition: 'between', shellCount: 1 })
    // Keep an explicit reversed occurrence on the open shell while the point-only representation contributes no triangles.
    const oriented = exchange.replace(/OPEN_SHELL\('',\((#\d+)\)\)/, "OPEN_SHELL('',(#900))")
    const face = /OPEN_SHELL\('',\((#\d+)\)\)/.exec(exchange)[1]
    const bytes = new TextEncoder().encode(oriented.replace('ENDSEC;\nEND-ISO', `#900=ORIENTED_FACE('',*,${face},.F.);\nENDSEC;\nEND-ISO`))
    const { source, referenceBuild } = await importBoth(bytes, null, materializeFaceOccurrences(bytes))
    assert.deepEqual(source.root, referenceBuild.root)
    assert.deepEqual(
        source.meshes.map((mesh) => mesh.name),
        referenceBuild.meshes.map((mesh) => mesh.name)
    )
})

for (const emptyPosition of ['before', 'between', 'after']) {
    test(`related shape binders retain an empty geometric compound ${emptyPosition} meshable children`, async () => {
        const { source, referenceBuild } = await importBoth(createRelatedRepresentationFixture({ emptyPosition }))
        assert.deepEqual(source.root, referenceBuild.root)
        assert.deepEqual(
            source.meshes.map((mesh) => mesh.name),
            referenceBuild.meshes.map((mesh) => mesh.name)
        )
    })
}
