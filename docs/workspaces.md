# Reviewable CAD workspaces

The native Studio backend exposes persistent workspaces at
`/api/studio/workspaces/{id}`. The desktop UI uses the conversation ID as the
workspace ID when health reports `workspace_api_version: 1`. Existing build
artifacts remain available; a workspace starts empty until a proposal is approved.

Describe a part in chat, inspect **Review feature plan**, open **Preview**, and
choose **Approve** or **Reject**. **Undo model change** and **Redo model change**
operate on committed model states. Approval never calls a model or rebuilds a
different script: it commits the exact immutable preview that was reviewed.

## API

All workspace reads and writes require the existing Studio bearer token and
same-origin/loopback boundary. IDs contain 1–64 ASCII letters, digits, hyphens
or underscores. `GET /api/studio/workspaces/{id}` returns the committed model,
revision, pending/resolved proposal, feature tree, history and undo/redo state.
Reading a new ID returns an empty workspace at revision zero.

Every POST includes `expected_revision`. A mismatched revision returns 409;
the client must refresh and review again. The actions are:

- `chat`: pass the usual chat body under `request`. The model may ask a
  clarification or produce a candidate. A candidate is compiled and checked,
  then staged as a proposal. A clarification preserves the current proposal.
  The response contains `workspace`, `chat`, and `preview`; `chat.design` is
  null so a client cannot mistake a preview for a committed model. Remote
  design turns revise the server's committed head, rather than a stale
  client-supplied base. The deterministic local helper can create replacement
  template proposals but cannot revise an existing script conversationally.
- `propose`: pass `intent` (the existing DesignIntent/template/script object)
  and an explicit `cad_provider`. This is also the manual-modeling entry point.
- `edit_feature`: pass `component_index`, `step_index`, `parameters`, and
  `cad_provider`. Existing numeric parameters can be changed. The backend
  loads the exact committed script, edits it, validates it and rebuilds a
  candidate. It does not change the current model. Dimensions are millimetres;
  expressions and unit conversion are not supported by this endpoint.
- `approve` / `reject`: include the current `proposal_id`. Approval creates
  one committed transaction and advances the revision. Reject discards its
  eligibility for approval and leaves the model and revision unchanged. A
  replaced, rejected, approved or stale proposal cannot be approved again.
- `undo` / `redo`: move one whole committed transaction and advance the
  revision. Pending proposals become stale. Approving after undo removes the
  abandoned redo branch, while retaining the audit history.

Example template proposal:

```json
{
  "action": "propose",
  "expected_revision": 0,
  "cad_provider": "opencascade",
  "intent": {
    "template": {
      "template": "l_bracket",
      "width": 60,
      "depth": 45,
      "height": 40,
      "wall": 6
    }
  }
}
```

Review the returned `preview` and `workspace.proposal.model.features`, then
send `{"action":"approve","expected_revision":0,"proposal_id":"<returned ID>"}`.
Use `GET /api/studio/design/{design_id}` to reload a stored preview or approved
model without recompiling it. Exports continue to use the existing explicit
export API and a design ID; approval never exports or overwrites external files.

## Persistence and limits

The workspace's head, proposal and history are saved together by atomic file
replacement under `<studio-data-dir>/workspaces/`. A failed build, failed
check, stale approval or failed save leaves the previous committed model intact.
The underlying content-addressed CAD artifacts may be cached and journalled
during preview; this does not make them the workspace's committed model.
Workspace history records approval/undo/redo, timestamp, revision and design ID.
Prompt text is not copied into workspace history.

Each workspace permits 128 committed history actions, with a 16 MiB metadata
ceiling. Reaching a limit returns a clear error rather than silently dropping
history. One Studio service owns writes to a data directory; do not run multiple
independent service processes against the same workspace directory. The mutex
serializes writers inside that service, including concurrent approvals. There
is no cross-process workspace lock.

Only previews reported as `verified: true` by the existing CAD checks can be
approved. Those are the existing geometry/template checks; this does not claim
FEA, manufacturability or interference validation. The feature tree exposes
the supported construction steps and numeric parameters, with conservative
sequential dependencies. Arbitrary dependency repair, feature suppression and
reordering, sketch constraint solving, assembly mates and advanced analysis
remain outside this implementation and are reported as unsupported capabilities.
The desktop exposes review/approval/history controls and the feature plan;
numeric feature edits are currently exposed through the API.

The legacy `/chat` and `/design` APIs still produce immutable artifacts for
existing clients. They do not change any workspace head. New desktop sessions
use the workspace chat API when advertised by health.

## Verification

`cargo test -p dawn-cad-studio --test workspaces` runs real HTTP and OpenCascade
acceptance tests: preview versus commit, replay and stale approval refusal,
concurrent approval, failed geometry input, numeric parameter editing, undo/redo,
rejection, agent clarification, restart persistence and geometry reload. Unit
tests cover failed atomic replacement, corrupt metadata, invalid IDs and refused
parameter changes. UI tests cover preview isolation, explicit approval and
conflict recovery without automatic retries.
