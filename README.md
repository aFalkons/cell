# Cell

**English** · [Italiano](README.it.md)

Cell puts the coding agents running on your Mac onto an iPad or an Android phone. From there you can see what they are doing, answer them, approve requests, open their terminal, review Git changes and preview the sites they build.

Turn the screen sideways and Cell becomes the **Plancia** (Italian for "dashboard"): pages of widgets and keys for your agents, your music, your calendar and your Mac.

The agents stay on the Mac. Cell is their screen and keyboard.

> [!IMPORTANT]
> **Cell needs [Ghostex](https://ghostex.dev) installed and open on your Mac.** Ghostex starts the agents (Claude Code, Codex and others), keeps their sessions alive and stores their chats. Cell relies on it for everything: without Ghostex there is nothing to show and Cell does not work. Ghostex is a separate project by other people, free and open source.

> [!NOTE]
> The interface and the commands are in Italian for now. This guide gives the Italian label followed by its meaning.

## Contents

- [What you can do](#what-you-can-do)
- [How it works](#how-it-works)
- [Requirements](#requirements)
- [Installation](#installation)
- [Connecting a device](#connecting-a-device)
- [First steps](#first-steps)
- [Optional features](#optional-features)
- [Widgets and keys](#widgets-and-keys)
- [Security](#security)
- [External services](#external-services)
- [Sending alerts from scripts](#sending-alerts-from-scripts)
- [Commands and options](#commands-and-options)
- [Updating and uninstalling](#updating-and-uninstalling)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
- [Credits and license](#credits-and-license)

## What you can do

**Follow your agents**
- See every session grouped by project, with the ones waiting for you first.
- Read the chat, the commands that were run and the subagents that were started.
- Answer questions and approve or deny permission requests.
- Send a message now, queue it for the end of the turn, or schedule it. It can go out at a set time, or once every agent in the project has finished.
- Attach images and files, mention files with `@` and use commands and skills with `/`.
- Hand over a password or a key when an agent asks for one, without it ending up in the chat.
- Start new agents and coordinators, change the model and effort where the agent allows it, and export a conversation or pass it to another agent.

**Work on your projects**
- Open the real terminal of a session.
- Browse, search and read project files.
- Use Git: stage, commit, history graph, branches, stash, fetch, pull and push. Destructive operations are left out on purpose: there is no discard, no branch deletion and no force push.
- Open the sites running on the Mac, even the ones that only listen on `localhost`.

**Run your desk from the Plancia**
- **Home**: time, weather, Claude usage, Mac status, music, agents and today's plan at a glance.
- **Agenti** (Agents): every agent as a card. Tap one for a split view with its chat, terminal, sites and pinned files.
- **Tasti** (Keys): pages of keys and widgets you arrange yourself.
- **Musica** (Music): what is playing on the Mac, with controls, volume and lyrics.
- **Oggi** (Today): your calendar and to-dos.

**Plan your day**
- A calendar with events, calls, tasks, prompts and notes, in list, day, three-day, week and month views, with repeats.
- A diary with one page per day.
- Both stay in a folder on your Mac. There is no account.

**Use your voice**
- Dictate messages and notes. The Mac transcribes them locally.

**On Android only**
- System notifications when an agent waits for you or finishes, with buttons to allow, deny or reply without opening Cell.
- Cell can also be the phone's home screen and open your other apps.

## How it works

```
 iPad / phone                            Mac
┌────────────────┐   Tailscale   ┌──────────────┐        ┌───────────┐        ┌────────────┐
│  Cell          │ ────────────▶ │  hub (Bun)   │ ─────▶ │  Ghostex  │ ─────▶ │  agents    │
│  (web page)    │ ◀──────────── │  port 8787   │ ◀───── │           │ ◀───── │  Claude, … │
└────────────────┘   encrypted   └──────────────┘        └───────────┘        └────────────┘
```

- **The hub** (`hub/`) is a small server on your Mac. It serves the interface, checks who can come in and talks to Ghostex.
- **The interface** (`shell/web/`) is a web page. On an iPad you add it to the Home Screen and use it like an app.
- **The Android app** (`shell/android/`) is optional. It shows the same page and adds notifications and access to the phone's apps.
- **[Tailscale](https://tailscale.com)** links your devices and your Mac in a private encrypted network, at home or away. No port is opened to the internet.

## Requirements

| What | Why | How to get it |
|---|---|---|
| An Apple Silicon Mac with macOS 15 or later | Required by the current Ghostex release | |
| **Ghostex** | **Everything** | `./install.sh` installs it, or [ghostex.dev](https://ghostex.dev) |
| At least one agent, such as Claude Code | Something to control | Follow its own guide, then try it inside Ghostex |
| [Tailscale](https://tailscale.com) on the Mac and on each device, same account | Connects them | On the Mac `./install.sh` installs it. On the others, the app from the store |
| An iPad, an Android 14+ phone, or any recent browser | The screen | |

`./install.sh` installs the rest: [Homebrew](https://brew.sh), [Bun](https://bun.sh) and whisper.cpp for dictation.

**About Ghostex versions.** Use Ghostex 13.6.0 or newer. We tested 13.6.0 and 14.1.0 live, from creating agents and terminals to answering questions, queues, attachments, files and Git. Cell was built on 10.45.0 and mostly works there too, but that version cannot send your answer to a multiple-choice question from recent versions of Claude Code. If something breaks on a newer version, open an issue and say which one you have.

**About iPhones.** The page opens on an iPhone too, but we have only really tested the iPad.

## Installation

In the Mac's terminal:

```sh
git clone https://github.com/aFalkons/cell.git cell
cd cell
./install.sh
```

It installs what is missing and skips what is already there, so you can run it again whenever you like. In order:

1. **Homebrew and Bun.** If Homebrew is missing, it asks for your Mac password.
2. **Ghostex**, and opens it.
3. **Tailscale.** If you are not signed in, it opens the app and waits for you. Use the same account you will use on your phone.
4. **Tailscale HTTPS certificates.** You need them to dictate, because browsers only allow the microphone on https pages. It opens the Tailscale page and waits for you to press **Enable HTTPS**. You do this once. Your Mac's Tailscale name will appear in the public certificate log: if you would rather not show it, rename the Mac in Tailscale first.
5. **The interface**: dependencies and build.
6. **Dictation**: whisper.cpp and its model, about 570 MB. Your voice is transcribed on the Mac.
7. **Talk**: llama.cpp and a small model, about 2 GB, for spoken conversations with Cell.
8. **Music controls**: `media-control` and `switchaudio-osx`.
9. **The `cell` command**, which works from any folder.
10. **The hub**, which starts again by itself every time you log in.
11. **Your first device**: it shows a QR code and waits for you to scan it.

When it waits for you, Enter skips the step. At the end it lists anything left for you to do by hand.

**Before you use Cell, get Ghostex working.** Add a project, start an agent and send it a message. If the agent replies inside Ghostex, Cell will see it. If it does not, fix that first: Cell cannot work around it.

## Connecting a device

`./install.sh` connects the first one. For the others:

```sh
cell pair
```

You get a code, a QR code and the addresses to open, and the command waits for the device to connect. The code lasts 5 minutes and works once. If it expires, a new one appears.

The device needs Tailscale, signed in with the same account as the Mac.

### iPad, iPhone or another computer

1. Scan the QR code with the camera, or open the `https://…ts.net:8443` address and type the code.
2. On an iPad, choose **Share → Add to Home Screen**. From then on, open Cell from that icon.
3. If the Home Screen app asks for a code again, run `cell pair` once more. iOS can keep Safari's data and the app's data separate.

### The Mac itself

```sh
cell open
```

### Android app (optional)

You build it yourself for now. First the tools:

```sh
brew install openjdk@17
brew install --cask android-commandlinetools android-platform-tools
export JAVA_HOME=/opt/homebrew/opt/openjdk@17
sdkmanager --sdk_root="$HOME/Library/Android/sdk" "build-tools;34.0.0" "platforms;android-34"
```

Then the app:

```sh
shell/android/build.sh     # creates shell/android/build/cell-shell.apk
```

Turn on USB debugging on the phone, plug it in and pick one:

```sh
adb install -r shell/android/build/cell-shell.apk   # installs it like any other app
shell/android/build.sh install                      # installs it and makes it the home screen
```

Open Cell on the phone, then type the address and the code from `cell pair`.

To go back to your previous home screen, open Android's **Settings → Apps → Default apps → Home app**.

The list of open apps only works on rooted phones (Magisk). On other phones the button does not appear.

## First steps

- **Upright**, you get your projects and their sessions. Tap a session to open the chat. Long-press a row for more actions.
- **Sideways**, you get the Plancia. Drag its bar to any side of the screen.
- In **Tasti**, a tap runs the key on the Mac. Delicate keys, such as turning off the display, need a long press. Choose **Modifica** (Edit) to move, add or remove keys and widgets.
- The look is under **Impostazioni → Aspetto** (Settings → Appearance): background, colour, icon shape and density. Each device keeps its own.
- The other items in **Impostazioni** are Ghostex's own settings. Changing them here changes them on the Mac.

## Optional features

| Feature | What it needs |
|---|---|
| Dictation and voice messages | whisper.cpp, a model and the page on https: `./install.sh` sets them up |
| Talk: spoken conversation | llama.cpp, a model, the page on https and `xcode-select --install`: `./install.sh` sets up the first two |
| Music: what is playing, and controls | `media-control`: `./install.sh` installs it |
| Choosing the audio output | `switchaudio-osx`: `./install.sh` installs it |
| Locking the screen, brightness, shared clipboard | `xcode-select --install` |
| GitHub widget | `brew install gh && gh auth login` |
| Docker widget | Docker Desktop |

To see what is on and what is not: `cell doctor`.

### Dictation

You need two things, and `./install.sh` sets up both: the page opened over `https`, because the browser gives no microphone without it, and whisper.cpp with its model, which transcribes on your Mac. If one is missing, the microphone button tells you which and how to fix it.

Audio is transcribed on your Mac and never goes to an outside service.

**It uses your Mac's language unless you say otherwise.** For another one, for example English:

```sh
WHISPER_LANG=en cell service
```

Use `auto` to detect the language each time.

### Talk

**Parla** (Talk) on the Plancia opens a spoken conversation: you talk, Cell answers out loud in one sentence, and you can cut in while it speaks; «fermati» (stop) silences it. Use it to think out loud, to ask how your agents are doing, or to drive the whole app by voice:

- «fammi vedere gli agenti», «le mie prestazioni», «apri le impostazioni» (show the agents, my performance, open settings) open that screen;
- «metti in pausa», «alza il volume», «spegni lo schermo» (pause, volume up, screen off) or the name of one of your keys press it;
- «scrivi all'agente del kart: aggiungi un test per il timer» (write to the kart agent: …) opens the chat, types the message in front of you and sends it after a couple of seconds unless you say «no» or «aspetta» (wait); when the agent answers, Cell sums it up in one sentence.

Everything runs on your Mac: Apple's speech recognition listens, a small local model (Ministral 3 3B, through llama.cpp) answers, and macOS speaks. Audio never leaves your devices. For a harder question, say «pensaci bene» or «chiedi a Claude» (think it through, or ask Claude): Cell passes it to Claude Code through your own subscription and reads the answer.

It needs the page on `https`, like dictation, and Swift from `xcode-select --install`. The first time, macOS downloads its Italian speech model. The voice is the one installed on your Mac: for a better one, download an Enhanced or Premium Italian voice in System Settings, Accessibility, Spoken Content. It speaks Italian for now.

### Shared clipboard

It is off until you turn it on in the **Appunti** (Clipboard) widget, with one switch per direction. Cell skips what password managers mark as secret and text that looks like a key or a token. Copied text is never written to disk or to the log.

On an iPad, text copied on the Mac needs one tap to come across, because Safari does not let a page write to the clipboard by itself.

## Widgets and keys

Each page of **Tasti** is a grid of 6 columns by 3 rows.

| Group | Widgets |
|---|---|
| Agents | agents, Claude usage, today |
| Mac | music, lyrics, volume, brightness, status, graph, gauge, disk and memory, processes, command output, all apps, on air, clipboard, dictation |
| Time | clock, analogue clock, time zones, timer, Pomodoro, stopwatch, countdown, progress of the day and year |
| Sky | weather, forecast, sun and moon, air quality |
| Calendar | next event, month |
| Personal | note, checklist, counter, breathing, quote |
| Development | GitHub, Docker |
| Automation | value, notifications (both fed by your scripts) |
| News | Hacker News, your RSS or Atom feeds, exchange rates, crypto prices |
| Fun | sticker, dice |

A **key** can:
- open an app or a web address
- run a macOS Shortcut or a terminal command
- control music, volume, the microphone and brightness
- lock the Mac, put it to sleep, turn off the display, or show Mission Control, the desktop or the app launcher
- start an agent, or send a ready-made prompt to a session
- jump to another page

Cell does not ask for macOS Accessibility permission, so keys cannot press key combinations or paste text. Use a Shortcut for that.

## Security

**Anyone who gets into Cell controls your Mac.** They can write to your agents, open a terminal and read your projects. There is no limited access level, so only connect devices that are yours.

What the hub does to protect you:

- **It only answers Tailscale and the Mac itself.** Requests from any other network are refused, including your home Wi-Fi.
- **Each device has its own credential.** The device gets it with the pairing code, and scripts in the page cannot read it. A device that joined over Tailscale can only use it from its own Tailscale address. The Mac stores only a fingerprint of it. It expires after 90 days without use.
- **The code cannot be guessed.** It lasts 5 minutes, works once and is cancelled after 5 wrong attempts.
- **Other sites cannot use it.** A page open in the same browser cannot send commands to the hub, and previews of your sites run isolated from Cell.
- **New connections are visible.** A notice shows the name and address of each new device.

To see and remove devices, open **Impostazioni → Dispositivi** (Settings → Devices), or:

```sh
cell devices
cell revoke iPad     # by name or id
cell revoke all      # every device
```

A removed device is cut off at once, open terminals included. **If you lose a device, remove it here and in Tailscale too.**

What is up to you:

- **The projects you add.** Cell runs `git` in your project folders, and a repository's own configuration can start commands. Do not add repositories you do not trust.
- **Macs with several users.** Messages reach Ghostex as command arguments, so other users of the same Mac could briefly see them in the process list.
- **Other people in your Tailscale network.** They can reach the page that asks for the code, but they cannot get past it without one.
- **Using it without Tailscale.** `cell service --lan` opens the hub to your Wi-Fi, where everything travels unencrypted, credential included. Only do this on a network you trust.

Found a security problem? Please report it privately with **Security → Report a vulnerability** on GitHub, not in a public issue.

## External services

Cell has no accounts, no ads and no usage statistics. Some features ask public services for data. Those services see your IP address and whatever the request needs.

| Feature | Service | What it sends |
|---|---|---|
| Weather, air quality, city search | Open-Meteo | the place |
| Lyrics | LRCLIB | details of the song that is playing |
| Exchange rates | Frankfurter | the currencies |
| Crypto prices | CoinGecko | the coins |
| News | Hacker News and the feeds you add | nothing else |
| Claude usage | Anthropic | the Claude Code sign-in already on your Mac, which never reaches your devices |
| GitHub widget | GitHub, through `gh` | your `gh` sign-in |

Ghostex, Tailscale and your agents have their own policies. Check their documentation.

## Sending alerts from scripts

Scripts on the Mac can reach the Plancia without a credential.

```sh
# A notice in the Notifiche (Notifications) widget
curl -d 'Build finished' localhost:8787/api/notify
curl -d '{"title":"CI","text":"All green","level":"ok"}' localhost:8787/api/notify

# A number or a short text in the Valore (Value) widget, under the key "visits"
curl -d 42 localhost:8787/api/push/visits
curl -d '{"value":"3.2 s","sub":"build","color":"#4ade80"}' localhost:8787/api/push/build

# Bring a section to the front: home, agents, deck, music or today
curl -X POST localhost:8787/api/goto/agents
```

`level` can be `info`, `ok`, `warn` or `err`. Cell keeps the last 50 notices and up to 100 values.

## Commands and options

| Command | What it does |
|---|---|
| `./install.sh` | Installs what is missing, starts the hub and connects your first device |
| `cell install` | The same, from any folder |
| `cell update` | Downloads the new version, installs anything new it needs and restarts the hub |
| `cell doctor` | Says what is there, what is missing and how to fix it |
| `cell pair` | Gives a code and a QR code to connect a device, and waits for it to connect |
| `cell devices` | Lists the connected devices |
| `cell revoke <name\|id\|all>` | Removes one device, or all of them |
| `cell open` | Opens Cell in this Mac's browser |
| `cell service` | Restarts the hub |
| `cell service --lan` | Also opens it to the local network ([read this first](#security)). `--no-lan` closes it again |
| `cell service:remove` | Stops the hub and removes it from login |

Without the `cell` command, write `bun run` instead from the project folder, for example `bun run pair`.

Put options in front of `cell service`, for example `HUB_PORT=9000 cell service`. They stay when you run `service`, `install` or `update` again. To remove one, leave it empty: `HUB_PORT= cell service`.

| Variable | What it changes | Default |
|---|---|---|
| `HUB_PORT` | http port | `8787` |
| `HUB_TLS_PORT` | https port, `0` to turn it off | `8443` |
| `WHISPER_MODEL` | dictation model file | `~/.config/cell-agent/whisper.bin` |
| `WHISPER_LANG` | dictation language | your Mac's language |
| `VOICE_MODEL` | Talk model, a file name in `~/.config/cell-agent/models` or a full path | Ministral 3 3B |
| `VOICE_CLAUDE_MODEL` | Claude model for the questions Talk passes on | `sonnet` |
| `VOICE_TTS_VOICE` | macOS voice for Talk | the best Italian one |
| `CELL_AGENDA_DIR` | calendar and diary folder | `~/Agenda` |
| `CELL_CONFIG` | devices and settings folder | `~/.config/cell-agent` |
| `GHOSTEX`, `HUB_TAILSCALE`, `WHISPER` | path to each program, if the hub cannot find it | |

If you change `CELL_CONFIG`, use it with the other commands too: `CELL_CONFIG=… cell pair`.

## Updating and uninstalling

To update:

```sh
cell update
```

It downloads the new version, installs anything new it needs and restarts the hub. Connected devices stay connected, and the page reloads by itself when you are not using it. If the Android app has changed, `cell update` tells you: only then do you need to rebuild it.

To remove everything:

```sh
cell service:remove
rm "$(brew --prefix)/bin/cell"                    # the cell command
rm -rf ~/.config/cell-agent ~/.cache/cell-agent   # devices, settings, dictation model
adb uninstall it.cellagent.shell                  # if you installed the Android app
```

Then delete the project folder. Your calendar and diary stay in `~/Agenda` until you delete them yourself. Ghostex, Tailscale and the other Homebrew programs stay: remove them with `brew uninstall` if you do not need them.

## Troubleshooting

Always start with `cell doctor`. The hub's log is at `~/Library/Logs/cell-hub.log`. Running `cell install` again breaks nothing: it only puts back what is missing.

| What you see | What to do |
|---|---|
| "Ghostex non è installato su questo Mac" (Ghostex is not installed on this Mac) | `cell install` |
| No sessions | Open Ghostex on the Mac and check that the agent shows up there |
| The page does not open | Check that Tailscale is on for both devices with the same account, and that the Mac is awake |
| The code is wrong or expired | Get a new one with `cell pair` |
| A device asks for a code again | It was removed, or not used for 90 days. Connect it again |
| The microphone does not start | Tap the microphone button: if the page is on `http`, it takes you to the right one. If `cell pair` shows no `https://…:8443` address, run `cell install` again: it takes you to enable the certificates |
| "sul Mac manca la dettatura" (dictation is missing on the Mac) | `cell install` |
| Dictation writes the wrong language | Set `WHISPER_LANG` |
| "L'interfaccia non è compilata" (the interface is not built) | `cell install` |
| `command not found: cell` | From the project folder: `./install.sh` |

While the Mac is plugged in, the hub keeps it awake. The display still turns off. On battery the Mac sleeps as usual, and Cell cannot reach it.

## Development

```sh
bun run dev     # interface with live reload on http://localhost:5173, plus the hub if it is not running
bun run test    # hub tests
bun run build   # type-checks and builds the interface
```

To try the development interface on an Android phone over the cable, keep `bun run dev` running and use `shell/android/build.sh dev`.

```
hub/             the server on the Mac (Bun, TypeScript)
  server.ts        routes
  access.ts        who can come in: devices, codes, origins
  gx.ts            how it talks to Ghostex
  cell.ts          the commands above
shell/web/       the interface (React, TypeScript, Vite)
  src/screens/     sessions, projects, files, Git, settings
  src/chat/        chat and composer
  src/board/       agents in landscape
  src/desk/        the rest of the Plancia: home, keys, music, today
  src/agenda/      calendar and diary
shell/android/   the Android app (Java, no Gradle)
```

Issues and pull requests are welcome. Run `bun run test` and `bun run build` before opening one, and say which Ghostex version you tried it with.

## Credits and license

- [Ghostex](https://github.com/maddada/Ghostex) does the hard part: it runs the agents.
- The Plancia was inspired by [PhoneBox](https://github.com/ersinkoc/phonebox) and the Elgato Stream Deck.
- Icons come from [Lucide](https://lucide.dev). Their license is in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

Cell is an independent project. It is not affiliated with Ghostex, Tailscale, Anthropic, OpenAI, Elgato or Apple.

Released under the [MIT License](LICENSE).
