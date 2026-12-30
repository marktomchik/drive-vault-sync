import { getLanguage } from "obsidian";

/**
 * Every text the user sees, as [English, Ukrainian]. Obsidian's own language decides which one is shown; English is
 * the fallback. The sync log is technical and stays in English.
 *
 * `{name}` is replaced by a value. `{count|file|files}` picks a word by the number: one|other in English,
 * one|few|many in Ukrainian (1 файл, 2 файли, 5 файлів). File, folder and device names go in “…” or «…», because the
 * sync log hides what stands in such quotes.
 */
const strings = {
  theDriveVaultSyncSettingsFile: [
    "The Drive Vault Sync settings file (data.json) is unreadable, so syncing is stopped to protect your notes. Restart Obsidian; if that does not help, reinstall the plugin and sign in again.",
    "Файл налаштувань Drive Vault Sync (data.json) не читається, тому синхронізацію зупинено, щоб захистити нотатки. Перезапусти Obsidian. Якщо не допоможе, перевстанови плагін і увійди знову."
  ],
  syncWithGoogleDrive: [
    "Sync with Google Drive",
    "Синхронізувати з Google Drive"
  ],
  driveVaultSyncImportedYourSettings: [
    "Drive Vault Sync imported your settings and Google sign-in from the previous version. Turn off the old copy of the plugin in Settings → Community plugins so the two don't sync at the same time.",
    "Drive Vault Sync переніс налаштування і вхід у Google з попередньої версії. Вимкни стару копію плагіна в «Налаштування → Сторонні додатки», щоб вони не синхронізували одночасно."
  ],
  googleNoLongerAcceptsThisSign: [
    "Google no longer accepts this sign-in, so syncing is paused. Your notes are safe. Open Settings → Drive Vault Sync and sign in again.",
    "Google більше не приймає цей вхід, тому синхронізацію призупинено. Нотатки в безпеці. Відкрий «Налаштування → Drive Vault Sync» і увійди знову."
  ],
  driveVaultSyncTheSettingsFile: [
    "Drive Vault Sync: the settings file was damaged, so the last good copy was restored.",
    "Drive Vault Sync: файл налаштувань був пошкоджений, тому відновлено останню справну копію."
  ],
  driveVaultSyncTheSettingsFile2: [
    "Drive Vault Sync: the settings file is unreadable and no backup was found. Syncing is stopped to protect your notes. Restart Obsidian; if that does not help, reinstall the plugin and sign in again.",
    "Drive Vault Sync: файл налаштувань не читається, а його копії немає. Синхронізацію зупинено, щоб захистити нотатки. Перезапусти Obsidian. Якщо не допоможе, перевстанови плагін і увійди знову."
  ],
  googleDriveConnectedAs: [
    "Google Drive connected as {accountLabel}.",
    "Google Drive під'єднано: {accountLabel}."
  ],
  googleDriveConnected: [
    "Google Drive connected.",
    "Google Drive під'єднано."
  ],
  googleDriveDisconnected: [
    "Google Drive disconnected.",
    "Google Drive від'єднано."
  ],
  disconnectedHereButGoogleCouldNot: [
    "Disconnected here, but Google could not be reached, so the access itself still exists. Remove it at myaccount.google.com/connections.",
    "Тут від'єднано, але Google не відповів, тому сам доступ ще існує. Прибери його на сторінці myaccount.google.com/connections."
  ],
  googleDriveIsNotConnectedOpen: [
    "Google Drive is not connected. Open Settings → Drive Vault Sync and sign in.",
    "Google Drive не під'єднано. Відкрий «Налаштування → Drive Vault Sync» і увійди."
  ],
  thisIsNotACompleteSign: [
    "This is not a complete sign-in code. Copy the whole link again, or create a new code on the other device.",
    "Це неповний код входу. Скопіюй посилання ще раз повністю або створи новий код на іншому пристрої."
  ],
  thisSignInCodeHasNo: [
    "This sign-in code has no password, so it is not accepted. Update the plugin on the other device and create a new code there.",
    "Цей код входу не має пароля, тому його не прийнято. Онови плагін на іншому пристрої та створи там новий код."
  ],
  couldNotCheckWhichGoogleAccount: [
    "Could not check which Google account this code belongs to, so nothing was changed. Check the internet connection, or create a new code on the other device.",
    "Не вдалося перевірити, якому акаунту Google належить цей код, тому нічого не змінено. Перевір інтернет або створи новий код на іншому пристрої."
  ],
  anotherAccount: [
    "another account",
    "інший акаунт"
  ],
  signedInToGoogleDrive: [
    "Signed in to Google Drive.",
    "Вхід у Google Drive виконано."
  ],
  driveVaultSyncNotesThatOther: [
    "Drive Vault Sync: notes that other apps add to the vault folder in Google Drive can't be seen with this sign-in (limited access). Open Settings → Drive Vault Sync → Advanced and turn on “Files added by other apps” to download them.",
    "Drive Vault Sync: з цим входом (обмежений доступ) не видно нотаток, які інші програми додають у папку сховища на Google Drive. Щоб завантажувати їх, відкрий «Налаштування → Drive Vault Sync → Додатково» і ввімкни «Файли з інших програм»."
  ],
  driveVaultSyncThisPhoneUses: [
    "Drive Vault Sync: this phone uses limited Google access, so notes added by other apps arrive here after the computer imports them. To import them here too, sign in on the computer through the browser, then use “Sign in on another device”.",
    "Drive Vault Sync: цей телефон має обмежений доступ до Google, тому нотатки з інших програм з'являться тут після того, як їх забере комп'ютер. Щоб забирати їх і тут, увійди на комп'ютері через браузер, а потім натисни там «Увійти на іншому пристрої»."
  ],
  driveVaultSyncFilesAddedOutside: [
    "Drive Vault Sync: {count} files added outside Obsidian are waiting. That is more than {limit}, so nothing was imported. Run “Preview files added outside Obsidian” to review them.",
    "Drive Vault Sync: {count} {count|файл|файли|файлів} додано поза Obsidian. Це більше ніж {limit}, тому нічого не імпортовано. Щоб переглянути їх, виконай команду «Переглянути файли, додані поза Obsidian»."
  ],
  thisSignInOnlySeesFiles: [
    "This sign-in only sees files the plugin created. Sign in with full access in the plugin settings (desktop) to see files added by other apps.",
    "Цей вхід бачить лише файли, створені плагіном. Щоб бачити файли з інших програм, увійди з повним доступом у налаштуваннях плагіна на комп'ютері."
  ],
  lookingForFilesAddedOutsideObsidian: [
    "Looking for files added outside Obsidian…",
    "Шукаю файли, додані поза Obsidian…"
  ],
  previewFailed: [
    "Preview failed: {error}",
    "Перегляд не вдався: {error}"
  ],
  backupCreated: [
    "Backup “{label}” created.",
    "Резервну копію «{label}» створено."
  ],
  restoredFromTheBackupOfThe: [
    "Restored from the backup of {time}. The restored files will be synced to your other devices.",
    "Відновлено з резервної копії від {time}. Відновлені файли синхронізуються на інші пристрої."
  ],
  restored: [
    "Restored {path}.",
    "Відновлено «{path}»."
  ],
  googleDriveSyncFailed: [
    "Google Drive sync failed: {error}",
    "Синхронізація не вдалася: {error}"
  ],
  waitForTheCurrentSyncTo: [
    "Wait for the current sync to finish first.",
    "Спершу дочекайся кінця поточної синхронізації."
  ],
  scanningTheGoogleDriveFolder: [
    "Scanning the Google Drive folder…",
    "Перевіряю папку на Google Drive…"
  ],
  noLeftoverFilesFoundGoogleDrive: [
    "No leftover files found — Google Drive is clean.",
    "Зайвих файлів немає, на Google Drive чисто."
  ],
  movingOfFilesToTheGoogle: [
    "Moving {done} of {count} files to the Google Drive trash…",
    "Переношу в кошик Google Drive: {done} з {count}…"
  ],
  movedLeftoverToTheGoogleDrive: [
    "Moved {count} leftover {count|file|files} to the Google Drive trash.",
    "У кошик Google Drive перенесено {count} {count|зайвий файл|зайві файли|зайвих файлів}."
  ],
  replaceTheCloudCopyWithThis: [
    "Replace the cloud copy with this vault?",
    "Замінити копію в хмарі цим сховищем?"
  ],
  theCloudCopyBecomesIdenticalTo: [
    "The cloud copy becomes identical to this vault. Changed and missing files are backed up first, and the old versions go to the Google Drive trash. On their next sync your other devices take over the result; files changed there meanwhile are kept.",
    "Копія в хмарі стане такою самою, як це сховище. Змінені й відсутні файли спершу потраплять у резервну копію, а старі версії — у кошик Google Drive. Під час наступної синхронізації інші пристрої отримають цей результат; файли, змінені там тим часом, збережуться."
  ],
  replaceCloudCopy: [
    "Replace cloud copy",
    "Замінити копію в хмарі"
  ],
  replaceThisVaultWithTheCloud: [
    "Replace this vault with the cloud copy?",
    "Замінити це сховище копією з хмари?"
  ],
  filesOnThisDeviceAreOverwritten: [
    "Files on this device are overwritten with the versions from Google Drive (changed files are backed up first). Next, you can choose which files that exist only on this device should be kept.",
    "Файли на цьому пристрої буде замінено версіями з Google Drive (змінені файли спершу потраплять у резервну копію). Далі обереш, які файли, що є тільки тут, залишити."
  ],
  continue: [
    "Continue",
    "Продовжити"
  ],
  theSyncStateOfThisDevice: [
    "The sync state of this device was reset. The next sync compares every file.",
    "Стан синхронізації цього пристрою скинуто. Наступна синхронізація порівняє всі файли."
  ],
  previewFilesAddedOutsideObsidianDry: [
    "Preview files added outside Obsidian (dry run)",
    "Переглянути файли, додані поза Obsidian (без змін)"
  ],
  syncNow: [
    "Sync now",
    "Синхронізувати зараз"
  ],
  showSyncProgress: [
    "Show sync progress",
    "Показати хід синхронізації"
  ],
  showFilesThatFailedToSync: [
    "Show files that failed to sync",
    "Показати файли, які не синхронізувалися"
  ],
  openSyncLog: [
    "Open sync log",
    "Відкрити журнал синхронізації"
  ],
  connectGoogleDrive: [
    "Connect Google Drive",
    "Під'єднати Google Drive"
  ],
  disconnectGoogleDrive: [
    "Disconnect Google Drive",
    "Від'єднати Google Drive"
  ],
  syncThenOpenTodaysDailyNote: [
    "Sync, then open today's daily note",
    "Синхронізувати й відкрити сьогоднішню щоденну нотатку"
  ],
  cleanUpLeftoverFilesInGoogle: [
    "Clean up leftover files in Google Drive",
    "Прибрати зайві файли на Google Drive"
  ],
  forgetTheSyncStateOfThis: [
    "Forget the sync state of this device",
    "Забути стан синхронізації цього пристрою"
  ],
  device: [
    "Device {shortId}",
    "Пристрій {shortId}"
  ],
  tablet: [
    "Tablet",
    "Планшет"
  ],
  phone: [
    "Phone",
    "Телефон"
  ],
  mac: [
    "Mac",
    "Mac"
  ],
  windowsPc: [
    "Windows PC",
    "Комп'ютер Windows"
  ],
  computer: [
    "Computer",
    "Комп'ютер"
  ],
  syncingIsPausedUntilYouChoose: [
    "Syncing is paused until you choose how to start. You can do it later in the Drive Vault Sync settings.",
    "Синхронізацію призупинено, доки не обереш, як почати. Це можна зробити пізніше в налаштуваннях Drive Vault Sync."
  ],
  thisDeviceIsAlreadySyncing: [
    "This device is already syncing.",
    "Цей пристрій уже синхронізується."
  ],
  countingTheFilesNothingIsChanged: [
    "Counting the files. Nothing is changed yet…",
    "Рахую файли. Поки що нічого не змінюю…"
  ],
  googleDriveAlreadyHoldsAVault: [
    "Google Drive already holds a vault",
    "На Google Drive уже є сховище"
  ],
  theFolderAlreadyHasASynced: [
    "The folder “{folder}” already has a synced copy with {cloudFiles} files, so nothing was uploaded. If it is the same vault, download it: files that exist only here are kept if you want. For a separate vault, cancel and set another Google Drive folder name in the settings first.",
    "У папці «{folder}» уже є синхронізована копія ({cloudFiles} {cloudFiles|файл|файли|файлів}), тому нічого не вивантажено. Якщо це те саме сховище, завантаж його: файли, які є тільки тут, можна залишити. Якщо сховище інше, скасуй і спершу вкажи в налаштуваннях іншу назву папки Google Drive."
  ],
  downloadInstead: [
    "Download instead",
    "Завантажити"
  ],
  thereIsNothingToDownloadYet: [
    "There is nothing to download yet",
    "Завантажувати поки нічого"
  ],
  theFolderInThisGoogleDrive: [
    "The folder “{folder}” in this Google Drive has no synced copy. If this is your first device, upload this vault. If another device already syncs, cancel and check that both use the same Google account and folder name.",
    "У папці «{folder}» на цьому Google Drive немає синхронізованої копії. Якщо це перший пристрій, вивантаж це сховище. Якщо інший пристрій уже синхронізується, скасуй і перевір, що на обох однаковий акаунт Google і назва папки."
  ],
  uploadThisVault: [
    "Upload this vault",
    "Вивантажити це сховище"
  ],
  thisLooksLikeADifferentVault: [
    "This looks like a different vault",
    "Схоже, це інше сховище"
  ],
  googleDriveHoldsFilesAndThis: [
    "Google Drive holds {cloudFiles} files and this vault {localFiles}, but only {common} have the same name. Going on mixes two vaults. To keep them apart, cancel and choose another Google Drive folder name for this vault in the settings.",
    "На Google Drive файлів: {cloudFiles}, у цьому сховищі: {localFiles}, а однакові назви мають лише {common}. Якщо продовжити, два сховища змішаються. Щоб тримати їх окремо, скасуй і вкажи в налаштуваннях іншу назву папки Google Drive."
  ],
  mixThemAnyway: [
    "Mix them anyway",
    "Усе одно змішати"
  ],
  finishTheOpenSyncDialogFirst: [
    "Finish the open sync dialog first.",
    "Спершу заверши відкрите вікно синхронізації."
  ],
  syncingWithGoogleDriveOf: [
    "Syncing with Google Drive: {completed} of {total}",
    "Синхронізація з Google Drive: {completed} з {total}"
  ],
  googleDriveClickToSync: [
    "Google Drive: click to sync",
    "Google Drive: натисни, щоб синхронізувати"
  ],
  googleDriveNotConnectedOpenThe: [
    "Google Drive: not connected — open the settings to connect",
    "Google Drive не під'єднано: відкрий налаштування"
  ],
  clickForDetails: [
    "{operation}: {value} — click for details",
    "{operation}: {value} — натисни, щоб побачити подробиці"
  ],
  syncError: [
    "Sync error",
    "Помилка синхронізації"
  ],
  theLastSyncFailed: [
    "the last sync failed",
    "остання синхронізація не вдалася"
  ],
  googleDriveClickToRetry: [
    "Google Drive: {value} — click to retry",
    "Google Drive: {value} — натисни, щоб повторити"
  ],
  googleDriveChooseHowThisDevice: [
    "Google Drive: choose how this device starts syncing",
    "Google Drive: обери, як цей пристрій почне синхронізацію"
  ],
  googleDriveCouldNotBeSynced: [
    "Google Drive: {failures} {failures|file|files} could not be synced — click to sync again",
    "Google Drive: не синхронізовано {failures} {failures|файл|файли|файлів} — натисни, щоб повторити"
  ],
  googleDriveEverythingSyncedClickTo: [
    "Google Drive: everything synced{time} — click to sync again",
    "Google Drive: усе синхронізовано{time} — натисни, щоб повторити"
  ],
  openConsoleCloudGoogleComWith: [
    "Open console.cloud.google.com with the project you already use for this plugin.",
    "Відкрий console.cloud.google.com і обери проєкт, який уже використовуєш для цього плагіна."
  ],
  googleAuthPlatformClientsCreateClient: [
    "Google Auth Platform → Clients → Create client.",
    "Google Auth Platform → Clients → Create client."
  ],
  applicationTypeTvsAndLimitedInput: [
    "Application type: “TVs and Limited Input devices”.",
    "Application type: «TVs and Limited Input devices»."
  ],
  copyTheClientIdAndThe: [
    "Copy the Client ID and the Client secret into the fields below.",
    "Скопіюй Client ID і Client secret у поля нижче."
  ],
  openConsoleCloudGoogleComWith2: [
    "Open console.cloud.google.com with the project you already use for this plugin, then Google Auth Platform → Clients.",
    "Відкрий console.cloud.google.com, обери проєкт, який уже використовуєш для цього плагіна, а тоді Google Auth Platform → Clients."
  ],
  createClientApplicationTypeDesktopApp: [
    "Create client → Application type “Desktop app” → Create. If you already have one, use it.",
    "Create client → Application type «Desktop app» → Create. Якщо такий ключ уже є, візьми його."
  ],
  copyItsClientIdAndClient: [
    "Copy its Client ID and Client secret into the fields below.",
    "Скопіюй його Client ID і Client secret у поля нижче."
  ],
  pressSignInWithFullAccess: [
    "Press “Sign in with full access”. If Google warns that the app is not verified, it means your own key: choose “Continue” and allow access to Google Drive.",
    "Натисни «Увійти з повним доступом». Якщо Google попереджає, що програму не перевірено, ідеться про твій власний ключ: обери «Продовжити» і дозволь доступ до Google Drive."
  ],
  notConnected: [
    "Not connected",
    "Не під'єднано"
  ],
  pressStartTheSetupBelowTo: [
    "Press “Start the setup” below to sync this vault with your Google Drive.",
    "Натисни «Почати налаштування» нижче, щоб синхронізувати це сховище зі своїм Google Drive."
  ],
  connectedChooseHowToStart: [
    "Connected — choose how to start",
    "Під'єднано, обери, як почати"
  ],
  pickTheFirstSyncDirectionBelow: [
    "Pick the first sync direction below.",
    "Обери нижче напрямок першої синхронізації."
  ],
  theLastSyncFailed2: [
    "The last sync failed",
    "Остання синхронізація не вдалася"
  ],
  openTheSyncLogForDetails: [
    "Open the sync log for details.",
    "Подробиці дивись у журналі синхронізації."
  ],
  everythingIsSynced: [
    "Everything is synced",
    "Усе синхронізовано"
  ],
  lastSync: [
    "last sync {time}",
    "остання синхронізація {time}"
  ],
  lastRun: [
    "Last run: {list}",
    "Минулого разу — {list}"
  ],
  showProgress: [
    "Show progress",
    "Показати хід"
  ],
  progress: [
    "Last run",
    "Останній хід"
  ],
  failedFiles: [
    "Show files ({failures})",
    "Показати файли ({failures})"
  ],
  syncLog: [
    "Sync log",
    "Журнал синхронізації"
  ],
  setUpThePlugin: [
    "Set up the plugin",
    "Налаштувати плагін"
  ],
  theWizardLeadsYouThroughIt: [
    "The wizard leads you through it in three steps: Google key, sign-in, first sync. Your notes are stored in your own Google Drive.",
    "Майстер проведе за три кроки: ключ Google, вхід, перша синхронізація. Нотатки зберігатимуться на твоєму власному Google Drive."
  ],
  startTheSetup: [
    "Start the setup",
    "Почати налаштування"
  ],
  setUpByHand: [
    "Set up by hand",
    "Налаштувати вручну"
  ],
  keyOfTheTypeDesktopApp: [
    "Key of the type “Desktop app”",
    "Ключ типу «Desktop app»"
  ],
  allowAccessToTheWholeGoogle: [
    "Allow access to the whole Google Drive",
    "Дозволити доступ до всього Google Drive"
  ],
  leaveThisOffUnlessOtherApps: [
    "Leave this off unless other apps put notes into the vault folder in Google Drive. When on, the plugin could read, change and delete every file in your Google Drive, not only its own folder.",
    "Не вмикай, якщо інші програми не додають нотаток у папку сховища на Google Drive. Коли ввімкнено, плагін може читати, змінювати й видаляти всі файли на твоєму Google Drive, а не лише у своїй папці."
  ],
  keyOfTheTypeTvsAnd: [
    "Key of the type “TVs and Limited Input devices”",
    "Ключ типу «TVs and Limited Input devices»"
  ],
  storedOnlyOnThisDeviceIn: [
    "Stored only on this device, in the plugin's data file inside the vault's hidden settings folder. If you copy or share the whole vault folder, delete that file first.",
    "Зберігається лише на цьому пристрої, у файлі плагіна в прихованій папці налаштувань сховища. Якщо копіюєш або передаєш усю папку сховища, спершу видали цей файл."
  ],
  signInWithGoogle: [
    "Sign in with Google",
    "Увійти через Google"
  ],
  usesTheDesktopAppKeyWhen: [
    "Uses the “Desktop app” key when it is filled in, otherwise the other one.",
    "Використовує ключ «Desktop app», якщо його вписано, інакше інший ключ."
  ],
  connect: [
    "Connect",
    "Під'єднати"
  ],
  enterTheClientIdAndClient: [
    "Enter the Client ID and Client secret first.",
    "Спершу введи Client ID і Client secret."
  ],
  signInWithALinkFrom: [
    "Sign in with a link from another device",
    "Увійти за посиланням з іншого пристрою"
  ],
  pasteTheLinkOrTheText: [
    "Paste the link (or the text your camera read from the QR code) from “Sign in on another device”.",
    "Встав посилання (або текст, який камера прочитала з QR-коду) з розділу «Увійти на іншому пристрої»."
  ],
  signIn: [
    "Sign in",
    "Увійти"
  ],
  pasteTheSignInLinkFirst: [
    "Paste the sign-in link first.",
    "Спершу встав посилання для входу."
  ],
  startSyncing: [
    "Start syncing",
    "Почати синхронізацію"
  ],
  nothingIsChangedYetYouSee: [
    "Nothing is changed yet: you see the numbers first and confirm them.",
    "Поки нічого не змінюється: спершу побачиш числа й підтвердиш їх."
  ],
  downloadFromGoogleDrive: [
    "Download from Google Drive",
    "Завантажити з Google Drive"
  ],
  theVaultAlreadySyncsOnAnother: [
    "The vault already syncs on another device. You can keep files that exist only here.",
    "Сховище вже синхронізується на іншому пристрої. Файли, які є тільки тут, можна залишити."
  ],
  download: [
    "Download",
    "Завантажити"
  ],
  thisIsYourFirstDeviceAnd: [
    "This is your first device and Google Drive has no copy yet. An existing copy is never replaced.",
    "Це перший пристрій, і на Google Drive ще немає копії. Наявна копія ніколи не заміниться."
  ],
  upload: [
    "Upload",
    "Вивантажити"
  ],
  sync: [
    "Sync",
    "Синхронізація"
  ],
  syncWhenIEditNotes: [
    "Sync when I edit notes",
    "Синхронізувати, коли я редагую нотатки"
  ],
  changesAreSentAFewSeconds: [
    "Changes are sent a few seconds after you stop typing.",
    "Зміни надсилаються через кілька секунд після того, як перестанеш писати."
  ],
  waitAfterAnEdit: [
    "Wait after an edit",
    "Пауза після редагування"
  ],
  secondsOfQuietBeforeAnAutomatic: [
    "Seconds of quiet before an automatic sync starts.",
    "Скільки секунд тиші чекати перед автоматичною синхронізацією."
  ],
  syncWhenObsidianStarts: [
    "Sync when Obsidian starts",
    "Синхронізувати під час запуску Obsidian"
  ],
  watchForChangesFromOtherDevices: [
    "Watch for changes from other devices",
    "Стежити за змінами з інших пристроїв"
  ],
  checksATinyMarkerOnGoogle: [
    "Checks a tiny marker on Google Drive and syncs only when another device changed something.",
    "Перевіряє маленьку позначку на Google Drive і синхронізує, лише коли інший пристрій щось змінив."
  ],
  fullCheckAsASafetyNet: [
    "Full check as a safety net",
    "Повна перевірка для надійності"
  ],
  runsACompleteSyncPeriodicallyEven: [
    "Runs a complete sync periodically, even if nothing seemed to change.",
    "Час від часу виконує повну синхронізацію, навіть якщо змін не видно."
  ],
  whenANoteChangedOnTwo: [
    "When a note changed on two devices",
    "Якщо нотатку змінено на двох пристроях"
  ],
  markdownEditsInDifferentPartsOf: [
    "Markdown edits in different parts of a note are always combined automatically. This applies only when they overlap.",
    "Правки Markdown у різних частинах нотатки завжди об'єднуються самі. Це налаштування діє, лише коли вони перетинаються."
  ],
  askMeKeepBothIfUnsure: [
    "Ask me (keep both if unsure)",
    "Питати мене (якщо неясно — залишити обидві)"
  ],
  keepThisDevicesVersion: [
    "Keep this device's version",
    "Залишати версію цього пристрою"
  ],
  keepTheCloudVersion: [
    "Keep the cloud version",
    "Залишати версію з хмари"
  ],
  backups: [
    "Backups",
    "Резервні копії"
  ],
  backUpBeforeOverwritingOrDeleting: [
    "Back up before overwriting or deleting",
    "Робити копію перед заміною чи видаленням"
  ],
  keepsThePreviousVersionOfEvery: [
    "Keeps the previous version of every file a sync replaces or removes, in Google Drive.",
    "Зберігає на Google Drive попередню версію кожного файлу, який синхронізація замінює чи видаляє."
  ],
  howOften: [
    "How often",
    "Як часто"
  ],
  onlyWhenNeededBacksUpRisky: [
    "“Only when needed” backs up risky changes only. “Regularly” also keeps your ordinary edits at most once per interval.",
    "«Лише за потреби» копіює тільки ризиковані зміни. «Регулярно» зберігає ще й звичайні правки, не частіше одного разу за проміжок."
  ],
  onlyWhenNeeded: [
    "Only when needed",
    "Лише за потреби"
  ],
  regularly: [
    "Regularly",
    "Регулярно"
  ],
  everySync: [
    "Every sync",
    "Щоразу"
  ],
  regularBackupInterval: [
    "Regular backup interval",
    "Проміжок регулярних копій"
  ],
  automaticBackupsToKeep: [
    "Automatic backups to keep",
    "Скільки автоматичних копій зберігати"
  ],
  olderAutomaticBackupsAreDeletedManual: [
    "Older automatic backups are deleted. Manual backups are never deleted automatically.",
    "Старіші автоматичні копії видаляються. Копії, зроблені вручну, самі не видаляються ніколи."
  ],
  fullBackupNow: [
    "Full backup now",
    "Повна копія зараз"
  ],
  uploadsACompleteNamedCopyOf: [
    "Uploads a complete, named copy of this vault that is kept until you delete it.",
    "Вивантажує повну копію сховища з назвою, яка зберігається, доки її не видалиш."
  ],
  createBackup: [
    "Create backup",
    "Створити копію"
  ],
  creating: [
    "Creating…",
    "Створюю…"
  ],
  browseAndRestoreBackups: [
    "Browse and restore backups",
    "Переглянути й відновити копії"
  ],
  manualBackups: [
    "Manual backups",
    "Копії, зроблені вручну"
  ],
  automaticBackups: [
    "Automatic backups",
    "Автоматичні копії"
  ],
  loading: [
    "Loading…",
    "Завантажую…"
  ],
  noneYet: [
    "None yet.",
    "Ще немає."
  ],
  files: [
    "{changedCount} {changedCount|file|files}",
    "{changedCount} {changedCount|файл|файли|файлів}"
  ],
  changedDeleted: [
    "{changedCount} changed, {deletedCount} deleted",
    "змінено: {changedCount}, видалено: {deletedCount}"
  ],
  deleteThisBackup: [
    "Delete this backup",
    "Видалити цю копію"
  ],
  openFile: [
    "Open {path}",
    "Відкрити {path}"
  ],
  open: [
    "Open",
    "Відкрити"
  ],
  thisDevice: [
    "This device",
    "Цей пристрій"
  ],
  deviceName: [
    "Device name",
    "Назва пристрою"
  ],
  shownToYourOtherDevicesIn: [
    "Shown to your other devices in conflicts and backups.",
    "Її бачать інші пристрої в конфліктах і резервних копіях."
  ],
  myLaptop: [
    "My laptop",
    "Мій ноутбук"
  ],
  googleAccount: [
    "Google account",
    "Акаунт Google"
  ],
  connected: [
    "Connected",
    "Під'єднано"
  ],
  signInOnAnotherDevice: [
    "Sign in on another device",
    "Увійти на іншому пристрої"
  ],
  disconnect: [
    "Disconnect",
    "Від'єднати"
  ],
  filesAddedByOtherApps: [
    "Files added by other apps",
    "Файли з інших програм"
  ],
  onNotesThatOtherAppsPut: [
    "On. Notes that other apps put into the vault folder in Google Drive are downloaded here too.",
    "Увімкнено. Нотатки, які інші програми додають у папку сховища на Google Drive, завантажуються й сюди."
  ],
  offThisSignInOnlySees: [
    "Off. This sign-in only sees files this plugin created, so notes that other apps add in Google Drive are not downloaded. Leave it like this unless you need them: turning it on gives the plugin access to your whole Google Drive.",
    "Вимкнено. Цей вхід бачить лише файли, створені плагіном, тому нотатки, які додають інші програми, не завантажуються. Залиш так, якщо вони не потрібні: увімкнення дає плагіну доступ до всього твого Google Drive."
  ],
  onAPhoneTurnThisOn: [
    "On a phone: turn this on in the desktop app, then use “Sign in on another device” there and scan the QR code here.",
    "На телефоні: увімкни це на комп'ютері, а потім натисни там «Увійти на іншому пристрої» і відскануй тут QR-код."
  ],
  yourGoogleKey: [
    "Your Google key",
    "Твій ключ Google"
  ],
  turnOn: [
    "Turn on",
    "Увімкнути"
  ],
  signInAgain: [
    "Sign in again",
    "Увійти знову"
  ],
  signInWithFullAccess: [
    "Sign in with full access",
    "Увійти з повним доступом"
  ],
  opensGoogleInYourBrowserYour: [
    "Opens Google in your browser. Your sync state and settings stay as they are. Afterwards, use “Sign in on another device” to update your phone.",
    "Відкриє Google у браузері. Стан синхронізації та налаштування не зміняться. Потім натисни «Увійти на іншому пристрої», щоб оновити телефон."
  ],
  importFilesAddedByOtherApps: [
    "Import files added by other apps",
    "Імпортувати файли з інших програм"
  ],
  onNewAndChangedFilesThat: [
    "On: new and changed files that other apps put into the vault folder in Google Drive are downloaded during sync. The whole folder is checked on every manual sync and every few hours, so nothing is missed. Needs full access. More than 50 files at once always wait for your review. Local changes are never overwritten — both versions are kept.",
    "Увімкнено: під час синхронізації завантажуються нові й змінені файли, які інші програми додали в папку сховища на Google Drive. Уся папка перевіряється під час кожної ручної синхронізації та раз на кілька годин, щоб нічого не пропустити. Потрібен повний доступ. Якщо файлів більше ніж 50, вони чекають на твій перегляд. Місцеві зміни ніколи не перезаписуються: зберігаються обидві версії."
  ],
  off: [
    "Off",
    "Вимкнено"
  ],
  on: [
    "On",
    "Увімкнено"
  ],
  preview: [
    "Preview",
    "Переглянути"
  ],
  tidyUpImportedOriginals: [
    "Tidy up imported originals",
    "Прибирати імпортовані оригінали"
  ],
  afterAFileAddedByAnother: [
    "After a file added by another app is copied into the vault, its original in Google Drive goes to the Drive trash (it can be restored there for 30 days). This stops duplicate files with the same name piling up in the vault folder.",
    "Коли файл з іншої програми скопійовано у сховище, його оригінал переноситься в кошик Google Drive (звідти його можна відновити протягом 30 днів). Так у папці сховища не накопичуються однакові файли."
  ],
  keepOnlyTheNewestCopyOf: [
    "Keep only the newest copy of a note",
    "Залишати лише найновішу копію нотатки"
  ],
  whenGoogleDriveHoldsSeveralFiles: [
    "When Google Drive holds several files with the same name for one note (for example when another app saved a new version instead of replacing the old one), the older copies go to the Drive trash after the newest version is in the vault. They can be restored there for 30 days. A copy newer than the vault's version is imported first, never trashed.",
    "Якщо на Google Drive є кілька файлів з однаковою назвою для однієї нотатки (наприклад, програма зберегла нову версію замість того, щоб замінити стару), старіші копії переносяться в кошик, щойно найновіша потрапить у сховище. Відновити їх можна протягом 30 днів. Копія, новіша за версію у сховищі, спершу імпортується й ніколи не видаляється."
  ],
  checkTheWholeFolderEveryHours: [
    "Check the whole folder every, hours",
    "Перевіряти всю папку кожні, годин"
  ],
  listsEveryFileInTheVault: [
    "Lists every file in the vault folder in Google Drive to find files the quick check missed. A manual sync always does this.",
    "Переглядає всі файли в папці сховища на Google Drive, щоб знайти пропущені швидкою перевіркою. Ручна синхронізація робить це завжди."
  ],
  syncRecentFilesFirstDays: [
    "Sync recent files first, days",
    "Спершу недавні файли, днів"
  ],
  filesChangedInThisManyDays: [
    "Files changed in this many days are transferred first, newest first; everything else follows in the usual order. 0 turns this off.",
    "Файли, змінені за стільки останніх днів, передаються першими, від найновіших; решта — у звичайному порядку. 0 вимикає це."
  ],
  largestFileToImportMb: [
    "Largest file to import, MB",
    "Найбільший файл для імпорту, МБ"
  ],
  biggerFilesAreSkippedSoPhones: [
    "Bigger files are skipped so phones don't run out of memory.",
    "Більші файли пропускаються, щоб телефону вистачило пам'яті."
  ],
  advanced: [
    "Advanced",
    "Додатково"
  ],
  googleKey: [
    "Google key",
    "Ключ Google"
  ],
  clientIdToUseADifferent: [
    "Client ID {part}… To use a different key, disconnect and run the setup again.",
    "Client ID {part}… Щоб узяти інший ключ, від'єднай Google Drive і пройди налаштування ще раз."
  ],
  googleDriveFolder: [
    "Google Drive folder",
    "Папка на Google Drive"
  ],
  nameOfTheFolderInYour: [
    "Name of the folder in your Google Drive that holds this vault. Change it only before the first sync, or to start a separate copy.",
    "Назва папки на Google Drive, де зберігається це сховище. Змінюй її лише до першої синхронізації або щоб почати окрему копію."
  ],
  excludedPaths: [
    "Excluded paths",
    "Виключені шляхи"
  ],
  oneFileOrFolderPerLine: [
    "One file or folder per line (folders end with /). These are never synced.",
    "Один файл або папка в рядку (папки закінчуються на /). Вони ніколи не синхронізуються."
  ],
  deletionSafetyLimit: [
    "Deletion safety limit",
    "Захист від масового видалення"
  ],
  ifASyncWouldDeleteMore: [
    "If a sync would delete more than this share of your synced files, it stops and asks first.",
    "Якщо синхронізація мала б видалити більшу частку файлів, вона зупиниться і спершу запитає."
  ],
  parallelTransfers: [
    "Parallel transfers",
    "Одночасні передавання"
  ],
  moreIsFasterOnGoodConnections: [
    "More is faster on good connections; lower it if Google reports too many requests.",
    "Більше — швидше за хорошого інтернету. Зменш, якщо Google повідомляє про забагато запитів."
  ],
  debugLogging: [
    "Debug logging",
    "Докладний журнал"
  ],
  writesExtraDetailsToTheDeveloper: [
    "Writes extra details to the developer console. Tokens and note contents are never logged.",
    "Записує більше подробиць у консоль розробника. Ключі входу й текст нотаток туди ніколи не потрапляють."
  ],
  cleanUpGoogleDrive: [
    "Clean up Google Drive",
    "Прибрати на Google Drive"
  ],
  findLeftoverDuplicateFilesInThe: [
    "Find leftover duplicate files in the sync folder that no device uses.",
    "Знайти в папці синхронізації зайві дублікати, якими не користується жоден пристрій."
  ],
  scan: [
    "Scan",
    "Перевірити"
  ],
  connectionTest: [
    "Connection test",
    "Перевірка зв'язку"
  ],
  checksThatThisDeviceCanReach: [
    "Checks that this device can reach Google sign-in and Google Drive.",
    "Перевіряє, чи цей пристрій має зв'язок зі входом Google і Google Drive."
  ],
  runTest: [
    "Run test",
    "Перевірити"
  ],
  testing: [
    "Testing…",
    "Перевіряю…"
  ],
  reachableHttpMs: [
    "{name} — reachable (HTTP {status}, {durationMs} ms)",
    "{name}: зв'язок є (HTTP {status}, {durationMs} мс)"
  ],
  noConnection: [
    "{name} — no connection",
    "{name}: немає зв'язку"
  ],
  googleSaid: [
    "Google said: {responseDescription}",
    "Google відповів: {responseDescription}"
  ],
  googleIsReachableFromThisDevice: [
    "Google is reachable from this device.",
    "Зв'язок із Google є."
  ],
  googleUnreachableFromThisDevice: [
    "{failures} Google {failures|service is|services are} unreachable from this device.",
    "Немає зв'язку з {failures} {failures|сервісом|сервісами|сервісами} Google. Перевір інтернет, вимкни VPN і спробуй ще раз."
  ],
  dangerZone: [
    "Danger zone",
    "Небезпечні дії"
  ],
  useTheseOnlyToRecoverFrom: [
    "Use these only to recover from a broken sync. A snapshot and a backup are created first.",
    "Потрібні лише тоді, коли синхронізація зламалася. Спершу створюються знімок стану й резервна копія."
  ],
  replaceTheCloudCopyWithThis2: [
    "Replace the cloud copy with this vault",
    "Замінити копію в хмарі цим сховищем"
  ],
  uploadsThisVaultAsTheOnly: [
    "Uploads this vault as the only truth. Other devices replace their files with it on their next sync.",
    "Вивантажує це сховище як єдино правильне. Інші пристрої замінять свої файли ним під час наступної синхронізації."
  ],
  replaceCloud: [
    "Replace cloud",
    "Замінити хмару"
  ],
  replaceThisVaultWithTheCloud2: [
    "Replace this vault with the cloud copy",
    "Замінити це сховище копією з хмари"
  ],
  downloadsEverythingFromGoogleDriveAnd: [
    "Downloads everything from Google Drive and overwrites this device. You choose which local-only files to keep.",
    "Завантажує все з Google Drive і замінює файли на цьому пристрої. Обереш, які файли, що є тільки тут, залишити."
  ],
  replaceThisVault: [
    "Replace this vault",
    "Замінити це сховище"
  ],
  keepsAllFilesTheNextSync: [
    "Keeps all files. The next sync compares every file from scratch.",
    "Усі файли залишаються. Наступна синхронізація порівняє їх заново."
  ],
  reset: [
    "Reset",
    "Скинути"
  ],
  everyS: [
    "every {count} s",
    "раз на {count} с"
  ],
  everyMin: [
    "every {count} min",
    "раз на {count} хв"
  ],
  everyH: [
    "every {count} h",
    "раз на {count} год"
  ],
  filterFiles: [
    "Filter files…",
    "Знайти файл…"
  ],
  selectAll: [
    "Select all",
    "Вибрати всі"
  ],
  selectNone: [
    "Select none",
    "Зняти вибір"
  ],
  ofSelected: [
    "{count} of {count2} selected",
    "Вибрано {count} з {count2}"
  ],
  couldNotCopyToTheClipboard: [
    "Could not copy to the clipboard. Select the text and copy it manually.",
    "Не вдалося скопіювати. Виділи текст і скопіюй його вручну."
  ],
  uploaded: [
    "{count} uploaded",
    "вивантажено: {count}"
  ],
  downloaded: [
    "{count} downloaded",
    "завантажено: {count}"
  ],
  deleted: [
    "{count} deleted",
    "видалено: {count}"
  ],
  renamed: [
    "{count} renamed",
    "перейменовано: {count}"
  ],
  merged: [
    "{count} merged",
    "об'єднано: {count}"
  ],
  backedUp: [
    "{count} backed up",
    "у резервній копії: {count}"
  ],
  failed: [
    "{count} failed",
    "помилок: {count}"
  ],
  justNow: [
    "just now",
    "щойно"
  ],
  sAgo: [
    "{seconds} s ago",
    "{seconds} с тому"
  ],
  minAgo: [
    "{minutes} min ago",
    "{minutes} хв тому"
  ],
  hAgo: [
    "{hours} h ago",
    "{hours} год тому"
  ],
  openTheGooglePageBelowAnd: [
    "Open the Google page below and sign in with the account that should store your vault.",
    "Відкрий сторінку Google нижче і увійди в акаунт, де має зберігатися сховище."
  ],
  enterThisCodeWhenGoogleAsks: [
    "Enter this code when Google asks for it:",
    "Коли Google запитає код, введи цей:"
  ],
  copyCode: [
    "Copy code",
    "Скопіювати код"
  ],
  codeCopied: [
    "Code copied.",
    "Код скопійовано."
  ],
  thenAllowAccessThisWindowCloses: [
    "Then allow access. This window closes by itself once Google confirms.",
    "Потім дозволь доступ. Вікно закриється саме, щойно Google підтвердить."
  ],
  waitingForGoogle: [
    "Waiting for Google…",
    "Чекаю на Google…"
  ],
  openGoogleSignInPage: [
    "Open Google sign-in page",
    "Відкрити сторінку входу Google"
  ],
  cancel: [
    "Cancel",
    "Скасувати"
  ],
  theCodeExpiresIn: [
    "The code expires in {time}.",
    "Код діє ще {time}."
  ],
  yourBrowserOpenedGooglesSignIn: [
    "Your browser opened Google's sign-in page. Choose the account that created the key.",
    "У браузері відкрилася сторінка входу Google. Обери акаунт, у якому створено ключ."
  ],
  allowAccessToGoogleDriveIf: [
    "Allow access to Google Drive. If Google warns that the app is not verified, it means your own key: choose “Continue”.",
    "Дозволь доступ до Google Drive. Якщо Google попереджає, що програму не перевірено, ідеться про твій власний ключ: обери «Продовжити»."
  ],
  whenThePageSaysSignedIn: [
    "When the page says “Signed in”, come back here.",
    "Коли на сторінці з'явиться «Вхід виконано», повернися сюди."
  ],
  openTheSignInPageAgain: [
    "Open the sign-in page again",
    "Відкрити сторінку входу ще раз"
  ],
  tooLarge: [
    "too large",
    "завеликі"
  ],
  deletedInTheVaultLater: [
    "deleted in the vault later",
    "видалені у сховищі пізніше"
  ],
  olderThanTheNoteInThe: [
    "older than the note in the vault",
    "старіші за нотатку у сховищі"
  ],
  olderCopyOfTheSameNote: [
    "older copy of the same note",
    "старіші копії тієї самої нотатки"
  ],
  couldNotBeDownloaded: [
    "could not be downloaded",
    "не вдалося завантажити"
  ],
  couldNotBeSavedToThe: [
    "could not be saved to the cloud copy",
    "не вдалося зберегти в копію в хмарі"
  ],
  alreadyTheSame: [
    "already the same",
    "уже однакові"
  ],
  filesAddedOutsideObsidian: [
    "Files added outside Obsidian",
    "Файли, додані поза Obsidian"
  ],
  nothingToImportRightNowNo: [
    "Nothing to import right now. No files were downloaded or changed.",
    "Зараз імпортувати нічого. Жодного файлу не завантажено й не змінено."
  ],
  wouldBeImportedNewUpdatedThis: [
    "{count} {count|file|files} would be imported: {added} new, {value} updated. This is a preview — nothing has been downloaded or changed yet.",
    "Буде імпортовано {count} {count|файл|файли|файлів}: нових {added}, оновлених {value}. Це лише перегляд: поки нічого не завантажено й не змінено."
  ],
  thatIsMoreThanFilesCheck: [
    "That is more than {limit} files. Check the list carefully before importing.",
    "Це більше ніж {limit} файлів. Уважно перевір список перед імпортом."
  ],
  new: [
    "New: {path} · {size}",
    "Новий: {path} · {size}"
  ],
  update: [
    "Update: {path} · {size}",
    "Оновлення: {path} · {size}"
  ],
  andMore: [
    "…and {value} more.",
    "…і ще {value}."
  ],
  skipped: [
    "Skipped: {list}",
    "Пропущено: {list}"
  ],
  localNotesAreNeverOverwrittenBlindly: [
    "Local notes are never overwritten blindly: if a note was changed here, both versions are kept. Nothing is deleted. Files in dot-folders (.obsidian and others) are ignored.",
    "Місцеві нотатки ніколи не перезаписуються наосліп: якщо нотатку змінено тут, зберігаються обидві версії. Нічого не видаляється. Файли в прихованих папках (.obsidian та інших) пропускаються."
  ],
  importNow: [
    "Import now",
    "Імпортувати"
  ],
  turnOnImportAndSync: [
    "Turn on import and sync",
    "Увімкнути імпорт і синхронізувати"
  ],
  close: [
    "Close",
    "Закрити"
  ],
  thisSyncWouldDeleteFilesOf: [
    "That is {percent}% of everything synced, more than your safety limit. Choose what you really want to delete. The rest stays.",
    "Це {percent}% усього синхронізованого, більше за твою межу. Познач, що справді видалити. Решта залишиться."
  ],
  onThisDeviceTheyGoTo: [
    "{localCount} on this device (they go to the trash and are backed up first)",
    "На цьому пристрої: {localCount} (потраплять у кошик, а перед тим — у резервну копію)"
  ],
  inGoogleDriveMarkedAsDeleted: [
    "{remoteCount} in Google Drive (marked as deleted for your other devices)",
    "На Google Drive: {remoteCount} (для інших пристроїв позначаться видаленими)"
  ],
  deleteOnThisDevice: [
    "From this device → to the trash",
    "З цього пристрою → у кошик"
  ],
  deleteInGoogleDrive: [
    "From Google Drive → marked as deleted",
    "З Google Drive → позначиться видаленим"
  ],
  deleteSelected: [
    "Delete selected ({count})",
    "Видалити вибрані ({count})"
  ],
  keepAllFiles: [
    "Keep all files",
    "Залишити всі файли"
  ],
  cancelSync: [
    "Stop the sync",
    "Зупинити"
  ],
  inProgress: [
    "{operation} — in progress",
    "{operation}: триває"
  ],
  syncProgress: [
    "Sync progress",
    "Хід синхронізації"
  ],
  stopped: [
    "{operation} — stopped",
    "{operation}: зупинено"
  ],
  finished: [
    "{operation} — finished",
    "{operation}: завершено"
  ],
  noSyncHasRunSinceObsidian: [
    "No sync has run since Obsidian started. Progress will appear here as soon as one starts.",
    "Від запуску Obsidian синхронізації ще не було. Хід з'явиться тут, щойно вона почнеться."
  ],
  working: [
    "Working…",
    "Працюю…"
  ],
  stopped2: [
    "Stopped: {error}",
    "Зупинено: {error}"
  ],
  ofDone: [
    "{completed} of {total} done",
    "Готово {completed} з {total}"
  ],
  ofFilesChecked: [
    "{stageCompleted} of {stageTotal} files checked",
    "Перевірено файлів: {stageCompleted} з {stageTotal}"
  ],
  runningFor: [
    "Running for {time}",
    "Триває {time}"
  ],
  took: [
    "Took {time}",
    "Тривало {time}"
  ],
  aboutLeft: [
    "About {time} left",
    "Залишилося приблизно {time}"
  ],
  all: [
    "Recent ({count})",
    "Останні ({count})"
  ],
  inProgress2: [
    "In progress ({activeCount})",
    "Тривають ({activeCount})"
  ],
  errors: [
    "Errors ({errors})",
    "Помилки ({errors})"
  ],
  noErrors: [
    "No errors.",
    "Помилок немає."
  ],
  nothingIsTransferringRightNow: [
    "Nothing is transferring right now.",
    "Зараз нічого не передається."
  ],
  filesWillAppearHereAsSoon: [
    "Files will appear here as soon as they start transferring.",
    "Файли з'являться тут, щойно почнуть передаватися."
  ],
  noFilesNeededToBeTransferred: [
    "No files needed to be transferred.",
    "Передавати файли не було потреби."
  ],
  failed2: [
    "Failed",
    "Не вдалося"
  ],
  skipped2: [
    "Skipped",
    "Пропущено"
  ],
  showFailedFiles: [
    "Show failed files",
    "Показати файли з помилками"
  ],
  hideKeepsSyncing: [
    "Hide (keeps syncing)",
    "Сховати (синхронізація триває)"
  ],
  everythingIsUpToDate: [
    "Everything is up to date{when}",
    "Усе актуальне{when}"
  ],
  done: [
    "Done: {list}{when}",
    "Готово: {list}{when}"
  ],
  aSnapshotOfTheCurrentSync: [
    "A snapshot of the current sync state and recent activity. Your sign-in and the text of your notes are never included. Names of notes, folders and devices and your address are hidden, so you can share it when asking for help.",
    "Знімок поточного стану синхронізації та останніх дій. Входу й тексту нотаток тут ніколи немає. Назви нотаток, папок і пристроїв та твоя адреса приховані, тому журнал можна надіслати, коли просиш про допомогу."
  ],
  collecting: [
    "Collecting…",
    "Збираю…"
  ],
  showNames: [
    "Show names",
    "Показати назви"
  ],
  forYourOwnEyesWithNames: [
    "For your own eyes: with names shown, the log tells what your notes are called.",
    "Лише для себе: з назвами журнал показує, як називаються твої нотатки."
  ],
  copy: [
    "Copy",
    "Скопіювати"
  ],
  syncLogCopied: [
    "Sync log copied.",
    "Журнал скопійовано."
  ],
  refresh: [
    "Refresh",
    "Оновити"
  ],
  couldNotBuildTheSyncLog: [
    "Could not build the sync log: {error}",
    "Не вдалося зібрати журнал: {error}"
  ],
  filesThatFailedToSync: [
    "Files that failed to sync",
    "Файли, які не синхронізувалися"
  ],
  noSyncProblemsFilesThatFail: [
    "No sync problems. Files that fail to upload or download are listed here until they sync cleanly.",
    "Проблем немає. Тут з'являються файли, які не вдалося вивантажити чи завантажити, доки вони не синхронізуються."
  ],
  couldNotBeSyncedTheyAre: [
    "{count} {count|file|files} could not be synced. They are retried on every sync and disappear from this list once they succeed.",
    "Не синхронізовано {count} {count|файл|файли|файлів}. Плагін пробує знову під час кожної синхронізації; після успіху файл зникає з цього списку."
  ],
  retryNow: [
    "Retry now",
    "Повторити зараз"
  ],
  copyAllErrors: [
    "Copy all errors",
    "Скопіювати всі помилки"
  ],
  allErrorsCopiedTheyContainThe: [
    "All errors copied. They contain the names of your notes.",
    "Усі помилки скопійовано. У них є назви твоїх нотаток."
  ],
  clearList: [
    "Clear list",
    "Очистити список"
  ],
  copyError: [
    "Copy error",
    "Скопіювати помилку"
  ],
  errorCopiedItContainsTheName: [
    "Error copied. It contains the name of your note.",
    "Помилку скопійовано. У ній є назва твоєї нотатки."
  ],
  removeFromList: [
    "Remove from list",
    "Прибрати зі списку"
  ],
  failedTimesLast: [
    "Failed {count} times, last {when}",
    "Не вдалося {count} {count|раз|рази|разів}, востаннє {when}"
  ],
  failed3: [
    "Failed {when}",
    "Не вдалося {when}"
  ],
  forgetWhatWasSyncedOnThis: [
    "Forget what was synced on this device?",
    "Забути, що синхронізовано на цьому пристрої?"
  ],
  yourNotesAndTheGoogleDrive: [
    "Your notes and the Google Drive copy stay untouched. The next sync re-checks every file from scratch, which takes longer but can fix a confused sync state.",
    "Нотатки й копія на Google Drive залишаться як є. Наступна синхронізація перевірить усі файли заново: це довше, але може виправити збій."
  ],
  resetSyncState: [
    "Reset sync state",
    "Скинути стан"
  ],
  disconnectGoogleDrive2: [
    "Disconnect Google Drive?",
    "Від'єднати Google Drive?"
  ],
  syncingStopsOnThisDeviceYour: [
    "Syncing stops on this device. Your notes and the copy in Google Drive are not touched, and you can connect again at any time.",
    "Синхронізація на цьому пристрої зупиниться. Нотатки й копія на Google Drive залишаться, під'єднатися знову можна будь-коли."
  ],
  theSignInStopsWorkingEverywhere: [
    "The access is removed at Google and you have to sign in again everywhere. Choose this if a device or a sign-in code got into the wrong hands.",
    "Доступ зникне в Google, скрізь доведеться увійти знову. Обери, якщо пристрій або код входу потрапив у чужі руки."
  ],
  onlyThisDevice: [
    "Only this device",
    "Лише цей пристрій"
  ],
  theSignInIsDeletedHere: [
    "The sign-in is deleted here. Your other devices keep syncing.",
    "Вхід видалиться тут. Інші пристрої синхронізуються далі."
  ],
  switchToAnotherGoogleAccount: [
    "Switch to another Google account?",
    "Перейти на інший акаунт Google?"
  ],
  connectThisGoogleAccount: [
    "Connect this Google account?",
    "Під'єднати цей акаунт Google?"
  ],
  thisCodeSignsInTo: [
    "This code signs in to: {account}",
    "Цей код входить в акаунт: {account}"
  ],
  nowConnected: [
    "Now connected: {current}",
    "Зараз під'єднано: {current}"
  ],
  yourNotesWillBeStoredIn: [
    "Your notes will be stored in the Google Drive of this account. Continue only if it is yours and you created the code yourself.",
    "Нотатки зберігатимуться на Google Drive цього акаунта. Продовжуй, лише якщо він твій і код створено тобою."
  ],
  yesItIsMyAccount: [
    "Yes, it is my account",
    "Так, це мій акаунт"
  ],
  howShouldThisDeviceStartSyncing: [
    "How should this device start syncing?",
    "Як цьому пристрою почати синхронізацію?"
  ],
  stepOf3: [
    "Step {step} of 3",
    "Крок {step} з 3"
  ],
  decideLater: [
    "Decide later",
    "Вирішити пізніше"
  ],
  checkBeforeTheFirstSync: [
    "Check before the first sync",
    "Перевір перед першою синхронізацією"
  ],
  keepFilesThatExistOnlyOn: [
    "Keep files that exist only on this device?",
    "Залишити файли, які є тільки на цьому пристрої?"
  ],
  onThisDeviceAreNotIn: [
    "{count} {count|file|files} on this device are not in Google Drive. Selected files are kept and uploaded; the rest go to the trash (and into a backup first).",
    "{count} {count|файлу|файлів|файлів} з цього пристрою немає на Google Drive. Позначені залишаться й вивантажаться, решта потрапить у кошик (а перед тим — у резервну копію)."
  ],
  keepSelected: [
    "Keep selected",
    "Залишити вибрані"
  ],
  moveAllToTrash: [
    "Move all to trash",
    "Усі в кошик"
  ],
  cleanUpHiddenGoogleDriveDuplicates: [
    "Clean up hidden Google Drive duplicates?",
    "Прибрати приховані дублікати на Google Drive?"
  ],
  theseFilesAreInTheSync: [
    "These files are in the sync folder on Google Drive but no device uses them (usually leftovers of interrupted uploads). Selected files are moved to the Google Drive trash, where you can still restore them for 30 days.",
    "Ці файли лежать у папці синхронізації на Google Drive, але жоден пристрій ними не користується (зазвичай це залишки перерваних вивантажень). Вибрані потраплять у кошик Google Drive, звідки їх можна відновити протягом 30 днів."
  ],
  duplicateOfASyncedFile: [
    "Duplicate of a synced file",
    "Дублікат синхронізованого файлу"
  ],
  notUsedByAnyDevice: [
    "Not used by any device",
    "Не використовує жоден пристрій"
  ],
  modified: [
    "modified {time}",
    "змінено {time}"
  ],
  moveSelectedToTrash: [
    "Move selected to trash",
    "Вибрані в кошик"
  ],
  syncLeftForLaterRunSync: [
    "{count} sync {count|conflict was|conflicts were} left for later. Run “Sync now” to resolve {count|it|them}.",
    "Відкладено {count} {count|конфлікт|конфлікти|конфліктів}. Натисни «Синхронізувати зараз», щоб вирішити."
  ],
  anotherAppInGoogleDrive: [
    "another app in Google Drive",
    "інша програма на Google Drive"
  ],
  thisNoteChangedOnTwoDevices: [
    "This note changed on two devices",
    "Цю нотатку змінено на двох пристроях"
  ],
  theirVersionIsFrom: [
    " (their version is from {time})",
    " (та версія від {time})"
  ],
  bothThisDeviceAndEditedIt: [
    "Both this device and {deviceName} edited it since the last sync{time}, and the edits could not be combined automatically.",
    "Від останньої синхронізації її змінили і цей пристрій, і {deviceName}{time}. Об'єднати правки автоматично не вдалося."
  ],
  keepMine: [
    "Keep the version from here",
    "Залишити версію звідси"
  ],
  keepTheirs: [
    "Take the version from “{deviceName}”",
    "Узяти версію з «{deviceName}»"
  ],
  keepBoth: [
    "Keep both",
    "Залишити обидві"
  ],
  showDifferences: [
    "Show all differences",
    "Показати всі відмінності"
  ],
  theirVersionComparedWithYours: [
    "“−” is only in the version from “{deviceName}”, “+” is only here.",
    "«−» є лише у версії з «{deviceName}», «+» — лише тут."
  ],
  hideDifferences: [
    "Hide differences",
    "Сховати відмінності"
  ],
  deletedElsewhereEditedHere: [
    "Deleted elsewhere, edited here",
    "Видалено деінде, змінено тут"
  ],
  thisFileWasDeletedOnBut: [
    "This file was deleted on {deviceName}{time}, but it has changes on this device that were never synced.",
    "Цей файл видалено (пристрій: {deviceName}{time}), але тут у ньому є зміни, які ще не синхронізовано."
  ],
  keepMyVersion: [
    "Keep my version",
    "Залишити мою версію"
  ],
  deleteItHereToo: [
    "Delete it here too",
    "Видалити й тут"
  ],
  scanThisQrCodeWithThe: [
    "Scan this QR code with the camera of the other device, with Obsidian and this plugin installed. It signs that device in to the same Google account without repeating the setup.",
    "Відскануй цей QR-код камерою іншого пристрою, де вже встановлено Obsidian і цей плагін. Пристрій увійде в той самий акаунт Google без повторного налаштування."
  ],
  theCodeContainsYourGoogleAccess: [
    "The code contains your Google access: whoever has it and the password can read your synced notes. Never send both in the same chat, and never give them to another person — everyone needs their own Google sign-in.",
    "Код містить твій доступ до Google: хто має його й пароль, може читати синхронізовані нотатки. Ніколи не надсилай їх в одному чаті й не давай іншій людині: кожному потрібен власний вхід у Google."
  ],
  password: [
    "Password",
    "Пароль"
  ],
  youEnterItOnceOnThe: [
    "You enter it once on the other device.",
    "Його треба ввести один раз на іншому пристрої."
  ],
  atLeastCharacters: [
    "At least {limit} characters",
    "Щонайменше {limit} символів"
  ],
  repeatPassword: [
    "Repeat password",
    "Повтори пароль"
  ],
  repeatThePassword: [
    "Repeat the password",
    "Повтори пароль"
  ],
  showQrCode: [
    "Show QR code",
    "Показати QR-код"
  ],
  useAPasswordOfAtLeast: [
    "Use a password of at least {limit} characters.",
    "Пароль має містити щонайменше {limit} символів."
  ],
  thePasswordsDoNotMatch: [
    "The passwords do not match.",
    "Паролі не збігаються."
  ],
  generating: [
    "Generating…",
    "Створюю…"
  ],
  qrCodeForSigningInOn: [
    "QR code for signing in on another device",
    "QR-код для входу на іншому пристрої"
  ],
  scanItOnTheOtherDevice: [
    "Scan it on the other device — you will be asked for the password. The other device needs the same plugin version or a newer one.",
    "Відскануй його на іншому пристрої, там треба буде ввести пароль. Версія плагіна на ньому має бути така сама або новіша."
  ],
  doesTheCameraOnlySearchThe: [
    "Does the camera only search the text instead of opening Obsidian? Copy the link, send it to the other device (for example to yourself in a messenger), and paste it there under “Sign in with a link from another device”.",
    "Камера лише шукає текст і не відкриває Obsidian? Скопіюй посилання, надішли його на інший пристрій (наприклад, собі в месенджері) і встав там у поле «Увійти за посиланням з іншого пристрою»."
  ],
  copySignInLink: [
    "Copy sign-in link",
    "Скопіювати посилання для входу"
  ],
  signInLinkCopiedSendThe: [
    "Sign-in link copied. Send the password separately, and delete the message after use.",
    "Посилання скопійовано. Пароль надішли окремо, а повідомлення після входу видали."
  ],
  couldNotCopyTheLink: [
    "Could not copy the link.",
    "Не вдалося скопіювати посилання."
  ],
  signInWithACodeFrom: [
    "Sign in with a code from another device",
    "Вхід з кодом іншого пристрою"
  ],
  enterThePasswordYouChoseOn: [
    "Enter the password you chose on the other device. If you did not create this code yourself, press Cancel.",
    "Введи пароль, який вказано на іншому пристрої. Якщо цей код створено не тобою, натисни «Скасувати»."
  ],
  enterThePassword: [
    "Enter the password.",
    "Введи пароль."
  ],
  checking: [
    "Checking…",
    "Перевіряю…"
  ],
  backup: [
    "Backup “{label}”",
    "Резервна копія «{label}»"
  ],
  backup2: [
    "Backup",
    "Резервна копія"
  ],
  aFullCopyOfFilesRestoring: [
    "A full copy of {changedCount} {changedCount|file|files}. Restoring overwrites those files with the backed-up versions.",
    "Повна копія, файлів: {changedCount}. Відновлення замінить ці файли версіями з копії."
  ],
  changedAndDeletedFilesWereSaved: [
    "{changedCount} changed and {deletedCount} deleted files were saved before a sync. Restoring overwrites those files with the backed-up versions.",
    "Перед синхронізацією збережено файли: змінених {changedCount}, видалених {deletedCount}. Відновлення замінить їх версіями з копії."
  ],
  thisIsAnOlderBackupFormat: [
    "This is an older backup format. It may point to the current Google Drive file instead of an independent historical copy.",
    "Це старий формат копії. Він може вести на поточний файл Google Drive, а не на окрему давню версію."
  ],
  compare: [
    "Compare",
    "Порівняти"
  ],
  hide: [
    "Hide",
    "Сховати"
  ],
  restore: [
    "Restore",
    "Відновити"
  ],
  restoreAllFiles: [
    "Restore all files",
    "Відновити всі файли"
  ],
  restoreAllChangedFiles: [
    "Restore all changed files",
    "Відновити всі змінені файли"
  ],
  backup3: [
    "Backup {time}",
    "Резервна копія {time}"
  ],
  createAFullBackup: [
    "Create a full backup",
    "Створити повну резервну копію"
  ],
  uploadsACompleteCopyOfThis: [
    "Uploads a complete copy of this vault to Google Drive. Manual backups are kept until you delete them yourself.",
    "Вивантажує повну копію сховища на Google Drive. Копії, зроблені вручну, зберігаються, доки їх не видалиш."
  ],
  name: [
    "Name",
    "Назва"
  ],
  theBackedUpVersionTheFile: [
    "The backed-up version (the file no longer exists locally).",
    "Версія з копії (на пристрої цього файлу вже немає)."
  ],
  theBackedUpVersionComparedWith: [
    "The backed-up version compared with the current file.",
    "Версія з копії порівняно з поточним файлом."
  ],
  noDifferences: [
    "(no differences)",
    "(відмінностей немає)"
  ],
  thisOlderBackupPointsToThe: [
    "(this older backup points to the same text as the current file; the historical text may not be available)",
    "(ця старіша копія веде на той самий текст, що й поточний файл; давній текст може бути недоступний)"
  ],
  comparisonTruncated: [
    "\n… comparison truncated …",
    "\n… далі порівняння скорочено …"
  ],
  truncated: [
    "\n… truncated …",
    "\n… скорочено …"
  ],
  youAreEditingThisNoteCloud: [
    "You are editing this note — cloud changes will be applied when you pause",
    "Нотатка зараз редагується: зміни з хмари з'являться, коли зробиш паузу"
  ],
  googleDriveSyncIsAlreadyRunning: [
    "A sync is already running. Wait until it finishes.",
    "Синхронізація вже триває. Дочекайся її кінця."
  ],
  googleDriveSyncComplete: [
    "Google Drive sync complete.",
    "Синхронізацію завершено."
  ],
  readingTheCloudIndexFromGoogle: [
    "Reading the cloud index from Google Drive…",
    "Читаю список файлів з Google Drive…"
  ],
  comparingThisVaultWithTheCloud: [
    "Comparing this vault with the cloud…",
    "Порівнюю сховище з хмарою…"
  ],
  googleDriveSyncCancelled: [
    "Google Drive sync cancelled.",
    "Синхронізацію скасовано."
  ],
  transferringFiles: [
    "Transferring files…",
    "Передаю файли…"
  ],
  everythingIsAlreadyInSync: [
    "Everything is already in sync",
    "Усе вже синхронізовано"
  ],
  savingTheSyncIndex: [
    "Saving the sync index…",
    "Зберігаю список файлів…"
  ],
  driveVaultSyncReplacedTheCloud: [
    "Drive Vault Sync: {createdByDeviceName} replaced the cloud copy; this vault was synced with it.",
    "Drive Vault Sync: {createdByDeviceName} — цей пристрій замінив копію в хмарі, сховище синхронізовано з нею."
  ],
  changedOnBothSidesSkippedFor: [
    "Changed on both sides — skipped for now",
    "Змінено з обох боків, поки пропущено"
  ],
  googleDriveSyncTheCloudIndex: [
    "Google Drive sync: the cloud index could not be saved ({message}). Your notes stay as they are and the next sync will try again.",
    "Не вдалося зберегти список файлів у хмарі ({message}). Нотатки залишаються як є, наступна синхронізація спробує знову."
  ],
  theCloudIndexWasNotFound: [
    "The cloud index was not found in this Google Drive account, although this vault has been synced before. Nothing was changed. Check that you are signed in with the right Google account and that the sync folder is not in the Google Drive trash. To start over on purpose, press “Reset” under “Forget the sync state of this device” in the settings.",
    "У цьому акаунті Google Drive немає списку файлів, хоча сховище вже синхронізувалося. Нічого не змінено. Перевір, чи це правильний акаунт Google і чи папка синхронізації не лежить у кошику Google Drive. Щоб навмисно почати спочатку, натисни «Скинути» біля «Забути стан синхронізації цього пристрою» в налаштуваннях."
  ],
  theGoogleDriveFolderNowHolds: [
    "The Google Drive folder “{remoteFolderName}” now holds another vault. Nothing was changed. Choose a different Google Drive folder name for this vault in the settings, one for each vault.",
    "У папці Google Drive «{remoteFolderName}» тепер інше сховище. Нічого не змінено. Вкажи в налаштуваннях іншу назву папки для цього сховища: кожному сховищу потрібна своя."
  ],
  countTheFiles: [
    "Count the files",
    "Підрахунок файлів"
  ],
  waitingForYouToReviewThe: [
    "Waiting for you to review the planned deletions…",
    "Чекаю, доки перевіриш заплановані видалення…"
  ],
  googleDriveSyncTheBackupCopy: [
    "Google Drive sync: the backup copy could not be saved to Google Drive ({problem}) It was kept in this vault's hidden folder “.sync/backups” instead.",
    "Резервну копію не вдалося зберегти на Google Drive ({problem}) Натомість її збережено в прихованій папці сховища «.sync/backups»."
  ],
  keepingTheCloudVersionBeforeChanging: [
    "Keeping the cloud version before changing it",
    "Зберігаю версію з хмари перед зміною"
  ],
  savingABackupCopyToGoogle: [
    "Saving a backup copy to Google Drive…",
    "Зберігаю резервну копію на Google Drive…"
  ],
  googleDriveSyncTheBackupList: [
    "Google Drive sync: the backup list could not be saved ({error}) The copies are in the folder “.obsidian-sync-backups” on Google Drive.",
    "Не вдалося зберегти список резервних копій ({error}) Самі копії лежать у папці «.obsidian-sync-backups» на Google Drive."
  ],
  driveVaultSyncImportedAddedOutside: [
    "Drive Vault Sync: imported {imported} {imported|file|files} added outside Obsidian.",
    "Drive Vault Sync: імпортовано {imported} {imported|файл|файли|файлів}, доданих поза Obsidian."
  ],
  driveVaultSyncMovedOlderOf: [
    "Drive Vault Sync: moved {trashed} older {trashed|copy|copies} of {count} {count|note|notes} to the Google Drive trash.",
    "Drive Vault Sync: у кошик Google Drive перенесено старіших копій: {trashed} (нотаток: {count})."
  ],
  andMoreSeeTheFailedFiles: [
    "\n…and {value} more (see the failed files list)",
    "\n…і ще {value} (дивись список файлів з помилками)"
  ],
  googleDriveSyncFailedToTransfer: [
    "Google Drive sync: {count} {count|file|files} failed to transfer:\n{shown}{more}",
    "Не вдалося передати {count} {count|файл|файли|файлів}:\n{shown}{more}"
  ],
  uploadThisVaultToGoogleDrive: [
    "Upload this vault to Google Drive",
    "Вивантажити це сховище на Google Drive"
  ],
  googleDriveAlreadyHoldsOfA: [
    "Google Drive already holds {count} {count|file|files} of a synced vault in “{remoteFolderName}”. Nothing was uploaded or changed. To get them on this device choose “Download”; for a separate vault set a different Google Drive folder name first.",
    "На Google Drive у папці «{remoteFolderName}» уже є {count} {count|файл|файли|файлів} синхронізованого сховища. Нічого не вивантажено й не змінено. Щоб отримати їх на цей пристрій, обери «Завантажити»; для окремого сховища спершу вкажи іншу назву папки."
  ],
  googleDriveWasResetFromThis: [
    "Google Drive was reset from this vault.",
    "Копію в хмарі замінено цим сховищем."
  ],
  thisVaultWasUploadedToGoogle: [
    "This vault was uploaded to Google Drive.",
    "Сховище вивантажено на Google Drive."
  ],
  uploadingThisVault: [
    "Uploading this vault…",
    "Вивантажую сховище…"
  ],
  savingTheNewCloudIndex: [
    "Saving the new cloud index…",
    "Зберігаю новий список файлів…"
  ],
  thisVaultHasNoFiles: [
    "This vault has no files yet. Create a note, then try again.",
    "У цьому сховищі ще немає файлів. Створи нотатку і спробуй знову."
  ],
  savingASnapshotOfTheCurrent: [
    "Saving a snapshot of the current cloud index…",
    "Зберігаю знімок поточного списку файлів…"
  ],
  backingUpTheCloudFilesThat: [
    "Backing up the cloud files that will change…",
    "Роблю копію файлів у хмарі, які зміняться…"
  ],
  nothingWasReplacedOnGoogleDrive: [
    "Nothing was replaced on Google Drive: {error}",
    "На Google Drive нічого не замінено: {error}"
  ],
  thereIsNoSyncedVaultIn: [
    "There is no synced vault in this Google Drive folder yet. Nothing was changed. Check the Google account and the folder name, or choose “Upload” to start with this vault.",
    "У цій папці Google Drive ще немає синхронізованого сховища. Нічого не змінено. Перевір акаунт Google і назву папки або обери «Вивантажити», щоб почати з цього сховища."
  ],
  backingUpLocalFilesThatWill: [
    "Backing up local files that will be overwritten…",
    "Роблю копію файлів на пристрої, які зміняться…"
  ],
  readingTheLocalVersion: [
    "Reading the local version",
    "Читаю версію з пристрою"
  ],
  nothingWasChangedInThisVault: [
    "Nothing was changed in this vault, because its files could not be backed up first: {error}",
    "У сховищі нічого не змінено, бо не вдалося спершу зробити резервну копію: {error}"
  ],
  downloadingTheCloudCopy: [
    "Downloading the cloud copy…",
    "Завантажую копію з хмари…"
  ],
  uploadingTheLocalOnlyFilesYou: [
    "Uploading the local-only files you chose to keep…",
    "Вивантажую залишені файли, які були тільки тут…"
  ],
  googleDriveDownloadedWereAlreadyUp: [
    "Google Drive: {downloads} downloaded, {keptCount} were already up to date.",
    "Google Drive: завантажено {downloads}, уже актуальні {keptCount}."
  ],
  thisVaultWasResetFromGoogle: [
    "This vault was reset from Google Drive.",
    "Сховище замінено копією з Google Drive."
  ],
  findFilesThatExistOnlyOn: [
    "Find files that exist only on this device",
    "Пошук файлів, які є тільки на цьому пристрої"
  ],
  manualBackup: [
    "Manual backup “{label}”",
    "Резервна копія вручну «{label}»"
  ],
  uploadingAFullCopyOfThis: [
    "Uploading a full copy of this vault…",
    "Вивантажую повну копію сховища…"
  ],
  savingTheBackupList: [
    "Saving the backup list…",
    "Зберігаю список копій…"
  ],
  restoreFromBackup: [
    "Restore from backup",
    "Відновлення з копії"
  ],
  restoreOneFileFromBackup: [
    "Restore one file from backup",
    "Відновлення одного файлу з копії"
  ],
  readingTheBackupContents: [
    "Reading the backup contents…",
    "Читаю вміст копії…"
  ],
  thisFileIsNotAvailableIn: [
    "This file is not available in the selected backup.",
    "Цього файлу немає у вибраній копії."
  ],
  restoringFiles: [
    "Restoring files…",
    "Відновлюю файли…"
  ],
  fromBackup: [
    "From backup",
    "З резервної копії"
  ],
  savingTheSyncState: [
    "Saving the sync state…",
    "Зберігаю стан синхронізації…"
  ],
  nothingCouldBeRestored: [
    "Nothing could be restored: {error}",
    "Нічого не вдалося відновити: {error}"
  ],
  ofFilesWereRestoredCouldNot: [
    "{count} of {count2} files were restored; {count3} could not be: {list}",
    "Відновлено файлів: {count} з {count2}. Не вдалося {count3}: {list}"
  ],
  thisFileNameIsNotAllowed: [
    "This file name is not allowed in a vault.",
    "Така назва файлу у сховищі не дозволена."
  ],
  theBackupCopyIsDamagedOr: [
    "The backup copy is damaged or arrived incomplete.",
    "Резервна копія пошкоджена або завантажилася не повністю."
  ],
  movedFrom: [
    "Moved from “{path}”",
    "Перенесено з «{path}»"
  ],
  movedFrom2: [
    "Moved from “{oldPath}”",
    "Перенесено з «{oldPath}»"
  ],
  anotherDevice: [
    "another device",
    "інший пристрій"
  ],
  deletedOnAnotherDeviceSkippedFor: [
    "Deleted on another device — skipped for now",
    "Видалено на іншому пристрої, поки пропущено"
  ],
  editsFromBothDevicesWereCombined: [
    "Edits from both devices were combined",
    "Правки з обох пристроїв об'єднано"
  ],
  keptBothVersionsYourCopyIs: [
    "Kept both versions — your copy is “{baseName}”",
    "Залишено обидві версії, твоя копія — «{baseName}»"
  ],
  oauthDeviceEndpoint: [
    "Google sign-in with a code",
    "Вхід Google з кодом"
  ],
  oauthTokenEndpoint: [
    "Google sign-in confirmation",
    "Підтвердження входу Google"
  ],
  expectedForThisDiagnosticRequestBecause: [
    "The error in this answer is expected: the test uses a made-up sign-in. It proves that Google can be reached.",
    "Помилка в цій відповіді очікувана: перевірка надсилає вигаданий вхід. Вона доводить, що зв'язок із Google є."
  ],
  driveApiEndpoint: [
    "Google Drive",
    "Google Drive"
  ],
  googleAccountsEndpoint: [
    "Google accounts",
    "Акаунти Google"
  ],
  signedIn: [
    "Signed in",
    "Вхід виконано"
  ],
  youCanCloseThisTabAnd: [
    "You can close this tab and return to Obsidian.",
    "Можеш закрити цю вкладку й повернутися в Obsidian."
  ],
  signInDidNotFinish: [
    "Sign-in did not finish",
    "Вхід не завершено"
  ],
  returnToObsidianAndTryAgain: [
    "Return to Obsidian and try again.",
    "Повернися в Obsidian і спробуй ще раз."
  ],
  enterTheClientIdAndClient2: [
    "Enter the Client ID and Client secret of the “Desktop app” key in the Drive Vault Sync settings first.",
    "Спершу введи в налаштуваннях Drive Vault Sync Client ID і Client secret ключа «Desktop app»."
  ],
  browserSignInWorksOnlyIn: [
    "Browser sign-in works only in the desktop app. On a phone, use “Sign in on another device”.",
    "Вхід через браузер працює лише на комп'ютері. На телефоні скористайся кнопкою «Увійти на іншому пристрої» з комп'ютера."
  ],
  googleDidNotAnswerInTime: [
    "Google did not answer in time. If the browser shows an error, check the Client ID and Client secret, then press “Sign in with Google” again.",
    "Google не відповів вчасно. Якщо в браузері помилка, перевір Client ID і Client secret, а потім знову натисни «Увійти через Google»."
  ],
  accessWasNotAllowedOnGoogles: [
    "Access was not allowed on Google's page. Sign in again and press “Allow” or “Continue”.",
    "На сторінці Google доступ не дозволено. Увійди ще раз і натисни «Дозволити» або «Продовжити»."
  ],
  googleRefusedTheSignInCheck: [
    "Google refused the sign-in ({part}). Check that you chose the account that created the key, then try again.",
    "Google відхилив вхід ({part}). Перевір, чи вибрано акаунт, у якому створено ключ, і спробуй ще раз."
  ],
  googleSentAnIncompleteAnswerPress: [
    "Google sent an incomplete answer. Press “Sign in with Google” to try again.",
    "Google надіслав неповну відповідь. Натисни «Увійти через Google», щоб спробувати ще раз."
  ],
  signInCancelledNothingWasChanged: [
    "Sign-in cancelled. Nothing was changed.",
    "Вхід скасовано. Нічого не змінено."
  ],
  googleDidNotAllowAccessTo: [
    "Google did not allow access to Google Drive. Sign in again and leave the Google Drive permission ticked.",
    "Google не дав доступу до Google Drive. Увійди ще раз і не знімай позначку з дозволу на Google Drive."
  ],
  theCodeHasExpiredPressConnect: [
    "The code has expired. Press “Connect” to get a new one.",
    "Термін дії коду минув. Натисни «Під'єднати», щоб отримати новий."
  ],
  thisGoogleSignInIsNo: [
    "This Google sign-in is no longer valid. Open the plugin settings and sign in again.",
    "Цей вхід у Google більше не діє. Відкрий налаштування плагіна і увійди знову."
  ],
  googleDidNotConfirmTheSign: [
    "Google did not confirm the sign-in: {lastError} The plugin tries again by itself.",
    "Google не підтвердив вхід: {lastError} Плагін спробує ще раз сам."
  ],
  enterTheClientIdInThe: [
    "Enter the Client ID in the Drive Vault Sync settings first.",
    "Спершу введи Client ID у налаштуваннях Drive Vault Sync."
  ],
  enterTheClientSecretInThe: [
    "Enter the Client secret in the Drive Vault Sync settings first.",
    "Спершу введи Client secret у налаштуваннях Drive Vault Sync."
  ],
  googleDidNotAcceptTheClient: [
    "Google did not accept the Client secret. Copy it again from Google Cloud and paste it into the plugin settings, then sign in again.",
    "Google не прийняв Client secret. Скопіюй його ще раз із Google Cloud, встав у налаштування плагіна і увійди знову."
  ],
  googleDoesNotAcceptThisKey: [
    "Google does not accept this key. Check in the plugin settings that the Client ID and Client secret were copied completely and that the key has the type the settings ask for, then sign in again.",
    "Google не приймає цей ключ. Перевір у налаштуваннях плагіна, чи Client ID і Client secret скопійовано повністю і чи ключ того типу, який вказано в налаштуваннях, а потім увійди знову."
  ],
  googleRefusedTheSignInTry: [
    "Google refused the sign-in ({value}). Try again in a few minutes; if it does not help, create a new key in the plugin settings.",
    "Google відхилив вхід ({value}). Спробуй ще раз за кілька хвилин. Якщо не допоможе, створи новий ключ у налаштуваннях плагіна."
  ],
  thisDeviceCannotFindGoogleCheck: [
    "This device cannot find Google ({host}). Check the internet connection, turn off the VPN or private DNS for a moment, then try again.",
    "Пристрій не знаходить Google ({host}). Перевір інтернет, на хвилину вимкни VPN або приватний DNS і спробуй ще раз."
  ],
  readTheCloudIndex: [
    "Read the cloud index",
    "Прочитати список файлів у хмарі"
  ],
  checkThisVaultForChanges: [
    "Check this vault for changes",
    "Перевірити зміни у сховищі"
  ],
  compareThisVaultWithTheCloud: [
    "Compare this vault with the cloud",
    "Порівняти сховище з хмарою"
  ],
  transferFiles: [
    "Transfer files",
    "Передати файли"
  ],
  createABackup: [
    "Create a backup",
    "Створити резервну копію"
  ],
  saveTheSyncState: [
    "Save the sync state",
    "Зберегти стан синхронізації"
  ],
  connectingToGoogleDrive: [
    "Connecting to Google Drive…",
    "Під'єднуюся до Google Drive…"
  ],
  checkingThisVaultForChanges: [
    "Checking this vault for changes…",
    "Перевіряю зміни у сховищі…"
  ],
  checkedOf: [
    "Checked {scanned} of {total} {total|file|files}",
    "Перевірено файлів: {scanned} з {total}"
  ],
  uploading: [
    "Uploading",
    "Вивантажую"
  ],
  downloading: [
    "Downloading",
    "Завантажую"
  ],
  movingToTrash: [
    "Moving to trash",
    "Переношу в кошик"
  ],
  deletingFromGoogleDrive: [
    "Deleting from Google Drive",
    "Видаляю з Google Drive"
  ],
  renaming: [
    "Renaming",
    "Перейменовую"
  ],
  merging: [
    "Merging",
    "Об'єдную"
  ],
  resolvingConflictIn: [
    "Resolving conflict in",
    "Вирішую конфлікт"
  ],
  backingUp: [
    "Backing up",
    "Роблю копію"
  ],
  uploaded2: [
    "Uploaded",
    "Вивантажено"
  ],
  downloaded2: [
    "Downloaded",
    "Завантажено"
  ],
  movedToTrash: [
    "Moved to trash",
    "У кошику"
  ],
  deletedInCloud: [
    "Deleted in cloud",
    "Видалено в хмарі"
  ],
  renamed2: [
    "Renamed",
    "Перейменовано"
  ],
  merged2: [
    "Merged",
    "Об'єднано"
  ],
  conflict: [
    "Conflict",
    "Конфлікт"
  ],
  backedUp2: [
    "Backed up",
    "Копію збережено"
  ],
  minS: [
    "{minutes} min {seconds} s",
    "{minutes} хв {seconds} с"
  ],
  hMin: [
    "{hours} h {rest} min",
    "{hours} год {rest} хв"
  ],
  googleDriveRequestTimedOutAfter: [
    "Google Drive request timed out after {seconds} seconds.",
    "Google Drive не відповів за {seconds} с."
  ],
  googleDriveIsFullFreeUp: [
    "Google Drive is full. Free up space (also empty the Google Drive trash), then sync again.",
    "Google Drive заповнено. Звільни місце (очисти й кошик Google Drive) і синхронізуй знову."
  ],
  googleDriveIsNotSwitchedOn: [
    "Google Drive is not switched on for your Google key. Open console.cloud.google.com/apis/library/drive.googleapis.com, press “Enable”, wait a minute and try again.",
    "Для твого ключа Google не ввімкнено Google Drive. Відкрий console.cloud.google.com/apis/library/drive.googleapis.com, натисни «Enable» («Увімкнути»), зачекай хвилину і спробуй ще раз."
  ],
  googleDriveIsReceivingTooMany: [
    "Google Drive is receiving too many requests right now. Nothing is lost: the next sync will try again.",
    "Google Drive зараз отримує забагато запитів. Нічого не втрачено: наступна синхронізація спробує знову."
  ],
  googleDriveDidNotAllowThis: [
    "Google Drive did not allow this ({reason}). Press “Sync now” to try again; if it repeats, sign in again in the plugin settings.",
    "Google Drive цього не дозволив ({reason}). Натисни «Синхронізувати зараз». Якщо повториться, увійди знову в налаштуваннях плагіна."
  ],
  theFileIsNoLongerOn: [
    "The file is no longer on Google Drive. Press “Sync now” to check it again.",
    "Файлу вже немає на Google Drive. Натисни «Синхронізувати зараз», щоб перевірити ще раз."
  ],
  googleDriveHasAProblemRight: [
    "Google Drive has a problem right now (error {status}). Nothing is lost: press “Sync now” in a few minutes.",
    "У Google Drive зараз проблема (помилка {status}). Нічого не втрачено: натисни «Синхронізувати зараз» за кілька хвилин."
  ],
  googleNoLongerAcceptsThisSign2: [
    "Google no longer accepts this sign-in. Open the plugin settings and sign in again.",
    "Google більше не приймає цей вхід. Відкрий налаштування плагіна і увійди знову."
  ],
  otherDevicesKeepSavingTheCloud: [
    "Other devices keep saving the cloud index at the same time. The next sync will try again.",
    "Інші пристрої одночасно зберігають список файлів у хмарі. Наступна синхронізація спробує знову."
  ],
  theCloudIndexDisappearedFromGoogle: [
    "The cloud index disappeared from Google Drive during the sync. Nothing was saved; check the Google Drive trash.",
    "Під час синхронізації з Google Drive зник список файлів. Нічого не збережено; перевір кошик Google Drive."
  ],
  theFileArrivedOnGoogleDrive: [
    "The file arrived on Google Drive damaged. The next sync will send it again.",
    "Файл потрапив на Google Drive пошкодженим. Наступна синхронізація надішле його знову."
  ],
  theCloudIndexDoesNotKnow: [
    "The cloud index does not know the newest version of “{path}” yet. The next sync will try again.",
    "Список файлів у хмарі ще не має найновішої версії «{path}». Наступна синхронізація спробує знову."
  ],
  theSyncDidNotStartProperly: [
    "The sync did not start properly. Press “Sync now” to try again.",
    "Синхронізація не змогла почати роботу. Натисни «Синхронізувати зараз», щоб спробувати ще раз."
  ],
  isNoLongerInTheCloud: [
    "“{path}” is no longer in the cloud copy. The next sync will check it again.",
    "«{path}» уже немає в копії в хмарі. Наступна синхронізація перевірить ще раз."
  ],
  theDownloadWasDamagedOnThe: [
    "The download was damaged on the way. The next sync will try again.",
    "Файл пошкодився під час завантаження. Наступна синхронізація спробує знову."
  ],
  isNoLongerInTheCloud2: [
    "“{oldPath}” is no longer in the cloud copy. The next sync will check it again.",
    "«{oldPath}» уже немає в копії в хмарі. Наступна синхронізація перевірить ще раз."
  ],
  itIsEmpty: [
    "it is empty",
    "він порожній"
  ],
  itCannotBeRead: [
    "it cannot be read",
    "він не читається"
  ],
  itHasNoContent: [
    "it has no content",
    "у ньому немає вмісту"
  ],
  theCloudIndexWasSavedBy: [
    "The cloud index was saved by a newer version of Drive Vault Sync. Update the plugin on this device.",
    "Список файлів у хмарі зберегла новіша версія Drive Vault Sync. Онови плагін на цьому пристрої."
  ],
  theListOfFilesIsMissing: [
    "the list of files is missing",
    "у ньому немає переліку файлів"
  ],
  theEntryForIsBroken: [
    "the entry for “{path}” is broken",
    "запис про «{path}» зламаний"
  ],
  theEntryForIsIncomplete: [
    "the entry for “{path}” is incomplete",
    "запис про «{path}» неповний"
  ],
  theCloudIndexOnGoogleDrive: [
    "The cloud index on Google Drive is damaged: {detail}. Nothing was changed. In Google Drive, right-click “.obsidian-sync-manifest.json” in the sync folder, open its version history and restore the previous version.",
    "Список файлів на Google Drive пошкоджено: {detail}. Нічого не змінено. На Google Drive натисни правою кнопкою «.obsidian-sync-manifest.json» у папці синхронізації, відкрий історію версій і віднови попередню."
  ],
  windowsCouldMistakeTheFolderFor: [
    "Windows could mistake the folder “{value}” for a hidden one. Rename the folder on another device; it stays safe in the cloud.",
    "Windows може сплутати папку «{value}» із прихованою. Перейменуй її на іншому пристрої; у хмарі вона в безпеці."
  ],
  doesNotAllowInFileNames: [
    "{system} does not allow “{char}” in file names. Rename the file on another device; it stays safe in the cloud.",
    "{system} не дозволяє «{char}» у назвах файлів. Перейменуй файл на іншому пристрої; у хмарі він у безпеці."
  ],
  windowsDoesNotAllowTheName: [
    "Windows does not allow the name “{part}”. Rename the file on another device; it stays safe in the cloud.",
    "Windows не дозволяє назву «{part}». Перейменуй файл на іншому пристрої; у хмарі він у безпеці."
  ],
  theFolderCouldNotBeCreated: [
    "The folder “{current}” could not be created. Check that Obsidian may write to the vault folder, then press “Sync now”.",
    "Не вдалося створити папку «{current}». Перевір, чи Obsidian може записувати в папку сховища, і натисни «Синхронізувати зараз»."
  ],
  aFolderNamedIsNeededBut: [
    "A folder named “{current}” is needed, but a file has this name. Rename the file, then press “Sync now”.",
    "Потрібна папка «{current}», але так називається файл. Перейменуй файл і натисни «Синхронізувати зараз»."
  ],
  aFolderHasTheSameName: [
    "A folder has the same name as this file. Rename the folder, then press “Sync now”.",
    "Папка має таку саму назву, як цей файл. Перейменуй папку і натисни «Синхронізувати зараз»."
  ],
  anotherFileHasTheSameName: [
    "Another file has the same name with different upper or lower case letters. Rename one of them.",
    "Інший файл має таку саму назву, лише з іншими великими чи малими літерами. Перейменуй один із них."
  ],
  thereAreTooManyCopiesOf: [
    "There are too many copies of “{path}” in this folder. Delete or rename the ones you do not need, then press “Sync now”.",
    "У цій папці забагато копій «{path}». Видали або перейменуй зайві й натисни «Синхронізувати зараз»."
  ],
  isNoLongerOnThisDevice: [
    "“{path}” is no longer on this device. Press “Sync now” to try again.",
    "«{path}» уже немає на цьому пристрої. Натисни «Синхронізувати зараз», щоб спробувати ще раз."
  ],
  thisIsNotAValidGoogle: [
    "This is not a valid Google sign-in. Create a new code on the other device.",
    "Це не дійсний вхід у Google. Створи новий код на іншому пристрої."
  ],
  thePasswordDoesNotMatchThis: [
    "The password does not match this code. Check it, or create a new code on the other device.",
    "Пароль не підходить до цього коду. Перевір його або створи новий код на іншому пристрої."
  ],
  back: [
    "Back",
    "Назад"
  ],
  setUpDriveVaultSync: [
    "Set up Drive Vault Sync",
    "Налаштування Drive Vault Sync"
  ],
  yourNotesWillBeStoredIn2: [
    "Your notes will be stored in your own Google Drive. Nobody else gets access, and nothing is changed until you confirm the first sync.",
    "Нотатки зберігатимуться на твоєму власному Google Drive. Ніхто інший не отримає доступу, і нічого не зміниться, доки не підтвердиш першу синхронізацію."
  ],
  thisIsMyFirstDevice: [
    "This is my first device",
    "Це мій перший пристрій"
  ],
  createYourFreeGoogleKeyAnd: [
    "Create your free Google key and sign in. You do this only once.",
    "Створи безплатний ключ Google і увійди. Це потрібно зробити лише раз."
  ],
  iAlreadyUseItOnAnother: [
    "I already use it on another device",
    "Я вже користуюся ним на іншому пристрої"
  ],
  signInWithAQrCode: [
    "Sign in with a QR code or a link from that device.",
    "Увійди за QR-кодом або посиланням з того пристрою."
  ],
  startOnAComputer: [
    "Start on a computer",
    "Почни на комп'ютері"
  ],
  theFirstSetupNeedsObsidianOn: [
    "The first setup needs Obsidian on a computer. After that, this device signs in with a QR code.",
    "Для першого налаштування потрібен Obsidian на комп'ютері. Після цього тут можна буде увійти за QR-кодом."
  ],
  onTheComputerInstallObsidianAnd: [
    "On the computer, install Obsidian and this plugin, and finish the setup there.",
    "На комп'ютері встанови Obsidian і цей плагін та заверши там налаштування."
  ],
  comeBackHereAndChooseI: [
    "Come back here and choose “I already use it on another device”.",
    "Повернися сюди й обери «Я вже користуюся ним на іншому пристрої»."
  ],
  signInWithACode: [
    "Sign in with a code",
    "Вхід за кодом"
  ],
  onTheDeviceThatAlreadySyncs: [
    "On the device that already syncs, open Settings → Drive Vault Sync → “Sign in on another device” and choose a password.",
    "На пристрої, який уже синхронізується, відкрий «Налаштування → Drive Vault Sync → Увійти на іншому пристрої» і придумай пароль."
  ],
  onAPhonePointTheCamera: [
    "On a phone, point the camera at the QR code. Obsidian opens and asks for the password.",
    "На телефоні наведи камеру на QR-код. Відкриється Obsidian і запитає пароль."
  ],
  noCameraOrItOnlyShows: [
    "No camera, or it only shows text? Press “Copy sign-in link” there and paste the link here.",
    "Немає камери або вона показує лише текст? Натисни там «Скопіювати посилання для входу» і встав посилання сюди."
  ],
  signInLink: [
    "Sign-in link",
    "Посилання для входу"
  ],
  createYourGoogleKey: [
    "Create your Google key",
    "Створи ключ Google"
  ],
  googleLetsAppsIntoYourGoogle: [
    "Google lets apps into your Google Drive only with a key. Yours is free and works only for your account.",
    "Google пускає програми на Google Drive лише з ключем. Твій безплатний і працює тільки для твого акаунта."
  ],
  pressOpenGoogleAndSignIn: [
    "Press “Open Google” and sign in with the account that should store your notes.",
    "Натисни «Відкрити Google» і увійди в акаунт, де мають зберігатися нотатки."
  ],
  ifGoogleAsksForAnApplication: [
    "If Google asks for an application type, choose “Desktop app”.",
    "Якщо Google запитає тип програми (Application type), обери «Desktop app»."
  ],
  tickTheBoxToAcceptThe: [
    "Tick the box to accept the terms and press “Continue”.",
    "Познач згоду з умовами й натисни «Continue» («Продовжити»)."
  ],
  leaveGooglesWindowWithTheClient: [
    "Leave Google's window with the Client ID and Client secret open: the secret is shown only once. Then press “Next” here.",
    "Не закривай вікно Google з Client ID і Client secret: секрет показують лише раз. Потім натисни тут «Далі»."
  ],
  googlePageForYourKey: [
    "Google page for your key",
    "Сторінка Google для ключа"
  ],
  openGoogle: [
    "Open Google",
    "Відкрити Google"
  ],
  next: [
    "Next",
    "Далі"
  ],
  pasteYourGoogleKey: [
    "Paste your Google key",
    "Встав ключ Google"
  ],
  copyBothValuesFromGooglesWindow: [
    "Copy both values from Google's window. They stay on this device, in the hidden settings folder of this vault.",
    "Скопіюй обидва значення з вікна Google. Вони залишаться на цьому пристрої, у прихованій папці налаштувань сховища."
  ],
  usuallyStartsWithGocspx: [
    "Usually starts with GOCSPX-",
    "Зазвичай починається з GOCSPX-"
  ],
  thisIsNotAClientId: [
    "This is not a Client ID. Copy the long value that ends with .apps.googleusercontent.com.",
    "Це не Client ID. Скопіюй довге значення, яке закінчується на .apps.googleusercontent.com."
  ],
  copyTheClientSecretFromThe: [
    "Copy the Client secret from the same Google window. If you already closed it, press “Back” and create a new key.",
    "Скопіюй Client secret з того самого вікна Google. Якщо його вже закрито, натисни «Назад» і створи новий ключ."
  ],
  allowYourKeyToUseGoogle: [
    "Allow your key to use Google Drive",
    "Дозволь ключу працювати з Google Drive"
  ],
  thisSwitchMayBeOffFor: [
    "This switch may be off for a new key.",
    "Для нового ключа цей перемикач може бути вимкнений."
  ],
  pressOpenGoogleAndCheckThat: [
    "Press “Open Google” and check that the project at the top is the one you just created.",
    "Натисни «Відкрити Google» і перевір, що вгорі вибрано щойно створений проєкт."
  ],
  pressEnableIfYouSeeManage: [
    "Press “Enable”. If you see “Manage” instead, it is already on.",
    "Натисни «Enable» («Увімкнути»). Якщо там «Manage» («Керувати»), уже ввімкнено."
  ],
  comeBackHereAndPressNext: [
    "Come back here and press “Next”.",
    "Повернися сюди й натисни «Далі»."
  ],
  googleDriveApiPage: [
    "Google Drive API page",
    "Сторінка Google Drive API"
  ],
  yourBrowserOpensChooseTheSame: [
    "Your browser opens. Choose the same Google account that created the key and allow access. The plugin sees only the files it creates itself, not the rest of your Google Drive.",
    "Відкриється браузер. Обери той самий акаунт Google, у якому створено ключ, і дозволь доступ. Плагін бачить лише файли, які створює сам, а не весь твій Google Drive."
  ],
  googleDriveCannotBeReachedYour: [
    "Google Drive cannot be reached. Your notes are safe on this device. Check the internet connection and press “Sync now”, or wait: the plugin tries again by itself.",
    "Немає зв'язку з Google Drive. Нотатки в безпеці на цьому пристрої. Перевір інтернет і натисни «Синхронізувати зараз» або просто зачекай: плагін спробує ще раз сам."
  ],
  thereIsNoFreeSpaceLeft: [
    "There is no free space left on this device. Free up some space, then press “Sync now”.",
    "На цьому пристрої немає вільного місця. Звільни місце й натисни «Синхронізувати зараз»."
  ],
  thisDeviceDoesNotLetObsidian: [
    "This device does not let Obsidian change the file, usually because another program has it open. Close that program, then press “Sync now”.",
    "Пристрій не дає Obsidian змінити файл: найчастіше він відкритий в іншій програмі. Закрий її й натисни «Синхронізувати зараз»."
  ],
  theFileNameOrItsFolder: [
    "The file name or its folder path is too long for this device. Give the file a shorter name on another device; it stays safe in the cloud.",
    "Назва файлу або шлях до папки задовгі для цього пристрою. Скороти назву на іншому пристрої; у хмарі файл у безпеці."
  ],
  theFileWasMovedOrDeleted: [
    "The file was moved or deleted during the sync. Press “Sync now” to try again.",
    "Файл перенесли або видалили під час синхронізації. Натисни «Синхронізувати зараз», щоб спробувати ще раз."
  ],
  theFileIsTooLargeFor: [
    "The file is too large for the memory of this device. Sync it on a computer, or add it to “Excluded paths” in the settings.",
    "Файл завеликий для пам'яті цього пристрою. Синхронізуй його на комп'ютері або додай у «Виключені шляхи» в налаштуваннях."
  ],
  somethingUnexpectedWentWrong: [
    "Something unexpected went wrong ({message}). Try again. If it keeps happening, open the sync log in the settings, press “Copy” and send it to whoever helps you.",
    "Сталося щось неочікуване ({message}). Спробуй ще раз. Якщо повторюється, відкрий у налаштуваннях журнал синхронізації, натисни «Скопіювати» і надішли тому, хто тобі допомагає."
  ],
  couldNotBeChecked: [
    "could not be checked",
    "не вдалося перевірити"
  ],
  filesToUpload: [
    "Files to upload",
    "Файлів вивантажиться"
  ],
  filesToDownload: [
    "Files to download",
    "Файлів завантажиться"
  ],
  filesToDelete: [
    "Files to delete",
    "Файлів видалиться"
  ],
  someReplaceWithBackup: [
    "{count} of them {count|replaces|replace} a different version on this device. The old versions are backed up first.",
    "З них {count} {count|замінить іншу версію|замінять іншу версію|замінять іншу версію} на цьому пристрої. Старі версії спершу потраплять у резервну копію."
  ],
  someReplaceWithoutBackup: [
    "{count} of them {count|replaces|replace} a different version on this device. Backups are off, so the old versions are lost.",
    "З них {count} {count|замінить іншу версію|замінять іншу версію|замінять іншу версію} на цьому пристрої. Резервні копії вимкнено, тому старі версії зникнуть."
  ],
  deletedHereGoToTrash: [
    "On this device: they go to the trash.",
    "На цьому пристрої: потраплять у кошик."
  ],
  alreadyTheSameFiles: [
    "Already the same",
    "Уже однакові"
  ],
  leftOut: [
    "Left out",
    "Не потраплять сюди"
  ],
  leftOutReason: [
    "Their names are not allowed on this device. They stay safe in the cloud.",
    "Їхні назви не дозволені на цьому пристрої. Вони залишаться в хмарі."
  ],
  secondsShort: [
    "{seconds} s",
    "{seconds} с"
  ],
  conflicts: [
    "{count} {count|conflict|conflicts}",
    "конфліктів: {count}"
  ],
  clientIdEnding: [
    "Ends with .apps.googleusercontent.com",
    "Закінчується на .apps.googleusercontent.com"
  ],
  clientIdExample: [
    "Looks like 1234567890-abc….apps.googleusercontent.com",
    "Має вигляд 1234567890-abc….apps.googleusercontent.com"
  ],
  googleDriveNoConnection: [
    "Google Drive: no internet connection — click to try now",
    "Google Drive: немає інтернету — натисни, щоб спробувати зараз"
  ],
  googleDriveDecisionsWaiting: [
    "Google Drive: {count} {count|note waits|notes wait} for your decision — click to resolve",
    "Google Drive: {count} {count|нотатка чекає|нотатки чекають|нотаток чекають} на твоє рішення — натисни, щоб вирішити"
  ],
  noInternet: [
    "No internet connection",
    "Немає інтернету"
  ],
  notesAreSafeSyncsByItself: [
    "Your notes are saved on this device. They sync by themselves as soon as the connection is back.",
    "Нотатки збережено на цьому пристрої. Синхронізую сам, щойно з'явиться зв'язок."
  ],
  notesAreSafePressTryNow: [
    "Your notes are saved on this device. When the connection is back, press “Try now”.",
    "Нотатки збережено на цьому пристрої. Коли з'явиться зв'язок, натисни «Спробувати зараз»."
  ],
  decisionsWaiting: [
    "{count} {count|note waits|notes wait} for your decision",
    "Чекає на твоє рішення: {count} {count|нотатка|нотатки|нотаток}"
  ],
  decisionsWaitingWhy: [
    "{count|It was|They were} changed on two devices. Nothing is lost.",
    "{count|Її|Їх|Їх} змінено на двох пристроях. Нічого не втрачено."
  ],
  filesNotSynced: [
    "{failures} {failures|file was|files were} not synced",
    "Не синхронізовано {failures} {failures|файл|файли|файлів}"
  ],
  notSyncedYetTitle: [
    "Not everything is synced yet",
    "Синхронізовано ще не все"
  ],
  lastGoodSync: [
    "Last successful sync: {time}",
    "Остання вдала синхронізація: {time}"
  ],
  tryNow: [
    "Try now",
    "Спробувати зараз"
  ],
  resolve: [
    "Resolve",
    "Вирішити"
  ],
  syncedExcept: [
    "Synced, except {count} {count|file|files}",
    "Синхронізовано, крім {count} {count|файлу|файлів|файлів}"
  ],
  finishedExcept: [
    "{operation} — finished, except {count} {count|file|files}",
    "{operation}: завершено, крім {count} {count|файлу|файлів|файлів}"
  ],
  doneOf: [
    "{count} of {total} files done.",
    "Готово {count} з {total} файлів."
  ],
  restIsTriedNextTime: [
    "The plugin tries the rest again in the next sync.",
    "Решту плагін спробує ще раз під час наступної синхронізації."
  ],
  firstShown: [
    "The first {count} are shown.",
    "Показано перші {count}."
  ],
  showMore: [
    "Show more ({count} left)",
    "Показати ще (лишилося {count})"
  ],
  nothingFound: [
    "Nothing found.",
    "Нічого не знайдено."
  ],
  signInNotFinished: [
    "The sign-in is not finished.",
    "Вхід не завершено."
  ],
  signInHasNoConnection: [
    "There is no connection to Google. Check the internet.",
    "Немає зв'язку з Google. Перевір інтернет."
  ],
  thisCodeNoLongerWorks: [
    "This code no longer works.",
    "Цей код більше не діє."
  ],
  getANewCode: [
    "Get a new code",
    "Отримати новий код"
  ],
  tryAgain: [
    "Try again",
    "Спробувати ще раз"
  ],
  deleteFilesQuestion: [
    "Delete {count} {count|file|files}?",
    "Видалити {count} {count|файл|файли|файлів}?"
  ],
  allDevices: [
    "All devices",
    "Усі пристрої"
  ],
  keepBothWhy: [
    "Nothing is lost: a second note appears next to this one.",
    "Нічого не втрачається: поруч з'явиться друга нотатка."
  ],
  theirsGoesToBackup: [
    "The version from “{deviceName}” goes to a backup.",
    "Версія з «{deviceName}» потрапить у резервну копію."
  ],
  theirsIsLost: [
    "The version from “{deviceName}” is lost: backups are off.",
    "Версія з «{deviceName}» зникне: резервні копії вимкнено."
  ],
  mineGoesToBackup: [
    "The version from here goes to a backup.",
    "Версія звідси потрапить у резервну копію."
  ],
  mineIsLost: [
    "The version from here is lost: backups are off.",
    "Версія звідси зникне: резервні копії вимкнено."
  ],
  onlyHere: [
    "Only here",
    "Лише тут"
  ],
  onlyThere: [
    "Only in “{deviceName}”",
    "Лише в «{deviceName}»"
  ],
  nothingExtraHere: [
    "No extra lines",
    "Зайвих рядків немає"
  ],
  moreLines: [
    "and {count} more {count|line|lines}",
    "і ще {count} {count|рядок|рядки|рядків}"
  ],
  keepMyVersionWhy: [
    "The file comes back on your other devices too.",
    "Файл повернеться й на інші пристрої."
  ],
  goesToTrashAndBackup: [
    "The file goes to the trash and is backed up first.",
    "Файл потрапить у кошик, а перед тим — у резервну копію."
  ],
  goesToTrash: [
    "The file goes to the trash.",
    "Файл потрапить у кошик."
  ],
  deletedTag: [
    "deleted",
    "видалено"
  ],
  changedTag: [
    "changed",
    "змінено"
  ],
  other: [
    "Other",
    "Інше"
  ],
  deleteBackupQuestion: [
    "Delete the backup?",
    "Видалити резервну копію?"
  ],
  deleteBackup: [
    "Delete backup",
    "Видалити копію"
  ],
  deleteBackupMessage: [
    "“{name}”, {date}, {files}. Notes can no longer be restored from it. The notes themselves do not change.",
    "«{name}», {date}, {files}. З неї більше не можна буде відновити нотатки. Самі нотатки не зміняться."
  ],
  thePluginWasTurnedOff: [
    "The plugin was turned off or updated during the sync. The next sync continues where it stopped.",
    "Плагін вимкнули або оновили під час синхронізації. Наступна синхронізація продовжить із того самого місця."
  ],
} satisfies Record<string, readonly [english: string, ukrainian: string]>;

export type StringKey = keyof typeof strings;

let ukrainian: boolean | undefined;

function isUkrainian(): boolean {
  // Obsidian restarts when its language is changed, so asking once is enough. getLanguage() exists since 1.8.7.
  return ukrainian ??= (typeof getLanguage === "function" ? getLanguage() : window.localStorage.getItem("language") ?? "").startsWith("uk");
}

export function t(key: StringKey, values: Record<string, string | number | undefined> = {}): string {
  const text = strings[key][isUkrainian() ? 1 : 0];
  return text.replace(/\{(\w+)(?:\|([^}]*))?\}/g, (_match, name: string, forms?: string) => {
    if (forms === undefined) return String(values[name] ?? "");
    const words = forms.split("|");
    return words[Math.min(pluralForm(Number(values[name])), words.length - 1)];
  });
}

function pluralForm(count: number): number {
  if (!isUkrainian()) return count === 1 ? 0 : 1;
  const ten = count % 10;
  const hundred = count % 100;
  if (ten === 1 && hundred !== 11) return 0;
  return ten >= 2 && ten <= 4 && (hundred < 12 || hundred > 14) ? 1 : 2;
}
