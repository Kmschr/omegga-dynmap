# omegga-dynmap

Live web map for your Brickadia server, in the style of Minecraft's Dynmap.
Hosts a standalone website (separate from the omegga web UI) that renders the
active world top-down with live player markers.

Rendering is done client-side with the WebGL/WASM renderer from
[BrickCartographer](https://github.com/Kmschr/BrickCartographer) — the browser
downloads the world's `.brdb` and renders it locally, so the game server does
no image work.

## Install

`omegga install gh:Kmschr/dynmap`

## How it works

- The plugin hosts an HTTP server on the configured port (default `8480`).
- `GET /api/world` serves the active world's `.brdb` (newest world file, or a
  configured one). Clients revalidate with ETags and only re-download when the
  world has been saved.
- `GET /api/players` returns live player positions polled from the game.
- If `save-interval` is set, the plugin periodically runs a world save so the
  map stays fresh for viewers.

Only worlds in the modern `.brdb` format are supported (Brickadia's active
format). Legacy `.brs` saves are not searched for.

## Config

| option | default | description |
| - | - | - |
| `port` | `8480` | port for the map website |
| `world` | *(blank)* | world name to display; blank picks the most recently modified world |
| `save-interval` | `5` | minutes between automatic world saves (`0` disables) |
| `player-poll-interval` | `2` | seconds between player marker updates |

## Commands

- `!dynmap` — whispers the map port to the player

## Notes

- The world file is read while Brickadia may be writing to it. Saves are
  SQLite transactions so this is almost always fine; in the rare case a
  download is torn, the client just retries on its next refresh.
- `public/pkg/` is a prebuilt copy of the BrickCartographer WASM package
  (built with `npm run wasm` in that repo, requires its `centroid()` getter).
