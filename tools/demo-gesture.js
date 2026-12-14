// Holds the dictation shortcut while a speech sample plays through the
// speakers, so the microphone genuinely hears it. Used by record-demo.ps1.
const { spawn, execFileSync } = require('node:child_process');

// Keys only ever go to the demo window. If anything else is in front, the
// recording stops before a single key is pressed.
const TARGET = 'Yapanese demo';
function foregroundTitle() {
  const ps = 'Add-Type @"\nusing System; using System.Text; using System.Runtime.InteropServices;\n' +
    'public class FG { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();\n' +
    '[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n); }\n"@\n' +
    '$sb = New-Object System.Text.StringBuilder 256; [void][FG]::GetWindowText([FG]::GetForegroundWindow(), $sb, 256); $sb.ToString()';
  return execFileSync('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true }).toString().trim();
}
const { uIOhook, UiohookKey } = require('uiohook-napi');

const sample = process.argv[2];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const front = foregroundTitle();
  if (front !== TARGET) {
    console.error(`demo-gesture: "${front}" is in front, not the demo window; no keys sent`);
    process.exit(2);
  }
  uIOhook.start();
  await wait(300);

  uIOhook.keyToggle(UiohookKey.Ctrl, 'down');
  await wait(40);
  uIOhook.keyToggle(UiohookKey.Meta, 'down');
  await wait(500);

  // DEMO_HOLD_MS: the app hears the sample through a fake microphone
  // (record-demo.ps1 -FakeMic), so just hold for that long instead of
  // playing it out loud.
  if (process.env.DEMO_HOLD_MS) {
    await wait(Number(process.env.DEMO_HOLD_MS));
  } else {
    const player = spawn('powershell.exe', [
      '-NoProfile', '-Command',
      `(New-Object System.Media.SoundPlayer '${sample}').PlaySync()`,
    ], { windowsHide: true });
    await new Promise((r) => { player.on('exit', r); setTimeout(r, 15000); });
  }

  await wait(500);
  uIOhook.keyToggle(UiohookKey.Meta, 'up');
  await wait(40);
  uIOhook.keyToggle(UiohookKey.Ctrl, 'up');

  await wait(4000);
  uIOhook.stop();
  process.exit(0);
})();
