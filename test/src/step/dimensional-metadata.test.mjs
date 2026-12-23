import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { BoxDocument } from '../../helpers/box.mjs'

test('AP242 dimensional metadata links to the product without creating a second shape or changing its units', async () => {
    const doc = new BoxDocument()
    const context = doc.context('millimeter')
    const solid = doc.box(context, { size: [11, 8, 2], color: [0.2, 0.4, 0.7] })
    const representation = doc.add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${solid}),${context})`)
    const product = doc.product('Plate', representation)
    const schema = 'AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF'
    const plain = doc.bytes(schema)

    // The feature has its own measurement unit. Only the shape context sets the model scale.
    const shape = doc.add(`PRODUCT_DEFINITION_SHAPE('dimensions','',${product})`)
    const aspect = doc.add(`SHAPE_ASPECT('thickness','',${shape},.T.)`)
    const size = doc.add(`DIMENSIONAL_SIZE(${aspect},'thickness')`)
    const unit = doc.add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.CENTI.,.METRE.))')
    const measure = doc.add(
        `(LENGTH_MEASURE_WITH_UNIT()MEASURE_REPRESENTATION_ITEM()MEASURE_WITH_UNIT(LENGTH_MEASURE(0.2),${unit})REPRESENTATION_ITEM('nominal'))`
    )
    const dimensions = doc.add(`SHAPE_DIMENSION_REPRESENTATION('',(${measure}),${context})`)
    const characteristic = doc.add(`DIMENSIONAL_CHARACTERISTIC_REPRESENTATION(${size},${dimensions})`)
    const annotated = doc.bytes(schema)
    const { entities } = StepEntityLinker.link(parseStep(new TextDecoder().decode(annotated)))
    const relation = entities.get(Number(characteristic.slice(1)))
    const feature = relation.linkedArgs[0].linkedArgs[0]
    assert.equal(feature.name, 'SHAPE_ASPECT')
    assert.equal(feature.linkedArgs[2].linkedArgs[2].id, Number(product.slice(1)))
    for (const linearUnit of ['millimeter', 'inch']) {
        const expected = await ReadStepFile(plain, { linearUnit })
        const actual = await ReadStepFile(annotated, { linearUnit })
        assert.equal(actual.success, true)
        assert.equal(actual.meshes.length, 1)
        assert.equal(actual.meshes[0].brep_faces.length, 6)
        assert.deepEqual(actual, expected)
        const z = actual.meshes[0].attributes.position.array.filter((_, index) => index % 3 === 2)
        assert.ok(Math.abs(Math.max(...z) - (linearUnit === 'inch' ? 2 / 25.4 : 2)) < 1e-7)
    }
})
