# drive-vault-sync 1.3.4 — patch on top of the 1.3.2 release bundle

- Apply: `node apply.mjs <1.3.2 main.js> out.js` (the release workflow does this from `BASE`)
- Test: `BUNDLE=out.js node --test patch.test.mjs` (the 1.2.1, 1.2.2, 1.3.0, 1.3.1 and 1.3.2 tests still pass on `out.js`; the 1.2.3 test already failed on 1.3.x)

## Why this release

1.3.3 had no `patches/1.3.3/` folder, so the release workflow built it from `src/`, which is older than the 1.2.0+ bundles.
That release silently lost everything shipped as patches since 1.2.0: browser sign-in with the Desktop client and full Drive
access, importing notes added by other apps, phone sign-in by link, first-sync comparison, newest-first sync and duplicate
clean-up. Devices that updated to it were signed out (it cannot refresh a browser sign-in) and could not sign in again
("Google device authorization failed (401)": the device-code sign-in was given the Desktop client, "Invalid client type").

1.3.4 goes back to the 1.3.2 bundle and adds the one real change of 1.3.3 as a patch. The release workflow now refuses to
build a version from `src/` while `patches/` exists.

## What changed (ported from the 1.3.3 source change)

**Never overwrite a note while it is being typed in.**

- Uploads record the hash of the bytes actually sent. A note typed into between the scan and the upload used to be stored
  in the cloud under the older scan hash, so other devices saw a phantom change and merged it back over the new text.
- Downloads, merges, keep-both, prefer-remote and planned local deletions are not written into a note that is open in an
  editor and was saved in the last 15 s, has unsaved editor text, or changed since the scan. The note is counted as
  `deferred`, logged as `sync-engine-path-deferred-while-editing`, and retried once typing pauses (18 s), when the
  three-way merge combines both sides.
- A merge whose result equals the local text no longer rewrites the file.
- Version: `manifest.json` 1.3.4.
