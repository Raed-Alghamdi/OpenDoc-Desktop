# OpenDoc Desktop

Ask an AI coding agent for a report, a proposal or a slide deck, then read it, correct it, comment on it and export it in one window.

OpenDoc Desktop is a fork of [OpenDoc](https://github.com/RyanYahya/OpenDoc) by Ryan Yahya, released under the [MIT license](../LICENSE). The document engine, the templates and the themes come from that project. This one puts them in a desktop app for Linux and macOS.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../docs/showcase/desktop/reader-dark.png">
  <img src="../docs/showcase/desktop/reader-light.png" alt="A page with charts and a table open in OpenDoc Desktop, with two comments beside it and a button that sends them to Claude Code.">
</picture>

## Download

Every link gives the latest release.

| System | File | Install |
|---|---|---|
| Debian, Ubuntu (x86_64) | [`opendoc-desktop-amd64.deb`](https://github.com/Raed-Alghamdi/OpenDoc-Desktop/releases/latest/download/opendoc-desktop-amd64.deb) | `sudo apt install ./opendoc-desktop-amd64.deb` |
| Fedora (x86_64) | [`opendoc-desktop-x86_64.rpm`](https://github.com/Raed-Alghamdi/OpenDoc-Desktop/releases/latest/download/opendoc-desktop-x86_64.rpm) | `sudo dnf install --nogpgcheck ./opendoc-desktop-x86_64.rpm` |
| Arch Linux (x86_64) | [`opendoc-desktop-x64.pacman`](https://github.com/Raed-Alghamdi/OpenDoc-Desktop/releases/latest/download/opendoc-desktop-x64.pacman) | `sudo pacman -U ./opendoc-desktop-x64.pacman` |
| Any Linux (x86_64) | [`opendoc-desktop-x86_64.AppImage`](https://github.com/Raed-Alghamdi/OpenDoc-Desktop/releases/latest/download/opendoc-desktop-x86_64.AppImage) | In the file's properties, allow it to run as a program. Then double-click it. |
| Mac with Apple silicon (preview) | [`opendoc-desktop-arm64.dmg`](https://github.com/Raed-Alghamdi/OpenDoc-Desktop/releases/latest/download/opendoc-desktop-arm64.dmg) | Open it and drag opendoc-desktop to Applications. Then see [the first start on a Mac](#the-first-start-on-a-mac). |

Run the command in the folder you downloaded the file to. On Ubuntu, open that folder in Files, right-click an empty spot, choose **Open in Terminal**, paste the command and press Enter. It asks for your password, and nothing shows while you type it. When `apt` ends with “Download is performed unsandboxed as root”, that is only a note: the app is installed.

The `--nogpgcheck` flag is there because the rpm has no signature that Fedora knows. Every installer also has a `.sig` file on the [release page](https://github.com/Raed-Alghamdi/OpenDoc-Desktop/releases/latest), and you can [check your download](../docs/DESKTOP.md#check-a-download) with it. On Arch, keep that `.sig` file in a different folder from the package: beside it, `pacman` takes it for a signature of its own and refuses to install.

On Ubuntu, take the deb: the AppImage runs there without the browser engine's sandbox. Keep an AppImage in a folder you can write to, because updates replace the file.

There is no build for Windows or for Intel Macs.

### The first start on a Mac

The Mac version is a **preview**: it is built and tested automatically, and it has not yet been tried by people. It is not notarized by Apple, so macOS blocks it the first time.

1. Open the app from Applications. macOS says it cannot verify it. Close that message.
2. Open **System Settings**, then **Privacy & Security**, and scroll to **Security**.
3. Next to the line about opendoc-desktop, click **Open Anyway** and confirm.

You do this once. For older macOS versions, see the [guide](../docs/DESKTOP.md#open-it-the-first-time).

## What you need

An AI coding agent that can run programs on your computer, such as Claude Code or Codex. The agent writes the documents; OpenDoc has no AI of its own. A chat window in a browser or a phone app cannot do this.

You need no Node or npm, and no OpenDoc account. Your agent has its own account and its own costs.

Without an agent you can still read documents, correct their text and fill in most of the templates by hand. Pictures, and the templates with prices or monthly figures, need an agent.

## The first five minutes

1. **Create a workspace.** Open OpenDoc Desktop and click **Create workspace**. It is made in a new folder, `My OpenDoc` in your Documents, and **Change…** picks another place. A workspace is an ordinary folder that holds your documents and designs. A new one comes with a sample document and a sample presentation.
2. **Connect your agent.** The next window lists the AI apps on your computer. Click **Connect** beside yours, then **Continue**. You can do it later with **Connect AI Apps…** in the Help menu (the app menu on a Mac).
3. **Describe a document.** Click **Describe a document…** and say who it is for and what it should say. With Claude Code or Codex installed as a command, **Send to Claude Code** or **Send to Codex** opens the agent in your terminal and it starts working. With any other agent, start it in your workspace folder, click **Copy prompt** and paste it there.
4. **Read and finish it.** The document appears in the window as the agent writes it. Click a paragraph to edit or comment on it, then choose **Export**.

No agent yet? Click **Continue without one** in step 2, then **Fill in a template**, and write the document yourself.

<img src="../docs/showcase/desktop/create.png" alt="The Create with your agent window: a short description on the left, the prompt made from it on the right, and the buttons Copy prompt and Send to Claude Code.">

On a Mac, your agent also needs the `opendoc` command: choose **Install Command-Line Tool…** in the app menu.

## What it does

- Shows the real PDF, with find, search across all documents, presenting and printing.
- Lets you correct text on the page and leave comments for your agent to apply.
- Writes Arabic, English or both, right to left where it should be.
- Keeps 90 days of version history, and a Trash for deleted documents.
- Exports PDF, and editable PowerPoint for presentations.
- Includes templates for reports, proposals, invoices and slide decks, with themes to go with them.

<img src="../docs/showcase/desktop/arabic-edit.png" alt="An Arabic report with one paragraph open for editing.">

<img src="../docs/showcase/desktop/templates.png" alt="The Templates page with business proposal, consulting report and editorial essay previews.">

A document is a small program that your computer runs to draw the page. Open workspaces and design packs only from people you trust.

## Updates

The app looks for a new version when it starts and once a day while it is open.

- **AppImage:** the new file downloads by itself and takes the old one's place when you quit.
- **deb, rpm, pacman:** click **Restart to Update** and type your password.
- **Mac:** click **Restart to Update**.

You can switch the check off in **Settings**.

## What it sends

The app sends nothing about your documents, and there is no account and no usage tracking. The update check asks GitHub for the latest release, and an update is downloaded from there. The check carries nothing that tells your installation from another. GitHub sees your network address, as it does for any download.

Your agent is a separate program. What you give it goes wherever that agent sends it.

## Remove it

1. Disconnect your AI apps first: **Edit**, then **Settings…** (on a Mac in the app menu), then **AI apps**, then **Manage…**.
2. Quit the app.
3. Remove it: `sudo apt remove opendoc-desktop`, `sudo dnf remove opendoc-desktop` or `sudo pacman -Rns opendoc-desktop`. Delete the AppImage file, or move the Mac app to the Trash.

Your workspaces stay. The [guide](../docs/DESKTOP.md#uninstall) lists the settings and other files that stay too, and how to delete them.

## Report a problem

In the app, choose **Help**, then **Report a Problem…**. Or open an [issue](https://github.com/Raed-Alghamdi/OpenDoc-Desktop/issues). You need a GitHub account, and reports are public, so leave private text out. Please report problems with this app here, not to the original project.

## More

- [User guide](../docs/DESKTOP.md): every feature, setting and file.
- [Developer page](../desktop/README.md): build, test and release the app.
- [OpenDoc](https://github.com/RyanYahya/OpenDoc), the original project, by Ryan Yahya. It also runs in a browser or without a window, and its [README](../README.md) says how.
