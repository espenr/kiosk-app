# docs — reference
Rot: ../CLAUDE.md

## What's here
| Topic | File | Load when |
|---|---|---|
| Running, diagnosing and rebuilding the Pi | `pi-operations.md` | Something is wrong on the TV, or the task touches Pi OS setup |
| Pi 4 migration checklist (in progress) | `PI4_MIGRATION.md` | Working on the migration, hardware, hostname or IP |
| Session handoff for the migration (Norwegian) | `PI4_HANDOFF.md` | Resuming the migration in a new session |

## What not to load
- Both `PI4_*` files are for the migration only. When it is done, delete them or fold any lasting facts into `pi-operations.md`.
- There is no architecture documentation on purpose. For how the app works, read the code through `../src/CONTEXT.md` and `../server/CONTEXT.md`.

## Rules for adding a doc
Add a doc only for things the code cannot tell you: state on the Pi, external setup (Google, iCloud, router), or a procedure. Before writing, check each fact against the code or the live Pi. Don't write plans, phase reports or post-mortems; the git history covers them.
