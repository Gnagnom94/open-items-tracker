---
id: ADR-0005
title: GDPR export as a ZIP of JSON files
status: accepted
date: 2025-11-05
source: docs/calls/2025-09-15_kickoff.md
supersedes: []
---
# ADR-0005 — GDPR export as a ZIP of JSON files

## Context
Users can ask for all their data, and for deletion after export.

## Decision
Generate a ZIP with one JSON file per entity, available for 24 hours.

## Consequences
Export and deletion share the same collector.
