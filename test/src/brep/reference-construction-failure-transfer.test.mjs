import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { BsplineCurveConstruction } from '../../../src/brep/curves/bspline-curve-construction.mjs'
import { ReadStepFile } from '../../../src/index.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = createRequire(import.meta.url)(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })

/**
 * Builds two independent unit-height rectangles of one representation. Only the first one varies.
 * @param {{curve?: string, declarations?: string, start?: string, end?: string, sense?: string, support?: string, item?: string}}
 *     [options={}] Its bottom edge, support surface and shape item as STEP references, with the entities they need.
 * @returns {Uint8Array} STEP exchange.
 */
function rectangles(options = {}) {
    const { curve = '#60', declarations = '', start = '#31', end = '#32', sense = '.T.', support = '#70', item = '#10' } = options
    const line = (id, point, direction) => `#${id}=LINE('',#${point},#${id + 1}); #${id + 1}=VECTOR('',#${direction},1.);`
    return new TextEncoder().encode(`ISO-10303-21;HEADER;
FILE_DESCRIPTION(('Synthetic edge transfer'),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));ENDSEC;DATA;
#1=APPLICATION_CONTEXT('mechanical design'); #2=PRODUCT_CONTEXT('',#1,'mechanical'); #3=PRODUCT_DEFINITION_CONTEXT('',#1,'design');
#4=PRODUCT('part','part','',(#2)); #5=PRODUCT_DEFINITION_FORMATION('','',#4); #6=PRODUCT_DEFINITION('','',#5,#3);
#7=PRODUCT_DEFINITION_SHAPE('','',#6); #8=SHAPE_DEFINITION_REPRESENTATION(#7,#9);
#9=MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(${item},#110),#40);
#10=SHELL_BASED_SURFACE_MODEL('',(#11)); #11=OPEN_SHELL('',(#12)); #12=ADVANCED_FACE('',(#13),${support},.T.);
#13=FACE_OUTER_BOUND('',#14,.T.); #14=EDGE_LOOP('',(#15,#16,#17,#18));
#15=ORIENTED_EDGE('',*,*,#25,.T.); #16=ORIENTED_EDGE('',*,*,#26,.T.); #17=ORIENTED_EDGE('',*,*,#27,.T.); #18=ORIENTED_EDGE('',*,*,#28,.T.);
#21=CARTESIAN_POINT('',(0.,0.,0.)); #22=CARTESIAN_POINT('',(4.,0.,0.)); #23=CARTESIAN_POINT('',(4.,1.,0.)); #24=CARTESIAN_POINT('',(0.,1.,0.));
#25=EDGE_CURVE('',${start},${end},${curve},${sense}); #26=EDGE_CURVE('',#32,#33,#62,.T.); #27=EDGE_CURVE('',#33,#34,#64,.T.); #28=EDGE_CURVE('',#34,#31,#66,.T.);
#31=VERTEX_POINT('',#21); #32=VERTEX_POINT('',#22); #33=VERTEX_POINT('',#23); #34=VERTEX_POINT('',#24);
#50=DIRECTION('',(1.,0.,0.)); #51=DIRECTION('',(0.,1.,0.)); #52=DIRECTION('',(-1.,0.,0.)); #53=DIRECTION('',(0.,-1.,0.)); #54=DIRECTION('',(0.,0.,1.));
${line(60, 21, 50)} ${line(62, 22, 51)} ${line(64, 23, 52)} ${line(66, 24, 53)}
#70=PLANE('',#71); #71=AXIS2_PLACEMENT_3D('',#21,#54,#50);
#110=SHELL_BASED_SURFACE_MODEL('',(#111)); #111=OPEN_SHELL('',(#112)); #112=ADVANCED_FACE('',(#113),#70,.T.);
#113=FACE_OUTER_BOUND('',#114,.T.); #114=EDGE_LOOP('',(#115,#16,#17,#18)); #115=ORIENTED_EDGE('',*,*,#125,.T.); #125=EDGE_CURVE('',#31,#32,#60,.T.);
#80=CARTESIAN_POINT('',(1.,0.,0.)); #81=CARTESIAN_POINT('',(2.,0.,0.)); #82=CARTESIAN_POINT('',(3.,0.,0.)); ${declarations}
#40=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#44))GLOBAL_UNIT_ASSIGNED_CONTEXT((#41,#42,#43))REPRESENTATION_CONTEXT('',''));
#41=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.)); #42=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#43=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT()); #44=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-6),#41,'','');ENDSEC;END-ISO-10303-21;`)
}

/**
 * Counts triangles of every mesh.
 * @param {{meshes: {index: {array: number[]}}[]}} result Public import result.
 * @returns {number[]} Triangles in mesh order.
 */
function triangleCounts(result) {
    return result.meshes.map((mesh) => mesh.index.array.length / 3)
}

/**
 * Compares the complete public result with the reference one.
 * @param {object} options Varying edge of {@link rectangles}.
 * @param {number[]} triangles Expected triangles of each shell. A shell that lost its face stays without triangles.
 * @returns {Promise<void>}
 */
async function compareTransfer(options, triangles) {
    const bytes = rectangles(options)
    const original = (await reference).ReadStepFile(bytes, {})
    assert.deepStrictEqual(triangleCounts(original), triangles)
    assert.deepStrictEqual(await ReadStepFile(bytes, {}), original)
}

/**
 * Writes a plain B-spline edge curve.
 * @param {number} degree Curve degree.
 * @param {string} poles STEP references of the control points.
 * @param {string} multiplicities Knot multiplicities.
 * @param {string} knots Knot values.
 * @returns {{curve: string, declarations: string}} Edge geometry for {@link rectangles}.
 */
function spline(degree, poles, multiplicities, knots) {
    return {
        curve: '#90',
        declarations: `#90=B_SPLINE_CURVE_WITH_KNOTS('',${degree},(${poles}),.UNSPECIFIED.,.F.,.F.,(${multiplicities}),(${knots}),.UNSPECIFIED.);`
    }
}

test('an invalid B-spline edge discards only its owning shape item', async () => {
    await compareTransfer({}, [2, 2])
    await compareTransfer(spline(2, '#21,#80,#81,#82,#22', '3,2,3', '0.,0.5,1.'), [2, 2])
    // Control point count allows an interior multiplicity up to the degree.
    await compareTransfer(spline(2, '#21,#80,#81,#81,#82,#22', '3,3,3', '0.,0.5,1.'), [2])
    // Two equal knots count as one knot with the sum of their multiplicities.
    await compareTransfer(spline(2, '#21,#80,#81,#82,#22', '3,1,1,3', '0.,0.5,0.5,1.'), [2, 2])
    // The pole count has to match the knot vector.
    await compareTransfer(spline(2, '#21,#80,#81,#82,#22', '3,1,3', '0.,0.5,1.'), [2])
    await compareTransfer({ curve: '#90', declarations: "#90=BEZIER_CURVE('',3,(#21,#80,#81,#82,#22),.UNSPECIFIED.,.F.,.F.);" }, [2])
})

test('the basis of a surface curve decides, and a rational weight must be positive', async () => {
    const broken = spline(2, '#21,#80,#81,#81,#82,#22', '3,3,3', '0.,0.5,1.')
    await compareTransfer({ curve: '#91', declarations: `${broken.declarations} #91=SURFACE_CURVE('',#90,(#70),.CURVE_3D.);` }, [2])
    const rational = (weight) => ({
        curve: '#90',
        declarations: `#90=(BOUNDED_CURVE()B_SPLINE_CURVE(2,(#21,#81,#22),.UNSPECIFIED.,.F.,.F.)B_SPLINE_CURVE_WITH_KNOTS((3,3),(0.,1.),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE((1.,${weight},1.))REPRESENTATION_ITEM(''));`
    })
    await compareTransfer(rational('1.'), [2, 2])
    await compareTransfer(rational('0.'), [2])
    await compareTransfer(rational('-1.'), [2])
})

test('an edge without both vertices removes its shape item', async () => {
    const declarations = "#92=VERTEX_POINT('',#50);"
    await compareTransfer({ start: '#92', declarations }, [2])
    await compareTransfer({ end: '#92', declarations }, [2])
    await compareTransfer({ start: '#21' }, [2])
    await compareTransfer({ start: '#92', sense: '.F.', declarations }, [2])
})

test('an extrusion axis without a direction or along its line gives no surface', async () => {
    const extrusion = (direction, magnitude) => ({
        support: '#93',
        declarations: `#93=SURFACE_OF_LINEAR_EXTRUSION('',#60,#94); #94=VECTOR('',${direction},${magnitude});`
    })
    const valid = await ReadStepFile(rectangles(extrusion('#51', '1.')), {})
    assert.deepStrictEqual(triangleCounts(valid), [2, 2])
    await compareTransfer(extrusion('#51', '0.'), [0, 2])
    await compareTransfer(extrusion('#50', '1.'), [0, 2])
    await compareTransfer(extrusion('#52', '1.'), [0, 2])
})

test('a rational surface needs positive weights', async () => {
    const rational = (weight) => ({
        support: '#93',
        declarations: `#93=(BOUNDED_SURFACE()B_SPLINE_SURFACE(1,1,((#21,#24),(#22,#23)),.UNSPECIFIED.,.F.,.F.,.F.)
B_SPLINE_SURFACE_WITH_KNOTS((2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.)GEOMETRIC_REPRESENTATION_ITEM()
RATIONAL_B_SPLINE_SURFACE(((1.,1.),(1.,${weight})))REPRESENTATION_ITEM('')SURFACE());`
    })
    await compareTransfer(rational('1.'), [2, 2])
    await compareTransfer(rational('0.'), [0, 2])
    await compareTransfer(rational('-1.'), [0, 2])
})

test('a faceted solid needs a closed shell', async () => {
    await compareTransfer({ item: '#95', declarations: "#95=FACETED_BREP('',#96); #96=CLOSED_SHELL('',(#12));" }, [2, 2])
    await compareTransfer({ item: '#95', declarations: "#95=FACETED_BREP('',#11);" }, [2])
})

test('construction results separate a missing curve from a thrown error', () => {
    const point = { name: 'CARTESIAN_POINT', linkedArgs: ['', [0, 0, 0]] }
    const curve = (degree, count, multiplicities, knots) => ({
        name: 'B_SPLINE_CURVE_WITH_KNOTS',
        linkedArgs: ['', degree, new Array(count).fill(point), '.UNSPECIFIED.', '.F.', '.F.', multiplicities, knots, '.UNSPECIFIED.']
    })
    assert.equal(BsplineCurveConstruction.constructionError(curve(1, 2, [2, 2], [0, 1])), null)
    assert.equal(BsplineCurveConstruction.constructionError(curve(1, 2, [2, 2], [1, 1])), 'null')
    assert.equal(BsplineCurveConstruction.constructionError(curve(0, 2, [1, 1, 1], [0, 1, 2])), 'failure')
    // Surplus end multiplicity drops end poles before the constructor sees them.
    assert.equal(BsplineCurveConstruction.constructionError(curve(1, 4, [3, 3], [0, 1])), null)
    // First and last multiplicity 1 with as many poles as the remaining sum describe a period.
    assert.equal(BsplineCurveConstruction.constructionError(curve(1, 3, [1, 1, 1, 1], [0, 1, 2, 3])), null)
    assert.equal(BsplineCurveConstruction.constructionError({ name: 'LINE', linkedArgs: [] }), null)
})
