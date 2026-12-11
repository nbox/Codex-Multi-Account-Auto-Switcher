# FFmpeg in Switcher

The Electron 42.11.16 runtime includes a shared FFmpeg library. The macOS library identifies
itself as LGPL 2.1 or later. [License text](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/f45bab87ce4c5fafc67fd53fcde777578d01bfa0/COPYING.LGPLv2.1).

Switcher redistributes Electron's prebuilt runtime; it does not compile or patch FFmpeg itself.
These are the upstream inputs for that Electron version:

- [Electron dependency manifest](https://github.com/electron/electron/blob/v42.11.16/DEPS) pins Chromium 148.0.7778.280.
- [Chromium dependency manifest](https://chromium.googlesource.com/chromium/src/+/refs/tags/148.0.7778.280/DEPS) pins [FFmpeg source](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/f45bab87ce4c5fafc67fd53fcde777578d01bfa0).
- [Electron FFmpeg patches](https://github.com/electron/electron/tree/v42.11.16/patches/ffmpeg) and [patch manifest](https://github.com/electron/electron/blob/v42.11.16/patches/config.json).
- [Electron release build settings](https://github.com/electron/electron/blob/v42.11.16/build/args/release.gn) and [build instructions](https://github.com/electron/electron/blob/v42.11.16/docs/development/build-instructions-gn.md).

These references identify the upstream inputs. They are not a Switcher-hosted source bundle
or a claim that the exact binaries have been reproduced. See the [FFmpeg redistribution checklist](https://www.ffmpeg.org/legal.html#License-Compliance-Checklist).
