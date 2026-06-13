# Piano Lab

Interactive browser-based piano trainer with Web MIDI input, custom `.mid` upload, and a Three.js scrolling note runway.

Built for hands-free practice: connect a MIDI keyboard (tested with Roland E-X10), load a song or built-in exercise, and play along as notes glide toward the strike line. The engine waits for your input at each chord, preserves real MIDI timing (rests, gaps, and note lengths), and supports left/right hand isolation.

## Features

- **Web MIDI** — auto-connect to USB MIDI keyboards
- **Wait-for-input lessons** — advance only when you hit the correct notes/chords
- **Custom MIDI upload** — import `.mid` files with hand detection and piano-track filtering
- **Virtual playhead timeline** — real-time clock between notes; 1s early-input window
- **3D runway visualizer** — rhythm-accurate spacing and sustained note lengths
- **Built-in exercises** — C Major Triad, Five-Finger Warmup, simplified Ode to Joy
- **Learn mode** — streak, mastery, and upcoming-note queue

## Quick start

Requires a local HTTP server (ES modules + import maps do not work over `file://`).

```bash
npx serve -p 5173
```

Open [http://localhost:5173](http://localhost:5173), allow MIDI access when prompted, and play any key to begin.

## Project structure

```
Piano/
├── index.html
├── style.css
└── js/
    ├── app.js           # Bootstrap, UI, 3D sync
    ├── midiEngine.js    # Web MIDI input
    ├── midiParser.js    # .mid parsing, hand split, timeline
    ├── lessonEngine.js  # Wait-for-input FSM, playhead clock
    ├── piano3d.js       # Three.js keyboard + note runway
    └── octaveColors.js  # Octave color palette
```

## Browser requirements

- Chrome, Edge, or another browser with [Web MIDI API](https://caniuse.com/midi) support
- HTTPS or `localhost` for MIDI access

## License

MIT
