# STEP quasi-uniform surface transfer

The surface descriptor previously required a `B_SPLINE_SURFACE_WITH_KNOTS` entity even when STEP supplied the standard `QUASI_UNIFORM_SURFACE` subtype. Consequently, a valid rational surface with inherited degrees and control poles was not evaluable.

The surface translator converts both polynomial and rational quasi-uniform surfaces to explicit B-spline surfaces before transferring them. For each axis it creates `poleCount - degree + 1` knots numbered from zero, assigns internal multiplicity one, and assigns both endpoints multiplicity `degree + 1`. The JavaScript descriptor now applies that conversion, then uses its existing knot normalization, rational weights, domains, and face-transfer pipeline.

The regression creates an asymmetric, multi-span control net in code and tests both direct polynomial and complex rational STEP encodings. The checked-in reference WASM produces identical complete meshes for the implicit and equivalent explicit forms. JavaScript now preserves the same equivalence and exact descriptor knot data. Direct inherited-field handling has a separate regression. This capability also resolves all five quasi-uniform supports found in the AP203 gallery input that exposed the omission; subsequent meshing parity remains independently testable.
