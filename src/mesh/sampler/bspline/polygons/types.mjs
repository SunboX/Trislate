/**
 * @typedef {object} PackedNode
 * @property {number} block Index of the 32 consecutive integer keys represented by this node.
 * @property {number} mask Occupied low-order key bits, stored as a signed 32-bit JavaScript bit mask.
 */

/**
 * @typedef {object} ReplayLink
 * @property {number} id Stable physical link slot.
 * @property {number} firstNode First endpoint index.
 * @property {number} lastNode Second endpoint index.
 * @property {boolean} frontier Whether the link borders the mesh domain.
 * @property {boolean} [fixed] Whether the link is an interior constraint.
 * @property {number[]} triangleIds Incident triangle IDs in slot order.
 * @property {boolean} [deleted] Whether an indexed slot has left the live link domain; maintained by `IndexedLinkMap`.
 */

/**
 * @typedef {object} ReplayTriangle
 * @property {number} id Triangle ID.
 * @property {number[]} edgeIds Physical links in triangle traversal order.
 * @property {boolean[]} edgeOrientations Whether each link follows the triangle's orientation.
 */

/**
 * @typedef {object} ReplayMesh
 * @property {Map<number, ReplayLink>|import('./packed-tables.mjs').IndexedLinkMap} links Live links by ID.
 * @property {Map<string, number>} linkIdsByKey Compatibility index by unordered endpoint pair.
 * @property {Map<number, number[]>|import('./node-incidence.mjs').NodeLinkIncidence} nodeLinks Ordered incident link IDs by vertex index.
 * @property {Map<number, ReplayTriangle>|import('./packed-tables.mjs').PackedMap|import('./element-domain.mjs').ElementDomain} triangles Live triangles by ID.
 * @property {import('./element-domain.mjs').LinkReuseQueue} [deletedLinkIds] Link slots available for reuse.
 * @property {Set<string>} [fixedEdgeKeys] Interior constraints by unordered endpoint pair.
 * @property {number} nextLinkId Next fresh link slot.
 * @property {number} nextTriangleId Next fresh triangle ID.
 */

/**
 * @typedef {{id: number, firstNode: number, lastNode: number}} IndexedReplayLink
 * @typedef {{links: Map<number, IndexedReplayLink>, linkIdsByKey: Map<string, number>, nodeLinks?: Map<number, number[]>|import('./node-incidence.mjs').NodeLinkIncidence}} ReplayGraph
 */

/**
 * @typedef {object} DeferredCavityEdges
 * @property {number[]} edgeInfos Signed cavity links whose triangles would be reversed, in cavity order.
 * @property {number[]} externalEdgeIds ID of the new link at the farther end of each deferred link.
 */

/**
 * @typedef {object} ReplayCleanupTracker
 * @property {ReplayMesh['links']} links Link storage observed since the batch began.
 * @property {ReplayMesh['triangles']} triangles Element storage observed since the batch began.
 * @property {Map<number, number>|null} orders Registration position by link ID, or null when the link storage numbers its registrations.
 * @property {number} nextOrder Next position for `orders`.
 * @property {Set<number>} pending IDs of links that may be free and without elements.
 */

/**
 * @typedef {object} ReplayPolygonOptions
 * @property {'source'|'sum'|number[]} [boundaryInsertionOrder] Order for frontier registration.
 * @property {'source'|'sum'|number[]} [interiorInsertionOrder] Order for subsequent surface nodes.
 * @property {'classifier_replay'|'ordered_polygon'|'filtered'} [boundaryBaseMode] Optional boundary triangulation strategy.
 * @property {number[][]} [boundaryBaseUvs] Classifier coordinates corresponding to the frontier.
 * @property {number[][]} [constraintEdges] Constrained node pairs.
 * @property {number[][]} [constraintBoundaryEdges] Material boundary subset of the constraints.
 * @property {'stored'|'boundary'} [constraintEdgeOrderMode] Orientation of the supplied link pairs.
 * @property {object} [geometryScale] Transformation from surface UVs to the mesher's working frame.
 * @property {number[]} [circleCellCounts] Circle-filter cell counts in each parameter dimension.
 * @property {number} [replaySquaredTolerance] Squared tolerance for the insertion predicates.
 * @property {boolean} [applyReplayFrontierAdjust=true] Apply the frontier cleanup.
 * @property {boolean|'private'} [retainReplayState=true] Publish a writable replay graph, discard it when false, or transfer
 *   its private endpoint index to an owning refinement when 'private'.
 * @property {boolean} [collectReplayOutcomes=false] Capture an outcome for each interior insertion.
 * @property {boolean} [collectReplayDetails=false] Include the diagnostic cavity and containment data.
 * @property {boolean} [debugBoundaryReplay=false] Capture snapshots during frontier insertion.
 */

/**
 * @typedef {object} CirclePageBounds
 * @property {number} low Active slots 0 through 31.
 * @property {number} high Active slots 32 through 63.
 * @property {number} uMin Least center U in this coefficient page.
 * @property {number} vMin Least center V.
 * @property {number} uMax Greatest center U.
 * @property {number} vMax Greatest center V.
 * @property {number} maxR2 Greatest squared radius among live slots.
 */

/**
 * @typedef {object} CircleCellMembership
 * @property {number} size Length of the physical cell list at its last inspection.
 * @property {Array<{number: number, low: number, high: number}>} pages Ascending coefficient page IDs and their two ordered membership masks.
 * @property {number} purged Number of registrations removed from these masks by circumcircle test.
 */

/**
 * @typedef {object} CircleCellSubgridState
 * @property {number} size Length of the physical cell list processed into the sub-grid.
 * @property {number} visit Deletion sequence number recorded by the last inspection, or -1 before the first.
 * @property {number} baseline Physical list length after the last compaction; reaching twice this length compacts again.
 * @property {number} tolerance Squared selection tolerance of every registration.
 * @property {number} originU Lower U edge of the cell frame.
 * @property {number} originV Lower V edge of the cell frame.
 * @property {number} widthU Width of the cell frame along U.
 * @property {number} widthV Width of the cell frame along V.
 * @property {CircleSubgridLevel[]} levels Sub-grids from the finest to a single sub-cell.
 */

/**
 * @typedef {object} CircleSubgridLevel
 * @property {number} columns Sub-grid columns along U.
 * @property {number} rows Sub-grid rows along V.
 * @property {number} scaleU Columns per unit of U.
 * @property {number} scaleV Rows per unit of V.
 * @property {Array<number[]|undefined>} lists Ascending registered IDs per sub-cell, row-major; deleted IDs are dropped lazily.
 */

export {}
