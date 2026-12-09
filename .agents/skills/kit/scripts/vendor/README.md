# WebSocket client

`ws-client.cjs` bundles the client entry point of [ws 8.23.1](https://www.npmjs.com/package/ws/v/8.23.1) for copy-only Node.js 20+ installations. Its MIT license is in `ws-LICENSE`. Codex's local daemon proxy carries WebSocket frames over stdio.

The npm tarball integrity is `sha512-1rzWDSN0NOi3tpwgHsQExjWRoKUGtjCkJ2gZRaaRtzhYLboMytOI9pj9PU7yCgY37auqdd4OyLofZDbkeuZmPA==`. To reproduce the bundle, install those sources and esbuild 0.28.2 in a temporary directory and run the following there.

```sh
esbuild node_modules/ws/lib/websocket.js --bundle --platform=node --target=node20 --format=cjs --minify-syntax --define:process.env.WS_NO_BUFFER_UTIL=true --define:process.env.WS_NO_UTF_8_VALIDATE=true --external:bufferutil --external:utf-8-validate --outfile=ws-client.cjs
```

The two compile-time flags remove native addon loading. When updating, verify every remaining `require()` references a Node built-in and copy the upstream license alongside the bundle.
