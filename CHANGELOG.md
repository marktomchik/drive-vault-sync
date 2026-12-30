# Changelog

## 1.4.0

Updating from 1.3.4 keeps the sign-in, the settings and the sync state. Devices on 1.3.4 and 1.4.0 can share one vault.

### Safer notes
- The sync engine was rewritten: conflicts, interrupted writes, renames, mass deletions and damaged or foreign cloud data are each handled by tested rules.
- An emptied or unavailable vault never empties the cloud without a question.
- Another vault in the same Drive folder is recognised, and syncing stops instead of mixing the two.
- Files with a byte order mark or an old text encoding arrive byte for byte. Copies that 1.3.4 stored damaged are repaired from the original.
- A change another device saves during a sync is no longer missed.

### Safer sign-in
- New sign-ins ask only for access to the plugin's own files. Full Drive access is a separate choice.
- **Disconnect** can also withdraw the access at Google.
- Sign-in codes for other devices always need a password and show the account before anything changes.
- The sync log hides names of notes, devices and accounts unless you choose to show them.

### Easier start
- A setup wizard, and a summary of what will be uploaded, downloaded and deleted before the first sync.
- English and Ukrainian interface. Installation guide: [INSTALL.uk.md](INSTALL.uk.md).
- Errors say what happened and what to press.

### Faster
- A sync without changes takes under a second, also in large vaults; files are transferred side by side.
- No requests to Google while Obsidian is in the background.
- Phones and tablets skip new or changed files over 100 MB and list them, instead of crashing.
- The Google Drive layer, the sign-in, the settings page and most dialogs were written anew: a smaller plugin that needs less memory.
- Comparing two versions of a long note shows the changed lines, not the whole note as replaced.

### Changed for new installs only
- Importing files added by other apps, and moving their originals to the Drive trash, is off until you turn it on. Existing installs keep their settings.

## 1.3.4 and earlier

See the [releases on GitHub](https://github.com/marktomchik/drive-vault-sync/releases).
