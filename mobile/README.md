# PacedMind mobile companion

This is the iOS/Android native project for testing the hosted planner. It uses Expo and React Native WebView, with native navigation, a share sheet, Android back handling and connection recovery. It does not run Node, SQLite, Claude Code or Codex on a phone. Agents still run on the account's computers.

**This is a development scaffold, not a submission-ready app.** [Store readiness](../stores/README.md) records remaining engineering and account requirements. In particular, device testing of authentication, native notifications, account deletion with a subscription, and Apple's minimum functionality review remain open. Existing PWA web push is not an implementation of native push.

## Run and validate

Use Node 22.13 or newer (the Expo SDK and React Native requirements also apply):

```sh
cd mobile
npm ci
npm run check
npm run bundle
npx expo install --check
npx expo start
```

`bundle` builds JavaScript bundles for both mobile platforms. It does not compile Swift/Kotlin, create a signed binary or prove that a device works. `npm run android` needs an Android SDK/JDK and an emulator or device. `npm run ios` needs a Mac, Xcode and CocoaPods. `npm run prebuild` generates the ignored native projects from the checked-in configuration. Preserve intentional native changes as Expo config plugins before regenerating them.

The default origin is `https://app.pacedmind.com`. Set `PACEDMIND_MOBILE_ORIGIN` to an HTTPS staging origin for testing; paths, credentials, queries and cleartext origins are rejected. Test with a dedicated account. Do not put credentials or Supabase tokens in Expo configuration: it ships to every user.

The root `npm run icons` generates mobile icons from the existing brand geometry. The approved source image stays unchanged. The iOS asset is opaque at 1024 × 1024; the Android foreground leaves room for launcher masks.

## Authentication and navigation

The planner retains its normal HttpOnly cookie session in the app's WebView. There is no JavaScript message bridge, token injection, filesystem access, camera or geolocation permission; the microphone is used for voice notes only (below), by the app's own screens and never by a WebView. The server identifies `PacedMindNative/1.0` only to show account status without purchase controls; this marker never authorizes access.

Only the configured HTTPS origin stays in the planner's WebView (Execute's has its own policy, below). External HTTPS pages ask before opening the system browser. Other protocols, credential-bearing URLs and local files are blocked. The share sheet strips queries and fragments and accepts only planner routes, so it cannot export a sign-in callback.

Google sign-in and email confirmation/recovery open the system browser. The return URL includes `native=1`: the hosted callback sends it to `/auth/native` without exchanging the authorization code. Its **Open PacedMind** link returns that short-lived code through `pacedmind://auth/callback`. The native handler accepts only that exact route, rejects token fields, and loads the configured HTTPS callback without `native=1`; only the WebView has the HttpOnly PKCE verifier cookie needed to exchange the code. Session/access/refresh tokens never cross the custom scheme. The scheme cannot establish a session without a matching verifier, even if another app intercepts the authorization code.

This requires deploying the matching hosted callback and allowing the native-marked callback URL in Supabase's redirect allowlist. Test OAuth success/cancellation, verification/recovery emails, expired/replayed codes and killed-app returns on real devices. The custom scheme needs a native development or preview build; Expo Go does not register PacedMind's scheme. Verified universal/app links remain future hardening and need owner-controlled domain association files and signing identities.

## Home, lists and your agents

Home, Inbox and Upcoming are the app's own screens, from the hosted app's mobile API (`src/server/mobile.ts`, `src/app/api/mobile/`): `home` (today, the calendar, and what the agents wait for you about: questions and permissions to answer here, sessions waiting in their terminal, finished ones with a report; `Server-Timing` says where its time went), `list?which=inbox|upcoming`, `tasks` (quick add) and `tasks/<id>` (check off), and `answer` (an agent's question or permission, with a current two-factor code where the account asks for one). The phone keeps the last copy of each (`api.js`), so they open at once and offline. Other pages of the planner slide in over them in a WebView, which shows the page's shape until it's there; one hidden view loads a page after start so the first one you open finds the web engine warm.

The app's own controls float over the page in glass, in black, grey and white only (`theme.jsx`): a round menu button at the top left, the tabs as bare icons at the foot, with a pill under the one you're on that is pulled to the next like a drop (`tabbar.jsx`: its front edge goes first, its back edge follows), and over them on Home a bar that adds a task, with a microphone at its end for a voice note: a tap opens a box over the keyboard, which is up at once (`newtask.jsx`), with the title and four quiet chips under it for the day (today unless you change it), where it goes (Inbox, an area or a project), its priority and who does it; a chip's list opens inside the box. Everything else about a task is set in the planner. The app draws under the phone's status bar, and the menu (`menu.jsx`) frosts the whole screen over, the status bar's strip too, and lists the app's places, the planner's lists and your areas, each with its picture or icon and how much is open in it, with **New task** and Settings at its foot. An area opens as a page of its own (its projects and its to-dos). Every page has the same top (`Page` in `ui.jsx`): a round button back, the page's name in the middle, its actions at the right, and its content on rounded cards. Home puts one task in focus above the calendar and **Up next**: today's other tasks, then the coming days' from the Upcoming list (`list?which=upcoming`, under **Later**, each with its day). Tap another task to focus it, or **Show all** to bring the rest in, one after another, as a grid (a list on narrow screens or with large text). The order menu puts the planner’s order, priority or time first for the current day on this screen. The focused task keeps the three swipes and quiet buttons for Tomorrow, Execute and Done. Tap the count for the full list. **Today in dots** in More replaces the date heading with the dot display.

**Done** and **Tomorrow** offer six seconds to undo the change before the phone saves it. In the calendar, a tap on an activity shows it, and **Edit** changes its title, day, start and length in steps of 15 minutes, or deletes it (`/api/mobile/events/<id>`; one that repeats or comes from Google Calendar keeps its day and time, which the planner changes). A project's menu hides it or, after asking, deletes it; its tasks stay in its area (`/api/mobile/projects/<id>`). Completed tasks fade out of Inbox and other open-task lists. From Home or a task's details, **Execute** offers the selected computer's agent accounts and their models. Home keeps a task out of the queue while its start request is pending or its session is running.

**Notes** is a tab of its own (`notes.jsx`, `/api/mobile/notes`): what you wrote before it was a task, as cards by day, newest first, with **All**, **Not sorted** and **Voice** over them. The bar at the foot writes a new one in a box over the keyboard; closed without saving, the text waits as a draft until the app closes. A card's **Make tasks** makes one task for each list item that isn't checked off, or one from the whole note, and the card then lists them. A tap opens the note: its Markdown drawn (`markdown.jsx`, parsed by `markdown-parse.cjs`: headings, lists with check boxes you can tick, quotes, code, tables, links that ask before they leave the app), where it's sorted (a tap sorts it into a project or an area), its tasks, and a menu that edits or deletes it. On a PacedMind from before notes the tab says so.

**Voice notes** (`voice.jsx`): the microphone in the bar records one on a screen of its own: a shape over the time, the words as they're written down under it, and two buttons: throw it away, or done. It's written down while you speak (`voice-live.js`, `voice-pcm.cjs`): the microphone's sound (`expo-audio`'s stream, 16-bit mono at 24 kHz, a tenth of a second at a time) goes to OpenAI's live transcription (`gpt-live-transcribe` over a WebSocket), each pause ends a stretch that then gets its final wording, and the take's text is the stretches in order. When that connection doesn't open or hold, the same sound is sent once as a WAV file instead (`/v1/audio/transcriptions`, `gpt-transcribe`, else `whisper-1`), and where the phone gives no stream the recorder's m4a is. The shape is your voice's level with nothing added and the room left out (`meter` in `voice-pcm.cjs`: the sound in the band speech is in, in decibels over the room's own level, which the meter keeps as the sound's lowest lately; each tenth of a second drawn through its four parts, up at once and down in a sixth of a second): a ring of fine threads that lie on one another as one circle in silence and are pulled apart into a twisted ribbon by your voice; the place a word lands travels around the ring, faster the louder you are, with the last half second trailing behind it, and after each pause the ribbon spreads another way (`voice-ring.jsx`), or, when Home shows today in dots, a field of dots your voice runs across as bars (`voice-dots.jsx`); both are one Skia canvas like the dot display. OpenAI is told the language you speak: the phone's own unless you choose another under More → Voice notes (**Detect** has it guessed, which goes wrong on short notes). Done keeps the text as a note marked **Voice**, which opens.

**Agent** (the pill under the title, off until you turn it on, kept for the next note; `voice-agent.js`, `voice-route.cjs`): with it on, the text is sorted first by one of OpenAI's small models (`gpt-6-luna`, with your key; only the text and today's date go to it): plain to-dos become tasks at once (with the day and time you said), a thought stays the note, and anything else goes to an agent on the computer this phone is paired with for Agents (`POST /pacedmind/voice` on its Execute port, `src/server/execute/voice.ts`), as a conversation of its own in Execute there, in the **Mobile** group. The screen says what became of it (the tasks made, or which agent has it, with **Open chat**), the note shows the agent's row (how far its conversation is; a tap opens it in Agents), and a note's menu hands any note to an agent the same way. When the sorter doesn't answer, the agent gets it. The microphone in the box you write a note in does the same into that note. It works with your own OpenAI API key, set once in More → **Voice notes**, checked with OpenAI and kept in the phone's secure store (`expo-secure-store`); it's removed there too. The sound (ten minutes at most) goes from the phone straight to api.openai.com, without the account's cookies; a recording made for it is deleted once it's text or you discard it; PacedMind's server gets only the text. Recording needs the microphone permission, which the phone asks for at the first note, and stops when the app leaves the screen, writing down what was said until then. Nothing records in the background: the app has no foreground service and no background audio mode.

## Execute on your computer

The **Agents** tab shows the agent threads on one of your computers and starts new ones there: T3 Code's web app, served by T3's server that PacedMind runs on that computer. Sessions are those threads, so the app has no Sessions tab.

Not paired yet, it lists your computers (`computers.jsx`, `/api/mobile/computers`): pick one and the phone asks it through your account, the way another computer does (`src/server/execute/phone.ts`). The phone makes an X25519 key for the request and keeps it in memory; the computer decides by its setting for requests from elsewhere (it may ask you there, and a two-factor code is asked for here when it wants one) and answers with T3's one-time code sealed to that key, which only the phone opens (`pairing-crypto.cjs`, tested against the server's sealing in `tests/pairing.test.cjs`). The view then pairs at the address the phone reaches, its tailnet's first. The computer needs Execute on your other computers on (Settings → General), and the phone the same Wi-Fi or Tailscale on both.

Or with a code: on the computer, open PacedMind → **Devices** (the foot of the sidebar) → **Show pairing code**, or Settings → General → Execute → **Pair a computer** (`src/lib/pair-code.ts`), and on the phone choose **Use a pairing code instead** (an older pairing link, `http://192.168.1.5:3999/pair#token=…`, works too).

The app accepts only such a pairing for a private address (`executePairing`, `readPairCode` and `sealedPairing` in `navigation.cjs`), keeps only the computer's address and name (in `expo-secure-store`; T3's session is a cookie in the Execute view), and the Execute view stays on that one address. The computer picker above the thread list switches computers, and **Archived** opens their older threads. Holding the Execute tab also offers reload and forget. If the computer can't be reached, **Connect Tailscale** calls the Android client's Connect action or offers to run an iPhone shortcut named **Connect Tailscale**. On the iPhone, create the shortcut with Tailscale's **Connect** action once. Execute retries when you return to PacedMind. Android allows cleartext and iOS local networking for the paired connection (see SECURITY.md).

## Native builds

After reserving the package/bundle IDs and linking an Expo project, set the public values described in `.env.example`. Keep IDs stable after the first upload. EAS project linking and account enrollment are owner actions; this checkout does neither automatically.

`eas.json` has internal preview builds (Android APK and iOS simulator) and production builds (Android AAB, iOS device archive). There is deliberately no auto-submit configuration. From `mobile/`:

```sh
npx eas-cli@24.8.0 build --platform android --profile preview
npx eas-cli@24.8.0 build --platform ios --profile preview
```

These commands send the project to Expo's build service and may incur account usage; alternatively build locally with the native toolchains. They are instructions, not actions performed by this change. Check all remaining prerequisites before production builds:

```sh
node ../scripts/check-store-readiness.mjs --platform mobile --strict
```

The strict check intentionally fails while release prerequisites remain. Nothing here publishes an app, creates a store account, enables production billing or sends notifications.
