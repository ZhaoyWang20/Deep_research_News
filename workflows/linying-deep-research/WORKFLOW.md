# Linying Deep Research Workflow

Last updated: 2026-03-25
Status: canonical

## Purpose

This document is the canonical workflow truth for the Linying deep research pipeline.

This document is the detailed research sub-workflow of:
- `workflows/linying-research-flow/WORKFLOW.md`

If project notes, scripts, memories, or skill references disagree with this file:
- this file wins

## Scope

Covers the recurring deep research / news-to-briefing pipeline that writes into:
- `projects/linying/deep_research/raw_news/`
- `projects/linying/deep_research/briefings/`
- `projects/linying/deep_research/exports/`
- `projects/linying/deep_research/review_logs/`
- `projects/linying/deep_research/stages/`
- `projects/linying/deep_research/movie_library/`
- `projects/linying/deep_research/plot_pipeline/`

Creative-flow note:
- 创作流 Stage 1 reuses this same research path
- do not fork a separate creative-only research policy unless the parent workflow changes

## Canonical Run Shape

1. collect raw news
2. score / prioritize
3. attach candidate films or topics
4. run deeper research package generation
5. review and cap retries
6. write briefing artifacts
7. optionally emit downstream plot-pipeline inputs

## Runtime truth

- canonical workflow truth lives only in this file
- orchestration entrypoint currently lives in `scripts/linying_workflow/workflow_master.js`
- `workflow_master.js` is implementation/orchestration, not a parallel workflow authority
- `projects/linying/deep_research/movie_library/` and other project folders are state/output layers, not workflow authority
- plot pipeline workflow remains a sub-workflow documented at `projects/linying/deep_research/plot_pipeline/WORKFLOW.md`

## Policy

- keep workflow truth here
- keep scripts as implementation
- keep outputs in project directories
- do not move recurring output folders to archive during routine cleanup


## Shared status model

Use or map local runtime states to `workflows/STATUS_MODEL.md`.

## Candidate exclusion rule

- maintain an exclusion list at `projects/linying/deep_research/config/movie_exclusions.json`
- movies already completed, actively in production, or explicitly blocked must be filtered before deep research execution continues
- exclusion config is an input/control file for this workflow, not a parallel workflow authority

## Summarizer and delivery rule

- raw fetch / raw research output is not user-deliverable by default
- before sending to LoNEi, generate a readable summarizer artifact that includes complete titles, source/platform, score, selection reason, and a full-sentence digest for each kept item
- when a file is the intended deliverable, send the real generated file as an attachment; do not send only a filename or path as a substitute for delivery
- chat text may accompany the file, but must not replace the attachment when the workflow promises a document deliverable

## Candidate recommendation preference

- before proposing new movies, scan the existing deep research movie library first and check whether today's news creates deeper or fresher connections with movies already researched
- recommendation may be more exploratory at the hypothesis stage, but verification must remain conservative: bold hypotheses, careful verification
- when tie-breaking or expanding the candidate pool, prefer English-language animated films unless stronger contrary evidence exists

## Research cache rule

- for any candidate movie, check existing deep research storage first
- if a reusable prior research record exists, read and reuse it instead of recomputing full research
- only run fresh research when the movie has no usable prior record or the stored record is incomplete for current workflow needs
