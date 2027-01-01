# Expo CLI file matching

Expo SDK 54 uses `globStream` in its CLI to stop searching after the first
match. The patched `glob` 15 package exposes async iterators. This adapter
turns that iterator into a Node readable stream and passes through Expo’s
abort signal. Other installed consumers keep using the upstream APIs.

The root `glob` override points to this directory. The npm alias
`glob-reader` installs the upstream package without depending on the
adapter itself. Keep `install-links=true` for clean installs.

After upgrades, check `npm ls --all`, `npm audit` and
`node --test scripts/test-build-dependencies.cjs scripts/release/client-bundles.test.cjs`.
The tests exercise the installed CLI and offline Android and web exports.
When the CLI no longer uses the stream API, remove this adapter and the
root file dependency, update the override and keep testing file discovery.
