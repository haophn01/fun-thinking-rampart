# Idea: Multi-tenant SaaS

Status: parked

## The idea
One shared Rampart serving many small businesses: each organization's data is kept separate (an org id on every row, enforced in every query and in the route matrix), with self-signup, per-org admins and per-org audit chains.

## Why it's on hold
Launch is one instance per customer first (postgres-object-storage, Q2 a). Multi-tenancy is a large rework of every repository and of the tests.

## What would make it worth building
Enough customers that running one instance each gets costly or slow to operate. Postgres (plan postgres-object-storage) makes it practical.
