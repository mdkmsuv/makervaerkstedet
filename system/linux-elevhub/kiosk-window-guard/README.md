# Matchbox per-window close guard

This directory contains a small Debian Matchbox Window Manager 1.2.2+
git20200512 patch for the Elevhub kiosk. When both environment variables below
match a normal application window's `WM_CLASS` instance and class, Matchbox
routes the close button and WM close paths (including Matchbox Alt+F4) to the
toolbar's save/discard/continue flow. It sets `_ELEVHUB_FINISH_REQUEST` on the
root window; `browser_close_guard.py` receives it and requests one local
toolbar finish operation. The WM never kills the protected client.
Transient/dialog windows are exempt even if
they have the same `WM_CLASS`, so Chromium file and save dialogs remain
closable.

The matching pupil container also omits its redundant window titlebar. This
is decided after window type and transiency detection, before its first
configure/reparent. The ordinary dock reservation still applies, so the
pupil toolbar remains visible above the content. Other application windows
and dialogs retain their themed titlebars and close buttons; Matchbox still
starts with `-use_titlebar yes`.

```text
MB_BLOCK_CLOSE_INSTANCE=usr_local_share_elevhub_start.html
MB_BLOCK_CLOSE_CLASS=Chromium
```

Chromium's own Ctrl+W, Ctrl+Shift+W and Ctrl+Shift+Q shortcuts are handled by
the separate browser guard. This Matchbox patch owns WM-level close
requests and the protected container's decoration; it does not install global
key grabs.

The source is Debian's `1.2.2+git20200512-2` package. The upstream source
archive is retained in `matchbox-source/` and has SHA-256
`a0d869dd182b8e31cd67bd4425db48f66ada4f4163e57b9b796304f5a022abcd`.
Debian's copyright and licensing notice is copied to `debian-copyright`.

## Build

Run `build.sh` in a Debian/Ubuntu environment with the Matchbox build
dependencies installed. It does not fetch anything. It extracts a temporary
copy from the retained source, applies `matchbox-close-guard.patch`, runs the
Autotools build, and writes only the finished executable to `bin/`.

The titlebar/finish-request candidate built on Debian 13 (GCC 14.2.0) using
`build.sh` has SHA-256
`322bd1730076720a371fbf0b883b0f20babd4d1e2a367415c0a595e14966ddc8`.
Compiler prefix mapping removes the random extraction path from its debug
information. Two independent builds using that toolchain produced identical
bytes. Other toolchain versions can produce a different binary hash.

The focused Xvfb probe is `tests/test_close_guard.py`; it is run by the parent
integration workflow with a private, authenticated display.
It checks the container's geometry and dock hit target, visible titlebars
and normal closing for other app classes and both transient/typed dialogs,
and the protected container's EWMH/Alt+F4 finish requests.
