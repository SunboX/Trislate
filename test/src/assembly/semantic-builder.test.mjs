import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { StepPlacements } from '../../../src/assembly/semantic-builder/placements.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

import { parseStep } from '../../../src/step/parser.mjs'
import { buildBoxFixture } from '../../helpers/box.mjs'
import { buildBoxAssembly } from '../../helpers/box-assembly.mjs'

test('near-unit STEP frames use two-stage orthonormalization', () => {
    const placement = StepPlacements.resolveAxisPlacement(
        {
            id: 4,
            name: 'AXIS2_PLACEMENT_3D',
            linkedArgs: [
                '',
                { name: 'CARTESIAN_POINT', linkedArgs: ['', [1.25, -2.5, 3.75]] },
                { name: 'DIRECTION', linkedArgs: ['', [-0.281863658575975, -0.955640631239922, 0.085462634510818]] },
                { name: 'DIRECTION', linkedArgs: ['', [0.701796126292404, -0.144611631444967, 0.697545463157636]] }
            ]
        },
        new Map()
    )

    assert.deepEqual(placement.xAxis, [0.7017961262924041, -0.1446116314449675, 0.6975454631576361])
    assert.deepEqual(placement.yAxis, [-0.6542438957263127, 0.2565900621111199, 0.7114256566435242])
    assert.deepEqual(placement.zAxis, [-0.281863658575975, -0.955640631239922, 0.085462634510818])
})

test('normalizes STEP direction ratios through both reference direction wrappers', () => {
    const placement = StepPlacements.resolveAxisPlacement(
        {
            id: 2675,
            name: 'AXIS2_PLACEMENT_3D',
            linkedArgs: [
                '',
                { name: 'CARTESIAN_POINT', linkedArgs: ['', [-5.11897733315766, -39.4228456540105, 110.693291033665]] },
                { name: 'DIRECTION', linkedArgs: ['', [-0.636865651049719, 0.0429051056064538, 0.7697800298955]] },
                { name: 'DIRECTION', linkedArgs: ['', [0.218764229789835, -0.947355614296334, 0.233793823326615]] }
            ]
        },
        new Map()
    )

    assert.deepEqual(placement.matrix, [
        [0.21876422978983506, 0.7392863817746664, -0.636865651049719, -5.11897733315766],
        [-0.9473556142963339, 0.3172955908519927, 0.0429051056064538, -39.4228456540105],
        [0.2337938233266148, 0.5939521476923937, 0.7697800298954999, 110.693291033665],
        [0, 0, 0, 1]
    ])
})

/**
 * Parses the exchange and resolves its linked representation, product and occurrence records.
 * @param {Uint8Array} bytes Generated ISO 10303-21 document.
 * @returns {ReturnType<typeof SemanticDocumentBuilder.build>} Product tree with document-unit placements.
 */
function buildSemanticDocument(bytes) {
    return SemanticDocumentBuilder.build(StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes))))
}

test('builds named assembly roots and preserves declared units', () => {
    const doc = buildSemanticDocument(buildBoxAssembly({ name: 'Frame', unit: 'inch' }))
    assert.equal(doc.roots.length, 1)
    assert.equal(doc.roots[0].name, 'Frame')
    assert.equal(doc.units.length.name, 'inch')
})

test('maps conversion-based inch units to the public unit vocabulary', () => {
    const doc = buildSemanticDocument(buildBoxFixture({ unit: 'inch' }))
    assert.equal(doc.units.length.name, 'inch')
    assert.equal(doc.units.length.scale, 25.4)
    assert.equal(doc.units.length.unitConversionFactor, 25.4)
})

test('maps conversion-based millimetre units to the public unit vocabulary', () => {
    const doc = buildSemanticDocument(buildBoxFixture({ unit: 'convertedMillimeter' }))
    assert.equal(doc.units.length.name, 'millimeter')
    assert.equal(doc.units.length.scale, 1)
})

test('derives assembly instance transforms from context-dependent shape representations', () => {
    const origin = [0.375, -0.8125, 2.125]
    const doc = buildSemanticDocument(
        buildBoxAssembly({
            schema: 'AUTOMOTIVE_DESIGN',
            groups: [{ name: 'Insert', count: 1, positions: [[0, 0, 0], origin] }]
        })
    )
    const instance = doc.roots[0].children.find((node) => node.instanceName === 'Slot 1.2')
    assert.equal(doc.units.length.name, 'inch')
    assert.ok(doc.nodes.has(instance.id))
    assert.deepEqual(instance.placement.transform.translation, origin)
    assert.equal(instance.placement.transform.matrix[3][3], 1)
    assert.deepEqual(instance.placement.transform.sourcePlacement.origin, [0, 0, 0])
    assert.deepEqual(instance.placement.transform.targetPlacement.origin, origin)
})

test('indexes occurrences and normalizes both placement frames into document units', () => {
    const doc = buildSemanticDocument(
        buildBoxAssembly({
            unit: 'inch',
            partUnit: 'millimeter',
            partOrigin: [25.4, 12.7, 0],
            groups: [{ name: 'Spacer', count: 1, positions: [[2, -1, 0.5]] }]
        })
    )
    const [instance] = doc.roots[0].children
    assert.ok(doc.nodes.has(instance.id))
    assert.equal(doc.units.length.name, 'millimeter')
    const { sourcePlacement, targetPlacement, translation } = instance.placement.transform
    assert.deepEqual(sourcePlacement.origin, [25.4, 12.7, 0])
    assert.deepEqual(targetPlacement.origin, [50.8, -25.4, 12.7])
    assert.deepEqual(
        translation.map((v) => Number(v.toFixed(9))),
        [25.4, -38.1, 12.7]
    )
})

test('resolves assembly transforms when definition shapes precede assembly occurrences', () => {
    const position = [8.25, -0.625, -2.5]
    const bytes = buildBoxAssembly({
        unit: 'millimeter',
        forward: true,
        groups: [{ name: 'Contact', count: 1, positions: [position] }]
    })
    const text = new TextDecoder().decode(bytes)
    const usage = /(#\d+)=NEXT_ASSEMBLY_USAGE_OCCURRENCE/.exec(text)
    assert.ok(text.slice(0, usage.index).includes(`PRODUCT_DEFINITION_SHAPE('','',${usage[1]})`))
    const [contact] = buildSemanticDocument(bytes).roots[0].children
    assert.equal(contact.instanceName, 'Slot 1.1')
    assert.deepEqual(contact.placement.transform.translation, position)
})

test('builds mapped-item assemblies as child instances of the owning product', () => {
    const doc = buildSemanticDocument(
        buildBoxAssembly({
            name: 'Case',
            mode: 'mapped',
            unit: 'convertedMillimeter',
            groups: [
                {
                    name: 'Foot',
                    count: 1,
                    positions: [
                        [0, 0, 0],
                        [6, 0, 0]
                    ]
                },
                { name: 'Lid', count: 1, positions: [[0, 0, 4.75]] }
            ]
        })
    )
    assert.equal(doc.roots.length, 1)
    assert.equal(doc.roots[0].name, 'Case')
    assert.deepEqual(
        doc.roots[0].children.map((node) => ({
            name: node.name,
            kind: node.kind,
            origin: node.placement.transform.translation
        })),
        [
            { name: 'Foot', kind: 'instance', origin: [0, 0, 0] },
            { name: 'Foot', kind: 'instance', origin: [6, 0, 0] },
            { name: 'Lid', kind: 'instance', origin: [0, 0, 4.75] }
        ]
    )
})

test('merges mapped placements into AP203 occurrences without duplicating repeated products', () => {
    const positions = [
        [-3.5, 2, 1],
        [2, -1.5, 4],
        [7, 0, 1],
        [1.5, 6, 0],
        [8, 4, 2],
        [0, 0, 0],
        [3, -1, 1.5]
    ]
    const bytes = buildBoxAssembly({
        name: 'Grid',
        mode: 'combined',
        unit: 'millimeter',
        groups: [
            { name: 'Column', count: 1, positions: positions.slice(0, 4) },
            { name: 'Rail', count: 1, positions: positions.slice(4) }
        ]
    })
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const usages = [...linked.entities.values()].filter((e) => e.name === 'NEXT_ASSEMBLY_USAGE_OCCURRENCE')
    const root = SemanticDocumentBuilder.build(linked).roots[0]
    assert.equal(root.name, 'Grid')
    assert.equal(root.children.length, 7)
    assert.deepEqual(
        root.children.map((node) => node.id),
        usages.map((usage) => usage.id)
    )
    // Each usage points to a product definition, whose formation points to the underlying PRODUCT.
    assert.deepEqual(
        root.children.map((node) => node.reference.id),
        usages.map((usage) => usage.linkedArgs[4].linkedArgs[2].linkedArgs[2].id)
    )
    assert.deepEqual(
        root.children.map((node) => node.placement.transform.translation),
        positions
    )
})

test('inherits colors from styled representation items', () => {
    const doc = buildSemanticDocument(buildBoxFixture({ color: [1, 0.6, 0], colorName: 'Amber' }))
    assert.equal(doc.roots[0].color.name, 'Amber')
})

test('keeps reference container and standalone style order for forward colour references', () => {
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;
        #1=DRAUGHTING_MODEL('',(#2,#3),$);
        #2=STYLED_ITEM('',(#4),#5);
        #3=STYLED_ITEM('',(#4),#6);
        #4=PRESENTATION_STYLE_ASSIGNMENT((#7));
        #5=SHAPE_REPRESENTATION('',(),$);
        #6=CARTESIAN_POINT('',(0.,0.,0.));
        #7=COLOUR_RGB('Blue',0.,0.,1.);
        ENDSEC;END-ISO-10303-21;`
    const document = SemanticDocumentBuilder.build(StepEntityLinker.link(parseStep(source)))
    const representationStyle = document.styles.get(5)
    const pointStyle = document.styles.get(6)
    assert.equal(representationStyle.color, document.colors.get(7))
    assert.equal(pointStyle.color, representationStyle.color)
    assert.deepEqual([representationStyle.rootOrder, representationStyle.leafOrder], [1, 2])
    assert.deepEqual([pointStyle.rootOrder, pointStyle.leafOrder], [null, 1])
})
