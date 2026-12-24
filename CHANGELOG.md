# Changelog

## 0.2.0

- A sample zone's optional cents value now adjusts its playback pitch, including aliases, held notes, loop offsets, release samples and preloading. Positive values raise pitch. Existing maps that specified a correction will now hear it.
- A sampled note can follow a pitchCurve without another pick attack. A separate gainCurve controls just that note, so overlapping voices can swell independently. Both controls follow tempo changes and support seeking.
- Existing scores need no migration. The new fields require 0.2.0 or later. The release package includes the updated score schema and authoring guide.

## 0.1.2

Added crossfades on musical boundaries and optional layers that join a playing loop.
