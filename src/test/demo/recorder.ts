// ── DemoRecorder — ffmpeg screen capture and GIF conversion ─────────────────
// Used by demo test scenarios to record individual feature GIFs.
// Captures a region of the desktop matching the Antigravity IDE window.
// Uses desktop-mode gdigrab (not hwnd) because Electron's GPU-composited
// windows render as black with hwnd-based capture.

import { execSync, spawn, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const FFMPEG = 'ffmpeg';

interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
  hwnd: number;
}

export class DemoRecorder {
  private _ffmpegProcess: ChildProcess | null = null;
  private _outputDir: string;
  private _tmpDir: string;
  private _windowRect: WindowRect | null = null;

  constructor(outputDir: string) {
    this._outputDir = outputDir;
    this._tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-items-demo-rec-'));
    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }
  }

  // ── Window discovery ──────────────────────────────────────────────────────
  // The capture is a region of the desktop, so whatever covers the demo window
  // would be recorded. The window is therefore made topmost for the whole run,
  // and every recording first checks that the region shows only this window.

  private runWindowScript(mode: 'find' | 'check' | 'release', workspaceName = '.demo-workspace'): string {
    const scriptPath = path.join(this._outputDir, '_demo_window.ps1');
    const rect = this._windowRect;
    const scriptContent = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class DemoWin {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X, Y; }

    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
}
"@
$mode = '${mode}'
$SWP = 0x0001 -bor 0x0002 -bor 0x0040   # NOSIZE | NOMOVE | SHOWWINDOW

if ($mode -eq 'find') {
    # Prefer Extension Development Host matching workspace; fall back to any window matching workspace name
    $all = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle }
    $proc = $all | Where-Object {
        $_.MainWindowTitle -like '*Extension Development Host*' -and
        $_.MainWindowTitle -like '*${workspaceName}*'
    } | Sort-Object StartTime -Descending | Select-Object -First 1
    if (-not $proc) {
        $proc = $all | Where-Object {
            $_.MainWindowTitle -like '*${workspaceName}*'
        } | Sort-Object StartTime -Descending | Select-Object -First 1
    }
    if (-not $proc) {
        $titles = ($all | ForEach-Object { $_.MainWindowTitle }) -join ' | '
        Write-Output "0,0,0,0,0 [$titles]"
        exit 1
    }
    $hwnd = $proc.MainWindowHandle
    [DemoWin]::ShowWindow($hwnd, 9) | Out-Null                                   # SW_RESTORE
    [DemoWin]::SetWindowPos($hwnd, [IntPtr](-1), 0, 0, 0, 0, $SWP) | Out-Null   # HWND_TOPMOST
    [DemoWin]::SetForegroundWindow($hwnd) | Out-Null
    Start-Sleep -Milliseconds 300
    $rect = New-Object DemoWin+RECT
    [DemoWin]::GetWindowRect($hwnd, [ref]$rect) | Out-Null
    Write-Output "$($rect.Left),$($rect.Top),$($rect.Right - $rect.Left),$($rect.Bottom - $rect.Top),$hwnd"
    exit 0
}

$hwnd = [IntPtr]${rect?.hwnd ?? 0}
if ($mode -eq 'release') {
    [DemoWin]::SetWindowPos($hwnd, [IntPtr](-2), 0, 0, 0, 0, $SWP) | Out-Null   # HWND_NOTOPMOST
    exit 0
}

# check: every probe point of the capture region must belong to the demo window
[DemoWin]::SetWindowPos($hwnd, [IntPtr](-1), 0, 0, 0, 0, $SWP) | Out-Null
Start-Sleep -Milliseconds 200
$x = ${rect?.x ?? 0}; $y = ${rect?.y ?? 0}; $w = ${rect?.width ?? 0}; $h = ${rect?.height ?? 0}
$bad = @()
foreach ($fx in 0.08, 0.5, 0.92) {
    foreach ($fy in 0.08, 0.5, 0.92) {
        $p = New-Object DemoWin+POINT
        $p.X = [int]($x + $w * $fx); $p.Y = [int]($y + $h * $fy)
        $root = [DemoWin]::GetAncestor([DemoWin]::WindowFromPoint($p), 2)       # GA_ROOT
        if ($root -ne $hwnd) { $bad += "$($p.X),$($p.Y)" }
    }
}
if ($bad.Count -gt 0) { Write-Output ("covered " + ($bad -join ' ')); exit 1 }
Write-Output "ok"
`;

    fs.writeFileSync(scriptPath, scriptContent, 'utf8');
    try {
      return execSync(
        `powershell -NoProfile -ExecutionPolicy Bypass -File "${scriptPath}"`,
        { encoding: 'utf8', timeout: 15000 }
      ).trim();
    } catch (err) {
      const out = (err as { stdout?: string }).stdout;
      return (out || String(err)).trim();
    } finally {
      try { fs.unlinkSync(scriptPath); } catch { /* ignore */ }
    }
  }

  /**
   * Find the demo window by title, restore it and keep it on top of every
   * other window. Uses Win32 GetWindowRect for the capture region.
   */
  findWindow(workspaceName = '.demo-workspace'): WindowRect {
    if (this._windowRect) { return this._windowRect; }
    const result = this.runWindowScript('find', workspaceName);
    const parts = result.split(',').map(Number);
    if (parts.length !== 5 || !parts[2] || !parts[3] || !parts[4]) {
      throw new Error(`Could not find the demo window. Got: ${result}`);
    }
    this._windowRect = { x: parts[0], y: parts[1], width: parts[2], height: parts[3], hwnd: parts[4] };
    return this._windowRect;
  }

  /** Refuse to record unless the capture region shows the demo window only. */
  assertUnobstructed(): void {
    this.findWindow();
    const result = this.runWindowScript('check');
    if (result !== 'ok') {
      throw new Error(`Demo window is not fully visible (${result}); refusing to capture the desktop.`);
    }
  }

  /** Give the window back its normal z-order. */
  releaseWindow(): void {
    if (this._windowRect) { this.runWindowScript('release'); }
  }

  // ── Recording ─────────────────────────────────────────────────────────────

  /**
   * Start recording the desktop region where the Antigravity IDE window is.
   * Uses desktop-mode gdigrab with offset + video_size for reliable capture.
   *
   * @param name  Base name for the output file (without extension).
   * @param fps   Frames per second (default: 15).
   */
  startRecording(name: string, fps = 15): void {
    if (this._ffmpegProcess) {
      throw new Error('Recording already in progress');
    }

    this.assertUnobstructed();
    const rect = this.findWindow();
    const mp4Path = path.join(this._tmpDir, `${name}.mp4`);

    if (fs.existsSync(mp4Path)) {
      try { fs.unlinkSync(mp4Path); } catch { /* ffmpeg -y will overwrite */ }
    }

    this._ffmpegProcess = spawn(FFMPEG, [
      '-y',
      '-f', 'gdigrab',
      '-framerate', String(fps),
      '-offset_x', String(rect.x),
      '-offset_y', String(rect.y),
      '-video_size', `${rect.width}x${rect.height}`,
      '-i', 'desktop',
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-pix_fmt', 'yuv420p',
      mp4Path,
    ], {
      stdio: ['pipe', 'ignore', 'ignore'],
    });

    this._ffmpegProcess.on('error', (err) => {
      console.error(`ffmpeg error: ${err.message}`);
      this._ffmpegProcess = null;
    });
  }

  /**
   * Stop the current recording gracefully by sending 'q' to ffmpeg stdin.
   * Returns a promise that resolves when ffmpeg exits.
   */
  async stopRecording(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this._ffmpegProcess) {
        resolve();
        return;
      }

      const proc = this._ffmpegProcess;
      this._ffmpegProcess = null;

      proc.on('close', () => resolve());
      proc.on('error', (err) => reject(err));

      // Send 'q' to stdin to gracefully stop ffmpeg
      if (proc.stdin) {
        proc.stdin.write('q');
        proc.stdin.end();
      }

      // Fallback: kill after 5 seconds if it doesn't exit
      setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch { /* already exited */ }
        resolve();
      }, 5000);
    });
  }

  // ── GIF conversion ────────────────────────────────────────────────────────

  /**
   * Convert an MP4 recording to an optimized GIF using a two-pass palette approach.
   * Pass 1: generate optimal palette from the video.
   * Pass 2: encode GIF using the palette for superior color quality.
   *
   * @param name   Base name (same as used in startRecording).
   * @param width  Output GIF width in pixels (height scales proportionally).
   * @param fps    Output GIF frame rate (default: 12).
   */
  convertToGif(name: string, width: number, fps = 12): void {
    const mp4Path = path.join(this._tmpDir, `${name}.mp4`);
    const palettePath = path.join(this._tmpDir, `${name}_palette.png`);
    const gifPath = path.join(this._outputDir, `${name}.gif`);

    if (!fs.existsSync(mp4Path)) {
      throw new Error(`MP4 not found: ${mp4Path}`);
    }

    const filters = `fps=${fps},scale=${width}:-1:flags=lanczos`;

    // Pass 1: generate palette
    execSync([
      FFMPEG, '-y',
      '-i', `"${mp4Path}"`,
      '-vf', `"${filters},palettegen=stats_mode=diff"`,
      `"${palettePath}"`,
    ].join(' '), { stdio: 'ignore', timeout: 60000 });

    // Pass 2: encode GIF with palette
    execSync([
      FFMPEG, '-y',
      '-i', `"${mp4Path}"`,
      '-i', `"${palettePath}"`,
      '-lavfi', `"${filters} [x]; [x][1:v] paletteuse=dither=bayer:bayer_scale=3"`,
      `"${gifPath}"`,
    ].join(' '), { stdio: 'ignore', timeout: 60000 });

    // Cleanup intermediate files
    if (fs.existsSync(palettePath)) { fs.unlinkSync(palettePath); }

    const stats = fs.statSync(gifPath);
    console.log(`  ✓ ${name}.gif — ${(stats.size / 1024).toFixed(0)} KB`);
  }

  // ── Cleanup ───────────────────────────────────────────────────────────────

  /**
   * Remove all intermediate MP4 files and per-run temp directory, keeping only final GIFs.
   */
  cleanupMp4Files(): void {
    try { fs.rmSync(this._tmpDir, { recursive: true, force: true }); } catch { /* ignore locked */ }
    for (const file of fs.readdirSync(this._outputDir)) {
      if (file.endsWith('.mp4')) {
        try { fs.unlinkSync(path.join(this._outputDir, file)); } catch { /* ignore locked */ }
      }
    }
  }
}

// ── Timing helpers ──────────────────────────────────────────────────────────

/** Wait for a specified number of milliseconds. */
export function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
