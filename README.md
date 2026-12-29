# Flicks

A liquid glass movie player for the videos in your Google Drive, made for the iPhone home screen (iOS 17.1 or later).

- Plays MKV, MP4, MOV, WebM and TS straight from Drive, without converting or downloading the whole file
- Remembers your spot in every movie and episode, on every device you connect
- Finds covers, descriptions and episode names, and lets you choose the right title when a file name is unclear
- Sound tracks, text subtitles (inside the file or an `.srt` beside it), speed, picture in picture

## Put it online
1. Settings → General → Danger Zone → Change visibility → **Public** (free GitHub Pages needs this; there is nothing private in the code)
2. Settings → Pages → Branch: **main**, folder **/ (root)** → Save
3. After a minute, open the address it shows in Safari → Share → **Add to Home Screen**

The app walks you through connecting Google Drive. Your Drive link is stored only on your phone, never in this repo.

## Finding titles
`match.js` reads the file name (title, year, season, episode, absolute numbers like `- 087`) and ignores tags like `[1080p]`. Everything is sorted automatically: exact names first, then best guesses for misspellings and fan edits, then the folder name. Best guesses can be checked from a card on Home. Anything unknown is kept under its own name and looked up again weekly.

- Episode numbers that run on across seasons are placed using the show's real season lengths. `005.5` goes right after `005`.
- If an episode has more than one copy, the highest version (`V3` over `V2`), then the newest upload, is shown. Nothing in Drive is changed or deleted.
- Misspelled titles are also looked up on TVmaze and Wikipedia; only the title is sent.
- Your own covers are stored on the phone only.

## When a video won't play
The app tries four ways of reaching Drive, then converted sound, then no sound. If all fail, the small grey line under the message says why.

## iPhone Duo
The layout follows the screen as you fold and unfold, and playback carries on. Open sideways, a show has its story on the left page and episodes on the right. Upright, the picture takes the top half and the controls the bottom half.

## Updates
Push to `main` and every installed copy refreshes itself: on launch, when you come back to it, or within about 10 minutes. It waits until nothing is playing. Spots, covers and settings are stored separately on the phone, so updates don't touch them.

Keep the IndexedDB name `matinee`, its `kv` store and the shapes of `m` and `p` in `app.js` the same, or convert old data when changing them.

## How it works
`engine.js` reads the file in small pieces, takes the video and sound out of the MKV unchanged and hands them to Safari as fragmented MP4. DTS and TrueHD sound is decoded on the phone and folded to stereo. `link.gs` is the script you paste into your own Google account.

The full-screen handling on iPhone Duo follows measurements shared by [iphone-duo-pwa-fix](https://github.com/dexedrne/iphone-duo-pwa-fix) and [coder/xum](https://github.com/coder/xum/pull/7976).

The app used to be called Matinee, and its address and stored data still use that name on purpose.

Built on [Mediabunny](https://mediabunny.dev) (MPL-2.0, in `vendor/`). Titles and covers come from Cinemeta.
