# Idea: Postgres major-version upgrades in the updater

Status: parked

## The idea
Let the updater move a shop's bundled Postgres from 17 to 18 and later. It would back up first, dump the old cluster, initialise the new version, restore and verify, then switch the service, with the old cluster kept as the rollback. pg_upgrade on Windows is the faster alternative, not yet researched.

## Why it's on hold
Plan self-hosted-foundation ships Postgres 17 and only records that a major upgrade is a dump and restore.

## What would make it worth building
Postgres 17 nears its end of support, or a needed fix or feature exists only in a newer major version.
