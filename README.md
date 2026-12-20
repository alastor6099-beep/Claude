# Jarvis (mobile PWA)

Voice assistant for your phone. Talk to it, it talks back, and it can set timers/alarms, add calendar events, give directions and call/text buttons, search the web, and control your smart home through Home Assistant.

## Run it
It needs HTTPS (for the microphone and install-to-home-screen). Easiest free options:
- **Netlify Drop**: go to app.netlify.com/drop and drag this folder in.
- **GitHub Pages / Cloudflare Pages**: upload these files to a repo and enable Pages.

Open the URL on your phone, then:
- **iPhone (Safari)**: Share > Add to Home Screen.
- **Android (Chrome)**: menu > Install app.

Open Settings (gear), choose a provider. **Gemini (free tier)**: get a free key at aistudio.google.com. **Claude**: paid key from console.anthropic.com. Keys stay on your phone.

## Use it
- Tap the orb and speak. Tap it while Jarvis talks to interrupt.
- **Wake: on** listens for "Jarvis" (or "hey Jarvis"). Keep the app open with the screen on.
- Optional Home Assistant: add your URL and a long-lived token in settings. Add this site's address under `http: cors_allowed_origins` in Home Assistant's configuration.

## Limits of a web app
- No always-on wake word: browsers stop listening when the app is closed or the screen locks.
- Alarms and timers only ring reliably while the app is open (notifications help but are not guaranteed).
- It can't place calls, send texts or read your messages. It shows a button you tap.
- Speech recognition: Chrome (Android) and Safari (iOS) send audio to Apple/Google servers.
- The API key lives in your browser, so use a key with a spending limit and don't share your copy of the site.

A native Android/iOS app would remove the first three limits. That's the next step if you want it.
