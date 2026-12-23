# Cell

[English](README.md) · **Italiano**

Cell mette gli agenti di programmazione che girano sul tuo Mac su un iPad o su un telefono Android. Da lì vedi cosa stanno facendo, rispondi, approvi le richieste, apri il loro terminale, controlli le modifiche Git e guardi i siti che costruiscono.

Gira lo schermo in orizzontale e Cell diventa la **Plancia**: pagine di widget e tasti per gli agenti, la musica, l'agenda e il Mac.

Gli agenti restano sul Mac. Cell è il loro schermo e la loro tastiera.

> [!IMPORTANT]
> **Serve [Ghostex](https://ghostex.dev), installato e aperto sul Mac.** È Ghostex che avvia gli agenti (Claude Code, Codex e altri), tiene vive le sessioni e conserva le chat. Cell si appoggia a lui per tutto: senza Ghostex non ha niente da mostrare e non funziona. Ghostex è un progetto separato, di altre persone, gratuito e open source.

## Indice

- [Cosa puoi fare](#cosa-puoi-fare)
- [Come funziona](#come-funziona)
- [Cosa serve](#cosa-serve)
- [Installazione](#installazione)
- [Collegare un dispositivo](#collegare-un-dispositivo)
- [Primi passi](#primi-passi)
- [Funzioni facoltative](#funzioni-facoltative)
- [Widget e tasti](#widget-e-tasti)
- [Sicurezza](#sicurezza)
- [Servizi esterni](#servizi-esterni)
- [Mandare avvisi da script](#mandare-avvisi-da-script)
- [Comandi e opzioni](#comandi-e-opzioni)
- [Aggiornare e togliere](#aggiornare-e-togliere)
- [Se qualcosa non va](#se-qualcosa-non-va)
- [Sviluppo](#sviluppo)
- [Crediti e licenza](#crediti-e-licenza)

## Cosa puoi fare

**Seguire gli agenti**
- Vedi tutte le sessioni divise per progetto, con in cima quelle che ti aspettano.
- Leggi la chat, i comandi eseguiti e i subagenti avviati.
- Rispondi alle domande e approvi o neghi i permessi.
- Mandi un messaggio subito, lo metti in coda alla fine del turno o lo programmi. Può partire a un'ora precisa, oppure quando tutti gli agenti del progetto hanno finito.
- Alleghi immagini e file, citi i file con `@` e usi comandi e skill con `/`.
- Dai una password o una chiave a un agente che la chiede, senza che finisca nella chat.
- Avvii nuovi agenti e coordinatori, cambi modello ed effort dove l'agente lo permette, esporti una conversazione o la passi a un altro agente.

**Lavorare sui progetti**
- Apri il terminale vero di una sessione.
- Sfogli, cerchi e leggi i file del progetto.
- Usi Git: stage, commit, grafo della storia, rami, stash, fetch, pull e push. Le operazioni distruttive non ci sono, apposta: niente scarto delle modifiche, niente cancellazione dei rami, niente force push.
- Apri i siti accesi sul Mac, anche quelli che rispondono solo su `localhost`.

**Comandare la scrivania dalla Plancia**
- **Home**: ora, meteo, quote di Claude, stato del Mac, musica, agenti e programma di oggi in un colpo d'occhio.
- **Agenti**: ogni agente è una card. Toccala e si apre la vista divisa con chat, terminale, siti e file fissati.
- **Tasti**: pagine di tasti e widget che disponi tu.
- **Musica**: cosa suona sul Mac, con comandi, volume e testi.
- **Oggi**: il calendario e le cose da fare.

**Organizzare la giornata**
- Un'agenda con eventi, call, task, prompt e note, nelle viste lista, giorno, tre giorni, settimana e mese, con le ripetizioni.
- Un diario con una pagina per giorno.
- Tutto resta in una cartella del Mac, senza nessun account.

**Usare la voce**
- Detti messaggi e note. Li trascrive il Mac, in locale.

**Solo su Android**
- Le notifiche di sistema quando un agente ti aspetta o ha finito, con i pulsanti per consentire, negare o rispondere senza aprire Cell.
- Cell può fare anche da schermata Home del telefono e aprire le altre app.

## Come funziona

```
 iPad / telefono                         Mac
┌────────────────┐   Tailscale   ┌──────────────┐        ┌───────────┐        ┌────────────┐
│  Cell          │ ────────────▶ │  hub (Bun)   │ ─────▶ │  Ghostex  │ ─────▶ │  agenti    │
│  (pagina web)  │ ◀──────────── │  porta 8787  │ ◀───── │           │ ◀───── │  Claude, … │
└────────────────┘    cifrata    └──────────────┘        └───────────┘        └────────────┘
```

- **L'hub** (`hub/`) è un piccolo server sul tuo Mac. Serve l'interfaccia, controlla chi può entrare e parla con Ghostex.
- **L'interfaccia** (`shell/web/`) è una pagina web. Sull'iPad la aggiungi alla schermata Home e la usi come un'app.
- **L'app Android** (`shell/android/`) è facoltativa. Mostra la stessa pagina e aggiunge le notifiche e l'accesso alle app del telefono.
- **[Tailscale](https://tailscale.com)** collega i dispositivi e il Mac in una rete privata e cifrata, a casa e fuori. Non si apre nessuna porta su internet.

## Cosa serve

| Cosa | Perché | Come si ottiene |
|---|---|---|
| Un Mac Apple Silicon con macOS 15 o più recente | Lo chiede la versione attuale di Ghostex | |
| **Ghostex** | **Tutto** | Lo installa `./install.sh`, oppure [ghostex.dev](https://ghostex.dev) |
| Almeno un agente, per esempio Claude Code | Avere qualcosa da comandare | Segui la sua guida, poi provalo dentro Ghostex |
| [Tailscale](https://tailscale.com) sul Mac e su ogni dispositivo, con lo stesso account | Li collega | Sul Mac lo installa `./install.sh`. Sugli altri, l'app dallo store |
| Un iPad, un telefono con Android 14 o più recente, o un browser aggiornato | Lo schermo | |

Il resto lo installa `./install.sh`: [Homebrew](https://brew.sh), [Bun](https://bun.sh) e whisper.cpp per la dettatura.

**Versioni di Ghostex.** Usa Ghostex 13.6.0 o più recente. Abbiamo provato dal vivo la 13.6.0 e la 14.1.0, dalla creazione di agenti e terminali fino a risposte, code, allegati, file e Git. Cell è nato sulla 10.45.0 e lì funziona quasi tutto, ma quella versione non riesce a inviare la risposta alle domande con le scelte delle versioni recenti di Claude Code. Se con una versione più nuova qualcosa si rompe, apri una segnalazione e scrivi quale hai.

**iPhone.** La pagina si apre anche su iPhone, ma abbiamo provato davvero solo l'iPad.

## Installazione

Dal terminale del Mac:

```sh
git clone https://github.com/aFalkons/cell.git cell
cd cell
./install.sh
```

Installa quello che manca e salta quello che c'è già, quindi puoi rilanciarlo quando vuoi. In ordine:

1. **Homebrew e Bun.** Se manca Homebrew, ti chiede la password del Mac.
2. **Ghostex**, e lo apre.
3. **Tailscale.** Se non hai fatto l'accesso, apre l'app e aspetta che entri. Usa lo stesso account che userai sul telefono.
4. **I certificati HTTPS di Tailscale.** Servono per dettare, perché i browser danno il microfono solo alle pagine https. Apre la pagina di Tailscale e aspetta che premi **Enable HTTPS**. Si fa una volta sola. Il nome Tailscale del tuo Mac comparirà nel registro pubblico dei certificati: se preferisci non mostrarlo, prima cambia nome al Mac in Tailscale.
5. **L'interfaccia**: dipendenze e compilazione.
6. **La dettatura**: whisper.cpp e il suo modello, circa 570 MB. La voce viene trascritta sul Mac.
7. **Parla**: llama.cpp e un modello piccolo, circa 2 GB, per parlare a voce con Cell.
8. **I comandi della musica**: `media-control` e `switchaudio-osx`.
9. **Il comando `cell`**, che funziona da qualunque cartella.
10. **L'hub**, che si riaccende da solo a ogni accesso al Mac.
11. **Il primo dispositivo**: mostra un QR e aspetta che lo inquadri.

Quando aspetta te, Invio salta il passo. Alla fine ti dice cosa resta da fare a mano, se resta qualcosa.

**Prima di usare Cell, fai funzionare Ghostex.** Aggiungi un progetto, avvia un agente e mandagli un messaggio. Se l'agente risponde dentro Ghostex, Cell lo vedrà. Se non risponde, sistema prima quello: Cell non può rimediare.

## Collegare un dispositivo

Il primo lo collega `./install.sh`. Per gli altri:

```sh
cell pair
```

Compaiono un codice, un QR e gli indirizzi da aprire, e il comando aspetta che il dispositivo si colleghi. Il codice vale 5 minuti e una volta sola. Se scade, ne compare un altro.

Sul dispositivo serve Tailscale, acceso con lo stesso account del Mac.

### iPad, iPhone o un altro computer

1. Inquadra il QR con la fotocamera, oppure apri l'indirizzo `https://…ts.net:8443` e scrivi il codice.
2. Sull'iPad scegli **Condividi → Aggiungi alla schermata Home**. Da lì in poi apri Cell da quell'icona.
3. Se l'app sulla Home chiede di nuovo un codice, rilancia `cell pair`. iOS può tenere separati i dati di Safari e quelli dell'app.

### Il Mac stesso

```sh
cell open
```

### App Android (facoltativa)

Per ora la compili tu. Prima gli strumenti:

```sh
brew install openjdk@17
brew install --cask android-commandlinetools android-platform-tools
export JAVA_HOME=/opt/homebrew/opt/openjdk@17
sdkmanager --sdk_root="$HOME/Library/Android/sdk" "build-tools;34.0.0" "platforms;android-34"
```

Poi l'app:

```sh
shell/android/build.sh     # crea shell/android/build/cell-shell.apk
```

Attiva il debug USB sul telefono, collegalo col cavo e scegli:

```sh
adb install -r shell/android/build/cell-shell.apk   # la installa come un'app qualsiasi
shell/android/build.sh install                      # la installa e la imposta come schermata Home
```

Apri Cell sul telefono e scrivi l'indirizzo e il codice di `cell pair`.

Per tornare alla Home di prima, nelle impostazioni di Android apri **App → App predefinite → App Home**.

L'elenco delle app aperte funziona solo sui telefoni con il root (Magisk). Sugli altri il tasto non compare.

## Primi passi

- **In verticale** hai i progetti e le loro sessioni. Tocca una sessione per aprire la chat. Tieni premuta una riga per le altre azioni.
- **In orizzontale** hai la Plancia. La sua barra si trascina sul lato dello schermo che vuoi.
- In **Tasti** un tocco esegue il tasto sul Mac. Quelli delicati, come spegnere lo schermo, si tengono premuti. Con **Modifica** sposti, aggiungi o togli tasti e widget.
- L'aspetto si cambia in **Impostazioni → Aspetto**: sfondo, colore, forma delle icone e densità. Ogni dispositivo tiene il suo.
- Le altre voci di **Impostazioni** sono quelle di Ghostex. Se le cambi qui, cambiano sul Mac.

## Funzioni facoltative

| Funzione | Cosa serve |
|---|---|
| Dettatura e messaggi vocali | whisper.cpp, un modello e la pagina in https: li mette `./install.sh` |
| Parla: conversazione a voce | llama.cpp, un modello, la pagina in https e `xcode-select --install`: i primi due li mette `./install.sh` |
| Musica: cosa suona, e i comandi | `media-control`: lo installa `./install.sh` |
| Scelta dell'uscita audio | `switchaudio-osx`: lo installa `./install.sh` |
| Blocco schermo, luminosità, appunti condivisi | `xcode-select --install` |
| Widget GitHub | `brew install gh && gh auth login` |
| Widget Docker | Docker Desktop |

Per vedere cosa è acceso e cosa no: `cell doctor`.

### Dettatura

Servono due cose, e le mette tutte e due `./install.sh`: la pagina aperta in `https`, perché senza il browser non dà il microfono, e whisper.cpp con il suo modello, che trascrive sul Mac. Se ne manca una, il tasto del microfono ti dice quale e come rimediare.

L'audio viene trascritto sul Mac e non va mai a un servizio esterno.

**Di base usa la lingua del Mac.** Per un'altra, per esempio l'inglese:

```sh
WHISPER_LANG=en cell service
```

Con `auto` la riconosce ogni volta da sola.

### Parla

**Parla** sulla Plancia apre una conversazione a voce: tu parli, Cell risponde ad alta voce in una frase, e puoi interromperlo mentre parla; «fermati» lo zittisce. Serve per ragionare ad alta voce, chiedere come stanno gli agenti o muoverti in tutta l'app a voce:

- «fammi vedere gli agenti», «le mie prestazioni», «apri le impostazioni», «l'agenda di domani», «le modifiche di Cell» aprono quella schermata;
- «metti in pausa», «alza il volume», «spegni lo schermo» o il nome di un tuo tasto lo premono;
- «scrivi all'agente del kart: aggiungi un test per il timer» apre la chat, scrive il messaggio davanti a te e lo manda dopo un paio di secondi, se non dici «no» o «aspetta»; quando l'agente risponde, Cell te lo riassume in una frase.

Gira tutto sul Mac: ascolta il riconoscimento vocale di Apple, risponde un modello piccolo in locale (Ministral 3 3B, con llama.cpp), parla la voce di macOS. L'audio non esce dai tuoi dispositivi. Per una domanda più difficile di' «pensaci bene» o «chiedi a Claude»: Cell la passa a Claude Code con il tuo abbonamento e ti legge la risposta.

Serve la pagina in `https`, come per dettare, e Swift di `xcode-select --install`. La prima volta macOS scarica il suo modello per l'italiano. La voce è quella installata sul Mac: per una migliore scarica una voce italiana Migliorata o Premium in Impostazioni di Sistema, Accessibilità, Contenuti letti ad alta voce. Per ora parla solo italiano.

### Appunti condivisi

Sono spenti finché non li accendi nel widget **Appunti**, con un interruttore per ogni direzione. Cell salta quello che i password manager segnano come segreto e i testi che sembrano chiavi o token. Il testo copiato non viene mai scritto su disco né nel log.

Sull'iPad serve un tocco per prendere il testo copiato sul Mac, perché Safari non lascia che una pagina scriva negli appunti da sola.

## Widget e tasti

Ogni pagina di **Tasti** è una griglia di 6 colonne per 3 righe.

| Gruppo | Widget |
|---|---|
| Agenti | agenti, quote di Claude, oggi |
| Mac | musica, testi, volume, luminosità, stato, grafico, anello, disco e memoria, processi, output di un comando, tutte le app, in onda, appunti, dettatura |
| Tempo | orologio, orologio analogico, fusi orari, timer, Pomodoro, cronometro, quanto manca, avanzamento del giorno e dell'anno |
| Cielo | meteo, previsioni, sole e luna, qualità dell'aria |
| Agenda | prossimo impegno, mese |
| Personale | nota, checklist, contatore, respiro, citazione |
| Sviluppo | GitHub, Docker |
| Automazione | valore, notifiche (li riempiono i tuoi script) |
| Notizie | Hacker News, i tuoi feed RSS o Atom, cambi, criptovalute |
| Svago | adesivo, dado |

Un **tasto** può:
- aprire un'app o un indirizzo web
- lanciare un Comando Rapido di macOS o un comando del terminale
- comandare musica, volume, microfono e luminosità
- bloccare il Mac, metterlo in stop, spegnere lo schermo, o mostrare Mission Control, la scrivania o l'elenco delle app
- avviare un agente, o mandare un prompt già pronto a una sessione
- passare a un'altra pagina

Cell non chiede il permesso Accessibilità di macOS, quindi i tasti non possono premere combinazioni né incollare testo. Per quello usa un Comando Rapido.

## Sicurezza

**Chi entra in Cell ha in mano il tuo Mac.** Può scrivere agli agenti, aprire un terminale e leggere i progetti. Non esiste un accesso limitato, quindi collega solo dispositivi tuoi.

Cosa fa l'hub per proteggerti:

- **Risponde solo a Tailscale e al Mac stesso.** Le richieste da qualsiasi altra rete vengono rifiutate, anche dal Wi-Fi di casa.
- **Ogni dispositivo ha la sua credenziale.** La riceve con il codice, e gli script della pagina non possono leggerla. Se si è collegato via Tailscale, vale solo dal suo indirizzo Tailscale. Il Mac ne conserva solo l'impronta. Scade dopo 90 giorni senza uso.
- **Il codice non si indovina.** Vale 5 minuti, una volta sola, e si annulla dopo 5 tentativi sbagliati.
- **Gli altri siti non possono usarla.** Una pagina aperta nello stesso browser non può mandare comandi all'hub, e le anteprime dei tuoi siti girano isolate da Cell.
- **I nuovi collegamenti si vedono.** Un avviso mostra nome e indirizzo di ogni nuovo dispositivo.

Per vedere e togliere i dispositivi apri **Impostazioni → Dispositivi**, oppure:

```sh
cell devices
cell revoke iPad     # per nome o id
cell revoke tutti    # tutti i dispositivi
```

Un dispositivo tolto viene scollegato subito, terminali aperti compresi. **Se ne perdi uno, toglilo da qui e anche da Tailscale.**

Cosa resta a te:

- **I progetti che aggiungi.** Cell esegue `git` nelle cartelle dei progetti, e la configurazione di un repository può far partire dei comandi. Non aggiungere repository di cui non ti fidi.
- **I Mac con più utenti.** I messaggi arrivano a Ghostex come argomenti di un comando, quindi gli altri utenti dello stesso Mac potrebbero vederli per un attimo nell'elenco dei processi.
- **Le altre persone nella tua rete Tailscale.** Possono arrivare alla pagina che chiede il codice, ma senza codice non vanno oltre.
- **L'uso senza Tailscale.** `cell service --lan` apre l'hub al Wi-Fi, dove tutto viaggia in chiaro, credenziale compresa. Fallo solo su una rete di cui ti fidi.

Hai trovato un problema di sicurezza? Segnalalo in privato su GitHub, da **Security → Report a vulnerability**, non in una segnalazione pubblica.

## Servizi esterni

Cell non ha account, pubblicità né statistiche d'uso. Alcune funzioni chiedono dati a servizi pubblici. Quei servizi vedono il tuo indirizzo IP e quello che serve alla richiesta.

| Funzione | Servizio | Cosa manda |
|---|---|---|
| Meteo, qualità dell'aria, ricerca della città | Open-Meteo | il luogo |
| Testi delle canzoni | LRCLIB | i dati della canzone che suona |
| Cambi | Frankfurter | le valute |
| Criptovalute | CoinGecko | le monete |
| Notizie | Hacker News e i feed che aggiungi tu | nient'altro |
| Quote di Claude | Anthropic | l'accesso di Claude Code già presente sul Mac, che non arriva mai ai dispositivi |
| Widget GitHub | GitHub, attraverso `gh` | il tuo accesso di `gh` |

Ghostex, Tailscale e gli agenti hanno le loro regole: guarda la loro documentazione.

## Mandare avvisi da script

Gli script che girano sul Mac possono scrivere alla Plancia senza credenziale.

```sh
# Un avviso nel widget Notifiche
curl -d 'Build finita' localhost:8787/api/notify
curl -d '{"title":"CI","text":"Tutto verde","level":"ok"}' localhost:8787/api/notify

# Un numero o un testo breve nel widget Valore, con la chiave "visite"
curl -d 42 localhost:8787/api/push/visite
curl -d '{"value":"3,2 s","sub":"build","color":"#4ade80"}' localhost:8787/api/push/build

# Porta davanti una sezione: home, agents, deck, music o today
curl -X POST localhost:8787/api/goto/agents
```

`level` può essere `info`, `ok`, `warn` o `err`. Cell tiene gli ultimi 50 avvisi e fino a 100 valori.

## Comandi e opzioni

| Comando | Cosa fa |
|---|---|
| `./install.sh` | Installa quello che manca, accende l'hub e collega il primo dispositivo |
| `cell install` | Lo stesso, da qualunque cartella |
| `cell update` | Scarica la versione nuova, installa quello che serve in più e riaccende l'hub |
| `cell doctor` | Dice cosa c'è, cosa manca e come rimediare |
| `cell pair` | Dà un codice e un QR per collegare un dispositivo, e aspetta che si colleghi |
| `cell devices` | Elenca i dispositivi collegati |
| `cell revoke <nome\|id\|tutti>` | Toglie un dispositivo, o tutti |
| `cell open` | Apre Cell nel browser di questo Mac |
| `cell service` | Riaccende l'hub |
| `cell service --lan` | Lo apre anche alla rete locale ([prima leggi qui](#sicurezza)). `--no-lan` lo richiude |
| `cell service:remove` | Spegne l'hub e lo toglie dall'avvio |

Senza il comando `cell`, dalla cartella del progetto scrivi `bun run` al suo posto, per esempio `bun run pair`.

Le opzioni si scrivono davanti a `cell service`, per esempio `HUB_PORT=9000 cell service`. Restano anche quando rilanci `service`, `install` o `update`. Per toglierne una, lasciala vuota: `HUB_PORT= cell service`.

| Variabile | Cosa cambia | Di base |
|---|---|---|
| `HUB_PORT` | porta http | `8787` |
| `HUB_TLS_PORT` | porta https, `0` per spegnerla | `8443` |
| `WHISPER_MODEL` | file del modello per la dettatura | `~/.config/cell-agent/whisper.bin` |
| `WHISPER_LANG` | lingua della dettatura | quella del Mac |
| `VOICE_MODEL` | modello di Parla, un nome di file in `~/.config/cell-agent/models` o un percorso intero | Ministral 3 3B |
| `VOICE_CLAUDE_MODEL` | modello di Claude per le domande che Parla gli passa | `sonnet` |
| `VOICE_TTS_VOICE` | voce di macOS per Parla | la migliore in italiano |
| `CELL_AGENDA_DIR` | cartella di agenda e diario | `~/Agenda` |
| `CELL_CONFIG` | cartella di dispositivi e impostazioni | `~/.config/cell-agent` |
| `GHOSTEX`, `HUB_TAILSCALE`, `WHISPER` | percorso di ogni programma, se l'hub non lo trova | |

Se cambi `CELL_CONFIG`, usalo anche con gli altri comandi: `CELL_CONFIG=… cell pair`.

## Aggiornare e togliere

Per aggiornare:

```sh
cell update
```

Scarica la versione nuova, installa quello che serve in più e riaccende l'hub. I dispositivi restano collegati e la pagina si ricarica da sola quando non la stai usando. Se è cambiata l'app Android, `cell update` te lo dice: solo allora va ricompilata.

Per togliere tutto:

```sh
cell service:remove
rm "$(brew --prefix)/bin/cell"                    # il comando cell
rm -rf ~/.config/cell-agent ~/.cache/cell-agent   # dispositivi, impostazioni, modello della dettatura
adb uninstall it.cellagent.shell                  # se avevi installato l'app Android
```

Poi cancella la cartella del progetto. Agenda e diario restano in `~/Agenda` finché non li cancelli tu. Ghostex, Tailscale e gli altri programmi di Homebrew restano: se non ti servono, toglili con `brew uninstall`.

## Se qualcosa non va

Comincia sempre da `cell doctor`. Il log dell'hub è in `~/Library/Logs/cell-hub.log`. Rilanciare `cell install` non rompe niente: rimette solo quello che manca.

| Cosa vedi | Cosa fare |
|---|---|
| «Ghostex non è installato su questo Mac» | `cell install` |
| Nessuna sessione | Apri Ghostex sul Mac e controlla che l'agente compaia lì |
| La pagina non si apre | Controlla che Tailscale sia acceso su tutti e due i dispositivi con lo stesso account, e che il Mac sia sveglio |
| Il codice è sbagliato o scaduto | Fanne uno nuovo con `cell pair` |
| Un dispositivo chiede di nuovo il codice | È stato tolto, o non si usava da 90 giorni. Ricollegalo |
| Il microfono non parte | Tocca il tasto del microfono: se la pagina è in `http` ti porta a quella giusta. Se `cell pair` non mostra un indirizzo `https://…:8443`, rilancia `cell install`: ti porta ad attivare i certificati |
| «sul Mac manca la dettatura» | `cell install` |
| La dettatura scrive nella lingua sbagliata | Imposta `WHISPER_LANG` |
| «L'interfaccia non è compilata» | `cell install` |
| `command not found: cell` | Dalla cartella del progetto: `./install.sh` |

Finché il Mac è attaccato alla corrente, l'hub lo tiene sveglio. Lo schermo si spegne comunque. A batteria il Mac va in stop come sempre, e Cell non lo raggiunge.

## Sviluppo

```sh
bun run dev     # interfaccia con ricarica automatica su http://localhost:5173, e l'hub se è spento
bun run test    # i test dell'hub
bun run build   # controlla i tipi e compila l'interfaccia
```

Per provare l'interfaccia in sviluppo su un telefono Android col cavo, lascia acceso `bun run dev` e usa `shell/android/build.sh dev`.

```
hub/             il server sul Mac (Bun, TypeScript)
  server.ts        le rotte
  access.ts        chi può entrare: dispositivi, codici, origini
  gx.ts            come parla con Ghostex
  cell.ts          i comandi qui sopra
shell/web/       l'interfaccia (React, TypeScript, Vite)
  src/screens/     sessioni, progetti, file, Git, impostazioni
  src/chat/        chat e composer
  src/board/       gli agenti in orizzontale
  src/desk/        il resto della Plancia: home, tasti, musica, oggi
  src/agenda/      agenda e diario
shell/android/   l'app Android (Java, senza Gradle)
```

Segnalazioni e pull request sono benvenute. Prima di aprirne una lancia `bun run test` e `bun run build`, e scrivi con quale versione di Ghostex l'hai provata.

## Crediti e licenza

- [Ghostex](https://github.com/maddada/Ghostex) fa la parte difficile: fa girare gli agenti.
- La Plancia è ispirata a [PhoneBox](https://github.com/ersinkoc/phonebox) e allo Stream Deck di Elgato.
- Le icone sono di [Lucide](https://lucide.dev). La loro licenza è in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

Cell è un progetto indipendente. Non è affiliato a Ghostex, Tailscale, Anthropic, OpenAI, Elgato o Apple.

Distribuito con [licenza MIT](LICENSE).
