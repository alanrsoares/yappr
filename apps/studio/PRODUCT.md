# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Alan and other developers who run speech models on their own machine. They are expert users: they want dense information, speed and a keyboard for everything.

## Product Purpose

Yappr Studio is the front end for all speech work on a local yappr server: speak text with any voice, compare takes, clone a voice from a recording, and design a voice from a description. It succeeds when a developer finds the right voice and take without leaving the page or losing work.

## Positioning

Speech, cloning and voice design run on the user's own machine. What Studio offers follows what the loaded engine can do.

## Operating Context

`yappr studio` serves the page on a local port and opens a browser. The page talks to the yappr server through a safe proxy. The user often runs it beside an editor and a terminal, on a laptop or a wide monitor. A render takes from under a second to minutes, and one engine is loaded at a time.

## Capabilities and Constraints

- Engines report capabilities: `cloning`, `speed`, `named_voices`, `design`. Controls depend on these flags, never on engine names.
- Voices are saved clones or built into the engine. A saved voice has a name, reference audio and an optional transcript.
- Speech to text is available when an STT engine is loaded.
- Takes and the script live in the browser and survive a reload (IndexedDB and local storage). They belong to one browser and one port.
- A script renders one paragraph at a time. A paragraph that a take of the same voice already speaks is reused.
- Dialogue, batch jobs and audiobooks are not in Studio. `yappr book` makes audiobooks.
- Stack: Bun, React 19, Tailwind 4, `@styled-cva/react`, `@re-reduced/*`, Phosphor icons.

## Brand Commitments

The name "Yappr Studio", always spelled "Yappr". The Yappr face is the mascot and the logo: two eyes over a waveform mouth (see `DESIGN.md`). The earlier audio hardware look is retired by the owner's choice (2026-12-24).

## Evidence on Hand

Real voices and engine state come from the running server. There are no testimonials, users or usage numbers. Do not invent any.

## Product Principles

1. The words and the voice come first; the engine is a detail that is always visible.
2. Every render is a take. Never lose or silently replace one.
3. Every control does something real. If the engine cannot do it, say so and say why.
4. Everything works from the keyboard.
5. Errors name the cause and the next step.
