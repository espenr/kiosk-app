# Handoff: Kiosk på ny Raspberry Pi 4

**Dato:** 2026-11-14, oppdatert 2026-12-03 · **Repo:** `/home/espen/dev/kiosk-app` (GitHub `espenr/kiosk-app`)
**Neste økt:** Fortsett der vi slapp når den nye Pi 4 (8 GB) er på plass.
**Plassering:** `docs/PI4_HANDOFF.md`. Slett eller flytt til `docs/archive/` når migreringen er ferdig.

## Hovedkilde: les denne først
**`docs/PI4_MIGRATION.md`** i repoet er den komplette sjekklisten, med status, tilstand som må bevares, kommandoer og repo-endringer.
Dette dokumentet gjentar den ikke, men gir bare kontekst og nåværende tilstand.

## Kort bakgrunn
- Kiosk-Pi-en var en **Raspberry Pi 2 Model B** med USB-wifi-pinne. Den døde 2026-10-11. Brukeren trodde først det var en Zero 2 W, men loggene viste noe annet.
- Det nye vertsnavnet er bestemt: **`kiosk`** (`kiosk.local`). Det gamle var `pi` (`pi.local`).
- Det gamle SD-kortet (Kingston Canvas Select Plus, 16 GB) kjører Raspberry Pi OS Trixie med 32-biters brukerland og LXDE/X11. Appen er installert som releaser, og en auto-updater henter nye releaser fra GitHub.

## Tilstand nå (2026-12-03)
- **Pi 4 er i drift uten skjerm.** Den kjører fra **originalkortet**.
  - Adresse: `192.168.50.37` på wifi. IP-en er reservert i ruteren for MAC-adressen `88:a2:9e:b5:99:a2`.
  - Vertsnavnet er fortsatt `pi` / `pi.local`.
  - Nettverkskabelen er trukket ut.
  - Strømsparing på wifien er slått av permanent.
- **Kontrollene i §3 er OK**, med unntak av skjermen. Detaljene står i `PI4_MIGRATION.md` §3a. Det som fungerer:
  - alle tjenester
  - `/api/health`
  - kalender og bilder (113)
  - releasen `v2026.11.14.158`
  - `throttled=0x0`
  - ingen I/O-feil
- **TV tilkoblet (2026-12-03):** skjerm, rotasjon og CEC av/på er verifisert. Klokkeproblem ved oppstart er fikset, se §3b i `PI4_MIGRATION.md`.
- **SSH:** `ssh pi@kiosk.local` eller `ssh pi@192.168.50.37`.
  - Nøkkelen på dev-maskinen er lagt inn på kortet. Kortet godkjente bare en eldre nøkkel.
  - `sudo` krever ikke passord. Passordet til `pi` er ukjent.
- **Backup:** `~/kiosk-sd-2026-11-14.img` med `.sha256` er kontrollert og urørt.
- **Git:** husk at hver push til `main` lager en release.

## Neste steg
1. ~~Koble til TV-en og sjekk skjerm, rotasjon og CEC~~: gjort 2026-12-03.
2. Oppgrader kjernen etter at skjermen er bekreftet: v8 6.12.47 → 6.12.62 er tilgjengelig.
3. ~~Bytt navn til `kiosk`~~: gjort 2026-12-03, se §4a. Det avdekket en Chromium-lås og en feil i auto-update, begge fikset.
4. Følg §5 for repo-endringene. IP-en er nå avgjort: **`.37`**. Nytt punkt: oppryddingen av releaser i `auto-update.sh`, siden det lå 21 gamle på Pi-en.
5. Vurder å bytte passordet til `pi`. Hashen ble eksponert i en chat-økt.
6. Vurder å utvide filsystemet eller flytte til et større kort senere. Det er 5,4 GB ledig nå.

## Åpne spørsmål
- ~~Riktig IP-adresse~~: avgjort, det blir **`.37`** (reservert 2026-12-03).
- ~~CEC-port og HDMI-navn på Pi 4~~: avgjort. `HDMI-1` og `/dev/cec0`, som standardvalget til `cec-client` treffer. Ingen endring trengs.
- **Om `--disable-gpu` kan fjernes:** må testes på enheten.
- **Om docs-omleggingen fra `stale-docs-restructure` skal gjøres på nytt:** utsatt.

## Merknader for agenten
- Kommandoer som krever sudo kan ikke kjøres via `!`-prompten fordi den mangler TTY for passord. Be brukeren bruke et vanlig terminalvindu eller `pkexec`.
- Svar brukeren på norsk. Dokumentasjonen i repoet er på engelsk.

## Foreslåtte skills
- **`smith-felles:folder-architect`**: bare hvis docs-omleggingen skal gjøres på nytt oppå `origin/main`.
- **`code-review`**: før push av repo-endringene i §5, siden pushen publiserer en release til kiosken.
- **`run`**: for å starte appen lokalt og sjekke endringer, for eksempel `RecoveryPage.tsx`, før push.
