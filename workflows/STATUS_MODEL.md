# Unified Workflow Status Model

Last updated: 2026-03-22
Status: canonical

## Purpose

This file defines the recommended shared status vocabulary for workflow docs and runtime state files.

If a workflow needs extra local states, it may add them, but should map them back to this shared set.

## Core status set

- `PENDING` — not started yet
- `RUNNING` — actively executing
- `BLOCKED` — cannot continue without dependency, environment fix, or access
- `NEEDS_REVIEW` — awaits human/agent review before proceeding
- `MANUAL` — waiting for manual handoff or external manual action
- `DONE` — completed successfully
- `FAILED` — finished unsuccessfully

## Mapping guidance

### Existing common variants
- `ready_for_next` -> `NEEDS_REVIEW` or `PENDING` for the next step
- `running` -> `RUNNING`
- `done` -> `DONE`
- `failed` -> `FAILED`
- `PRO_CALL_FAILED` -> `FAILED`
- `WAITING_MANUAL_PRO_OUTPUT` -> `MANUAL`
- `request_prepared` -> `PENDING`

## Usage rule

- canonical workflow docs should explain their local states using this model
- state files may keep current implementation values, but should document mapping to this model
- new workflow docs should prefer this vocabulary by default
