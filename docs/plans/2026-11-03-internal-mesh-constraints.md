# Internal mesh constraints

Constraint enforcement inserts internal edges before adjusting the frontier.
For each fixed link, the mesher checks which side already has
an incident triangle and reconstructs any missing side in stored link order.
It performs this step after the initial boundary insertion and after later
vertex batches, before repairing the frontier.

The JavaScript Delaunay replay now follows that order. Fixed links remain
distinct from frontier links: they constrain triangulation without defining a
material side. The regression tests exercise single and multiple internal
constraints across different polygon sizes, placements and scales, and check
both the retained links and the covered area.
