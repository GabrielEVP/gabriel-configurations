# Persistence Contract (shared across all SDD skills)

## Mode Resolution

The orchestrator passes `artifact_store.mode` with one of: `openspec | none`.

The orchestrator ASKs the user which mode they want when `/sdd-new`, `/sdd-ff`, or `/sdd-continue` is invoked for the first time in a session. The choice is cached for the session.

Default (if user doesn't specify): `none`.

## Mode Roles

- **`openspec`**: Source of truth. Files in repo, git history, team-shareable, full audit trail.
- **`none`**: Ephemeral. Lost when conversation ends.

### Mode Comparison

| Capability | `openspec` | `none` |
|------------|------------|--------|
| Cross-session recovery | ✅ (via git) | ❌ |
| Compaction survival | ✅ | ❌ |
| Shareable with team | ✅ (committed files) | ❌ |
| Full iteration history | ✅ (git history) | ❌ |
| Audit trail (archive) | ✅ (full folder) | ❌ |
| Project files created | Yes | Never |

## Behavior Per Mode

| Mode | Read from | Write to | Project files |
|------|-----------|----------|---------------|
| `openspec` | Filesystem | Filesystem | Yes |
| `none` | Orchestrator prompt context | Nowhere | Never |

## State Persistence (Orchestrator)

The orchestrator persists DAG state after each phase transition to enable SDD recovery after compaction.

| Mode | Persist State | Recover State |
|------|--------------|---------------|
| `openspec` | Write `openspec/changes/{change-name}/state.yaml` | Read `openspec/changes/{change-name}/state.yaml` |
| `none` | Not possible — warn user | Not possible |

## Common Rules

- `none` → do NOT create or modify any project files; return results inline only
- `openspec` → write files ONLY to paths defined in `openspec-convention.md`
- NEVER force `openspec/` creation unless orchestrator explicitly passed `openspec`
- If unsure which mode to use, default to `none`

## Sub-Agent Context Rules

Sub-agents launch with a fresh context and NO access to the orchestrator's instructions.

Who reads, who writes:
- SDD (phase with dependencies): sub-agent reads artifacts directly from backend; sub-agent saves its artifact
- SDD (phase without dependencies, e.g. explore): nobody reads; sub-agent saves its artifact

Why:
- Sub-agents read for SDD: SDD artifacts are large; inlining them in the orchestrator prompt would consume the entire context window
- Sub-agents always write: they have the complete detail on what happened; nuance is lost by the time results flow back to the orchestrator

## Orchestrator Prompt Instructions for Sub-Agents

SDD (with dependencies):
```
Artifact store mode: {openspec|none}
Read these artifacts before starting:
  openspec/changes/{change-name}/explore.md (if present)
  openspec/changes/{change-name}/proposal.md (if present)

After completing your work, write your artifact to:
  openspec/changes/{change-name}/{artifact-type}.md
If you return without writing your artifact, the next phase CANNOT find it and the pipeline BREAKS.
```

SDD (no dependencies):
```
Artifact store mode: {openspec|none}

After completing your work, write your artifact to:
  openspec/changes/{change-name}/{artifact-type}.md
If you return without writing your artifact, the next phase CANNOT find it and the pipeline BREAKS.
```

## Skill Registry

The orchestrator pre-resolves compact rules from the skill registry and injects them as `## Project Standards (auto-resolved)` in your launch prompt. Sub-agents do NOT read the registry or individual SKILL.md files — rules arrive pre-digested.

To generate/update: run the `skill-registry` skill, or run `sdd-init`.

Sub-agent skill loading: check for a `## Project Standards (auto-resolved)` block in your prompt — if present, follow those rules. If not present, check for `SKILL: Load` instructions as a fallback. If neither exists, proceed without — this is not an error.

## Detail Level

The orchestrator may pass `detail_level`: `concise | standard | deep`. This controls output verbosity but does NOT affect what gets persisted — always persist the full artifact.
