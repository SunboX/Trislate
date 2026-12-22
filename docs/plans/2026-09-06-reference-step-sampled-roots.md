# Reference STEP projection at exact sampled roots

Point-to-curve projection uses scalar root search during STEP edge transfer. Its sampled-function search has an exact-zero pass after bracketed roots. The JavaScript solver omitted that pass, so a closed B-spline vertex exactly on an interior lattice point could fail projection and lose its transferred edge range.

The solver now preserves the strict sign tests and reconstructs the zero-sample parameter as `x0 + i * Δx`. This differs from the accumulated evaluation lattice at floating-point precision. Reference right-side probe arithmetic is preserved rather than corrected algebraically.

The strict-sign and exact-zero passes of the scalar root search were verified against revision `c540f316` and the live WebAssembly diagnostic.

The code-owned closed-cubic transfer regression compares exact scalar parameters and transferred topology to live `TraceStepTopology` for closed and tolerance-closed curves in both orientations. Before the change the closed forward case returned no range; all four cases now match. A focused neighboring batch of 14 tests passed. The parent task owns the full source suite.
