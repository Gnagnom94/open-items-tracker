---
id: ADR-0001
title: Email verification on sign-up
status: accepted
date: 2025-09-15
source: docs/calls/2025-09-15_kickoff.md
supersedes: []
---
# ADR-0001 — Email verification on sign-up

## Context
Fake and mistyped addresses were the main source of support tickets in the previous product.

## Decision
Every new account must confirm its email address before the first login.

## Consequences
Unverified accounts are purged after 7 days. Social logins count as verified.
