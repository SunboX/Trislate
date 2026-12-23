import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { FaceComparison } from './surface-mesh-comparison.mjs'
import { REFERENCE_DIR, REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceFactory = require(REFERENCE_MODULE)
let referencePromise = null

/**
 * Creates a synthetic planar cap bounded by a nonperiodic conic and its chord.
 *
 * @param {object} [options] Curve orientation and STEP length-unit options.
 * @returns {Uint8Array} Self-contained generic STEP document.
 */
function buildNonperiodicConicCapStep({
    start = -0.8,
    end = 0.6,
    unit = '.MILLI.',
    reverse = false,
    kind = 'hyperbola',
    trimmed = false,
    endpointOffset = 0
} = {}) {
    const first = kind === 'parabola' ? [(start * start) / 2, start, 0] : [2 * Math.cosh(start), Math.sinh(start), 0]
    const last = kind === 'parabola' ? [(end * end) / 2, end, 0] : [2 * Math.cosh(end), Math.sinh(end), 0]
    for (const [point, factor] of [
        [first, 1],
        [last, -0.7]
    ]) {
        point[0] += endpointOffset * factor
        point[1] -= endpointOffset * 0.37 * factor
    }
    const chord = first.map((value, axis) => value - last[axis])
    const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Synthetic conic cap'),'2;1');
FILE_NAME('synthetic','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=APPLICATION_CONTEXT('mechanical design');
#2=PRODUCT_CONTEXT('',#1,'mechanical');
#3=PRODUCT('conic-cap','conic-cap','',(#2));
#4=PRODUCT_DEFINITION_FORMATION('','',#3);
#5=PRODUCT_DEFINITION_CONTEXT('',#1,'design');
#6=PRODUCT_DEFINITION('','',#4,#5);
#7=PRODUCT_DEFINITION_SHAPE('','',#6);
#8=SHAPE_DEFINITION_REPRESENTATION(#7,#9);
#9=MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(#10),#40);
#10=SHELL_BASED_SURFACE_MODEL('',(#11));
#11=OPEN_SHELL('',(#12));
#12=ADVANCED_FACE('',(#13),#30,.T.);
#13=FACE_OUTER_BOUND('',#14,.T.);
#14=EDGE_LOOP('',(#15,#16));
#15=ORIENTED_EDGE('',*,*,#17,.T.);
#16=ORIENTED_EDGE('',*,*,#18,.T.);
#17=EDGE_CURVE('',#${reverse ? 21 : 20},#${reverse ? 20 : 21},#29,.${reverse ? 'F' : 'T'}.);
#18=EDGE_CURVE('',#${reverse ? 20 : 21},#${reverse ? 21 : 20},#25,.${reverse ? 'F' : 'T'}.);
#20=VERTEX_POINT('',#22);
#21=VERTEX_POINT('',#23);
#22=CARTESIAN_POINT('',(${first.join(',')}));
#23=CARTESIAN_POINT('',(${last.join(',')}));
#25=LINE('',#23,#26);
#26=VECTOR('',#27,${Math.hypot(...chord)});
#27=DIRECTION('',(${chord.join(',')}));
#${trimmed ? 28 : 29}=${kind === 'parabola' ? "PARABOLA('',#31,0.5)" : "HYPERBOLA('',#31,2.,1.)"};
${trimmed ? `#29=TRIMMED_CURVE('',#28,(PARAMETER_VALUE(${start})),(PARAMETER_VALUE(${end})),.T.,.PARAMETER.);` : ''}
#30=PLANE('',#31);
#31=AXIS2_PLACEMENT_3D('',#32,#33,#34);
#32=CARTESIAN_POINT('',(0.,0.,0.));
#33=DIRECTION('',(0.,0.,1.));
#34=DIRECTION('',(1.,0.,0.));
#40=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#44))GLOBAL_UNIT_ASSIGNED_CONTEXT((#41,#42,#43))REPRESENTATION_CONTEXT('',''));
#41=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(${unit},.METRE.));
#42=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#43=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT());
#44=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),#41,'','');
ENDSEC;
END-ISO-10303-21;`
    return new TextEncoder().encode(source)
}

/**
 * Collects sorted coordinates independent of triangulation vertex order.
 *
 * @param {object} result Import result.
 * @returns {number[][]} Sorted rounded points.
 */
function collectPositions(result) {
    return (result.meshes ?? [])
        .flatMap((mesh) => {
            const positions = mesh.attributes.position.array
            return Array.from({ length: positions.length / 3 }, (_, index) =>
                positions.slice(index * 3, index * 3 + 3).map((value) => Number(value.toFixed(7)))
            )
        })
        .sort((left, right) => left[0] - right[0] || left[1] - right[1] || left[2] - right[2])
}

for (const options of [
    {},
    { start: -1.1, end: -0.7 },
    { start: 1.71, end: 1.84, parameters: { linearDeflectionType: 'absolute_value', linearDeflection: 0.14 } },
    { start: -1.87, end: -1.71, parameters: { linearDeflectionType: 'absolute_value', linearDeflection: 0.14 } },
    { reverse: true },
    { unit: '.CENTI.' },
    { trimmed: true },
    { kind: 'parabola' },
    { kind: 'parabola', reverse: true },
    { kind: 'parabola', unit: '.CENTI.' },
    { kind: 'parabola', trimmed: true },
    { endpointOffset: 0.000003 },
    { endpointOffset: 0.000003, unit: '.CENTI.', reverse: true },
    { kind: 'parabola', endpointOffset: 0.000003 },
    { kind: 'parabola', endpointOffset: 0.000003, unit: '.CENTI.', reverse: true },
    {
        endpointOffset: 0.000003,
        parameters: { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.003, angularDeflection: 0.39 }
    }
]) {
    test(`nonperiodic conic cap retains reference geometry ${JSON.stringify(options)}`, async () => {
        const bytes = buildNonperiodicConicCapStep(options)
        referencePromise ??= referenceFactory({ locateFile: (file) => path.join(REFERENCE_DIR, file) })
        const parameters = options.parameters ?? null
        const referenceBuild = (await referencePromise).ReadStepFile(bytes, parameters)
        const actual = await ReadStepFile(bytes, parameters)

        if (options.trimmed) {
            const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
            assert.deepEqual(AnalyticGeometry.describeCurve(linked.entities.get(29)).domain, [-0.8, 0.6])
        }

        assert.equal(referenceBuild.success, true)
        assert.equal(referenceBuild.meshes.length, 1)
        assert.equal(actual.success, true)
        assert.equal(actual.meshes.length, referenceBuild.meshes.length)
        assert.equal(actual.meshes[0].brep_faces.length, referenceBuild.meshes[0].brep_faces.length)
        assert.equal(actual.meshes[0].index.array.length, referenceBuild.meshes[0].index.array.length)
        assert.deepEqual(collectPositions(actual), collectPositions(referenceBuild))
        const parity = FaceComparison.compareFaceParity(
            FaceComparison.buildFaceParityInput(actual),
            FaceComparison.buildFaceParityInput(referenceBuild)
        )
        assert.equal(parity.allMatch, true, JSON.stringify(parity))
    })
}

test('adjacent conic intersections retain reference repaired edge tolerances across trims, orientations and units', async () => {
    const diagnostic = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print: () => {},
        printErr: () => {}
    })
    for (const kind of ['hyperbola', 'parabola']) {
        for (const variant of [
            {},
            { reverse: true },
            { start: -1.2, end: 0.31, endpointOffset: 8e-6 },
            { unit: '.CENTI.', reverse: true },
            { start: -0.37, end: 1.3, endpointOffset: 1.2e-6 }
        ]) {
            const options = { kind, endpointOffset: 3e-6, ...variant }
            const bytes = buildNonperiodicConicCapStep(options)
            const topology = diagnostic.TraceStepTopology(bytes, { faceIds: [12] })
            assert.equal(topology.success, true)
            const expected = topology.faces[0].wires.flatMap((wire) => wire.edges)
            const actual = []
            await ReadStepFile(bytes, null, {
                parallelMesh: {
                    /** Captures transferred tolerances before any meshing can change the topology. */
                    async runMeshJobs(jobs) {
                        for (const job of jobs) {
                            const scale = job.options.meshingSettings.lengthUnitScale
                            for (const face of job.faces) {
                                for (const edge of face.bounds.flatMap((bound) => bound.edges)) {
                                    actual.push({ id: edge.id, tolerance: (edge.healedEdgeTolerance ?? 1e-7 / scale) * scale })
                                }
                            }
                        }
                        return []
                    }
                }
            })
            assert.equal(actual.length, expected.length)
            for (const edge of actual) {
                const reference = expected.find((entry) => entry.sourceId === edge.id)
                assert.ok(reference)
                assert.ok(Math.abs(edge.tolerance - reference.tolerance) < 1e-14,
                    JSON.stringify({ options, edge, referenceTolerance: reference.tolerance }))
            }
        }
    }
})
