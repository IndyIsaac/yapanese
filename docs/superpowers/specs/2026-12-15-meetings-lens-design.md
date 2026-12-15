# Meetings: zoomable timeline ("Lens")

Picked by the owner from three mockups, 15 Dec 2026, with one change: the
timeline's scrollbar must match the app, not the browser default.

## Problem
The timeline fits the whole day into the window, so an 18-minute meeting is
about 22 px wide, its lines are slivers, and there is no way to zoom.

## Layout, top to bottom
1. **Day strip.** One thin row for the day: hour labels, a block per meeting,
   a small mark per dictation, the now line. A frame marks the open meeting.
   Clicking a block opens it.
2. **Meeting head.** Title, times, line count, and zoom: − / Fit / +.
3. **Tracks.** Only the open meeting. One lane per voice who spoke, names
   fixed on the left, a time ruler on top, clips with loudness bars, and a
   playhead. Scrolls sideways.
4. **Transcript and side panel**, as before, scrolling on their own so the
   timeline stays in sight.

## Zoom
- Opens showing about 2 minutes, or the whole meeting if it is shorter.
  Not "Fit": on an hour-long call Fit is the old problem again.
- Out stops at Fit. In stops at 30 px a second, where each 3 px bar is one
  loudness sample (10 a second), so there is nothing more to see.
- Ctrl + scroll zooms around the pointer. Buttons zoom around the playhead
  when it is in sight, else the middle.
- Only what is in sight, plus a screen each side, is drawn.

## Selecting and playing
- Clicking anywhere in the tracks selects the line running there, or the last
  one before it. If audio is playing it carries on from that line.
- The playhead sits at the selected line, moves during playback, and the
  tracks follow it.

## Scrollbars
One style across the app: a slim rounded thumb, no track, no arrows, darker
on hover, never shorter than 48 px. Nothing shows when there is nothing to
scroll.

## Not included
Dictation waveforms (too small to read on a day strip), dragging to pan,
remembering zoom between meetings.
