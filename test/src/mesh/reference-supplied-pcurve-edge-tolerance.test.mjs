import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { StoredPcurveGeometry } from '../../../src/mesh/sampler/pcurves/stored/geometry.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildPeriodicBsplineStoredPcurvesFixture } from '../helpers/periodic-bspline-stored-pcurves-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const silent = { print() {}, printErr() {} }
const stockReady = require(path.resolve(REFERENCE_MODULE))({ ...silent })
const traceReady = require(REFERENCE_DIAGNOSTIC_MODULE)({ ...silent })

for (const { offset, precision, unit, swapped, reversed, retained } of [
    { offset: 3e-8, precision: 1e-9, unit: 'millimeter', retained: true },
    { offset: 6e-9, precision: 1e-9, unit: 'millimeter', retained: true },
    { offset: 3e-8, precision: 1e-9, unit: 'inch', retained: true },
    { offset: 3e-7, precision: 1e-9, unit: 'millimeter', retained: false },
    { offset: -2e-8, precision: 1e-9, unit: 'millimeter', swapped: true, reversed: true, retained: true },
    { offset: 3e-8, precision: 1e-7, unit: 'millimeter', retained: true }
]) {
    test(`reference supplied pcurve edge tolerance at ${offset} and read precision ${precision} in ${unit}`, async () => {
        const bytes = buildPeriodicBsplineStoredPcurvesFixture({
            interiorPoleOffset: offset,
            readUncertainty: precision,
            uvSwapped: swapped,
            reverseFace: reversed,
            reversed
        })
        const parameters = { linearUnit: unit }
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const faces = PlanarTopology.build(linked, SemanticDocumentBuilder.build(linked).roots[0].representation).faces
        const face = faces.find((owner) => owner.bounds.some((wire) => wire.edges.some((edge) => edge.id === 10050)))
        const edge = face.bounds.flatMap((wire) => wire.edges).find((candidate) => candidate.id === 10050)
        const source = StoredPcurveGeometry.describePcurve2d(edge.pcurve.curve)
        const middle = Math.floor(source.controlPoints.length / 2)
        const topology = (await traceReady).TraceStepTopology(bytes, { ...parameters, faceIds: [face.id] })
        const physical = topology.faces[0].wires.flatMap((wire) => wire.edges).find((candidate) => candidate.sourceId === edge.id)
        const reference = physical.pcurveBspline.controlPoints[middle]
        if (retained) assert.deepEqual(reference, source.controlPoints[middle])
        else assert.notDeepEqual(reference, source.controlPoints[middle])
        const expected = (await stockReady).ReadStepFile(bytes, parameters)
        assert.equal(expected.success, true)
        assert.equal(isDeepStrictEqual(await ReadStepFile(bytes, parameters), expected), true, 'Complete public buffers and hierarchy')
    })
}
