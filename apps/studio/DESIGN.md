# Design

World: a calm studio full of small characters who will not stop talking. The layout and neutral surfaces follow the ElevenLabs app; the faces, the colour and the words are Yappr's own. Both are the owner's choice (2026-12-24). Never use ElevenLabs' name, logo, artwork, gradient orbs or words.

## The one rule

The interface is quiet so that the voices can be loud. Text, borders, buttons and sliders are neutral. Colour belongs to the voices: their faces and their waveforms. The exceptions are the yellow Yappr face, a red for recording and errors, and a green dot for a ready engine.

## Colour

- Neutral greys with no tint. Light is white with a near-white sidebar; dark is near-black. Both themes have equal care.
- The primary button is ink on ground: black in light, white in dark. One per view.
- The waveform uses the hue of its voice, darker in light and brighter in dark. The voice name is always next to its face.

## Type

- The system sans. The monospace font is only for times, commands and ids.
- Sizes: 13, 14, 16, 20 px for the interface; the script is 18 px on a 30 px line. Weight 500 marks labels and controls, 600 only the product name.
- Sentence case. No all-caps labels, no letterspacing.

## Layout

- Sidebar with the three workspaces, a header with engine state, the work in a column of at most 832 px, and a panel on the right with two tabs: Settings and Takes.
- The player spans the bottom once there is something to play.
- The voice picker is a dialog with search and source tabs. The voice button in the script, the one in Settings and `/` all open it.
- All workspaces stay mounted, so a switch never loses work.
- Below 1280 px the right panel moves under the work. Below 1024 px the sidebar shows icons only.

## Depth

Panels are divided by one-pixel lines. Only dialogs have a shadow, and in dark a lighter surface. Radii: 8 px for controls, 12 px for rows and notices, 16 px for dialogs.

## Signature

**The waveform is the mouth.** Every voice is a Yappr: two eyes over five waveform bars, on a soft square with one sharp corner. In silence the bars are dots on a smile. While the voice speaks they open with the real loudness of the audio, the middle first and the sides a moment later.

All Yapprs share one silhouette. The voice id picks one of eight two-tone colour pairs and one of four pairs of eyes. The pairs are deep or vivid with a tinted feature colour, never pastel with black. Flat shapes only: no gradients, shine, limbs, props or cartoon tails.

A Yappr reacts, and never performs for nobody. Left alone, it stays still.

- **To the work:** while a render runs, its eyes look around and its dots take turns, like a typing indicator. While it speaks, its mouth follows the audio and it blinks.
- **To the user:** the eyes follow the pointer, and look at the field you type in. It perks up on hover or keyboard focus, and squishes on press. A newly chosen voice hops in and chatters.
- Only the large faces watch: the logo, the voice above the script and the player. Faces in lists react to hover and focus only.
- Its movements may last up to 620 ms with a soft spring. Everything else in Studio keeps to 150 ms.

The script turns from grey to ink, and the waveform from grey to the voice's colour, as the voice speaks.

Waveform bars are 2 px wide with round ends and 2 px gaps at every width; silence is a row of dots. The sweep is continuous. In the player, the pointer shows a line and the time it would seek to.

## Words

Cheeky in starters, empty states and the main button ("Yap it"). Plain in errors, warnings, settings and anything that deletes: say what happened and what to do.

## Controls

Native controls, styled. A control the engine cannot use is disabled and says why. Motion is 150 ms, for state changes only, and off with `prefers-reduced-motion`.
