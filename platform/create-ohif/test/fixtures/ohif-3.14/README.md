# An OHIF 3.14 workspace

`before/` is a small workspace that works on OHIF 3.14: a mode copied from
OHIF's own, an extension with a hanging protocol and a panel, a site
configuration and a JSONC customization. `after/` is what
`create-ohif codemod` makes of it. `tests/codemod-cli.test.mjs` runs the
command on a copy of `before/`, compares every file with `after/`, and lists the
sites that it leaves to a person.

`before/` is deliberately out of date. Don't update it to the current APIs. When
a codemod changes on purpose, run it on a copy of `before/`, read the
difference, and copy the result to `after/`.
