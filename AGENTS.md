# AGENTS.md — working rules for this repository

## Roles
This project is built by a multi-profile Hermes factory. One profile per role:
`orchestrator`, `architect`, `ux`, `coder`, `qa`, `security`, `devops`.
Do not do another role's job. If a task needs a decision outside your role, log it as an open
question rather than deciding unilaterally.

## Source of truth
- Product contract: `~/software-factory/vault/Tasks/PHASE-1-BRIEF.md`
- Architecture: `~/software-factory/vault/Architecture/`
- UX: `~/software-factory/vault/UX-Specs/`
- QA: `~/software-factory/vault/QA-Reports/`
- Security: `~/software-factory/vault/Security-Audits/`

The vault wins over anything in this repo's `docs/` if they disagree.

## Phase gates
1. Design (ARCHITECT + UX) → human review → 2. Build (CODER) → 3. QA + SECURITY → 4. Deploy.
No code is written before the design is approved.

## Conventions
- Conventional commits: `feat:`, `fix:`, `docs:`, `chore:`, `refactor:`, `test:`.
- Branch per task: `wt/<task-id>-<slug>`.
- Never commit secrets, rendered HTML fixtures over 1 MB, or generated assets.
- Entity and field names are fixed by the Phase 1 brief — do not rename them in code.
