# Expo CLI archive extraction

Clu uses Expo SDK 54. Its CLI calls `tar.extract()` with a file or as the
last stage of a Node pipeline. [Tar 8](https://github.com/isaacs/node-tar/blob/main/CHANGELOG.md#80)
accepts an async iterable as input. The adapter forwards that iterable and
waits for the reader to finish. It implements only the extraction calls used
by this CLI.

The root override routes the CLI's tar 7 dependency here. The npm alias
`tar-reader` resolves to the maintained `tar` package. The project's
`install-links=true` setting lets npm install this folder as a package
without creating a junction between Windows drives.

Use Node 22.24.0 and run `npm ci` from the app root. After a dependency
change, run `npm ls --all`, `node --test scripts/test-build-dependencies.cjs`
and the Expo exports for web, Android and iOS. Check that the lockfile
resolves `tar-reader` to the intended registry release of `tar`.

When Expo supports the updated extraction API directly, remove this folder,
the root `tar` dependency and override, and the adapter-specific assertions.
Recheck whether the other file dependencies still need `install-links`.
Keep the extraction, checksum and interrupted-input tests.
