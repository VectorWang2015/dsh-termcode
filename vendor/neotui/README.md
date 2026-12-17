# NeoTUI wire client

Unmodified subset of [dsh-neotui 0.6.0](https://www.npmjs.com/package/dsh-neotui/v/0.6.0), copyright (c) 2026 edabchann. Keep the [MIT license](LICENSE) with redistributed copies.

The ESM entry point [src/api.js](src/api.js) imports only [HTTP helpers](src/transport/http.js) and the [workspace feed](src/transport/workspaces.js). It uses Node.js >=22 built-ins, including fetch and WebSocket. No npm runtime dependencies or upstream UI are needed. The upstream package root does not export this internal entry point.

## Reproducing this subset

- [Source revision](https://github.com/edabchann/dsh-neotui/tree/840e855a2cc3d4583e40f3a029c1dd8bce61250c) per npm `gitHead`.
- [Registry tarball](https://registry.npmjs.org/dsh-neotui/-/dsh-neotui-0.6.0.tgz), npm `dist.integrity`: `sha512-4zi8+bi/UEbPXfcS+l3AO86xPLk4AbEbooDD5LhmcgUVa9sbA8jm/HfM+xYINBKtJK57iu9hLCM9esGM8pk+2A==`.
- Verify the archive against that digest, then copy only the three modules linked above and the license, stripping the `package/` prefix. Before upgrading, recheck the import graph and the host protocol compatibility.
