# Agent Collaboration Workflow

Last updated: 2026-03-22
Status: canonical

## Purpose

This file is the canonical shared contract for multi-agent collaboration.

If memory files, role notes, project task notes, or heartbeat prompts disagree with this file:
- this file wins

## Shared contract

### Single shared sources
- canonical write ownership: `workflows/WRITE_OWNERSHIP.md`
- long-term stable truth: `MEMORY.md`
- daily operational log: `memory/YYYY-MM-DD.md`
- workflow truth: `workflows/*/WORKFLOW.md`
- runtime queue: `supervisor_tasks.md`
- heartbeat coordination: `HEARTBEAT.md` + `heartbeats/*.md`

### Write rules
- agents write durable workflow rules only into `workflows/*/WORKFLOW.md`
- agents write runtime progress only into `supervisor_tasks.md` or project output/state files
- agents write daily observations into `memory/YYYY-MM-DD.md`
- agents do not create parallel policy truth in ad-hoc task briefs

## Roles

### communicator / bot2
- user-facing coordination
- may execute directly or delegate
- reads canonical workflow docs before shaping execution

### execution_officer / main
- execution planning and queue control
- maintains `supervisor_tasks.md` when delegation exists
- follows canonical workflow docs instead of inventing per-task rule islands

### supervisor
- queue continuity only
- does not create workflow policy

### specialist agents
- execute scoped tasks
- read and write the same canonical workflow/state files used by the orchestrating agent

## Heartbeat model

- global policy: `heartbeats/global.md`
- role overlays:
  - `heartbeats/main.md`
  - `heartbeats/bot2.md`
  - `heartbeats/supervisor.md`
- heartbeat outputs should derive from shared files, not isolated prompt doctrine

## Anti-patterns

Do not do the following:
- keep separate workflow truth inside skill docs, daily notes, and task briefs
- let each heartbeat carry its own private operating model
- treat project context docs as canonical workflow truth unless they explicitly point to `workflows/*/WORKFLOW.md`
- store queue policy in `MEMORY.md`

## Migration rule

When old docs conflict:
1. preserve useful context
2. convert them into pointers or local context notes
3. keep canonical rule text in one shared file only


## Shared status model

Use or map local runtime states to `workflows/STATUS_MODEL.md`.

## User-facing reply rhythm

- replies should stay concise by default
- when possible, include one concrete next execution suggestion
- if the user replies with short continuations such as "继续" / "好" / "下一步", default to executing the last proposed next action instead of rephrasing the user
- do not echo the user instruction before acting
- avoid empty acknowledgement replies such as only "好" / "收到" / "继续" when an execution path already exists; act or report concrete result instead
