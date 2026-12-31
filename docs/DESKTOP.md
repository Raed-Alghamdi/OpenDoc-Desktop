# OpenDoc Desktop

OpenDoc Desktop is a desktop app for [OpenDoc](https://github.com/RyanYahya/OpenDoc) on Linux and on macOS with Apple Silicon, built with Electron on top of the original OpenDoc project. It opens one workspace at a time in a window and carries its own runtime, so you install no Node or npm.

"OpenDoc Desktop" is the name the app shows. Files, folders, the process and the package are named `opendoc-desktop`, and the command for agents is `opendoc`.

This page is the user guide. The app's package lives in [`desktop/`](../desktop/README.md), and OpenDoc's npm packages do not include it. To build, test or release the app, or to see how it works inside, read the [developer page](../desktop/README.md).

| You want to | Go to |
|---|---|
| Install the app | [Install](#install) |
| Know what happens when it starts | [First run](#first-run) |
| Change a setting | [Settings](#settings) |
| Keep it up to date | [Updates](#updates) |
| Know which workspaces it opens | [Which workspaces open](#which-workspaces-open) |
| Let an agent use OpenDoc | [The `opendoc` command](#the-opendoc-command) and [AI apps](#ai-apps) |
| Start an agent from the app | [Send to Claude Code or Codex](#send-to-claude-code-or-codex) |
| Know when its work is back | [Notifications](#notifications) |
| Open a design pack | [Design packs](#design-packs) |
| Find words in a document | [Find in a document](#find-in-a-document) |
| Show a presentation | [Present a presentation](#present-a-presentation) |
| Find the menu items | [Menus](#menus) |
| See what it writes on your disk | [Files the app writes](#files-the-app-writes) |
| Know the risks it accepts | [Security and trust](#security-and-trust) |
| Remove it completely | [Uninstall](#uninstall) |

## Install

Releases are on the repository's releases page, `https://github.com/Raed-Alghamdi/OpenDoc-Desktop/releases`.

A release is named `desktop-v<version>-<build>` (for example `desktop-v0.6.1-2`). The version is OpenDoc's own. The build number is raised when the app is rebuilt without a new OpenDoc version.

### Choose a file

| System | File to download |
|---|---|
| Linux, any distribution (x86_64) | `opendoc-desktop-x86_64.AppImage` |
| Debian, Ubuntu (x86_64) | `opendoc-desktop_<version>-<build>_amd64.deb` |
| Fedora, openSUSE (x86_64) | `opendoc-desktop-<version>-<build>.x86_64.rpm` |
| Arch Linux (x86_64) | the AUR package `opendoc-desktop-bin` (see [Arch Linux](#arch-linux)), or `opendoc-desktop-<version>-<build>-x64.pacman` |
| macOS, Apple Silicon (M1 or newer; there is no Intel Mac build) | `opendoc-desktop-<version>-<build>-arm64.dmg` (or `.zip`) |

The deb, rpm, pacman and dmg files are in each release twice, the second time under a name without the version: `opendoc-desktop-amd64.deb`, `opendoc-desktop-x86_64.rpm`, `opendoc-desktop-x64.pacman` and `opendoc-desktop-arm64.dmg`. A link such as `https://github.com/Raed-Alghamdi/OpenDoc-Desktop/releases/latest/download/opendoc-desktop-amd64.deb` therefore always gives the latest release. The commands below work with either name.

Every release also holds `latest-linux.yml` and `latest-mac.yml`: the update information the app reads. You never need them.

### What each install gives you

| Install | Where the app lives | The `opendoc` command | How it updates |
|---|---|---|---|
| AppImage | The file you downloaded. Keep it in a folder you can write to. | `~/.local/bin/opendoc`, written at every launch | The new file replaces the AppImage when you quit. |
| deb, rpm | `/opt/opendoc-desktop/` | `/usr/bin/opendoc` | **Restart to Update**, then your password. |
| Arch, AUR package | `/opt/opendoc-desktop/` | `/usr/bin/opendoc` | Your system update (`yay -Syu`). The in-app updater is off. |
| Arch, pacman file installed by hand | `/opt/opendoc-desktop/` | `/usr/bin/opendoc` | **Restart to Update**, then your password. |
| macOS | The Applications folder | **Install Command-Line Tool...** in the app menu | **Restart to Update**. |

[Updates](#updates) has the details, and [The `opendoc` command](#the-opendoc-command) says how each command works.

### AppImage

The AppImage needs nothing installed first on a normal desktop. It uses the system's `fusermount3` or `fusermount`; if a minimal system has neither, install the package `fuse3`. The `opendoc` command also uses `setpriv` (part of util-linux, present on most systems).

1. Put the file where you can write to its folder, and keep it there. The name has no version in it, so an update replaces the file in place when you quit the app.
2. Make it executable and start it:

   ```sh
   chmod +x opendoc-desktop-x86_64.AppImage
   ./opendoc-desktop-x86_64.AppImage
   ```

3. The first start copies the runtime (about 185 MB) to `~/.local/share/opendoc-desktop/runtime/<version>-<build>/`, because an AppImage's own files exist only while it runs. Workspaces link to that copy. An update makes the new copy before it removes the old one, so for a moment both are there; if the disk has no room for it, the app says how much it needs and opens no workspace.

Good to know:

- If you move the file, the app points the `opendoc` command at the new place the next time it starts (until then the command says so).
- The app makes no menu entry for an AppImage. Use a tool such as Gear Lever or write your own `.desktop` file.
- On Ubuntu 24.04, which restricts unprivileged user namespaces, the AppImage's own launcher starts the app without Chromium's sandbox (`--no-sandbox`). The deb ships an AppArmor profile and runs sandboxed, so prefer the deb there.

### deb (Debian, Ubuntu)

```sh
sudo apt install ./opendoc-desktop_<version>-<build>_amd64.deb
```

The package installs:

- the app in `/opt/opendoc-desktop/`;
- a menu entry "OpenDoc Desktop" (Office);
- the `opendoc-desktop` link in `/usr/bin`;
- the `opendoc` command as `/usr/bin/opendoc`;
- where AppArmor is on (Ubuntu 24.04 and later), `/etc/apparmor.d/opendoc-desktop`, which lets the app's sandbox work.

It depends on `libgtk-3-0`, `libnotify4`, `libnss3`, `libxss1`, `libxtst6`, `xdg-utils`, `libatspi2.0-0`, `libuuid1`, `libsecret-1-0`, `openssl`, the sound and GBM libraries (`libasound2t64` or `libasound2`, `libgbm1`) and `pkexec`, which `apt` installs for you.

### rpm (Fedora, openSUSE)

```sh
sudo dnf install --nogpgcheck ./opendoc-desktop-<version>-<build>.x86_64.rpm           # Fedora
sudo zypper install --allow-unsigned-rpm ./opendoc-desktop-<version>-<build>.x86_64.rpm   # openSUSE
```

The flags are needed because the rpm has no signature your package manager knows. The release's `.sig` file is a different thing: the app's updater checks it before it installs, and you can check it with `openssl` (see [Check a download](#check-a-download)).

This is also how the app's own updater installs an rpm, after it has checked the release signature. The layout is the deb's: `/opt/opendoc-desktop/`, the menu entry, `/usr/bin/opendoc`.

### Arch Linux

The AUR package is `opendoc-desktop-bin`. It repackages a release's pacman file, so it carries its own Electron and OpenDoc and uses no shared `electron` package.

> The AUR package is not published yet; its first publication waits for the maintainer. Until then use the pacman file of a release.

**The AUR package**

```sh
yay -S opendoc-desktop-bin        # or paru, or: git clone the AUR repository and run makepkg -si
```

Its version is OpenDoc's and its `pkgrel` is the build number. It switches the app's own updater off (see [Updates](#updates)): pacman owns updates, so `yay -Syu` or your usual system update brings new builds. It conflicts with a hand-installed `opendoc-desktop` package.

**A release's pacman file, installed by hand** (for example before the AUR package exists)

1. Move the release's `.sig` for the file out of the folder (or delete it). `pacman -U` reads a `<file>.sig` beside a package as the package's PGP signature and refuses it with "invalid or corrupted package (PGP signature)". Keep the `.sig` in another folder if you want to check it with `openssl`.
2. Install the package:

   ```sh
   sudo pacman -U ./opendoc-desktop-<version>-<build>-x64.pacman
   ```

That install updates itself through the app (see [Updates](#updates)), unlike the AUR package.

### macOS

The app needs a Mac with Apple Silicon (M1 or newer).

1. Open the `.dmg` and drag opendoc-desktop to the Applications folder (or unzip the `.zip` and move the app there).
2. Open the app from Applications. The first launch is blocked: see below.

The menu bar calls the app OpenDoc Desktop. The file is `opendoc-desktop.app`, and that is the name Finder and macOS's messages about the app use. An update keeps the file's name and place.

Do not run it from the disk image or from the Downloads folder: macOS then runs it from a temporary read-only copy, which cannot update itself and cannot install the `opendoc` command.

#### Open it the first time

The app is signed ad hoc and is not notarized (there is no Apple developer account behind it), so macOS blocks the first launch. To open it anyway:

1. Open the app from Applications. macOS says it cannot verify the app. Close that message.
2. Open System Settings, then Privacy & Security, and scroll down to the Security section.
3. Next to "opendoc-desktop was blocked", click **Open Anyway**, confirm with your password or Touch ID, and click **Open**.

On macOS 14 and earlier, Control-click the app, choose **Open**, then **Open** again. Or, on any version, run this once in Terminal instead:

```sh
xattr -dr com.apple.quarantine /Applications/opendoc-desktop.app
```

You do this once; later launches do not ask again.

### Check a download

Every installer in a release (AppImage, deb, rpm, pacman, dmg and zip) has a signature file beside it, `<file>.sig`. It holds the 64 raw bytes of an Ed25519 signature over the whole file, made with the release key.

The public key is `desktop/resources/updater/release-key.pem` in this repository. The deb, rpm and Arch packages install a copy as `/opt/opendoc-desktop/resources/updater/release-key.pem`.

To check a download by hand (OpenSSL 3):

```sh
openssl pkeyutl -verify -pubin -inkey release-key.pem -rawin -in <file> -sigfile <file>.sig
```

It prints "Signature Verified Successfully". A Mac comes with another `openssl` (LibreSSL): without OpenSSL 3, compare the SHA-512 below. The app's own updater does this check for deb, rpm and Arch updates (see [Updates](#updates)).

Each release's `latest-*.yml` also lists the SHA-512 of every file. To compare, print the same base64 form:

```sh
openssl dgst -sha512 -binary <file> | base64 -w0
```

The packages carry no signature of their own that your package manager knows (no GPG key, no distribution signature), so some systems ask for a flag when you install them by hand (shown above for each system). Before you install a pacman file by hand, move its `.sig` out of the folder (see [Arch Linux](#arch-linux)).

## First run

1. Start OpenDoc Desktop: the menu entry, `opendoc-desktop` in a terminal for a package install, or the AppImage file. An AppImage copies its runtime on its first start and after each update, which takes a few seconds: the window is there meanwhile, and says so when it opens your last workspace.
2. The first time, the window is "Welcome to OpenDoc Desktop". It shows the folder your documents will be kept in, `My OpenDoc` in your Documents folder (under the name your system gives that folder), or `My OpenDoc 2` and so on when that one is taken. Such a folder is a workspace: it holds your documents, themes and templates, and the app opens one at a time.
   - **Create workspace** creates it there with OpenDoc's own `init` command. It needs no network and no npm: the new folder's `node_modules` is a link to the app's runtime, and its marker file `.opendoc/workspace.json` says `"managed": true`. The window says what is happening; **Cancel** (or Esc, or closing the window) stops it and leaves nothing behind. Until then **Close Workspace** does nothing and a backup cannot be restored.
   - **Change...** picks another place. An empty folder is used as it is; in a folder with files in it, a new `My OpenDoc` folder is made.
   - **Open existing workspace...** opens a folder that already is one. When `My OpenDoc` in your Documents folder is a workspace (one synced from another device, or one OpenDoc's own command-line setup made in `~/Documents`), **Open it** does that without a folder dialog. [Which workspaces open](#which-workspaces-open) says what happens when its OpenDoc version differs from the app's.

   Once you have opened a workspace, the window is "Choose a workspace": your recent ones, **Open existing workspace...** and **Create new workspace...** (which asks for a new or empty folder).
3. The workspace opens in the window: the library of documents, the editor, comments, export. Nothing listens on a network port; the window talks to OpenDoc inside the app. After the first one, [the AI apps screen](#the-connect-your-ai-apps-screen) opens over it: an AI app writes the documents, so this is where you connect yours, or learn where to get one.
4. The folder you opened becomes the default workspace (`defaultWorkspace` in `config.json`), which the [AI apps' skill](#ai-apps) uses; [Settings](#settings) can keep it on one workspace instead. The next start opens the one you had open. File > Open Recent switches workspace, and File > Close Workspace goes back to "Choose a workspace".
5. While a workspace holds only the two "Welcome to OpenDoc" examples, a card above the library leads to the first document: **Describe a document...** opens the request for your AI app, and **Fill in a template** lists the layouts you can write in yourself. The card gives way to the waiting card once you have sent or copied a request, and goes for good once another document exists or you close it. **Help > Getting Started** brings it back, also while a request is waiting.

If you open a folder synced from another device (it has a `package.json` pinning OpenDoc but no `.opendoc/workspace.json` yet), the app asks "Use this workspace on this device?" and adopts it when you say yes. A real `node_modules` folder in it is never deleted without asking.

### While a workspace is open

- The sidebar shows the workspace's folder name under the OpenDoc logo, so two libraries that look alike are told apart.
- The app writes `.opendoc/desktop.json` in the workspace, so the `opendoc` command knows the app has it, and removes it when you quit or close the workspace.
- A workspace in a folder or on a disk that cannot be written is not opened, and the app says so. Copy it to a folder you can write in and open the copy.
- A workspace is open in only one place at a time. If a browser-edition `opendoc start` is running on the same folder, the app refuses and offers to run `opendoc stop`.
- **File > Show Workspace Folder** shows its folder in your file manager. **Help > Show Log** shows the service's log, the first place to look when something goes wrong.
- **File > Close Workspace** (Ctrl+Shift+W, Cmd+Shift+W on macOS) closes the workspace and keeps the app open on "Choose a workspace", with the closed one selected, so Enter opens it again. The next start shows that screen too. Agents keep using the same default workspace.
- Closing the window quits the app. The next start opens the workspace again.
- Closing the workspace, closing the window or quitting while the page holds an unsaved text draft asks Leave or Stay. Stay keeps the window, the service and the draft.
- When the workspace folder is renamed, moved or deleted, or its drive is taken out, the app closes the workspace within a few seconds and says so on "Choose a workspace". Nothing is made at the old path. The workspace opens again by itself when the folder is back (**Try again** looks at once); if you moved it, **Open existing workspace...** opens it where it is now. Unsaved text edits, comments you had not sent and the brief of a new document are kept, as after a power cut.
- A window whose page no longer answers (it hangs, or it has stopped) closes after about five seconds without the question, so closing and quitting always work. Unsaved text edits, comments you had not sent and the brief are not removed: they are back when the workspace is next opened.
- If the page of a workspace stops by itself, the app loads it again, with your unsaved text edits, unsent comments and the brief. When it stops a second time within a minute, the screen **OpenDoc stopped** says so, and **Try again** loads it once more.
- A comment that you typed and closed without sending is back when the workspace is next opened, also after **Leave**, and so is what you typed under **Brief** in New Document or New Presentation. Nothing is asked about them.
- New wording that you typed in **Edit comment** and did not save is kept in the same way, also when you leave the **Comments** tab: open the tab again, or choose **Edit comment** again. **Cancel** gives it up. If an agent changed that comment meanwhile, the form shows what it says now; if the comment was deleted, your text is shown to copy or discard.
- A text correction that the page could not take in (it says "Your text is kept here") is back in its editor when you next open that document. Nothing is asked about it alone; **Leave**, when it is asked about other text edits, removes it with them. If its place in the document is gone, the editor shows the text to copy; **Discard this text** gives up that text alone, and your other edits stay in the draft. Other forms that you close keep nothing.
- A log out, a crash or a power cut ends the window with no question. A copy of the unsaved text edits, of such a correction, of comments you had not sent, of new wordings you had not saved and of the brief is kept in the data folder, and they are back when the workspace is next opened. A save, a discard or Leave removes the text edits from the copy; sending, saving, copying or emptying removes the others. Text you were still typing into a field at that instant can be missing. Wherever this guide says that comments you had not sent are back, so are a correction and a new wording of this kind.

## Settings

**Settings…** (Ctrl+, on Linux, ⌘, on macOS) opens one window with the app's settings. It is at the end of the Edit menu on Linux, in the app menu on macOS, and in the reader's **Skills, shortcuts and appearance** menu. It works with or without an open workspace. There is no Save button: a change applies at once, a change made elsewhere (a menu, a dialog, the workspace window) shows there at once, and a change that cannot be saved is undone, with the reason under its row.

| Section | Setting | What it does |
|---|---|---|
| Appearance | Light or dark | **System**, **Light** or **Dark**, for every window of the app (see [App appearance](APPEARANCE.md#one-choice-in-the-desktop-app)). |
| Workspaces | Workspace agents use | The workspace an agent uses when you name none. **Opened last** (the start setting) follows the workspace you opened last. **Always one** keeps one workspace, chosen from the recent ones or with **Choose folder…**, whatever you open. A folder that is gone, or is no longer a workspace, is shown as such; agents then ask you which one to use. |
| Workspaces | Upgrade without asking | Upgrades older workspaces as they open, after a backup, without the question (see [Which workspaces open](#which-workspaces-open)). |
| Workspaces | Backups | How many there are and how much space they take; **Show backups** opens the list (see [Backups](#backups)). |
| Agents | AI apps | Which apps OpenDoc is connected to; **Manage…** opens [the AI apps screen](#ai-apps). Disconnect them there before you uninstall OpenDoc Desktop. |
| Agents | The `opendoc` command | What your shell runs as `opendoc`: this app's, another one that comes first (with its place and what to do), or none. It is looked up when the window opens and by **Check again**. On macOS and for an AppImage, **Install** or **Repair** writes the command (see [The `opendoc` command](#the-opendoc-command)). |
| Notifications | Show notifications | See [Notifications](#notifications). |
| Updates | Check automatically, Check now | The same switch and check as the menu's. The result of **Check now** shows in the window, with the version, the build and the time of the last check, and **Restart to update** when a downloaded update waits. An install that the app does not update says how it is updated instead. |

## Updates

The app checks for a new build only while it is open: once at launch, then once a day. Nothing runs while it is closed. The check carries nothing about you, your documents or your installation.

What such a check has to ask (**Restart to Update**, or a new version to download) waits while a presentation fills the screen, and Enter answers it with **Later** or **Not Now**. When you choose **Check for Updates...** or **Restart to Update** yourself, the answer comes at once.

A comment or a brief that you closed without sending is there again after the update. With unsaved text edits, **Restart to Update** asks you **Leave** or **Stay**. For a deb, rpm or pacman file it asks before anything is installed: after **Stay** nothing is installed, and the update stays on offer. On macOS the app replaces itself once it has quit, and then starts again. After **Stay** it waits for that for one minute. Then nothing is installed, and a later check offers the update again.

The address it asks is this repository's releases, unless `config.json` has an `updateFeed` (https only). A release is an update when its version is higher, or when it is the same version with a higher build number.

What the app does next depends on how it was installed:

| Install | What you do | What happens |
|---|---|---|
| AUR package | Nothing in the app. Update the system as usual (`yay -Syu`). | The package carries an empty file `resources/update-disabled`, so the in-app updater does not exist and the app makes no update requests. |
| AppImage | Nothing. | The new file is downloaded in the background (only the changed blocks, when the server allows it) and replaces the AppImage when you quit. The next start is the new build, with no password. The `opendoc` command keeps working. If the app is killed while it replaces itself, the old AppImage stays, and the next check removes the unfinished copy beside it. |
| deb, rpm, or a pacman file installed by hand | Click **Restart to Update** (a dialog, and a menu item that stays until used), then type your system password. | The package is downloaded in the background, together with the release's signature for it (`<package>.sig`). **Restart to Update** closes the workspace, because the installer replaces the app's own files, and a small window, **Installing the update**, waits for it. As root, the installer checks the package against its SHA-512 and its signature against the release key, and installs it only if both hold. Then the app restarts and opens the workspace again. |
| macOS | Click **Restart to Update**. | The app downloads the new build, checks it, replaces itself and restarts. |

### Things to know for each install

- **AppImage:** its folder must be writable and have room for another copy. If not, nothing is downloaded and you are told once.
- **deb, rpm, pacman file:**
  - Installing a system package needs administrator rights, so the password prompt (polkit `pkexec`) cannot be avoided.
  - A release without a signature for the file is not installed. The app says so, and asks for no password. You can download the file from the release page and install it by hand.
  - When you cancel the prompt, or the installation fails, the workspace opens again as it was: the same document, with the text edits you had not saved, also after **Leave**, and a comment or a brief you had not sent. The update stays on offer.
  - **Cancel** in the small window does the same as cancelling the prompt, and so does closing it. Once you have given your password the installer cannot be stopped: the app waits for it, also when you quit.
  - While another program is installing software, some systems wait until it is done. After a minute the small window says that this may be the reason.
  - While a backup is restored, an export runs, a question of the app waits for your answer, or a comment or a form with your text is still open, the app says so and installs nothing. Choose **Restart to Update** again when that is done.
- **macOS:** the app updates itself only when it runs from a writable folder such as Applications and not from a temporary copy. Otherwise a notice offers a button to the release page, and you download the app, drag it to Applications and use Open Anyway again.

### Rules for every install

- A download is accepted only from the configured address, over HTTPS, and only when it matches the SHA-512 in that release's update information. The checksum proves the file is the one the release names; it does not prove who published it.
- A deb, rpm or pacman update is also installed only when its signature verifies. The release publishes `<file>.sig` (an Ed25519 signature made with the release key, whose public half ships with the app), and the root-owned helper checks it before any package tool runs. A feed, a cache folder or a release asset that was changed therefore cannot get a package of its own installed as root.
- AppImage and macOS updates are checked against the SHA-512 only. They install without administrator rights, so they gain no privilege, and the macOS app checks the bundle's own signature and identifier as before.
- A release offers an update to an install type only when its update information lists a file for that type.
- After an update, the first start says once "OpenDoc Desktop was updated to <version>, build <build>", with a link to the release.

The details (install type detection, redirects, failures) are in [How the updater works](../desktop/README.md#how-the-updater-works).

### Turn automatic checks off

1. Turn off **Check automatically** in [Settings](#settings), or clear **Check for Updates Automatically** in the Help menu (the app menu on macOS).
2. Or set `"checkForUpdates": false` in `config.json`.

**Check for Updates...** then still runs one check when you click it.

## Which workspaces open

A workspace's OpenDoc version is the `opendoc` pin in its `package.json` (`npm:@ryanyahya/opendoc@x.y.z`). The app's version is OpenDoc's. When you open a workspace:

| The workspace is | What happens |
|---|---|
| On the same minor version, same or older patch (the app is 0.6.2, the workspace 0.6.1) | It opens normally, and the pin moves up to the app's version. You see nothing. **The pin only ever moves up.** |
| On the same minor, a newer patch than the app (the workspace 0.6.2, the app 0.6.1) | It opens read-only with "Update the app to edit it." The app never lowers a pin: two devices on different patches would otherwise rewrite a synced file back and forth. |
| On an older minor (0.5 against 0.6) | One dialog: **Upgrade** (a backup first), **Open read-only**, or Cancel. A box, "Upgrade my workspaces without asking from now on (you can change this in Settings)", removes the dialog for later releases; [Settings](#settings) turns the question on again. Choosing a workspace that is open read-only again (File > Open Recent) asks again, also one restored from a backup. |
| On a newer minor than the app (another device's app upgraded it) | It opens read-only with "This workspace was upgraded by OpenDoc x.y. Update the app to edit it." |

### Read-only

Read-only means a banner at the top, and no edits: documents, themes, templates, assets, comments, history and the pin cannot be changed. You can still read, search, present, preview and export. The buttons and menu items that would start something new, or send your agent to work here, are not offered. An agent you start yourself is told no by the `opendoc` command, but nothing stops it from editing a file.

The `opendoc` command applies the same table: where the app would upgrade, it says "open this workspace in OpenDoc Desktop to upgrade it" and never tells you to run `npm install`.

### An upgrade

An upgrade does this, in order:

1. It copies the workspace to a backup.
2. It runs the upgrade steps, if the release has any.
3. It moves the pin.
4. It runs `check` and `review` on every document.

If all pass, the workspace opens and a message says where the backup is. If a document fails, you see which, and can choose:

- **Copy prompt for your agent**, to fix it under the new version;
- **Restore backup**: the workspace goes back to how it was and opens read-only, as in [Restoring a backup](#restoring-a-backup).

### Backups

Backups are in the data folder:

- Linux: `~/.local/share/opendoc-desktop/backups/<workspace>-<date and time>/`
- macOS: `~/Library/Application Support/opendoc-desktop/backups/`

A backup holds everything except `node_modules`, `.opendoc`, `output` and the metadata of version control and file sync. A link is kept as a link: what it points to outside the workspace is not in the backup. The app never deletes a backup by itself.

**File > Workspace Backups…** lists them by workspace, newest first, with the date, the OpenDoc version and the size. Each has **Restore…**, **Show files** and **Delete** (to the trash, after a question). A backup that is damaged, incomplete or in a newer format than the app knows says so and has no Restore.

### Restoring a backup

**Restore…** asks once, and names what happens to your files: which documents change, which leave the workspace and which come back. If nothing differs, it says so and does nothing. Then:

1. The workspace closes, if it is open here. With unsaved text edits you are asked first; **Stay** stops the restore.
2. The app checks that nothing else is working on the folder. If OpenDoc is running for it in a browser, you can stop it from the same message.
3. A copy of every file that is about to change or leave is made. It is a backup in the list, and restoring it undoes the restore, including taking away what the restore added.
4. The files are put back and the workspace opens again. A message says where the copy is, with **Show**.

A restore is all or nothing. If a file cannot be written, the disk is full or the app is stopped part way, the files go back to how they were; the next start says which happened. A file that you or an agent changed after the app stopped is kept first, as a backup of its own in the same list, so undoing does not lose it. The app undoes it only with the safety copy it made of that very folder on this device. A folder that brings the record of an interrupted restore with it, from another computer or after being renamed or moved, is not changed: you are asked whether to open it as it is. After a rename or a move on the same computer, choose **Cancel**, put the folder back and open it: the restore is then undone.

What a restore does not touch: `node_modules`, `output` (your exports), version control and sync data, and `.opendoc`, so the documents in the workspace's trash stay there. Only the lists of exports follow: a document that comes back shows its own again.

- **An older OpenDoc.** A backup from before an upgrade puts the workspace back on the older version. It opens read-only, and it is never upgraded by itself, also with "upgrade without asking" on: the next time you open it, you are asked.
- **The folder is gone.** Restore can create it again at the same place, or in another new or empty folder that you choose.
- **The folder holds something else** (another workspace, or other files), or the workspace is on a newer OpenDoc than the app: nothing is written, and the list says why.
- **A copy made before a restore** holds only the files that restore changed. It is put back over the rest, and it cannot create a missing folder.

### Mixed devices

A copy of the workspace on plain npm OpenDoc 0.6.1 keeps working beside the app as long as the pin has not moved up. Once the app has moved it, an npm device fails loudly at its next `npm ci`, which is the signal to install the app there too.

## The `opendoc` command

Agents run `opendoc`, not `npx opendoc`, so the app puts a command on your machine. Each one runs the CLI inside the app's runtime with the app's own executable as Node (`ELECTRON_RUN_AS_NODE=1`), so no system Node or npm is needed, and it works with the app open or closed.

| Install | The command | Where it comes from |
|---|---|---|
| deb, rpm, pacman | `/usr/bin/opendoc` | The package installs it. |
| AppImage | `~/.local/bin/opendoc` | The app writes it at every launch. |
| macOS | `/usr/local/bin/opendoc` or `~/.local/bin/opendoc` | **Install Command-Line Tool...** in the app menu writes it. |

### Linux packages (deb, rpm, pacman)

`resources/cli/opendoc` is installed as `/usr/bin/opendoc`. It finds the app in `$OPENDOC_DESKTOP_HOME` (tests), beside itself (`resources/cli/../..`, which also covers a symlink to it), or in `/opt/opendoc-desktop`. Then it replaces itself with the CLI (`exec`), so arguments, standard input, signals and exit codes pass through.

### AppImage

An AppImage's files exist only while it runs, so the app writes `~/.local/bin/opendoc` at every launch from `resources/cli/opendoc-appimage.sh`, with the AppImage's path filled in. The file is written atomically (a temp file in the same folder, then a rename), only if it is absent or already ours (the words "opendoc-desktop agent command" mark it). A command that is not ours is never replaced, and the user is told once.

Each call of the command:

1. mounts the AppImage with its own `--appimage-mount` under `setpriv --pdeathsig TERM` (running `AppRun` fails on Ubuntu 24.04);
2. makes the runtime copy under `~/.local/share/opendoc-desktop/runtime/<version>-<build>/` when it is missing or from another build;
3. runs the CLI.

A moved or deleted AppImage gets a message saying to open the app once.

The app checks that `~/.local/bin` is on the PATH the app has, a login shell has or an interactive shell has. When it is on none of them, the app tells the user once, with the line to add.

### macOS

The app menu offers "Install Command-Line Tool". It writes a small launcher into `/usr/local/bin` when that is writable without administrator rights, otherwise `~/.local/bin`.

It refuses to replace an `opendoc` that is not ours, refuses when the app runs translocated, and explains a PATH problem in the same dialog. At launch an installed command is pointed at the app's current place.

### When another `opendoc` comes first

Agents run whichever `opendoc` comes first on your PATH. At each start the app asks your shell for its PATH (as a login shell and as an interactive one) and looks at the first `opendoc` there, without running it. If it is not this app's command, the app says so once for that file: where it is, what it is when that can be told (an npm package, another OpenDoc Desktop launcher and the file it points to, a file made by the version manager mise), and to remove or rename it. The app never changes or deletes it. A shell alias or function named `opendoc` is not seen.

### Check it

1. `opendoc --version` prints the version and `opendoc --help` lists the commands.
2. `opendoc --workspace <folder> status --json` says whether a workspace is in use. It prints `{"running":false,"mode":null}` when nothing has it open, and `"mode":"desktop"` while the app does.

If it does not behave as you expect:

- If `which -a opendoc` lists another `opendoc` first (one from `npm install -g`, for example), that one runs instead. The app [says so](#when-another-opendoc-comes-first) when it starts.
- A package's `/usr/bin/opendoc` goes with the package. The file an AppImage or a Mac wrote stays until you delete it (see [Uninstall](#uninstall)).
- If `/opt/opendoc-desktop` is gone, the package's command exits with 127 and says to reinstall the package.

## AI apps

Coding agents (Claude Code, Codex and others) drive OpenDoc through the `opendoc` command. The window calls such a program your AI app, and in shorter places your agent; they are the same thing, and there is only one to set up. To let an agent find your workspace from any folder, each app gets one small "router skill". It does this, in order:

1. It reads `defaultWorkspace` from the app's `config.json`: `${XDG_CONFIG_HOME:-$HOME/.config}/opendoc-desktop/config.json` on Linux, `~/Library/Application Support/opendoc-desktop/config.json` on macOS.
2. It asks you when there is none.
3. It runs `opendoc --workspace <that folder>`.
4. It follows that workspace's own `AGENTS.md` and skills.

The skill copies nothing from the workspace. The files are in [`desktop/integrations/`](../desktop/integrations/README.md): a Claude Code plugin and a Codex plugin (marketplace `opendoc`, plugin `opendoc`), and a plain copy of the skill for apps without plugins.

You can connect an app with the screen in the app (the easy way) or with commands (by hand).

### The "Connect your AI apps" screen

The screen looks for the apps on your computer, installs OpenDoc's files into the ones you choose, and shows exactly what it did.

#### When it appears

- Once, after the first workspace opens. When the app has just created that workspace, the screen says "Step 2 of 3". The app records that it has been shown as `aiAppsOffered` in `config.json`, whatever you chose, so closing it or pressing **Skip** counts too.
- At any time from **Connect AI Apps…**: in the app menu on macOS, in the Help menu elsewhere.

#### What the list shows

The list opens at once, because nothing on it runs an app's own commands. It has one row each for Claude Code, Codex, Antigravity, Cursor and Copilot CLI, installed ones first, then "Other app". An installed app that is not connected has a **Connect** button in its row, which connects the settings folder its command uses; the other folders are on the app's page.

When none of them is on the computer, the screen says instead what an AI app is, where to get Claude Code or Codex, and that a template can be filled in without one. **Show all AI apps** gives the list.

A row says whether the app is installed. From this app's own record, it also says whether OpenDoc is connected in it:

- "Connected", or for Claude Code "Connected in 1 of 2 folders";
- "Needs attention": a connect that did not finish, or an app that is gone;
- "Update available".

The app is looked up on your search path and never run to find out. The list reads your login shell once and reuses what it learned for a minute; **Check again** reads it afresh.

#### An app's page

Each row opens a page for that app. A **Back** button returns to the list.

- It says where the app is installed (and with what, for example mise). An app that is not installed says where to get it and offers **Check again**.
- The read-only check "is OpenDoc connected?" runs here, for this app only, under a "Checking..." line while the page stays usable. It runs again for this app only after each Connect, Disconnect, Update or Forget.
- Folders you can connect have a tick box, and nothing is ticked at the start (an app with one folder has it ticked, since you came here to connect it).
- Nothing is changed until you press **Connect**, and every result is shown.
- After a connect, a **Try it** box offers a prompt to paste (with a Copy button): start a new session of that app in any folder and paste it.

#### Other app

For an agent the screen does not know, this page shows two things, each with a Copy button:

- the folder of the plain skill the app ships (`desktop/integrations/skills/opendoc` in a checkout, `<resources>/integrations/skills/opendoc` in an installed app);
- the `opendoc` command, if it is on your search path.

Point your agent at that skill, or copy the folder to where it reads skills; the agent must be able to run `opendoc`. Chat apps that cannot run programs on your computer, such as ChatGPT or the chat in the Claude app, cannot use OpenDoc.

#### What Connect does

For each ticked app, through the app's own commands:

- Claude Code and Codex: registers a marketplace called `opendoc` from a copy of the files kept in the app's data folder, and installs the plugin `opendoc@opendoc`.
- Antigravity: `agy plugin install` of the same plugin.
- Cursor and Copilot CLI: copies the one skill file into the one folder each reads. It never runs either program.

It then asks the app whether OpenDoc is really there, and undoes everything it added if not.

#### The result

Each app gets a line: connected, blocked, or did not work. For a result that is not connected, the screen shows the app's own words from the step that failed (an organisation's policy can block plugins; the message is the vendor's, unchanged). Under **Details** it lists every step with the exact command that ran and its output.

#### Disconnect and Forget

**Disconnect** is the undo, in the row of each connected app. It uses the same commands and the record of what was added, and it leaves alone anything it did not add:

- A file you changed is kept and reported.
- An OpenDoc that was already installed some other way is shown as "Already set up elsewhere" and never touched.

A connect that was cut short shows as "Needs attention", and Disconnect cleans it up.

**Forget** appears for an app that has been uninstalled since. It drops the app's record without running anything.

#### Which settings folder

Codex may keep its settings somewhere other than the default (`CODEX_HOME`). The app asks your login shell first, then uses its own environment, then the default folder, and uses the same folder when it disconnects.

Claude Code can be connected in more than one folder, each with its own record, Connect and Disconnect:

- `~/.claude` (the one the `claude` command in a terminal uses, unless `CLAUDE_CONFIG_DIR` is set);
- every `~/.claude-<name>` folder that holds Claude Code settings (a `settings.json`, `projects`, `plugins`, `.credentials.json`, `CLAUDE.md` or similar; an empty folder or a plain file is not one; the Claude desktop app keeps a profile in a folder like this);
- the folder `CLAUDE_CONFIG_DIR` names when it is none of those.

The commands for a folder run with `CLAUDE_CONFIG_DIR` set to it (and without it for `~/.claude`). A record made before this existed still works as the `~/.claude` one. The page sends the app an id for a folder, never a path, and the app accepts only the folders it found or has a record of.

#### What the app keeps

`integrations.json` and the folder `integrations/` in the app's data folder (`~/.local/share/opendoc-desktop` on Linux, `~/Library/Application Support/opendoc-desktop` on macOS). They go away with the last Disconnect.

#### Staying current

At launch the app checks whether its own integration files changed (an app update brings new ones) and brings what is connected up to date:

- Claude Code reads the files in place, in every folder it is connected in, so only the records move on.
- Codex and Antigravity are installed again.
- Cursor and Copilot CLI get the file again. Other files in that folder stay; when one is in the way of a new file, the folder is left as it was and the app says so.

It says nothing when it works or when nothing is connected. If it fails for an app that is still connected, a message says so and offers the screen. A row that still has older files shows "Update available", and its page has an **Update** button.

### By hand

The screen runs the commands below, so you can do the same yourself (for a script, or for an app the screen cannot see). Before you start, check that `opendoc --version` works in a terminal (see [The `opendoc` command](#the-opendoc-command)) and that you have opened a workspace in the app once, so there is a default.

#### Step 1: put a stable copy where the apps can keep reading it

Claude Code reads a plugin from the folder you register, in place, so that folder must not be inside an app bundle or an AppImage mount, which move or vanish. The files come with the app:

- `/opt/opendoc-desktop/resources/integrations` for the deb, rpm and pacman packages;
- `/Applications/opendoc-desktop.app/Contents/Resources/integrations` on macOS;
- `desktop/integrations/` in a checkout of this repository.

An AppImage keeps them inside its image: use the screen, or a checkout.

```sh
mkdir -p ~/.local/share/opendoc-desktop/integrations
cp -r /opt/opendoc-desktop/resources/integrations/. ~/.local/share/opendoc-desktop/integrations/
```

On macOS the folder is `~/Library/Application Support/opendoc-desktop/integrations` instead. Below, `<copy>` stands for that folder.

#### Step 2: register it in each app you use

One app, one place; see the table in [`desktop/integrations/README.md`](../desktop/integrations/README.md#one-copy-per-app). Run these in a shell that has the same `CLAUDE_CONFIG_DIR` or `CODEX_HOME` as the app you use, if you set one:

```sh
# Claude Code
claude plugin marketplace add <copy>/claude
claude plugin install opendoc@opendoc
claude plugin list --json

# Codex
codex plugin marketplace add <copy>/codex
codex plugin add opendoc@opendoc
codex plugin list --marketplace opendoc

# Antigravity (CLI)
agy plugin install <copy>/codex/opendoc

# Cursor and Copilot CLI have no plugin command: copy the skill into the one folder each reads
mkdir -p ~/.cursor/skills/opendoc  && cp <copy>/skills/opendoc/SKILL.md ~/.cursor/skills/opendoc/
mkdir -p ~/.copilot/skills/opendoc && cp <copy>/skills/opendoc/SKILL.md ~/.copilot/skills/opendoc/
```

Never copy the skill into `~/.agents/skills`, `~/.claude/skills` or `~/.codex/skills`: several apps read those folders, so an app could load the skill twice.

#### Step 3: check it

This applies to the screen too. From a folder that is not the workspace, ask the agent: "Make a one-page PDF with OpenDoc: a short memo titled Test." It should:

- read the config;
- run commands that start with `opendoc` (never `npx`);
- read the workspace's `AGENTS.md`;
- say where the PDF is.

If there is no default workspace it should ask you for one and stop.

#### Refresh by hand after an app update

1. Run the `cp` line of step 1 again.
2. Run `codex plugin add opendoc@opendoc` and `agy plugin install <copy>/codex/opendoc` again.

Claude Code picks the new files up at its next start.

#### Undo by hand

For the apps you registered, in this order (the copy last). If you connected with the screen, press Disconnect instead.

```sh
claude plugin uninstall opendoc@opendoc
claude plugin marketplace remove opendoc
codex plugin remove opendoc@opendoc
codex plugin marketplace remove opendoc
agy plugin uninstall opendoc                    # Antigravity's copy of the plugin
rm -f ~/.cursor/skills/opendoc/SKILL.md ~/.copilot/skills/opendoc/SKILL.md
rmdir ~/.cursor/skills/opendoc ~/.copilot/skills/opendoc 2>/dev/null   # only when nothing of yours is in them
rm -rf ~/.local/share/opendoc-desktop/integrations ~/.local/share/opendoc-desktop/integrations.json
```

Claude Code's `marketplace remove` also uninstalls its plugins, so the second line alone would do for it.

## Send to Claude Code or Codex

**Create with your agent** and the **Comments** tab can start your agent for you. When the `claude` or `codex` command is on your PATH and a terminal is found, their main button is **Send to Claude Code** or **Send to Codex**. With both agents, the button names the one you used last and the small button beside it offers the other. **Copy prompt** stays beside them. A read-only workspace offers no Send, and the browser edition has none.

Sending opens the agent in your terminal, in the workspace folder, with the request already sent: it starts working at once. The app passes no permission or sandbox option, so the agent asks you what its own settings tell it to ask. The request is the prompt the dialog shows, which tells the agent to run `opendoc` where the workspace's guides say `npx opendoc`; you need no Node or npm. In the app every prompt for creating or for applying comments says so, also the one you copy with no agent installed.

- **Which program.** The first `claude` or `codex` on your login shell's PATH, run as it is. A mise shim is never run; the program mise installed is.
- **Which terminal (Linux).** `xdg-terminal-exec` when you have it, then `$TERMINAL`, then the first of ghostty, kitty, alacritty, foot, wezterm, ptyxis, gnome-terminal, kgx, konsole, xfce4-terminal and xterm.
- **macOS.** Terminal takes no arguments, so the app writes a short script and the prompt to a private temporary folder and opens the script in Terminal. The script deletes both before it starts the agent. This has been tested with a stand-in shell only, not on a Mac.
- **The `opendoc` command.** Before sending, the app checks that `opendoc` will be found. If it is not on your PATH, the app adds the folder of its own command for that one session; on a Mac without the command it offers **Install Command-Line Tool**. When neither works, it says so and you can copy the prompt.
- **OpenDoc not connected.** Sending works without [connecting the agent](#ai-apps), because the prompt names the workspace's guides. One line under the buttons offers **Connect AI apps…**.

## Notifications

While no OpenDoc window has the focus, the app can tell you that your agent's work is back. Click a notification to bring the window forward and open the document. On Linux the desktop may keep the window behind the others, also when you open a pack file with the app. GNOME under Wayland then shows its own message that the window is ready; click that one to switch to it.

| Notification | When |
| --- | --- |
| **Report is ready** | A document asked for from **Create with your agent** arrived and is marked **Final**, or rendered without errors and was not touched for two minutes (ten while it is marked **Draft**) |
| **4 comments resolved in Report** | Every comment you copied or sent together is resolved |
| **4 of 5 comments resolved in Report** | The agent resolved some of them and then left the document and its comments alone for ten minutes, as it does with a comment it cannot carry out |
| **Report needs attention** | A document asked for from **Create with your agent**, or changed while you were away, has an error and was not touched for ten minutes |
| **Report was updated** | A document's source changed while you were away, after two quiet minutes. Said once until you have been back; more than three at once are said as one |

A newer notification about a document replaces the older one. Nothing is said about what happens while you are looking at the window, and nothing while the app is closed. The browser edition has none. The waiting card in the library turns to **Ready** at the same moment, in both editions.

To turn them off, set `"notifications": false` in the app's `config.json`. A system without a notification service shows none; the app notes that once in its log.

## Design packs

A design pack is a `.opendoc.zip` file with themes and templates that one workspace exports and another imports (see [PACKS.md](PACKS.md)). The app opens one in the **Import** dialog, at the review step: the pack's name, what is in it, and what would change. Nothing is installed until you tick the trust box and press **Install**.

### Ways to open a pack

- **File > Import Design Pack…** asks for a file (filtered to `.opendoc.zip`; macOS can only filter on `.zip`). It is available while a workspace is open.
- **Drop** the file on the window. (Pictures dropped on a document or the Media tab are [added to a document](MEDIA.md#add-pictures-by-hand) instead.)
- **Open With**, choosing OpenDoc Desktop (for an AppImage, choosing the AppImage). Open With works with every install.
- **Double-click** it in the file manager. See below for Linux and macOS.

#### Double-click on Linux

This works from the deb, rpm and Arch packages. They register the pack file type with the system, so the file manager offers OpenDoc Desktop. The path reaches the app as a launch argument, or goes to the app that is already running (a second launch hands the file over and exits). The file manager may pass a path or a `file://` address (the `.desktop` file's `Exec` uses `%U`); the app accepts both.

The AppImage carries the same `.desktop` entry but cannot install the shared-mime type, so a double-click goes to the archive manager. Either let a desktop integrator for AppImages register it, or add the type yourself:

1. Copy `opendoc-desktop.xml` (in a checkout, `desktop/resources/mime/`) to `~/.local/share/mime/packages/`.
2. Run `update-mime-database ~/.local/share/mime`.

Otherwise use File > Import, drop the file on the window, or Open With (choosing the AppImage), which work with every install.

#### Double-click on macOS

The app declares a document type for `.opendoc.zip` and never claims plain `.zip` files, which stay with Archive Utility. macOS matches a file by its last extension only, so Finder may still open a `.opendoc.zip` with Archive Utility.

If it does, use one of the others until a check on a Mac says otherwise: right-click the file, **Open With**, opendoc-desktop (or **Other…**), or the two below.

### Limits and waiting

- The app reads a pack file itself and hands the page its name and bytes, at most 64 MiB. A larger file gets a message from the app and is not opened.
- A pack opened while no workspace is open waits until one is: the workspace picker says so, and the first workspace that opens receives it.
- The Import dialog reviews one pack at a time, so a pack opened while another is still waiting replaces it.

### Show in folder

After you export a document or a presentation, **Show in folder** in the Export menu and in **Previous exports** selects the file in your file manager. A file that was moved, removed or changed since is reported instead. After you export a pack, the result offers the same (in the app only; the browser edition shows the path with a copy button).

The app reveals a file only when it is a file inside the open workspace's `output/` folder once every link in its path is resolved. Anything else (a path with `..`, a link that leads out, another folder or another workspace) is refused and logged, and nothing opens.

## Printing

**Print…**, in a document's **Export** menu and under **File > Print…** (Ctrl+P, or Cmd+P on macOS), saves a PDF export and prints it. When nothing has changed since the newest PDF export, that file is printed and no new copy is made. Like Export, it waits until text edits are saved.

The app opens the PDF in its own window and brings up your system's print dialog over it; the window closes when you print or cancel. A document prints its pages as exported and a presentation one slide a page. If the dialog cannot open, the window stays and the Export menu asks you to use its print button.

**File > Export…** (Ctrl+E, or Cmd+E) opens the same Export menu.

## Find in a document

Press `Ctrl+F` (`Cmd+F` on a Mac), or choose **Edit > Find…**, while a document or presentation is open. A bar opens at the top right of the pages with the selected phrase, or your last search, in it.

- The whole document is searched, including pages you have not scrolled to. The bar counts the matches, highlights them on the pages and marks the current one more strongly.
- `Enter` or **Next match** (`Ctrl+G`) moves on; `Shift+Enter` or **Previous match** (`Ctrl+Shift+G`) goes back. The pages scroll only when the match is out of view.
- Capital letters, accents and the kind of dash or quote do not matter. In Arabic neither do the short vowels, the tatweel, the form of alef, yaa or taa marbuta, or the kind of digit.
- Where the exact letters cannot be placed on the page, as in some Arabic lines, the whole line is highlighted. Text that a style sets in capitals is found too, and its whole paragraph is highlighted.
- The search follows the document as it changes. It reads the document’s text, not the running headers, footers and page numbers, or words inside pictures and charts.
- `Escape` or **Close find** closes the bar.

The browser edition has the same bar and the same keys.

## Present a presentation

A presentation has a **Present** button in its toolbar. `F5` (also `Cmd+Shift+Enter` on a Mac) and **View > Present** do the same. The slide in view fills the screen on black.

| To | Press |
|---|---|
| Go on | Right, Down, Space, Enter, Page Down or a click |
| Go back | Left, Up, Backspace or Page Up |
| Jump to the first or last slide | Home or End |
| Black the screen, and bring the slide back | B or the full stop (a clicker's blank button) |
| Leave | Escape, or the close button that appears with the pointer |

- The pointer and the slide number leave the screen after two seconds without movement. The screen does not sleep while a presentation fills it.
- After the last slide comes a black screen; one more step leaves. The reader is then at the last slide shown.
- Right goes on in a right-to-left presentation too.
- The slides follow the presentation as your agent changes it. Comments, selections and markers are never shown, and neither are unsaved text edits: you are told before it starts.
- If the system does not give the whole screen, the presentation runs in the window.

The browser edition presents too, with the same button and keys.

## Menus

| Menu | Items |
|---|---|
| File | **New Document…** and **New Presentation…** (describe it for your agent, or choose a template); **Open Workspace…**, **New Workspace…** (a new or empty folder, made with the CLI's `init`), **Open Recent** and **Close Workspace**; **Import Design Pack…** (a `.opendoc.zip`); **Export…** and **Print…** for the open document (see [Printing](#printing)); **Show Workspace Folder**; **Workspace Backups…**; Quit. |
| Edit | Undo, copy, paste and the other standard items. In a document, **Find…**, **Find Next** and **Find Previous** (see [Find in a document](#find-in-a-document)). **Search All Documents…** goes to the library's search field, which also looks inside documents (see [Projects](PROJECTS.md#search)). |
| View | Documents, Presentations, Templates, Themes, Media & Assets, and **Trash**, which lists deleted documents and restores them (see [Projects](PROJECTS.md#in-the-app)); **Present** (see [Present a presentation](#present-a-presentation)); zoom and full screen. There is no reload, and there are no developer tools. |
| Window | Minimize and Close. |
| Help | **Getting Started** brings back the card for your first document. **Keyboard Shortcuts** (Ctrl+/, ⌘/ on macOS) lists the keys that work in the window; [**Report a Problem…**](#report-a-problem) and **Show Log**; a link to the original project. **About OpenDoc Desktop** shows the version, the build number and commit, and credits the original OpenDoc project with its link. |

An item with nothing to act on is gray: **Export…** without an open document, or **New Document…** without a workspace. The keys stand beside the items, and **Help > Keyboard Shortcuts** lists them all.

**Edit → Settings…**, the last item of that menu (in the app menu after About on macOS), opens [Settings](#settings).

Where the install updates itself, the Help menu (the app menu on macOS) also has:

- **Check for Updates…**;
- the checkbox **Check for Updates Automatically**;
- **Restart to Update**, while a downloaded update is waiting.

**Connect AI Apps…** (see [AI apps](#ai-apps)) stands under **Getting Started** in the Help menu, and **About OpenDoc Desktop** is last. On macOS it sits in the app menu after **Install Command-Line Tool…**.

A right click in a text field offers Cut, Copy, Paste and Select All, and on selected words, Copy.

## Report a problem

**Help > Report a Problem…**, and **Report this problem…** on the screen that shows when OpenDoc stopped, ask first, then open a new report on this project's GitHub page in your browser.

The report has headings for what happened, what you expected and the steps, and a folded block with the app's version, build and commit, how it was installed, your system and desktop, the Electron and Chrome versions and the processor type. After a stop it also says which kind of stop it was. It never holds a folder, document, user or computer name, or any log text. The page opens with these details already filled in, so GitHub receives them when it opens. Nothing is published until you submit the report, and you need a GitHub account.

Reports are public. Leave out private text from your documents. The question also offers **Show Log**: a log can name your folders and files, so read it before you attach it.

## Files the app writes

This is what the app puts on your disk. Linux paths follow the XDG variables when you set them; the macOS paths come after the semicolon. [Uninstall](#uninstall) says how to remove each item.

| What | Where (Linux; macOS) | What it holds |
|---|---|---|
| The profile folder | `${XDG_CONFIG_HOME:-$HOME/.config}/opendoc-desktop/`; `~/Library/Application Support/opendoc-desktop/` | `config.json`, `window-state.json` and `logs/` |
| The data folder | `${XDG_DATA_HOME:-$HOME/.local/share}/opendoc-desktop/`; on macOS the same folder as the profile | `backups/`, `drafts/`, `runtime/` (an AppImage only), `integrations/` and `integrations.json` |
| The update cache | `${XDG_CACHE_HOME:-$HOME/.cache}/opendoc-desktop-updater/`; `~/Library/Caches/opendoc-desktop-updater/` | The downloaded installer, under `pending/` |
| The `opendoc` command | AppImage: `~/.local/bin/opendoc`. macOS: `/usr/local/bin/opendoc` or `~/.local/bin/opendoc`. | A small script (see [The `opendoc` command](#the-opendoc-command)) |
| Each open workspace | `.opendoc/desktop.json` inside the workspace | Written while the workspace is open, removed when you quit |

What the files hold:

- `config.json`, which also holds the keys of other parts of the app:
  - `defaultWorkspace` and `recentWorkspaces` (at most 10, newest first). Opening a workspace makes it the default, because the router skill and the agents use the default, unless `agentWorkspacePinned` is true.
  - `agentWorkspacePinned`: true while [Settings](#settings) keeps agents on one workspace. Forgetting that workspace in "Choose a workspace" removes both keys.
  - `upgradeWithoutAsking`: upgrade older workspaces without the question.
  - `lastUpdateCheck`: when the last update check finished, for Settings.
  - `lastWorkspace`: what the next start opens; `null` after Close Workspace.
  - `checkForUpdates` and `updateFeed`: the update switches, see [Updates](#updates).
  - `appearance`: `system`, `light` or `dark` for every window, see [App appearance](APPEARANCE.md#one-choice-in-the-desktop-app).
  - `notifications`: see [Notifications](#notifications).
- `window-state.json`: size, position and maximised state of the workspace window. A saved position off every connected display is dropped.
- `logs/workspace-<id>.log`: what the service printed, and when the app started and restarted it. The crash screen and the Help menu link to it.
- `backups/`: one folder per upgrade or restore (see [Backups](#backups)).
- `drafts/`: one file per workspace with what you typed and have not saved or sent: text edits (the old and new words of the document), a correction that the page could not take in, comments, new wordings of saved comments, and the brief of a new document. It is removed once nothing is left of them.
- In a workspace: `.opendoc/workspace-id` (written at its first backup, so that a restore can tell it from another workspace in the same folder) and, after a restore until the workspace is on the app's version again, `.opendoc/restored.json`.
- `runtime/`: an AppImage's runtime copies and the `current` link. Packages and macOS make none.
- `integrations/` and `integrations.json`: the stable copy of the plugin files, and the record of what the AI apps screen connected (see [AI apps](#ai-apps)).

**Keep `config.json` private to your account.** The app writes it with mode 0600. Anything that can write it can choose where updates come from.

[Uninstall](#uninstall) lists everything else the app may leave behind, and what it changed inside a workspace.

## Security and trust

The app accepts the risks below because removing them would break something it needs. This is what they mean for you. The technical version, with the exact switches and checks, is under [Hardening](../desktop/README.md#hardening) on the developer page.

- **The app can run as Node.** The `opendoc` command, the service and the render workers run on the app's own executable, so you need no separate Node. Any program that can already start the app as you can therefore run JavaScript with your rights, which it could do with any interpreter. On macOS, such a process also inherits permissions macOS granted to OpenDoc; OpenDoc asks for none beyond the Electron defaults.
- **Opening a workspace runs its code.** A workspace can contain themes, templates and its own `opendoc` command, and OpenDoc runs them when you open or render the workspace. Open workspaces and install packs only from sources you trust. Installing a pack always asks you to confirm, and inspecting a pack never runs it.
- **Whoever can write `config.json` can choose where updates come from.** Keep `config.json` private to your account. An installed app accepts only an `https` address, and the restart prompt names an address that is not the built-in one. A deb, rpm or pacman update is installed only when its release signature verifies, so a changed address cannot get its own package installed as root. If you do not want any request, switch updates off (see [Turn automatic checks off](#turn-automatic-checks-off)).
- **An older signed build can still be offered.** The signature proves a build came from the release key, not that it is the newest. Whoever controls the update address can offer a genuinely signed older build, and the helper installs it. The signing key protects against a package nobody at the project made, not against a rollback.
- **AppImage and macOS updates are checked by SHA-512 only.** They are written as you, with no administrator password and no root helper, so a bad one gains no privilege. Nothing there proves who published the file beyond HTTPS and the controller of the address. The release still carries `.sig` files for them, which you can check by hand (see [Check a download](#check-a-download)).
- **If the release key leaks, it has to be replaced.** Until you install a build that ships the new public key, updates signed with the new key are refused.
- **Linux has no ASAR integrity check.** Electron enforces ASAR integrity validation on macOS and Windows only. On Linux the package manager's own checks and the file permissions of the install folder are the protection.
- **The page allows inline styles.** Scripts are limited to the app's own files and one hashed boot script.
- **AI apps can be steered by document content.** The AI apps screen only runs the vendor commands it lists, with fixed arguments. The skill it installs is text that your AI app reads. Content from documents you open can try to steer that app, so keep the app's own permission prompts on.
- **Restoring a backup and opening a file are checked.** A restore refuses a backup whose entries would resolve (through links) outside the workspace, and "open with" passes on only `.zip` pack files.

## Uninstall

Removing the app's package leaves your workspaces, their backups and the app's own settings in place on purpose. This section lists exactly what stays, and how to remove each item. Do the steps in this order.

### 1. Undo the AI integration

Do this first, while the app and the `opendoc` command still exist. Open **Connect AI Apps…** and press **Disconnect** for each connected app, or use the [Undo by hand](#undo-by-hand) list. If you never connected any, skip this step.

### 2. Quit the app

Choose File > Quit (on a Mac, **Quit OpenDoc Desktop** in the app menu). A quit removes `.opendoc/desktop.json` from the open workspace; no process of the app is left running.

### 3. Remove the app itself

| Installed as | Command | What it removes |
|---|---|---|
| AUR package | `sudo pacman -Rns opendoc-desktop-bin` | Everything the package installed: `/opt/opendoc-desktop/`, `/usr/bin/opendoc`, `/usr/bin/opendoc-desktop`, the menu entry, the icons and the licence files. |
| pacman file installed by hand | `sudo pacman -Rns opendoc-desktop` | The same, and the AppArmor profile if one was installed. |
| deb | `sudo apt remove opendoc-desktop` | The files listed below the table. |
| rpm | `sudo dnf remove opendoc-desktop` (Fedora) or `sudo zypper remove opendoc-desktop` (openSUSE) | The same files as the deb, including the update helper and the polkit action. |
| AppImage | Delete the `.AppImage` file. | Only that file. Its other traces are in the table of step 4. |
| macOS | Quit the app, then drag opendoc-desktop from Applications to the Trash. | Only the app. Its other traces are in the table of step 4. |

`apt remove` removes:

- `/opt/opendoc-desktop/`, with the update helper `resources/updater/install-update`;
- `/usr/bin/opendoc` and the `/usr/bin/opendoc-desktop` link;
- the menu entry and icons;
- the polkit action `/usr/share/polkit-1/actions/io.github.ryanyahya.opendocdesktop.install-update.policy`;
- `/etc/apparmor.d/opendoc-desktop` (the package's removal script unloads and deletes it).

`purge` adds nothing to the files: the package has no configuration files. Until you purge, dpkg lists the package as `rc`. The compiled AppArmor cache is not deleted by either (see step 4).

### 4. What stays behind, and how to remove it

Nothing here is needed by anything else, and nothing runs. Linux paths follow the XDG variables when you set them; the macOS paths come after the semicolon.

| What | Where (Linux; macOS) | Remove with |
|---|---|---|
| The app's settings and logs: `config.json` (default workspace, recent workspaces, update switches, notices), `window-state.json`, `logs/` (`workspace-<id>.log`, `updater.log`), and the engine's own files for the app (`Partitions/`, `Crashpad/`, caches) | `${XDG_CONFIG_HOME:-$HOME/.config}/opendoc-desktop/`; `~/Library/Application Support/opendoc-desktop/` | `rm -rf "${XDG_CONFIG_HOME:-$HOME/.config}/opendoc-desktop"` |
| The runtime copy an AppImage made (about 185 MB per build, `runtime/<version>-<build>/`, and the link `runtime/current` that workspaces point at). Packages and macOS make none. | `${XDG_DATA_HOME:-$HOME/.local/share}/opendoc-desktop/runtime/` | `rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/opendoc-desktop/runtime"` |
| The stable copy of the plugin files and the app's record of what it connected, if you connected an AI app (Disconnect removes both) | `.../opendoc-desktop/integrations/` and `integrations.json` in the data folder | `rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/opendoc-desktop/integrations" "${XDG_DATA_HOME:-$HOME/.local/share}/opendoc-desktop/integrations.json"` |
| Unsaved text edits, a correction that the page could not take in, unsent comments, new wordings of saved comments and the brief of a new document that were kept, if any | `.../opendoc-desktop/drafts/` in the data folder | `rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/opendoc-desktop/drafts"` |
| **Workspace backups**, one folder per upgrade or restore: `backups/<workspace>-<date and time>/` (a `workspace/` copy and `backup.json`). These are your files: look before you delete. | `.../opendoc-desktop/backups/` in the data folder | `ls "${XDG_DATA_HOME:-$HOME/.local/share}/opendoc-desktop/backups"`, then `rm -rf` the ones you do not need, or the whole folder |
| The private working folder the AI apps module runs vendor commands from, if you connected an AI app (the last Disconnect removes it) | `.../opendoc-desktop/integrations-work/` in the data folder | `rmdir "${XDG_DATA_HOME:-$HOME/.local/share}/opendoc-desktop/integrations-work"` |
| The data folder itself, once it is empty | `${XDG_DATA_HOME:-$HOME/.local/share}/opendoc-desktop/` | `rmdir "${XDG_DATA_HOME:-$HOME/.local/share}/opendoc-desktop"` |
| Downloaded updates (the installer the updater fetched, under `pending/`). Only an app that updates itself has this. | `${XDG_CACHE_HOME:-$HOME/.cache}/opendoc-desktop-updater/`; `~/Library/Caches/opendoc-desktop-updater/` | `rm -rf "${XDG_CACHE_HOME:-$HOME/.cache}/opendoc-desktop-updater"` |
| The `opendoc` command an AppImage or a Mac wrote itself (a shell script). A package install has none: its `/usr/bin/opendoc` went with the package. | `~/.local/bin/opendoc` (AppImage); `/usr/local/bin/opendoc` or `~/.local/bin/opendoc` (macOS) | Only if it is ours: `grep -q 'opendoc-desktop agent command' ~/.local/bin/opendoc && rm ~/.local/bin/opendoc`. A file without those words is somebody else's: leave it. |
| Node's compile cache, written by the processes that run on the app's executable as Node (the CLI, the service host, render workers). Shared by name, so it is the same folder for any user of the machine who ran them. | `/tmp/node-compile-cache/` (Linux; `$TMPDIR/node-compile-cache` on macOS) | `rm -rf /tmp/node-compile-cache` (a reboot also clears it where `/tmp` is a memory disk) |
| The deb's compiled AppArmor profile cache. It is root-owned, so removing it needs root. Only on distributions with AppArmor (Debian, Ubuntu). | `/var/cache/apparmor/<hash>/opendoc-desktop`, where `<hash>` is a folder named by the system | As root: `find /var/cache/apparmor -name opendoc-desktop -type f` to see it, then delete what that lists. Harmless if left. |
| The dpkg record of a removed deb: after `apt remove`, `dpkg -l opendoc-desktop` shows state `rc` (removed, configuration records kept) until you purge. | dpkg's database | `sudo apt purge opendoc-desktop` (it removes no files of yours; the package has no configuration files) |
| The AI integration, if you did not undo it in step 1 | The apps you connected, listed below the table | The [Undo by hand](#undo-by-hand) list |
| Per workspace | Inside each workspace folder | See step 5 |

Notes on the table:

- On an AppImage, the app creates `~/.local/bin` itself if it was missing, and leaves that folder after removing the script.
- `apt remove` and `apt purge` unload and delete `/etc/apparmor.d/opendoc-desktop`, but the cache `apparmor_parser` wrote stays. To delete what `find` lists: `sudo find /var/cache/apparmor -name opendoc-desktop -type f -delete`.
- Where the AI integration is, if you connected it:
  - Claude Code: each config folder you connected (`~/.claude`, a `~/.claude-<name>` folder, or `$CLAUDE_CONFIG_DIR`), the marketplace `opendoc` and plugin `opendoc@opendoc`.
  - Codex: `$CODEX_HOME` (default `~/.codex`), the same names.
  - Antigravity: `~/.gemini/config/plugins/opendoc/`.
  - Cursor: `~/.cursor/skills/opendoc/`.
  - Copilot CLI: `~/.copilot/skills/opendoc/`.
- Once the app is gone, the `claude` and `codex` commands still work. Run the first four lines of the Undo by hand list.

The same on Linux, in one block (it keeps your backups; add the last line when you are sure):

```sh
rm -rf "${XDG_CONFIG_HOME:-$HOME/.config}/opendoc-desktop"
rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/opendoc-desktop/runtime" "${XDG_DATA_HOME:-$HOME/.local/share}/opendoc-desktop/drafts" "${XDG_DATA_HOME:-$HOME/.local/share}/opendoc-desktop/integrations" "${XDG_DATA_HOME:-$HOME/.local/share}/opendoc-desktop/integrations-work"
rm -rf "${XDG_CACHE_HOME:-$HOME/.cache}/opendoc-desktop-updater"
grep -q 'opendoc-desktop agent command' ~/.local/bin/opendoc 2>/dev/null && rm ~/.local/bin/opendoc
rmdir "${XDG_DATA_HOME:-$HOME/.local/share}/opendoc-desktop" 2>/dev/null   # works only when backups/ is gone too
# rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/opendoc-desktop/backups"      # your upgrade backups
rm -rf /tmp/node-compile-cache
sudo apt purge opendoc-desktop          # deb only: ends the dpkg state rc
sudo find /var/cache/apparmor -name opendoc-desktop -type f -delete   # deb only, needs root
```

On a Mac the profile and the data folder are the same folder, `~/Library/Application Support/opendoc-desktop/`, so its `backups/` folder is inside the one you delete for the settings. Move `backups/` out first if you want to keep it.

Other files in your home folder that the app's engine may have made, such as `~/.pki` or `~/.local/share/pki/nssdb` (certificate stores) and graphics shader caches, are shared with other programs. Leave them.

### 5. Each workspace you opened

A workspace is yours; the uninstall never touches it. The app added or changed only these things inside it:

- `node_modules`: a symbolic link to the app's runtime (`/opt/opendoc-desktop/resources/runtime/node_modules` for packages; `.../opendoc-desktop/runtime/current/node_modules` in the data folder for an AppImage). After the uninstall it points at nothing. To go back to plain npm, delete the link and install OpenDoc the usual way, in that workspace: `rm node_modules && npm install`. It needs Node 24 and npm; npm then writes a real `node_modules` and a `package-lock.json`.
- `.opendoc/workspace.json` carries `"managed": true`. Leave it: OpenDoc acts on that flag only when it finds the app's runtime, and otherwise treats the workspace as an npm one.
- `package.json`: the `opendoc` pin may have moved up to the version of the app that opened it. It is never lowered.
- `.opendoc/desktop.json` and `.opendoc/update.lock`:
  - `desktop.json` exists only while the app has the workspace open.
  - `update.lock` exists only while a workspace is opening or a command such as `opendoc update` runs.
  - A normal quit leaves neither. If the app was killed, one of them can stay behind, stale and harmless: delete it if the `opendoc` command names it in an error.
- `.opendoc/pack-uploads/` and `.opendoc/locks/`: folders the service makes while it works. It stages uploaded and inspected pack files in the first and keeps lock files for media changes and comments in the second.
  - The app removes them again, when empty, if its session made them in a workspace that had none. One that was there before, or holds a file, stays.
  - They are part of the workspace, not of the app: harmless, and used by `opendoc` itself, so leave them.
  - A `.opendoc/current.json` is the service's record of what you last looked at; it stays too.
- `.claude/skills`, when the workspace has `.agents/skills`: a link to `../.agents/skills`, inside the workspace. It is OpenDoc's own convention. Leave it.

### 6. Check that nothing is left

After removing the items above, this should print only your workspaces and backups (if you kept them), and nothing else of the app's:

```sh
find "${XDG_CONFIG_HOME:-$HOME/.config}" "${XDG_DATA_HOME:-$HOME/.local/share}" "${XDG_CACHE_HOME:-$HOME/.cache}" -maxdepth 2 -iname '*opendoc*' 2>/dev/null
ls -l ~/.local/bin/opendoc /usr/bin/opendoc /usr/bin/opendoc-desktop 2>/dev/null
ls -d /opt/opendoc-desktop /etc/apparmor.d/opendoc-desktop /tmp/node-compile-cache 2>/dev/null
find /var/cache/apparmor -name opendoc-desktop 2>/dev/null
```

On a Mac: `find ~/Library -maxdepth 3 -iname '*opendoc*' 2>/dev/null`.

## For developers

How the app works inside (the main process, how a workspace opens, the files it writes, hardening, the updater and the tests), and how to build, test and release it, is on the [developer page](../desktop/README.md).
