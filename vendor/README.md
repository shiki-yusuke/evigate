# vendor/

`acyclic-eval-0.1.0-alpha.2.tgz` is the `npm pack` output of
[acyclic-eval](https://github.com/shiki-yusuke/acyclic-eval) at
`0.1.0-alpha.2`, vendored here so `package.json`'s
`"acyclic-eval": "file:vendor/acyclic-eval-0.1.0-alpha.2.tgz"` dependency
installs reproducibly without relying on a sibling checkout path or a
published npm package (acyclic-eval is not yet published).

**This is temporary.** Once acyclic-eval reaches a real `0.1.0` release on
npm, this dependency should be replaced with an exact-pinned registry
version (`"acyclic-eval": "0.1.0"`, no `^`/`~` range, until the adapter in
`src/eval-adapters/` has enough of its own regression coverage to safely
track newer versions) and this `vendor/` directory removed.
