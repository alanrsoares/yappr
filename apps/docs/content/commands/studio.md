+++
title = "studio"
description = "A local web page to speak, clone and design voices, and to compare takes."
weight = 9

[extra]
icon = "voice"
example = "yappr studio"
usage = "yappr studio [--port <n>] [--no-open]"
+++

`studio` opens a page in your browser that works against your yappr server.
It needs the server to be running (`yappr serve` or `yappr service install`).

<img class="shot shot-light" src="../../studio-light.png" alt="Yappr Studio: a voice speaks a script while its words light up" width="2560" height="1440" />
<img class="shot shot-dark" src="../../studio-dark.png" alt="Yappr Studio: a voice speaks a script while its words light up" width="2560" height="1440" />

Every voice has its own face and colour, taken from its id. Its mouth moves with
the loudness of the audio, and the script lights up while the voice speaks it.
The words follow the audio when the server has a speech to text engine. Without
one, and for the first moments of a new take, the timing is an estimate from the
length of the words.

## Workspaces

- **Speak:** write a script, choose a voice and press **⌘⏎**. Every render is
  kept in the **Takes** tab, so you can hear several voices say the same words.
  The **Settings** tab has the voice and its speed.
  A blank line starts a new paragraph. After an edit, only the paragraphs that no
  take of this voice speaks yet are rendered. Press **⌘⏎** again on an unchanged
  script to render all of it anew.
- **Clone:** record or open 5 to 10 seconds of speech, trim it, correct the
  transcript and save it as a voice.
- **Design:** describe a voice in words, render takes and save the one you like.

Takes and the script stay in this browser until you remove them. They belong to
the address of the page, so another browser or another `--port` does not show
them. Saved voices go to the server's `voices_dir`, and every client can use them.

What an engine cannot do is disabled, and Studio says so. Kokoro has speed but
no cloning or design. Breeze has cloning and design but no speed. See
[Running the server](../../server/running/) to choose an engine.

## Keys

| Key           | Action                                       |
| ------------- | -------------------------------------------- |
| `1` `2` `3`   | Go to Speak, Clone or Design                 |
| `⌘⏎`          | Speak, save the clone, or render a design    |
| `Space`       | Play or pause                                |
| `[` `]`       | Play the previous or next take               |
| `/`           | Choose a voice: type, or use `↑` `↓`         |
| `R`           | Start or stop recording in Clone             |
| `Esc`         | Leave a field, or discard a recording        |
| `?`           | Show the shortcuts                           |

On Linux, use **Ctrl** in place of **⌘**.
