# Design

World: broadcast subtitling, where every speaker has a colour. Chosen 2026-12-24; it replaces the audio hardware look.

## The one rule

A voice owns a colour. Its colour follows it everywhere: the voice list, the script being spoken, the waveform, the playhead and its takes. Colour never stands alone; the voice name is always next to it. Nothing else in the interface uses these colours.

## Colour

- Ground: deep ink blue, not black and not grey. A light theme exists for bright rooms and keeps the same hues at lower lightness.
- Voice colours: eight hues at equal lightness, starting with the four subtitle colours (white is reserved for text, then yellow, cyan, green). The voice id picks the hue, so it never changes between sessions.
- Interface: text, borders and the primary button are neutral. The primary button takes the active voice's colour, because it speaks in that voice.
- Red is only for recording and errors.

## Type

- Atkinson Hyperlegible Next for everything, because subtitles are set for legibility first. Atkinson Hyperlegible Mono only for times and ids.
- Sizes: 13, 14, 16, 20 px for the interface; the script is set at 28 px, and 36 px from 1280 px wide. Nothing is smaller than 13 px.
- Sentence case. No all-caps labels, no letterspacing.

## Layout

- Full window. Voices on the left, work in the centre, transport across the bottom. No device frame, no decoration.
- Three workspaces: Speak, Clone, Design. All stay mounted, so a switch never loses work.
- Below 1024 px the voice list becomes a drawer.

## Signature

The script lights up in the voice's colour as it is spoken, like a live caption.

## Controls

Native controls, styled. No knobs, faders or segment displays. A control the engine cannot use is disabled and says why. Motion is 150 to 200 ms, for state changes only, and off with `prefers-reduced-motion`.
