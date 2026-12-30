# Drive Vault Sync

Two-way sync between your Obsidian vault and **your own Google Drive** — on desktop and mobile.

![Progress window](preview/progress.png)

- **Live progress for everything it does.** A progress window shows each step (reading the cloud index, checking your vault, comparing, transferring, backing up, saving), every file being uploaded, downloaded, deleted, renamed, merged or backed up, a percentage, an estimate of the time left and per-file errors. The status bar shows the same at a glance; on phones, a notice shows how many files are done.
- **Your edits are merged, not overwritten.** If the same note was edited on two devices in different places, the changes are combined automatically. Only overlapping edits ask you what to keep — with a side-by-side difference view.
- **Safety first.** Before a sync overwrites or deletes anything, the previous version is backed up to Google Drive. Large deletions stop and ask for confirmation. Local deletions go to the trash.
- **Fast and light.** Only changed files are read and hashed. Changes from your other devices are detected with a tiny metadata request instead of downloading the whole index.
- **Works offline.** Changes made without a connection are queued and sent later.
- **Problems are visible.** Files that fail to sync are listed with their error and retried automatically; a copyable sync log helps with troubleshooting.
- **Backups you control.** Automatic backups (only when needed, regularly, or on every sync) plus named full backups that are kept until you delete them. Preview, compare and restore single files or whole backups.
- **Easy multi-device setup.** A wizard leads you through the first sign-in; phones and tablets then sign in by scanning a (password-protected) QR code.
- **English and Ukrainian.** The plugin follows the language of Obsidian. Installation guide in Ukrainian: [INSTALL.uk.md](INSTALL.uk.md).

## Before you start

- **Back up your vault** before the first sync. Sync software moves and deletes files by design; a bug, an interrupted run or a wrong choice can lose data.
- You need a Google account and a free **Google key** (an OAuth client) of your own. The wizard helps you create it; you do this once, on a computer.
- This plugin is not affiliated with Google or Obsidian.

## Setup

Start on a computer. A phone or tablet joins afterwards with a QR code.

1. Install the plugin. It is not in Obsidian's plugin list yet, so use [BRAT](https://github.com/TfTHacker/obsidian42-brat): install **BRAT** from *Settings → Community plugins*, then in its settings press **Add beta plugin**, enter `https://github.com/marktomchik/drive-vault-sync`, choose **Latest version** and press **Add plugin**.
2. The setup wizard opens by itself. You can also start it with *Settings → Drive Vault Sync → Start the setup*.
   1. **Google key.** The wizard opens [Google's page for personal apps](https://console.cloud.google.com/auth/overview/personal). It creates a project and a key that only your own Google account can use. If it asks for an application type, choose **Desktop app**. Copy the **Client ID** and **Client secret** into the wizard, then make sure the [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com) is enabled for that project.
   2. **Sign-in.** Your browser opens. Use the account you created the key with.
   3. **First sync.** Choose **Upload this vault** on your first device and **Download from Google Drive** on every other one.
3. Before anything is changed, the plugin shows the account, the folder and how many files will be uploaded, downloaded and deleted. Nothing happens until you press **Start syncing**.
4. On a phone or tablet: install the plugin the same way. On the computer press *Settings → Drive Vault Sync → Sign in on another device* and point the phone's camera at the QR code.

The plugin now syncs a few seconds after you stop typing, when Obsidian starts, and whenever another device changes something.

**Already have a key of the type "TVs and Limited Input devices"?** It keeps working; you don't have to change anything. For a new sign-in with it, use *Settings → Drive Vault Sync → Set up by hand*. If its project is of the type *External* and still in *Testing*, Google ends the sign-in after 7 days: press **Publish app** on the *Audience* page of the Google Auth Platform.

## Everyday use

| Where | What it does |
| --- | --- |
| Status bar / ribbon cloud icon | Click to sync now. While syncing, click to open the progress window. On phones there is no status bar: use the cloud icon in the ribbon menu. |
| Command **Sync now** | Starts a sync (add it to the mobile toolbar for one-tap sync). |
| Command **Show sync progress** | Opens the live progress window. |
| Command **Show files that failed to sync** | Lists problem files with their errors. |
| Command **Open sync log** | A copyable report of the sync state and recent activity — names of notes, devices and accounts are hidden unless you turn on **Show names**; it never contains your sign-in or the text of your notes. |
| Command **Sync, then open today's daily note** | Syncs first, then opens today's note (uses your Daily notes folder and format). |

## Phones and tablets

- Obsidian runs only while it is open, so the plugin can't sync in the background. It sends pending edits when you leave the app (the system may interrupt this) and checks for changes when you return.
- Keep Obsidian open with the screen on during the first sync of a large vault.
- Every changed file is read into memory to be transferred. So that Obsidian does not crash, phones and tablets skip new or changed files over 100 MB and list them as not synced. The files stay where they are and are never treated as deleted. Sync them on a computer, or add them under *Excluded paths* on that device to hide the message.

## How your data is stored

- Files are uploaded to a folder in your Google Drive (default `ObsidianGoogleDriveSync`) together with an index file that tracks what each device has synced.
- The plugin uses the `drive.file` scope: it can only see files it created itself. Only if you turn on **Allow access to the whole Google Drive** does it ask for full access, which it needs to import files that other apps put into the vault folder (see *Files added by other apps*).
- Your Google sign-in token and OAuth client secret are stored in the plugin's data file inside your vault's configuration folder. Don't share or commit that file.
- Conflict copies and diagnostic files are kept in the hidden `.sync/` folder of your vault.

## Privacy and network use

- The plugin talks only to Google services: `oauth2.googleapis.com` (sign-in), `www.googleapis.com` (Google Drive API) and, only when you run the connection test, `accounts.google.com`.
- There is no telemetry, no analytics and no third-party server. Logs stay on your device.

## Sync order

Files changed in the last 14 days are synced first, newest first, so today's notes arrive before the rest of the vault. Everything else follows in the usual order. Change the number of days, or turn this off with 0, under *Settings → Advanced → Sync recent files first, days*.

## Files added by other apps

Notes that another app (for example an AI assistant or the Google Drive website) puts into the vault folder in Google Drive can be downloaded into the vault. This needs access to the whole Google Drive (browser sign-in with a "Desktop app" key); phones signed in with limited access receive these notes after a computer has imported them.

- **Off by default.** Turn it on with *Settings → Advanced → Import files added by other apps*.
- A quick check looks at files changed since the last check; **the whole vault folder is listed on every manual sync and every 6 hours**, so nothing is missed.
- The file is copied into a file the plugin owns. With *Tidy up imported originals* (off by default) the original then goes to the Drive trash, so no duplicates with the same name pile up.
- If the vault's own copy of a note was trashed in Google Drive, a new copy is created instead of writing into the trash.
- **One file per note** (*Keep only the newest copy of a note*, off by default). If Google Drive ends up with several files of the same name for one note — for example because an app saved a new version next to the old one instead of replacing it — the older copies go to the Drive trash once the newest version is in the vault. A copy that is newer than the vault's version is imported first and never trashed. Trashed copies can be restored from the Drive trash for 30 days.
- More than 50 files at once wait for your review (*Preview files added outside Obsidian*). Local edits are never overwritten — both versions are kept.

## Excluded files

By default the plugin does not sync its own data, Obsidian's workspace layout files, the cache, `.sync/` and `.trash/`. Add more paths under *Settings → Drive Vault Sync → Advanced → Excluded paths*.

## Updating from an earlier version

If you used an earlier build of this plugin under the id `google-drive-vault-sync`, Drive Vault Sync imports its settings, sign-in and sync state automatically the first time it starts. Turn the old plugin off afterwards so that only one of them syncs.

## Development

```bash
npm install
npm run dev     # rebuild main.js on change
npm test        # unit and sync-engine tests
npm run build   # type-check and production build
npm run lint    # Obsidian's review rules
```

All texts of the interface are in [`src/strings.ts`](src/strings.ts), in English and Ukrainian. The code in `src/` contains everything releases up to 1.3.4 did; [`patches/`](patches/) is kept only as history.

Releases are built by GitHub Actions: when `manifest.json` on `main` has a version without a release, the workflow checks that the version files agree, runs the tests, type check and linter, builds `src/`, creates the tag and publishes the release.

```bash
npm version patch --no-git-tag-version   # bump package.json, manifest.json, versions.json
git commit -am "Release x.y.z" && git push
```

## Credits

Drive Vault Sync started as a fork of [Google Drive Vault Sync](https://github.com/Haniewicz/ObsidianGoogleDriveSync) by Haniewicz (MIT license). Its code has since been largely rewritten and is developed independently; small parts and the data format still go back to the original.

## License

[MIT](LICENSE)
