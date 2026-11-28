# Changelog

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
