/**
 * Creates a code-owned planar STEP face from oriented curves sharing indexed vertices.
 *
 * @param {number[][]} points Cartesian coordinates in the declared length unit.
 * @param {number[][]} loops Vertex indices for each wire, without a repeated final vertex.
 * @param {object} [options={}] Supporting curves, transfer units and face flags.
 * @param {number} [options.lineParameterOffset=0] Shift of each supporting line's parameter origin.
 * @param {number} [options.lineVectorMagnitude=1] STEP vector magnitude.
 * @param {boolean} [options.reverseLineCurves=false] Orient each line opposite its edge traversal.
 * @param {object[]} [options.edgeCurves] Polyline, circle or B-spline descriptors indexed by the start vertex.
 * @param {number[]} [options.openLoops] Edge-loop indices that omit their final closing edge.
 * @param {number} [options.millimetersPerUnit] Optional conversion-based length factor.
 * @param {string} [options.lengthUnitName] Conversion-based unit name.
 * @param {boolean} [options.faceted=false] Whether to emit polyloops instead of analytic edge curves.
 * @param {boolean} [options.providedPlanePcurves=false] Whether to supply deliberately contradictory planar pcurves.
 * @param {boolean} [options.faceSameSense=true] Face orientation relative to the supporting plane.
 * @param {number} [options.lengthUncertainty=1e-7] Declared representation length uncertainty.
 * @param {boolean} [options.directFace=false] Represent the primary face directly as a representation item.
 * @param {number} [options.otherRepresentationUncertainty] Uncertainty for an independent representation in the same document.
 * @param {boolean} [options.companionFirst=false] Emit the shared-edge companion before the primary face.
 * @param {boolean} [options.boundSameSense=true] Wire occurrence orientation relative to its source loop.
 * @param {object} [options.sharedEdgeCompanion] Rectangular face sharing an opposite edge occurrence.
 * @param {object[]} [options.auxiliaryCurves=[]] Non-rendered line, conic, point or B-spline representation geometry.
 * @returns {{bytes: Uint8Array, faceId: number}} Fixture input and source face identity.
 */
export function createPlanarWireFixture(points, loops, options = {}) {
    const records = []
    /** Appends one entity and returns its STEP reference. */
    function entity(body) {
        // JS uses lowercase exponent notation without a decimal point. STEP real
        // literals require the decimal mantissa and uppercase E; preserve labels.
        body = body.replace(/'(?:[^']|'')*'|[+-]?(?:\d+(?:\.\d*)?|\.\d+)[eE][+-]?\d+/g, (literal) => {
            if (literal.startsWith("'")) return literal
            const [mantissa, exponent] = literal.split(/[eE]/)
            return `${mantissa.includes('.') ? mantissa : `${mantissa}.`}E${exponent}`
        })
        records.push(`#${records.length + 1}=${body};`)
        return `#${records.length}`
    }
    const application = entity("APPLICATION_CONTEXT('mechanical design')")
    const productContext = entity(`PRODUCT_CONTEXT('',${application},'mechanical')`)
    const product = entity(`PRODUCT('sample','sample','',(${productContext}))`)
    const formation = entity(`PRODUCT_DEFINITION_FORMATION('','',${product})`)
    const definitionContext = entity(`PRODUCT_DEFINITION_CONTEXT('',${application},'design')`)
    const definition = entity(`PRODUCT_DEFINITION('','',${formation},${definitionContext})`)
    const definitionShape = entity(`PRODUCT_DEFINITION_SHAPE('','',${definition})`)
    const millimeter = entity('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))')
    let lengthUnit = millimeter
    if (options.millimetersPerUnit !== undefined) {
        const factor = entity(`LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(${options.millimetersPerUnit}),${millimeter})`)
        const dimensions = entity('DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.)')
        const label = (options.lengthUnitName ?? 'length unit').replaceAll("'", "''")
        lengthUnit = entity(`(CONVERSION_BASED_UNIT('${label}',${factor})LENGTH_UNIT()NAMED_UNIT(${dimensions}))`)
    }
    const angleUnit = entity('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))')
    const solidAngleUnit = entity('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())')
    const uncertainty = entity(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(${options.lengthUncertainty ?? '1.E-7'}),${lengthUnit},'','')`)
    const context = entity(
        `(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${uncertainty}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${lengthUnit},${angleUnit},${solidAngleUnit}))REPRESENTATION_CONTEXT('',''))`
    )
    const origin = entity("CARTESIAN_POINT('',(0.,0.,0.))")
    const normal = entity("DIRECTION('',(0.,0.,1.))")
    const xAxis = entity("DIRECTION('',(1.,0.,0.))")
    const placement = entity(`AXIS2_PLACEMENT_3D('',${origin},${normal},${xAxis})`)
    const plane = entity(`PLANE('',${placement})`)
    const pcurveContext = options.providedPlanePcurves ? entity("(GEOMETRIC_REPRESENTATION_CONTEXT(2)REPRESENTATION_CONTEXT('',''))") : null
    const coordinates = points.map((point) => entity(`CARTESIAN_POINT('',(${point.join(',')}))`))
    const vertices = coordinates.map((point) => entity(`VERTEX_POINT('',${point})`))
    let companionSharedEdge
    const bounds = loops.map((loop, loopIndex) => {
        if (options.faceted) {
            const wire = entity(`POLY_LOOP('',(${loop.map((index) => coordinates[index]).join(',')}))`)
            return entity(`FACE_BOUND('',${wire},.${options.boundSameSense === false ? 'F' : 'T'}.)`)
        }
        const edges = (options.openLoops?.includes(loopIndex) ? loop.slice(0, -1) : loop).map((from, index) => {
            const to = loop[(index + 1) % loop.length]
            const reverseLine = options.reverseLineCurves === true && !options.edgeCurves?.[from]
            const direction = points[to].map((value, axis) => (value - points[from][axis]) * (reverseLine ? -1 : 1))
            const vectorDirection = entity(`DIRECTION('',(${direction.join(',')}))`)
            const vector = entity(`VECTOR('',${vectorDirection},${options.lineVectorMagnitude ?? 1})`)
            const offset = Number(options.lineParameterOffset) || 0
            const magnitude = Math.hypot(...direction)
            const lineOrigin =
                offset === 0
                    ? coordinates[from]
                    : entity(
                          `CARTESIAN_POINT('',(${points[from].map((value, axis) => value - (offset * direction[axis]) / magnitude).join(',')}))`
                      )
            const descriptor = options.edgeCurves?.[from]
            let curve
            if (descriptor?.type === 'circle') {
                const center = entity(`CARTESIAN_POINT('',(${descriptor.center.join(',')}))`)
                const curveNormal = descriptor.zAxis ? entity(`DIRECTION('',(${descriptor.zAxis.join(',')}))`) : normal
                const curveX = descriptor.xAxis ? entity(`DIRECTION('',(${descriptor.xAxis.join(',')}))`) : xAxis
                const axis = entity(`AXIS2_PLACEMENT_3D('',${center},${curveNormal},${curveX})`)
                curve = entity(`CIRCLE('',${axis},${descriptor.radius})`)
            } else if (descriptor?.type === 'polyline') {
                const poles = descriptor.points.map((point) => entity(`CARTESIAN_POINT('',(${point.join(',')}))`))
                curve = entity(`POLYLINE('',(${poles.join(',')}))`)
            } else if (descriptor?.type === 'bspline') {
                const poles = descriptor.poles.map((point) => entity(`CARTESIAN_POINT('',(${point.join(',')}))`))
                const degree = descriptor.degree ?? poles.length - 1
                const knots = descriptor.knots ?? [0, 1]
                const multiplicities = descriptor.multiplicities ?? [degree + 1, degree + 1]
                curve = entity(
                    `B_SPLINE_CURVE_WITH_KNOTS('',${degree},(${poles.join(',')}),.UNSPECIFIED.,.F.,.F.,(${multiplicities.join(',')}),(${knots.join(',')}),.UNSPECIFIED.)`
                )
            } else {
                curve = entity(`LINE('',${lineOrigin},${vector})`)
            }
            if (options.providedPlanePcurves) {
                // Reference STEP transfer discards every planar PCURVE, including this
                // deliberately contradictory 2D line, then projects the authoritative 3D curve.
                const location2d = entity("CARTESIAN_POINT('',(917.,-613.))")
                const direction2d = entity("DIRECTION('',(0.,1.))")
                const vector2d = entity(`VECTOR('',${direction2d},1.)`)
                const curve2d = entity(`LINE('',${location2d},${vector2d})`)
                const representation2d = entity(`DEFINITIONAL_REPRESENTATION('',(${curve2d}),${pcurveContext})`)
                const pcurve = entity(`PCURVE('',${plane},${representation2d})`)
                curve = entity(`SURFACE_CURVE('',${curve},(${pcurve}),.CURVE_3D.)`)
            }
            const edge = entity(`EDGE_CURVE('',${vertices[from]},${vertices[to]},${curve},.${reverseLine ? 'F' : 'T'}.)`)
            if (loops.indexOf(loop) === options.sharedEdgeCompanion?.loopIndex && index === options.sharedEdgeCompanion.edgeIndex) {
                companionSharedEdge = { edge, from, to }
            }
            return entity(`ORIENTED_EDGE('',*,*,${edge},.T.)`)
        })
        const wire = entity(`EDGE_LOOP('',(${edges.join(',')}))`)
        return entity(`FACE_BOUND('',${wire},.${options.boundSameSense === false ? 'F' : 'T'}.)`)
    })
    const faceType = options.faceted ? 'FACE_SURFACE' : 'ADVANCED_FACE'
    const faceSense = options.faceSameSense === false ? 'F' : 'T'
    const face = entity(`${faceType}('',(${bounds.join(',')}),${plane},.${faceSense}.)`)
    const faces = [face]
    if (companionSharedEdge) {
        const { edge, from, to } = companionSharedEdge
        const offset = options.sharedEdgeCompanion.offset
        const companionPoints = [
            points[to],
            points[from],
            points[from].map((x, axis) => x + offset[axis]),
            points[to].map((x, axis) => x + offset[axis])
        ]
        const companionCoordinates = [
            coordinates[to],
            coordinates[from],
            ...companionPoints.slice(2).map((p) => entity(`CARTESIAN_POINT('',(${p.join(',')}))`))
        ]
        const companionVertices = [
            vertices[to],
            vertices[from],
            ...companionCoordinates.slice(2).map((p) => entity(`VERTEX_POINT('',${p})`))
        ]
        const direction = points[from].map((x, axis) => x - points[to][axis])
        const cross = [
            direction[1] * offset[2] - direction[2] * offset[1],
            direction[2] * offset[0] - direction[0] * offset[2],
            direction[0] * offset[1] - direction[1] * offset[0]
        ]
        const companionNormal = entity(`DIRECTION('',(${cross.join(',')}))`)
        const companionX = entity(`DIRECTION('',(${direction.join(',')}))`)
        const companionFrame = entity(`AXIS2_PLACEMENT_3D('',${companionCoordinates[0]},${companionNormal},${companionX})`)
        const companionPlane = entity(`PLANE('',${companionFrame})`)
        const companionEdges = [entity(`ORIENTED_EDGE('',*,*,${edge},.F.)`)]
        for (let index = 1; index < 4; index += 1) {
            const next = (index + 1) % 4
            const tangent = companionPoints[next].map((x, axis) => x - companionPoints[index][axis])
            const direction = entity(`DIRECTION('',(${tangent.join(',')}))`)
            const vector = entity(`VECTOR('',${direction},1.)`)
            const curve = entity(`LINE('',${companionCoordinates[index]},${vector})`)
            const edge = entity(`EDGE_CURVE('',${companionVertices[index]},${companionVertices[next]},${curve},.T.)`)
            companionEdges.push(entity(`ORIENTED_EDGE('',*,*,${edge},.T.)`))
        }
        const wire = entity(`EDGE_LOOP('',(${companionEdges.join(',')}))`)
        const bound = entity(`FACE_BOUND('',${wire},.T.)`)
        faces.push(entity(`ADVANCED_FACE('',(${bound}),${companionPlane},.T.)`))
    }
    const shellFaces = options.companionFirst ? faces.toReversed() : faces
    const shell = entity(`OPEN_SHELL('',(${shellFaces.join(',')}))`)
    const model = entity(`SHELL_BASED_SURFACE_MODEL('',(${shell}))`)
    const representation = options.directFace
        ? entity(`SHAPE_REPRESENTATION('',(${face}),${context})`)
        : entity(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(${model}),${context})`)
    if (options.otherRepresentationUncertainty !== undefined) {
        const tolerance = entity(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(${options.otherRepresentationUncertainty}),${lengthUnit},'','')`)
        const otherContext = entity(
            `(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${tolerance}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${lengthUnit},${angleUnit},${solidAngleUnit}))REPRESENTATION_CONTEXT('',''))`
        )
        entity(`SHAPE_REPRESENTATION('',(${placement}),${otherContext})`)
    }
    const auxiliary = (options.auxiliaryCurves ?? []).map((curve) => {
        const location = entity(`CARTESIAN_POINT('',(${curve.origin.join(',')}))`)
        if (curve.type === 'point') return location
        let basis
        if (curve.type === 'line') {
            const direction = entity(`DIRECTION('',(${curve.direction.join(',')}))`)
            const vector = entity(`VECTOR('',${direction},${curve.magnitude ?? 1})`)
            basis = entity(`LINE('',${location},${vector})`)
        } else if (curve.type === 'bspline_curve') {
            const poles = curve.controlPoints.map((point) => entity(`CARTESIAN_POINT('',(${point.join(',')}))`))
            const degree = curve.controlPoints.length - 1
            basis = entity(
                `B_SPLINE_CURVE_WITH_KNOTS('',${degree},(${poles.join(',')}),.UNSPECIFIED.,.F.,.F.,(${degree + 1},${degree + 1}),(0.,1.),.UNSPECIFIED.)`
            )
        } else {
            const normal = entity(`DIRECTION('',(${(curve.normal ?? [0, 0, 1]).join(',')}))`)
            const reference = entity(`DIRECTION('',(${(curve.xAxis ?? [1, 0, 0]).join(',')}))`)
            const frame = entity(`AXIS2_PLACEMENT_3D('',${location},${normal},${reference})`)
            basis =
                curve.type === 'circle'
                    ? entity(`CIRCLE('',${frame},${curve.radius})`)
                    : entity(`ELLIPSE('',${frame},${curve.majorRadius},${curve.minorRadius})`)
        }
        return curve.domain ? entity(`TRIMMED_CURVE('',${basis},(${curve.domain[0]}),(${curve.domain[1]}),.T.,.PARAMETER.)`) : basis
    })
    if (auxiliary.length) {
        const set = entity(`GEOMETRIC_SET('',(${auxiliary.join(',')}))`)
        const related = entity(`GEOMETRICALLY_BOUNDED_WIREFRAME_SHAPE_REPRESENTATION('',(${set}),${context})`)
        entity(`SHAPE_REPRESENTATION_RELATIONSHIP('','',${representation},${related})`)
    }
    entity(`SHAPE_DEFINITION_REPRESENTATION(${definitionShape},${representation})`)
    const source = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\n${records.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`
    return { bytes: new TextEncoder().encode(source), faceId: Number(face.slice(1)) }
}
