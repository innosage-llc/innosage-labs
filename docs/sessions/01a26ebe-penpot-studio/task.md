# Penpot Studio · Connected tabs

A team dashboard and a project can both report an empty workspace. Studio
should identify each tab, resolve named requests and ask only when a choice
affects the result.

- [x] Share the read-only check across setup, option 7 and direct requests.
- [x] Verify the English and Chinese menus and an upgrade from #285.
- [x] Run `node --test` in `examples/is-penpot-studio` and check two simultaneous remote dashboards.
- [x] Exercise ambiguous requests, suspended tabs and same-name page changes with simulated inputs.

The live check covers dashboard access. File comparisons and edit safeguards
were exercised offline.
