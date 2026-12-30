import { App, Modal, Setting, setIcon } from "obsidian";
import { canUseBrowserFlow } from "./browserSignIn";
import { explainError } from "./errors";
import type DriveVaultSyncPlugin from "./main";
import { t } from "./strings";

/** Google's page for apps used only by their owner: it creates the project and the key in one go. */
export const GOOGLE_KEY_URL = "https://console.cloud.google.com/auth/overview/personal";
export const DRIVE_API_URL = "https://console.cloud.google.com/apis/library/drive.googleapis.com";

const CLIENT_ID = /^[\w-]+\.apps\.googleusercontent\.com$/;

type Screen = "start" | "computer-first" | "other-device" | "create-key" | "enter-key" | "enable-drive" | "sign-in";

/**
 * First-run setup, one action per screen: 1. Google key, 2. sign-in, 3. direction of the first sync.
 * The third step is the dialog the plugin shows after every new sign-in, so the wizard closes before it.
 */
export class SetupWizardModal extends Modal {
  private screen: Screen = "start";
  private back: Screen[] = [];

  constructor(app: App, private plugin: DriveVaultSyncPlugin) {
    super(app);
  }

  onOpen() {
    this.modalEl.addClass("dvs-modal", "dvs-wizard");
    this.render();
  }

  onClose() {
    this.contentEl.empty();
    this.plugin.onConnectionChange?.();
  }

  private go(screen: Screen) {
    this.back.push(this.screen);
    this.screen = screen;
    this.render();
  }

  private render() {
    this.contentEl.empty();
    switch (this.screen) {
      case "start": return this.renderStart();
      case "computer-first": return this.renderComputerFirst();
      case "other-device": return this.renderOtherDevice();
      case "create-key": return this.renderCreateKey();
      case "enter-key": return this.renderEnterKey();
      case "enable-drive": return this.renderEnableDrive();
      case "sign-in": return this.renderSignIn();
    }
  }

  private header(step: number, title: string, text: string) {
    this.contentEl.createDiv({ cls: "dvs-wizard-step", text: t("stepOf3", { step }) });
    this.titleEl.setText(title);
    this.contentEl.createEl("p", { cls: "dvs-intro", text });
  }

  private steps(texts: string[]) {
    const list = this.contentEl.createEl("ol", { cls: "dvs-steps" });
    for (const text of texts) list.createEl("li", { text });
  }

  /** "Back" on the left of the main button, on every screen but the first. */
  private footer(next?: { label: string; run: () => void }) {
    const footer = new Setting(this.contentEl);
    if (this.back.length > 0) {
      footer.addButton((button) => button.setButtonText(t("back")).onClick(() => {
        this.screen = this.back.pop() ?? "start";
        this.render();
      }));
    }
    if (next) footer.addButton((button) => button.setButtonText(next.label).setCta().onClick(next.run));
  }

  private renderStart() {
    this.header(1, t("setUpDriveVaultSync"), t("yourNotesWillBeStoredIn2"));
    const grid = this.contentEl.createDiv("dvs-choice-grid");
    const card = (icon: string, title: string, description: string, screen: Screen) => {
      const button = grid.createEl("button", { cls: "dvs-choice-card" });
      setIcon(button.createSpan("dvs-choice-icon"), icon);
      button.createDiv({ cls: "dvs-choice-title", text: title });
      button.createDiv({ cls: "dvs-choice-desc", text: description });
      button.addEventListener("click", () => this.go(screen));
    };
    card("sparkles", t("thisIsMyFirstDevice"), t("createYourFreeGoogleKeyAnd"), canUseBrowserFlow() ? "create-key" : "computer-first");
    card("smartphone", t("iAlreadyUseItOnAnother"), t("signInWithAQrCode"), "other-device");
  }

  private renderComputerFirst() {
    this.header(1, t("startOnAComputer"), t("theFirstSetupNeedsObsidianOn"));
    this.steps([
      t("onTheComputerInstallObsidianAnd"),
      t("comeBackHereAndChooseI")
    ]);
    this.footer();
  }

  private renderOtherDevice() {
    this.header(2, t("signInWithACode"), t("onTheDeviceThatAlreadySyncs"));
    this.steps([
      t("onAPhonePointTheCamera"),
      t("noCameraOrItOnlyShows")
    ]);
    const area = this.contentEl.createEl("textarea", { cls: "dvs-textarea", attr: { rows: "3", "aria-label": t("signInLink") } });
    area.placeholder = "obsidian://drive-vault-sync?payload=…";
    const status = this.contentEl.createEl("p", { cls: "dvs-error-text", attr: { role: "alert" } });
    this.footer({
      label: t("signIn"),
      run: () => {
        if (!area.value.trim()) {
          status.setText(t("pasteTheSignInLinkFirst"));
          return;
        }
        status.setText("");
        void this.plugin.handleAuthImport(area.value).catch((error) => status.setText(explainError(error)));
      }
    });
  }

  private renderCreateKey() {
    this.header(1, t("createYourGoogleKey"), t("googleLetsAppsIntoYourGoogle"));
    this.steps([
      t("pressOpenGoogleAndSignIn"),
      t("ifGoogleAsksForAnApplication"),
      t("tickTheBoxToAcceptThe"),
      t("leaveGooglesWindowWithTheClient")
    ]);
    new Setting(this.contentEl)
      .setName(t("googlePageForYourKey"))
      .addButton((button) => button.setButtonText(t("openGoogle")).onClick(() => window.open(GOOGLE_KEY_URL, "_blank")));
    this.footer({ label: t("next"), run: () => this.go("enter-key") });
  }

  private renderEnterKey() {
    const { settings } = this.plugin;
    this.header(1, t("pasteYourGoogleKey"), t("copyBothValuesFromGooglesWindow"));
    let id = settings.desktopClientId;
    let secret = settings.desktopClientSecret;
    new Setting(this.contentEl)
      .setName("Client ID")
      .setDesc(t("clientIdEnding"))
      .addText((text) => text.setPlaceholder("Client ID").setValue(id).onChange((value) => { id = value.trim(); }));
    new Setting(this.contentEl)
      .setName("Client secret")
      .setDesc(t("usuallyStartsWithGocspx"))
      .addText((text) => {
        text.inputEl.type = "password";
        text.setPlaceholder("Client secret").setValue(secret).onChange((value) => { secret = value.trim(); });
      });
    const status = this.contentEl.createEl("p", { cls: "dvs-error-text", attr: { role: "alert" } });
    this.footer({
      label: t("next"),
      run: () => {
        if (!CLIENT_ID.test(id)) {
          status.setText(t("thisIsNotAClientId"));
        } else if (!secret || CLIENT_ID.test(secret)) {
          status.setText(t("copyTheClientSecretFromThe"));
        } else {
          settings.desktopClientId = id;
          settings.desktopClientSecret = secret;
          void this.plugin.saveSettings().then(() => this.go("enable-drive"), (error) => status.setText(explainError(error)));
        }
      }
    });
  }

  private renderEnableDrive() {
    this.header(1, t("allowYourKeyToUseGoogle"), t("thisSwitchMayBeOffFor"));
    this.steps([
      t("pressOpenGoogleAndCheckThat"),
      t("pressEnableIfYouSeeManage"),
      t("comeBackHereAndPressNext")
    ]);
    new Setting(this.contentEl)
      .setName(t("googleDriveApiPage"))
      .addButton((button) => button.setButtonText(t("openGoogle")).onClick(() => window.open(DRIVE_API_URL, "_blank")));
    this.footer({ label: t("next"), run: () => this.go("sign-in") });
  }

  private renderSignIn() {
    this.header(2, t("signInWithGoogle"), t("yourBrowserOpensChooseTheSame"));
    const status = this.contentEl.createEl("p", { cls: "dvs-error-text", attr: { role: "alert" } });
    this.footer({
      label: t("signInWithGoogle"),
      run: () => {
        status.setText("");
        // After a sign-in that worked but could not reach Drive yet, only the check is repeated.
        const signIn = this.plugin.getStoredAuth()
          ? this.plugin.finishConnecting()
          : this.plugin.connectGoogleDrive(false);
        signIn.catch((error) => status.setText(explainError(error)));
      }
    });
  }
}
