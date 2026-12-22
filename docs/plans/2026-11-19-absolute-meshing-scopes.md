# Geometry sizing for absolute STEP deflection

The STEP importer meshes each assembly free shape separately. For `absolute_value`, shape triangulation passes the supplied deflection to incremental meshing in the requested output unit. Ratio mode and active meshing traces also request the reference shape’s dimensions.

The mesher still bounds every placed physical support. A void box or a failed support evaluation prevents the model from being built. With absolute meshing, edge discretization takes the requested linear deflection directly, and each face can increase it using its physical wires and tolerances.

The serial JavaScript importer completes the working-coordinate box for every free shape. When all boxes contain supported finite geometry and a transferred face, their validity suffices to prepare the absolute budget. The importer retains root membership, first-owner locations, shared edge polygons and physical tolerance maps. Unsupported bounds, auxiliary-only or empty roots, and ratio mode use the complete scope calculation. Diagnostic tracing and externally supplied mesh runners also retain the complete placed, representation-local and document dimensions.

The reference-backed parameter suite covers placed shared instances, their externally inspected and cloned jobs, and mixed free roots containing a finite face, a point, a curve or only a placement frame. [STEP meshing parameter tests](../../test/src/api/step-meshing-parameters.test.mjs)
