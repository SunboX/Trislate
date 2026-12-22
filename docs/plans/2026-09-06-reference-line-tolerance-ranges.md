# Reference line parameter ranges in curve-on-surface tolerance scans

The tolerance estimator previously clipped every supporting line to the generic curve sampler's `[0, 1]` fallback. Reference line parameter limits are unbounded, and curve analysis obtains the transferred endpoint parameters through analytic curve parameter recovery. A line whose supporting origin is far from its edge can therefore have a large positive or negative parameter interval. Clipping that interval can reverse it and sample geometry far outside the trimmed edge.

The estimator now projects endpoints onto the transferred unit direction and retains the increasing physical interval without clipping. Explicit healed intervals remain authoritative. The curve used by the deviation scan has the same normalized direction, so a STEP vector magnitude does not change the physical meaning of those retained parameters. The staged direction arithmetic comes from the shared STEP line construction port.

Reference-backed synthetic regressions cover four edges, both endpoint orders, negative and distant positive origins, and different STEP vector magnitudes. A separate owner-surface regression verifies normalized curve evaluation with an explicit retained interval. Existing periodic and NURBS parameter tests remain intact.

A production mesh-job interception on the AP203 comparison sample confirms the shape deflection is now exactly `0.13727723189436236`, matching the checked reference implementation. Before this correction it was `2.80060615399497`. The remaining local B-spline wire and control differences are separate work; restoring settings does not establish full model parity.

Verification: `node --test test/src/mesh/curve-tolerance-parameter-range.test.mjs` (5 passing), plus the generated-pcurve bounding-gap, AP203 curve-on-surface tolerance, and planar-line bounding-gap suites (16 passing). Root task coordinates the required full source suite after concurrent changes settle.
