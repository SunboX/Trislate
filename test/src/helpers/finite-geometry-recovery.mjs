import { GeneratedStepFaces } from './generated-step-faces.mjs'

/** Constructs intentionally incomplete STEP models in a fresh entity namespace per test. */
export class RecoveryGeometry extends GeneratedStepFaces {
    /** @type {string[]} */
    #records = []
    /** @type {string|undefined} */
    #uvContext

    /**
     * Registers an entity without inferring which shape representation owns it.
     * @param {string} text STEP entity constructor.
     * @returns {string} New instance reference.
     */
    add(text) {
        const id = super.add(text)
        this.#records.push(`${id}=${text};`)
        return id
    }

    /**
     * Exposes selected entities as the product shape and optionally relates an auxiliary representation.
     * @param {string[]} items Direct members of the primary representation.
     * @param {string} [kind='MANIFOLD_SURFACE_SHAPE_REPRESENTATION'] Representation entity type.
     * @param {{auxiliary?:string, mapped?:boolean, precision?:number, schema?:string}} [options={}] Optional auxiliary geometry, unsupported mapping target, length uncertainty and schema.
     * @returns {Uint8Array} Self-contained STEP document in millimetres.
     */
    document(
        items,
        kind = 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION',
        { auxiliary, mapped = false, precision = 1e-7, schema = 'AUTOMOTIVE_DESIGN' } = {}
    ) {
        const length = this.add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))')
        const angle = this.add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))')
        const solid = this.add('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())')
        const tolerance = this.add(
            `UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(${precision.toExponential(6).toUpperCase()}),${length},'','')`
        )
        const context = this.add(
            `(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${tolerance}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${length},${angle},${solid}))REPRESENTATION_CONTEXT('',''))`
        )
        let shape = this.add(`${kind}('',(${items.join(',')}),${context})`)
        if (auxiliary) {
            const secondary = this.add(`GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION('',(${auxiliary}),${context})`)
            this.add(`SHAPE_REPRESENTATION_RELATIONSHIP('','',${shape},${secondary})`)
        }
        if (mapped) {
            const map = this.add(`REPRESENTATION_MAP(${this.placement()},${shape})`)
            const item = this.add(`MAPPED_ITEM('',${map},${this.direction([0, 1, 0])})`)
            shape = this.add(`SHAPE_REPRESENTATION('',(${item}),${context})`)
        }
        const application = this.add("APPLICATION_CONTEXT('mechanical design')")
        const productContext = this.add(`PRODUCT_CONTEXT('',${application},'mechanical')`)
        const product = this.add(`PRODUCT('part','part','',(${productContext}))`)
        const formation = this.add(`PRODUCT_DEFINITION_FORMATION('','',${product})`)
        const stage = this.add(`PRODUCT_DEFINITION_CONTEXT('',${application},'design')`)
        const definition = this.add(`PRODUCT_DEFINITION('','',${formation},${stage})`)
        this.add(`SHAPE_DEFINITION_REPRESENTATION(${this.add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`)},${shape})`)
        return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
${this.#records.join('\n')}
ENDSEC;
END-ISO-10303-21;`)
    }

    /**
     * Creates a directed straight basis in either parameter space or model space.
     * @param {number[]} start Origin of the line.
     * @param {number[]} end Second point determining the direction.
     * @param {number} [magnitude=1] Vector magnitude, including intentionally invalid values.
     * @returns {string} Line reference.
     */
    #basis(start, end, magnitude = 1) {
        const vector = this.add(
            `VECTOR('',${this.direction(end.map((v, i) => v - start[i]))},${Number.isInteger(magnitude) ? magnitude + '.' : magnitude})`
        )
        return this.add(`LINE('',${this.point(start)},${vector})`)
    }

    /**
     * Stores a straight parameter-space curve, with an optional finite trim.
     * @param {string} surface Supporting surface.
     * @param {number[]} start UV origin.
     * @param {number[]} end UV endpoint.
     * @param {boolean} [trim=false] Whether to retain a parameter range on the line.
     * @returns {string} Pcurve reference.
     */
    #pcurve(surface, start, end, trim = false) {
        this.#uvContext ??= this.add(
            "(GEOMETRIC_REPRESENTATION_CONTEXT(2)PARAMETRIC_REPRESENTATION_CONTEXT()REPRESENTATION_CONTEXT('',''))"
        )
        let curve = this.#basis(start, end)
        if (trim) {
            const length = Math.hypot(...end.map((v, i) => v - start[i]))
            curve = this.add(`TRIMMED_CURVE('',${curve},(PARAMETER_VALUE(0.)),(PARAMETER_VALUE(${length})),.T.,.PARAMETER.)`)
        }
        const repr = this.add(`DEFINITIONAL_REPRESENTATION('',(${curve}),${this.#uvContext})`)
        return this.add(`PCURVE('',${surface},${repr})`)
    }

    /**
     * Makes a face that can be shared by shell, solid and tessellation references.
     * @param {string} support Surface reference or an omitted STEP value.
     * @param {[string,boolean][][]} wires Directed edge occurrences, outer loop first.
     * @param {string[]} [extra=[]] Additional face bounds.
     * @returns {string} Face reference.
     */
    #patch(support, wires, extra = []) {
        const bounds = wires.map((wire, index) => {
            const edges = wire.map(([edge, forward]) => this.add(`ORIENTED_EDGE('',*,*,${edge},.${forward ? 'T' : 'F'}.)`))
            const loop = this.add(`EDGE_LOOP('',(${edges.join(',')}))`)
            return this.add(`${index ? 'FACE_BOUND' : 'FACE_OUTER_BOUND'}('',${loop},.T.)`)
        })
        return this.add(`ADVANCED_FACE('',(${[...bounds, ...extra].join(',')}),${support},.T.)`)
    }

    /**
     * Connects consecutive vertices, including the return to the start.
     * @param {number[][]} points Ordered model coordinates.
     * @returns {[string,boolean][]} Directed edge loop.
     */
    #polygon(points) {
        return points.map((start, i) => this.line(start, points[(i + 1) % points.length]))
    }

    /**
     * Adds one or more faces to a surface shell.
     * @param {string[]} faces Face references.
     * @param {boolean} [closed=false] Whether to declare the shell closed, even for incomplete topology.
     * @returns {string} Surface model reference.
     */
    shell(faces, closed = false) {
        const shell = this.add(`${closed ? 'CLOSED' : 'OPEN'}_SHELL('',(${faces.join(',')}))`)
        return this.add(`SHELL_BASED_SURFACE_MODEL('',(${shell}))`)
    }

    /**
     * Builds a tensor-product patch with clamped knot sequences or a Bezier basis.
     * @param {number[][][]} grid Rows of poles in model coordinates.
     * @param {{negativeZero?:boolean,bezier?:boolean,form?:string}} [options={}] Optional signed knot origin, compact basis or declared shape.
     * @returns {string} Surface reference.
     */
    #net(grid, { negativeZero = false, bezier = false, form = '.UNSPECIFIED.' } = {}) {
        const u = grid.length - 1
        const v = grid[0].length - 1
        const rows = grid.map((row) => `(${row.map((point) => this.point(point)).join(',')})`)
        const fields = `'',${u},${v},(${rows.join(',')}),${form},.F.,.F.,.F.`
        if (bezier) {
            return this.add(`BEZIER_SURFACE(${fields})`)
        }
        return this.add(
            `B_SPLINE_SURFACE_WITH_KNOTS(${fields},(${u + 1},${u + 1}),(${v + 1},${v + 1}),(${negativeZero ? '-0.' : '0.'},1.),(0.,1.),.UNSPECIFIED.)`
        )
    }

    /**
     * Builds finite spline members of heterogeneous geometric sets.
     * @param {'signed knot'|'aligned'|'sphere'|'saddle'|'gap'|'tangent'|'construction'|'description'} kind Control net variation or accompanying member type.
     * @returns {Uint8Array} Bounded surface representation.
     */
    curveSet(kind) {
        const grid = [0, 1, 2].map((i) => [0, 1, 2].map((j) => [i * 1.6, j * 1.25, kind === 'saddle' ? (i - 1) * (j - 1) * 0.45 : 0]))
        const patch = this.#net(grid, {
            negativeZero: kind === 'signed knot',
            form: kind === 'sphere' ? '.CONICAL_FORM.' : '.UNSPECIFIED.'
        })
        const items = [patch]
        if (kind === 'sphere') {
            items.unshift(this.add(`SPHERICAL_SURFACE('',${this.placement()},2.75)`))
        }
        if (kind === 'gap' || kind === 'tangent') {
            const neighbor = grid.map((row, i) =>
                row.map(([x, y]) => [x + 3.2 + (kind === 'gap' ? 0.00006 : 0), y, kind === 'tangent' ? i * 0.17 : 0])
            )
            items.push(this.#net(neighbor))
        }
        if (kind === 'construction') {
            const plane = this.plane()
            items.unshift(this.add(`CONSTRUCTIVE_GEOMETRY_REPRESENTATION('',(${patch},${plane}),$)`), plane)
        }
        if (kind === 'description') {
            items.unshift(this.placement(), this.add("DESCRIPTIVE_REPRESENTATION_ITEM('','')"), this.#basis([0, 0, 0], [1, 1, 0]))
        }
        const set = this.add(`GEOMETRIC_CURVE_SET('',(${items.join(',')}))`)
        return this.document([set], 'GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION', { precision: 0.000012 })
    }

    /**
     * Builds adjoining bounded and unbounded parents of a rectangular composite.
     * @returns {Uint8Array} Composite surface in a geometric set.
     */
    composite() {
        const trim = this.add(`RECTANGULAR_TRIMMED_SURFACE('',${this.plane()},0.,3.2,0.,1.7,.T.,.T.)`)
        const patches = [trim, this.plane(this.placement([3.2, 0, 0]))].map((p) =>
            this.add(`SURFACE_PATCH(${p},.CONTINUOUS.,.CONTINUOUS.,.T.,.T.)`)
        )
        const composite = this.add(`RECTANGULAR_COMPOSITE_SURFACE('',((${patches[0]}),(${patches[1]})))`)
        return this.document([this.add(`GEOMETRIC_SET('',(${composite}))`)], 'GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION')
    }

    /**
     * Lifts a rectangular wire onto an offset support, or exchanges its representation for a Bezier patch.
     * @param {'paired offsets'|'spline'|'bezier'|'extrusion'|'rectangle'|'plane'|'negative'|'narrow offset'|'trimmed pcurve'|
     * 'crossed XYZ'|'crossed UV'|'disjoint diagonals'|'thin'} kind Base type, offset direction or wire defect.
     * @param {number} [origin=0] X offset of the patch.
     * @returns {string} Trimmed face reference.
     */
    surfacePatch(kind, origin = 0) {
        const spline = ['paired offsets', 'spline', 'bezier', 'disjoint diagonals'].includes(kind)
        const height = ['bezier', 'disjoint diagonals', 'trimmed pcurve', 'crossed UV', 'crossed XYZ', 'thin'].includes(kind)
            ? 0
            : kind === 'negative'
              ? -0.43
              : 0.72
        const width = kind === 'thin' ? 57 : kind === 'narrow offset' ? 0.8125 : 4.7
        const depth = kind === 'thin' ? 1e-7 : 2.9
        const frame = this.placement([origin, 0, 0])
        let support = this.plane(frame)
        if (spline) {
            const stations = ['paired offsets', 'spline'].includes(kind) ? [0, 1] : [0, 0.5, 1]
            const net = stations.map((u) => stations.map((v) => [origin + u * width, v * depth, 0]))
            support = this.#net(net, { bezier: kind === 'bezier' })
        } else if (kind === 'extrusion') {
            const generator = this.#basis([origin, 0, 0], [origin + 1, 0, 0])
            const vector = this.add(`VECTOR('',${this.direction([0, 1, 0])},1.)`)
            support = this.add(`SURFACE_OF_LINEAR_EXTRUSION('',${generator},${vector})`)
        } else if (kind === 'rectangle') {
            support = this.add(`RECTANGULAR_TRIMMED_SURFACE('',${support},0.,${width},0.,${depth},.T.,.T.)`)
        }
        if (height !== 0) {
            support = this.add(`OFFSET_SURFACE('',${support},${height},.F.)`)
        }
        const corners = [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1]
        ]
        const xyz = corners.map(([u, v]) => [origin + u * width, v * depth, height])
        const uv = spline ? corners : corners.map(([u, v]) => [u * width, v * depth])
        const crossed = [0, 2, 1, 3]
        const path = kind === 'crossed XYZ' || kind === 'disjoint diagonals' ? crossed : [0, 1, 2, 3]
        const parameters = kind === 'crossed UV' ? crossed : path
        const loop = []
        for (const [index, from] of path.entries()) {
            if (kind === 'disjoint diagonals' && index % 2 === 1) {
                continue
            }
            const next = (index + 1) % path.length
            const to = path[next]
            const reverse = kind === 'trimmed pcurve' && index === 0
            const a = xyz[reverse ? to : from]
            const b = xyz[reverse ? from : to]
            const line = this.#basis(a, b)
            const pcurve = this.#pcurve(support, uv[parameters[index]], uv[parameters[next]], reverse)
            const curve = this.add(`SURFACE_CURVE('',${line},(${pcurve}),.CURVE_3D.)`)
            const [edge] = this.edge(curve, a, b)
            loop.push([edge, !reverse])
        }
        return this.#patch(support, [loop])
    }

    /**
     * Constructs planar topology defects without external STEP data.
     * @param {'nested orientation'|'missing occurrence'|'internal vertex'|'coincident holes'|'crossing'|'closed crossing'|'short step'|
     * 'concave'|'extended splitter'|'crossed splitters'|'long connector'|'detached approval'|'bad companion'|'mapping'|'open cubic'|
     * 'off plane'} kind Loop or surrounding product variation.
     * @returns {Uint8Array} Input retaining at least one usable planar region.
     */
    planar(kind) {
        const plane = this.plane()
        const corners = [
            [0, 0, 0],
            [8, 0, 0],
            [8, 6, 0],
            [0, 6, 0]
        ]
        let boundary = this.#polygon(corners)
        const holes = []
        const extra = []
        if (kind === 'nested orientation' || kind === 'missing occurrence') {
            const start = [3.5, 0, 0]
            const [edge] = this.arc([0, 0, 0], 3.5, start, start)
            boundary =
                kind === 'nested orientation'
                    ? [[this.add(`ORIENTED_EDGE('',*,*,${edge},.T.)`), true]]
                    : [
                          ['$', true],
                          [edge, true]
                      ]
        } else if (kind === 'internal vertex') {
            const vertex = this.add(`VERTEX_POINT('',${this.point([3.5, 2.4, 0])})`)
            const loop = this.add(`VERTEX_LOOP('',${vertex})`)
            extra.push(this.add(`FACE_BOUND('',${loop},.F.)`))
        } else if (kind === 'coincident holes') {
            const square = [
                [1, 1, 0],
                [1, 3, 0],
                [3, 3, 0],
                [3, 1, 0]
            ]
            holes.push(
                this.#polygon(square),
                square.map((a, i) => {
                    const b = square[(i + 1) % square.length]
                    const curve = this.add(
                        `B_SPLINE_CURVE_WITH_KNOTS('',1,(${this.point(a)},${this.point(b)}),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.)`
                    )
                    return this.edge(curve, a, b)
                })
            )
        } else if (kind === 'crossing' || kind === 'closed crossing') {
            boundary = this.#polygon([corners[0], corners[2], corners[1], corners[3]])
        } else if (kind === 'short step') {
            boundary = this.#polygon([corners[0], corners[1], [8, 0.08, 0], corners[3]])
        } else if (kind === 'concave') {
            boundary = this.#polygon([...corners.slice(0, 3), [4, 3.8, 0], corners[3]])
            holes.push(
                this.#polygon([
                    [1, 1, 0],
                    [2, 2.2, 0],
                    [3.1, 1, 0]
                ])
            )
        } else if (kind === 'extended splitter') {
            holes.push(
                this.#polygon([
                    [-1.3, 2.7, 0],
                    [9.1, 2.7, 0]
                ])
            )
        } else if (kind === 'crossed splitters') {
            holes.push([this.line([0, 2.7, 0], [8, 2.7, 0])], [this.line([3.8, 0, 0], [3.8, 6, 0])])
        } else if (kind === 'long connector') {
            const a = [1.6, 0, 0]
            const b = [7.3, 4.7, 0]
            const c = [6, 6, 0]
            boundary = [this.line(corners[0], a), this.line(a, b), this.arc([6, 4.7, 0], 1.3, b, c), this.line(c, corners[0])]
        } else if (kind === 'detached approval') {
            const status = this.add("APPROVAL_STATUS('')")
            const approval = this.add(`APPROVAL(${status},'')`)
            this.add(`CC_DESIGN_APPROVAL(${approval},(#99000))`)
        } else if (kind === 'open cubic' || kind === 'off plane') {
            const first = [1, 1, 0]
            const last = kind === 'open cubic' ? [1, 1.002, 0] : [5, 2, 0]
            const poles = [first, [1.7, 2, 0], [3, 3, kind === 'off plane' ? 0.45 : 0], [4, 2, 0], last]
            const curve =
                kind === 'open cubic'
                    ? this.cubic(poles)
                    : this.add(
                          `B_SPLINE_CURVE_WITH_KNOTS('',1,(${poles.map((p) => this.point(p)).join(',')}),.UNSPECIFIED.,.F.,.F.,(2,1,1,1,2),(0.,0.17,0.44,0.71,1.),.UNSPECIFIED.)`
                      )
            const pc = this.#pcurve(plane, first.slice(0, 2), last.slice(0, 2))
            const stored = this.add(`SURFACE_CURVE('',${curve},(${pc}),.CURVE_3D.)`)
            holes.push([this.edge(stored, first, last)])
        }
        const face = this.#patch(plane, [boundary, ...holes], extra)
        if (kind === 'bad companion') {
            const bad = this.#patch('$', [this.#polygon(corners)])
            const set = this.add(`CONNECTED_FACE_SET('',(${face},${bad}))`)
            return this.document([this.add(`FACE_BASED_SURFACE_MODEL('',(${set}))`)])
        }
        if (kind === 'long connector') {
            const shell = this.add(`CLOSED_SHELL('',(${face}))`)
            return this.document([this.add(`MANIFOLD_SOLID_BREP('',${shell})`)], 'ADVANCED_BREP_SHAPE_REPRESENTATION')
        }
        const closed = ['short step', 'closed crossing', 'internal vertex'].includes(kind)
        return this.document([this.shell([face], closed)], undefined, { mapped: kind === 'mapping' })
    }

    /**
     * Creates six outward-facing planar patches with shared physical edges or separate edge records.
     * @param {number[]} start Minimum corner.
     * @param {number[]} size Positive dimensions.
     * @param {boolean} [shared=true] Reuse an edge when visiting the neighboring face.
     * @returns {string[]} Ordered face references.
     */
    #box(start, size, shared = true) {
        const faces = []
        const edges = new Map()
        for (let normal = 0; normal < 3; normal++) {
            for (const sign of [-1, 1]) {
                const x = (normal + (sign === 1 ? 1 : 2)) % 3
                const y = (normal + (sign === 1 ? 2 : 1)) % 3
                const corners = [
                    [0, 0],
                    [1, 0],
                    [1, 1],
                    [0, 1]
                ].map(([u, v]) =>
                    start.map((base, axis) => {
                        const coordinate = axis === x ? u : axis === y ? v : sign === 1 ? 1 : 0
                        return base + size[axis] * coordinate
                    })
                )
                const zAxis = [0, 1, 2].map((axis) => (axis === normal ? sign : 0))
                const xAxis = [0, 1, 2].map((axis) => (axis === x ? 1 : 0))
                const frame = this.placement(corners[0], zAxis, xAxis)
                const boundary = corners.map((a, i) => {
                    const b = corners[(i + 1) % 4]
                    const reverse = edges.get(`${b}/${a}`)
                    if (shared && reverse) {
                        return [reverse, false]
                    }
                    const edge = this.line(a, b)
                    edges.set(`${a}/${b}`, edge[0])
                    return edge
                })
                faces.push(this.#patch(this.plane(frame), [boundary]))
            }
        }
        return faces
    }

    /**
     * Creates nested voids and deliberately inconsistent shell orientation flags.
     * @param {'forward'|'nested'|'separate edges'|'bad void'|'missing pocket'} kind Void or incomplete solid condition.
     * @returns {Uint8Array} Bounded solid or partial product.
     */
    solid(kind) {
        const shared = kind !== 'separate edges'
        const outside = this.#box([0, 0, 0], [12.4, 8.2, 7.3], shared)
        if (kind === 'missing pocket') {
            const cylinder = this.add(`CYLINDRICAL_SURFACE('',${this.placement()},0.86)`)
            const incomplete = this.#patch(cylinder, [[this.line([0.86, 0, 0], [0.86, 0, 2.4])]])
            const partial = [...outside.slice(0, 5), incomplete]
            // A stale solid references the same faces but no representation selects it.
            this.add(`MANIFOLD_SOLID_BREP('',${this.add(`CLOSED_SHELL('',(${partial.join(',')}))`)})`)
            return this.document([this.shell(partial)])
        }
        const outer = this.add(`CLOSED_SHELL('',(${outside.join(',')}))`)
        const inside = this.#box([1.2, 2, 1.4], [5.3, 4.7, 3.8], shared)
        const shells = [inside]
        if (kind === 'nested') {
            shells.push(this.#box([2.4, 2.6, 2.2], [1.6, 1.7, 0.93]))
        }
        if (kind === 'bad void') {
            shells.push([
                this.#patch('$', [
                    this.#polygon([
                        [3, 2, 1],
                        [4, 2, 1],
                        [4, 3, 1]
                    ])
                ])
            ])
        }
        const forward = kind === 'forward' || !shared
        const voids = shells.map((faces) => {
            const shell = this.add(`CLOSED_SHELL('',(${faces.join(',')}))`)
            return this.add(`ORIENTED_CLOSED_SHELL('',*,${shell},.${forward ? 'T' : 'F'}.)`)
        })
        const envelope = shared ? outer : this.add(`ORIENTED_CLOSED_SHELL('',*,${outer},.T.)`)
        const body = this.add(`BREP_WITH_VOIDS('',${envelope},(${voids.join(',')}))`)
        return this.document([body], 'ADVANCED_BREP_SHAPE_REPRESENTATION')
    }

    /**
     * Adds one surface curve linked to a line or circle and its parameter-space definitions.
     * @param {string} curve Spatial basis.
     * @param {string[]} pcurves Stored parameter-space curves in support order.
     * @param {number[]} a First vertex.
     * @param {number[]} b Last vertex.
     * @param {boolean} [seam=false] Whether to mark the edge as an explicit seam.
     * @returns {[string,boolean]} Forward edge.
     */
    #stored(curve, pcurves, a, b, seam = false) {
        const surfaceCurve = this.add(`${seam ? 'SEAM_CURVE' : 'SURFACE_CURVE'}('',${curve},(${pcurves.join(',')}),.PCURVE_S1.)`)
        return this.edge(surfaceCurve, a, b)
    }

    /**
     * Constructs a periodic wire with an aliased or duplicated pcurve, or a formally open polynomial support.
     * @param {'spline seam'|'aliased latitude'|'duplicate seam'} kind Reuse of edge geometry, reuse of UV data or closed spline boundary.
     * @returns {Uint8Array} Shell around a common axis.
     */
    seam(kind) {
        const radius = 2.3
        const height = 3.1
        const a = [radius, 0, 0]
        const b = [radius, 0, height]
        const spline = kind === 'spline seam'
        let support
        if (spline) {
            // Four quadratic spans close geometrically. The entity declares neither axis periodic.
            const ring = [
                [1, 0],
                [1, 1],
                [0, 1],
                [-1, 1],
                [-1, 0],
                [-1, -1],
                [0, -1],
                [1, -1],
                [1, 0]
            ]
            const net = ring.map(([x, y]) => `(${this.point([radius * x, radius * y, 0])},${this.point([radius * x, radius * y, height])})`)
            support = this.add(
                `B_SPLINE_SURFACE_WITH_KNOTS('',2,1,(${net.join(',')}),.UNSPECIFIED.,.F.,.F.,.F.,(3,2,2,2,3),(2,2),(0.,0.25,0.5,0.75,1.),(0.,1.),.UNSPECIFIED.)`
            )
        } else {
            support = this.add(`CYLINDRICAL_SURFACE('',${this.placement()},${radius})`)
        }
        const lower = this.#pcurve(support, [0, 0], [1, 0])
        const upper = kind === 'aliased latitude' ? lower : this.#pcurve(support, [0, spline ? 1 : height], [1, spline ? 1 : height])
        const low = this.#stored(this.add(`CIRCLE('',${this.placement()},${radius})`), [lower], a, a)
        const high = this.#stored(this.add(`CIRCLE('',${this.placement([0, 0, height])},${radius})`), [upper], b, b)
        const down = [high[0], false]
        let wires
        if (kind === 'aliased latitude') {
            wires = [[low], [down]]
        } else {
            const first = this.#pcurve(support, [0, 0], [0, 1])
            const second = spline ? this.#pcurve(support, [1, 0], [1, 1]) : first
            const seam = this.#stored(this.#basis(a, b), [first, second], a, b, !spline)
            wires = [[low, seam, down, [seam[0], false]]]
        }
        return this.document([this.shell([this.#patch(support, wires)])])
    }

    /**
     * Creates a cylindrical rectangle with a UV gap, reversal or isolated edge.
     * @param {'gap'|'collapsed'|'reversed'|'wrapped hole'} kind Pcurve defect or inner loop condition.
     * @returns {Uint8Array} Single trimmed cylinder.
     */
    cylinder(kind) {
        const radius = 2.6
        const height = 1.9
        const support = this.add(`CYLINDRICAL_SURFACE('',${this.placement()},${radius})`)
        const first = kind === 'wrapped hole' ? -1.3 : 0
        const last = 1.4
        const uvs = [
            [first, 0],
            [last, 0],
            [last, height],
            [first, height]
        ]
        const xyz = uvs.map(([u, z]) => [radius * Math.cos(u), radius * Math.sin(u), z])
        const boundary = uvs.map((_, index) => {
            const next = (index + 1) % 4
            const a = index === 2 ? next : index
            const b = index === 2 ? index : next
            const curve =
                index % 2 === 0 ? this.add(`CIRCLE('',${this.placement([0, 0, uvs[a][1]])},${radius})`) : this.#basis(xyz[a], xyz[b])
            const from = uvs[a].slice()
            const to = uvs[b].slice()
            if (kind === 'gap' && index === 2) {
                from[1] += 0.012
                to[1] += 0.012
            }
            const reverse = kind === 'reversed' && index === 1
            const pcurve = this.#pcurve(support, reverse ? to : from, reverse ? from : to)
            const [edge] = this.#stored(curve, [pcurve], xyz[a], xyz[b])
            return [edge, index !== 2]
        })
        const holes = []
        const extra = []
        if (kind === 'collapsed') {
            const point = [radius * Math.cos(0.8), radius * Math.sin(0.8), 0.7]
            const pc = this.#pcurve(support, [0.8, 0.7], [0.8, 1])
            holes.push([this.#stored(this.#basis(point, [...point.slice(0, 2), 1]), [pc], point, point)])
        }
        if (kind === 'wrapped hole') {
            const corners = [
                [-0.3, 0.4],
                [-0.3, 1.3],
                [0.4, 1.3],
                [0.4, 0.4]
            ].map(([u, z]) => [radius * Math.cos(u), radius * Math.sin(u), z])
            const edges = this.#polygon(corners).map(([edge]) => this.add(`ORIENTED_EDGE('',*,*,${edge},.T.)`))
            const loop = this.add(`EDGE_LOOP('',(${edges.join(',')}))`)
            extra.push(this.add(`FACE_INNER_BOUND('',${loop},.T.)`))
        }
        const face = this.#patch(support, [boundary, ...holes], extra)
        return this.document([this.shell([face], kind === 'gap' || kind === 'reversed')])
    }

    /**
     * Creates two trimmed polynomial approximations of cylindrical sectors at different scales.
     * @returns {Uint8Array} Open shell with both bounded patches.
     */
    scaledSectors() {
        const faces = [1.8, 23].map((radius) => {
            const angle = 0.46
            const base = [-angle, 0, angle].map((u) => [radius * Math.cos(u), radius * Math.sin(u)])
            const grid = base.map(([x, y]) => [
                [x, y, 0],
                [x, y, 3.8]
            ])
            const support = this.#net(grid)
            const xyz = [grid[0][0], grid[2][0], grid[2][1], grid[0][1]]
            const corners = [
                [0, 0],
                [1, 0],
                [1, 1],
                [0, 1]
            ]
            const loop = xyz.map((start, i) => {
                const end = xyz[(i + 1) % 4]
                const pc = this.#pcurve(support, corners[i], corners[(i + 1) % 4])
                return this.#stored(this.#basis(start, end), [pc], start, end)
            })
            return this.#patch(support, [loop])
        })
        return this.document([this.shell(faces)])
    }

    /**
     * Models a closed meridian with either a small lower latitude or an exact apex.
     * @param {'shallow'|'apex'|'zero radius'|'repeated selectors'|'negative vector'|'axis dimension'|'auxiliary curves'} kind Surface, seam or representation variation.
     * @returns {Uint8Array} Bounded conical solid.
     */
    cone(kind) {
        // A 3-4-5 section gives the duplicated trim selectors an exact slant distance.
        const angle = kind === 'shallow' ? 0.024 : kind === 'repeated selectors' ? Math.atan(0.75) : 0.31
        const singular = kind === 'apex'
        const radius = singular || kind === 'zero radius' ? 0 : 2.1
        const z = kind === 'zero radius' ? 0.003 : 0
        const top = kind === 'shallow' ? 28 : kind === 'repeated selectors' ? 4 : 2.9
        const frame = kind === 'axis dimension' ? this.placement([0, 0, 0], [0, 0, 1], [1, 0]) : this.placement()
        const support = this.add(`CONICAL_SURFACE('',${frame},${radius},${angle})`)
        const start = [radius + z * Math.tan(angle), 0, z]
        const end = [radius + top * Math.tan(angle), 0, top]
        const upper = this.arc([0, 0, top], end[0], end, end)
        let line = this.#basis(start, end, kind === 'negative vector' ? -1.9 : 1)
        if (kind === 'repeated selectors') {
            const span = (top - z) / Math.cos(angle)
            line = this.add(
                `TRIMMED_CURVE('',${line},(PARAMETER_VALUE(0.),PARAMETER_VALUE(0.)),(PARAMETER_VALUE(${span}),PARAMETER_VALUE(${span})),.T.,.PARAMETER.)`
            )
        }
        const seam = this.edge(line, start, end)
        const wire = [seam, [upper[0], false], [seam[0], false]]
        if (!singular) {
            wire.unshift(this.arc([0, 0, z], start[0], start, start))
        }
        const faces = [this.#patch(support, [wire])]
        if (singular) {
            faces.push(this.#patch(this.plane(this.placement([0, 0, top])), [[upper]]))
        }
        const shell = this.add(`CLOSED_SHELL('',(${faces.join(',')}))`)
        const solid = this.add(`MANIFOLD_SOLID_BREP('',${shell})`)
        let auxiliary
        if (kind === 'auxiliary curves') {
            const circle = this.add(`CIRCLE('',${this.placement()},4.1)`)
            const line = this.#basis([0, 0, 0], [1, 0, 0])
            auxiliary = this.add(`GEOMETRIC_CURVE_SET('',(${circle},${line}))`)
        }
        return this.document([solid], 'ADVANCED_BREP_SHAPE_REPRESENTATION', { auxiliary })
    }

    /**
     * Builds a tessellated representation with linked shape geometry or damaged attribute data.
     * @param {'face'|'shell'|'solid'|'repeated strip'|'normal row'} kind Topological link type, strip encoding or malformed normal table.
     * @returns {Uint8Array} AP242 shape representation.
     */
    tessellation(kind) {
        const points = [
            [0, 0, 0],
            [3.6, 0, 0],
            [0, 2.2, 0],
            [3.6, 2.2, 0]
        ]
        const vertices = points.map((point) => `(${point.join(',')})`)
        const coordinates = this.add(`COORDINATES_LIST('',4,(${vertices.join(',')}))`)
        const link = ['face', 'shell', 'solid'].includes(kind)
        const face = link ? this.#patch(this.plane(), [this.#polygon([points[0], points[1], points[3], points[2]])]) : '$'
        const normals = kind === 'normal row' ? '((0.,0.,1.,0.))' : '()'
        let item =
            kind === 'repeated strip'
                ? this.add(`COMPLEX_TRIANGULATED_FACE('',${coordinates},4,(),$,(),((1,2,3,4,4)),())`)
                : this.add(`TRIANGULATED_FACE('',${coordinates},4,${normals},${kind === 'face' ? face : '$'},(),((1,2,3),(3,2,4)))`)
        if (kind === 'shell') {
            const shell = this.add(`OPEN_SHELL('',(${face}))`)
            item = this.add(`TESSELLATED_SHELL('',(${item}),${shell})`)
        }
        if (kind === 'solid') {
            const shell = this.add(`CLOSED_SHELL('',(${face}))`)
            const solid = this.add(`MANIFOLD_SOLID_BREP('',${shell})`)
            item = this.add(`TESSELLATED_SOLID('',(${item}),${solid})`)
        }
        return this.document([item], 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION', { schema: 'AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF' })
    }
}
