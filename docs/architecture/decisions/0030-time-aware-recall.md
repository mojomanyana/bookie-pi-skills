# ADR-0030 · Historical recall for one managed project

Private read-only trial for BK-067. Implements the v4 memory experiment under REQ-007, REQ-014, REQ-016, REQ-024, REQ-025, REQ-027, ADR-0013, ADR-0017 and ADR-0029.

## Decision

Use existing Activity records with explicit typed links. The project remains the unit of disclosure. The Activity UID is stable across an authorized move. The original Markdown and the ordinary local search remain intact. Never rewrite old evidence to express a correction.

The two query times are when an Activity applied (`bookie.occurred_at`) and when it was recorded (`generated.at`). The latter is a recorded timestamp from the source, with no guarantee about the real operator's knowledge or a trusted external clock. Results state those limits. A correction recorded on Friday can apply from Tuesday. Query both times at Wednesday to reconstruct the earlier account. Set the recording cutoff to Friday to include the correction.

Project the explicitly permitted links into a disposable in-memory SQLite database for one request. Store identifiers and times there. Keep text and path checks in the existing bounded filesystem reader. No background scan, credential, new service, model, disk index, note migration or new grant. Derived results can be reproduced from the supplied canonical version. A working tree has no verified commit. Report that fact.

## Boundaries

Only a current authorized managed project can produce a timeline. Select an exact Activity UID. Treat `supersedes` as an explicit correction. Two eligible replacement branches dispute the result. A `depends_on` input must match a current visible target by UID and source hash. A superseded or expired prerequisite invalidates the dependent statement. Only an explicit alternative group permits another matching input. Other links are context. Similarity, order in the file and lexical overlap never establish a requirement.

Missing permission, a missing required record, malformed scope, an incomplete scan, ambiguous identity, a cycle or an exceeded traversal bound cannot yield a conclusion. Expose no hidden label, count or path. Recheck the permission, destination and observed source identities before returning or projecting a result. A denied source cannot be recovered by choosing an earlier date. Data already delivered elsewhere cannot be retrieved.

Roll back the trial by removing the optional reader. No canonical state changes. Compare exact text search, owner lookup and the derived result on the same authorized synthetic collection. Keep this mode separate until measured.
