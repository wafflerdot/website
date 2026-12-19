# waffler.win

Personal bio-link site built with Astro and deployed as static assets on Cloudflare Workers.

## Stack

- Astro 7 (`output: 'static'`)
- Plain CSS and TypeScript (no UI framework)
- Cloudflare Workers static assets (`wrangler.jsonc`)

## Development

Requires Node.js `>= 22.23.4`.

```sh
npm install
npm run dev
```

Available scripts:

| Command           | Description                                        |
| ----------------- | -------------------------------------------------- |
| `npm run dev`     | Start local dev server at `http://localhost:4321`  |
| `npm run build`   | Build static output into `./dist/`                 |
| `npm run preview` | Preview the production build locally               |
| `npm run deploy`  | Build and deploy to Cloudflare Workers via Wrangler |

## Project Structure

```text
public/
  audio/          .opus tracks for the music player
  images/         background, avatar, and track cover assets
src/
  config/
    profile.ts    profile text, links, Discord settings, and playlist
  components/
    ProfileCard.astro
    DiscordCard.astro
    SocialIcons.astro
    MusicPlayer.astro
  layouts/
    Layout.astro  page shell, metadata, and animated backdrop
  pages/
    index.astro
    404.astro
  scripts/
    audioPlayer.ts
  styles/
    global.css
```

## Configuration

Most site content lives in `src/config/profile.ts`:

- Profile display name, bio, location, avatar, and website link
- Background image/video path, blur, and brightness
- Discord profile link, custom avatar, and optional Lanyard status lookup
- Social links (Discord, Twitch, GitHub, Steam)
- Audio track list (`public/audio/`), autoplay toggle, and optional `clickToEnter` overlay

## License

BSD 3-Clause. See [LICENCE](LICENCE).
