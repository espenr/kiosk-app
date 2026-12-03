# docker — Pi emulator
Rot: ../CLAUDE.md

## What this is
`pi/` builds a container that runs a release the way the Pi does: the release-directory layout, nginx, and the backend on :3001 as user `pi`. Drive it with `../scripts/pi-emulator.sh up [--native]|status|screenshot|shell|down`, and open http://localhost:8080.

## What to load
| Task | Load | Skip |
|---|---|---|
| Use or change the emulator | `pi/README.md`, `pi/Dockerfile`, `pi/entrypoint.sh` | `../src/`, `../server/` |
| nginx config as on the Pi | `pi/nginx-kiosk.conf` | the rest |

It does not emulate Chromium/X11, CEC, unclutter, systemd timers or the updater. For those, see `../scripts/CONTEXT.md`. Nothing fits → `../CLAUDE.md`.

## Don't
- Don't commit `pi/data/` or `pi/env`. They can hold real secrets copied from the SD backup, and both are gitignored.
