# Changelog

## 1.3.0 — 2026-12-25

- Distinguish local and connected repositories in slices. Show the source
  lines of `covers` paths for decisions, refinements and signals when Lipi
  1.6.0 or newer supplies them.
- Keep repository scope, reproducibility, warnings and per-repository
  test counts in coverage maps. Unavailable sources remain visible even
  when T4 is off.
- Refresh the skill references and project rules from Lipi 1.6.3. Preserve
  the installed directory structure so local links and images resolve.

Lipi 1.4.3 remains the minimum.

## 1.2.0 — 2026-12-13

- Allow DSH 0.3.0 from rc.1 and 0.2.2 from rc.3. The previous exact
  engine requirement prevented newer DSH builds from loading the bundle.
- Verify tool, command and skill registration in isolated DSH web profiles
  on 0.3.0-rc.1 and 0.2.2-rc.5.
- Refresh the skill references to Lipi 1.5.1. Show discussion outcomes
  and evidence quotes with source locations in slices when available.

Lipi 1.4.3 remains the minimum. Use Lipi 1.5.1 for all discussion features.

## 1.1.0 — 2026-11-28

- Add document text search to `lipi_slice` and `/lipi-slice` with candidate
  excerpts, file/line locations, and connected-repository queries.
- Add `consumes` and `produces` role filters for target, diff, and staged slices.
- Preserve search suggestions and source metadata; show changed section
  excerpts and role information in the agent's slice output.
- Refresh English and Russian skill references and project rules from lipi 1.4.3.

Requires lipi 1.4.3 or newer. Upgrade it with `pipx upgrade lipi` before
updating the bundle. For projects still using older rules, preview
`lipi init --dry-run`, then apply `lipi init`.

## 1.0.0 — 2026-11-19

First release as `@lipisutra/dsh-lipi`.

- Tools `lipi_check`, `lipi_slice`, `lipi_map`, `lipi_graph`, and `lipi_new`.
- Host commands `/lipi-check`, `/lipi-slice`, `/lipi-init`, `/lipi-doctor`,
  `/lipi-map`, and `/lipi-lang`.
- Result cards in the chat and a status widget in the composer dock.
- The built-in `lipi` skill with references for every documentation edition.
- English and Russian documentation editions.
