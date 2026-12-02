# Template Gallery

A website to browse, search, preview and export email templates produced by our AI agents — plus a
versioned publish API so any new template-producing agent can be connected without touching the
site's code.

## Status

**Phase 1 — design.** Architecture and UX specs are being authored by the factory's `architect`
and `ux` profiles. No application code yet.

## Repository layout

```
docs/
  briefs/        Dispatch prompts sent to each role agent (the contract for that phase)
  decisions/     ADRs — one file per irreversible decision
```

## Where the specs live

Design documents live in the Obsidian vault, not in this repo:

| Document | Owner | Path |
|---|---|---|
| Phase 1 brief (binding contract) | Orchestrator | `~/software-factory/vault/Tasks/PHASE-1-BRIEF.md` |
| System architecture | ARCHITECT | `~/software-factory/vault/Architecture/00-System-Architecture.md` |
| UI/UX flow | UX | `~/software-factory/vault/UX-Specs/00-UX-Flow.md` |

The vault is symlinked at `~/software-factory/vault`.

## How work is dispatched

The factory runs one Hermes profile per role and coordinates through a shared Kanban board:

```
orchestrator  →  kanban board "first-test-project"
                   ├── architect   (Architecture/)
                   ├── ux          (UX-Specs/)
                   ├── coder       (implementation)
                   ├── qa          (QA-Reports/)
                   ├── security    (Security-Audits/)
                   └── devops      (deploy)
```

Each card is created with an explicit prompt (see `docs/briefs/`), an assignee profile, and the
vault as its workspace. Workers report back with file path, line count, and open questions.
