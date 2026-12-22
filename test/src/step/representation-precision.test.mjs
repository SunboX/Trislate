import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { StepUnits } from '../../../src/assembly/semantic-builder/units.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { parseStep } from '../../../src/step/parser.mjs'
import { resolveFaceRepairSettings } from '../../../src/mesh/sampler/wires/face-topology-repair-precision.mjs'

const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('synthetic'),'2;1');
FILE_NAME('synthetic','','',(''),(''),'','');
FILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));
ENDSEC;
DATA;
#1=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#2=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(0.001),#1,'','');
#3=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(0.0623456789),#1,'','');
#4=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(0.08),#1,'','');
#5=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#2))GLOBAL_UNIT_ASSIGNED_CONTEXT((#1))REPRESENTATION_CONTEXT('',''));
#6=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#3,#4))GLOBAL_UNIT_ASSIGNED_CONTEXT((#1))REPRESENTATION_CONTEXT('',''));
#7=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#1))REPRESENTATION_CONTEXT('',''));
#8=SHAPE_REPRESENTATION('',(),#5);
#9=SHAPE_REPRESENTATION('',(),#6);
#10=SHAPE_REPRESENTATION('',(),#7);
ENDSEC;
END-ISO-10303-21;`

test('representation transfer precision excludes uncertainties from other contexts', () => {
    const linked = StepEntityLinker.link(parseStep(source))
    const unit = { name: 'millimeter', scale: 1 }
    assert.equal(StepUnits.resolveLengthPrecision(linked, unit), 0.001)
    assert.equal(StepUnits.resolveRepresentationLengthPrecision(linked.entities.get(8), linked.entities, unit), 0.001)
    assert.equal(StepUnits.resolveRepresentationLengthPrecision(linked.entities.get(9), linked.entities, unit), 0.0623456789)
    assert.equal(StepUnits.resolveRepresentationLengthPrecision(linked.entities.get(10), linked.entities, unit), null)
})

for (const scale of [1, 25.4, 1000]) {
    test(`face projection retains its representation precision and reference serialization at scale ${scale}`, () => {
        const settings = { lengthUnitScale: scale, modelPrecision: 0.001 / scale, repairPrecision: 0.001 / scale }
        const face = { bounds: [], representationPrecision: 0.0623456789 / scale }
        const resolved = resolveFaceRepairSettings(face, settings)
        assert.equal(resolved.modelPrecision, face.representationPrecision)
        assert.equal(resolved.workingRepairPrecision, 0.0623457)
        assert.equal(resolved.repairPrecision, 0.0623457 / scale)
        const defaultFace = { bounds: [], representationPrecision: null }
        const fallback = resolveFaceRepairSettings(defaultFace, resolved)
        assert.equal(fallback.modelPrecision, 0.001 / scale)
        assert.equal(fallback.workingRepairPrecision, 0.001)
    })
}

test('an edge cannot reduce the saved precision at or below the linear tolerance', () => {
    for (const precision of [1e-9, 1e-7]) {
        const settings = { lengthUnitScale: 25.4, workingRepairPrecision: precision, repairPrecision: precision / 25.4 }
        const edge = {
            /** @returns {never} Fails if the unused 3D curve is requested. */
            get curve() {
                assert.fail('TopologyRepair cannot use this edge measurement at the saved precision')
            }
        }
        assert.equal(resolveFaceRepairSettings({ bounds: [{ edges: [edge] }] }, settings), settings)
    }
})
